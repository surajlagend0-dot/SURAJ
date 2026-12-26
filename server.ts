import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  BeaconColorId,
  ClientMessage,
  GameMode,
  KillFeedItem,
  MatchPhase,
  PlayerSnapshot,
  RoomSettings,
  RoomSnapshot,
  ServerMessage,
  TeamId,
  WeaponId,
} from './shared/types.ts';
import { BEACON_COLORS, WEAPONS } from './shared/types.ts';

const PORT = Number(process.env.PORT || 3000);
const MAX_ROOMS = 60;
const MAX_PLAYERS_PER_ROOM = 12;
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RESPAWN_MS = 3000;
const COUNTDOWN_MS = 3000;
const VALID_MODES = new Set<GameMode>(['FFA', 'DUEL', 'TEAM']);
const VALID_COLOR_IDS = new Set<BeaconColorId>(BEACON_COLORS.map((c) => c.id));
const VALID_WEAPONS = new Set<WeaponId>(['pulse', 'rail', 'scatter']);
const VALID_DURATIONS = new Set<number>([60, 120, 180, 300]);
const VALID_KILL_LIMITS = new Set<number>([5, 10, 15, 25]);
const ROOM_CODE_RE = /^[A-Z0-9]{4}$/;

interface InternalPlayer extends PlayerSnapshot {
  lastFireAt: number;
  socket: WebSocket | null;
  disconnectedAt: number | null;
}

interface InternalRoom {
  code: string;
  phase: MatchPhase;
  settings: RoomSettings;
  hostId: string;
  players: Map<string, InternalPlayer>;
  killFeed: KillFeedItem[];
  countdownEndsAt: number | null;
  matchEndsAt: number | null;
  winnerId: string | null;
  winnerTeam: TeamId | null;
  countdownTimer: ReturnType<typeof setTimeout> | null;
  endTimer: ReturnType<typeof setTimeout> | null;
  createdAt: number;
}

const rooms = new Map<string, InternalRoom>();
const socketSession = new WeakMap<WebSocket, { roomCode: string; playerId: string }>();

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Player';
  const cleaned = raw.replace(/[\x00-\x1F\x7F<>]/g, '').trim().slice(0, 16);
  return cleaned.length > 0 ? cleaned : 'Player';
}

function sanitizeColor(raw: unknown, used?: Set<BeaconColorId>): BeaconColorId {
  if (typeof raw === 'string' && VALID_COLOR_IDS.has(raw as BeaconColorId)) {
    return raw as BeaconColorId;
  }
  if (used) {
    const unused = BEACON_COLORS.find((c) => !used.has(c.id));
    if (unused) return unused.id;
  }
  return BEACON_COLORS[Math.floor(Math.random() * BEACON_COLORS.length)].id;
}

function generateRoomCode(): string {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    let code = '';
    for (let i = 0; i < 4; i += 1) {
      code += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return crypto.randomBytes(2).toString('hex').toUpperCase();
}

function makeSnapshot(room: InternalRoom): RoomSnapshot {
  const players: PlayerSnapshot[] = [];
  for (const p of room.players.values()) {
    players.push({
      id: p.id,
      name: p.name,
      colorId: p.colorId,
      team: p.team,
      hp: p.hp,
      maxHp: p.maxHp,
      alive: p.alive,
      respawnAt: p.respawnAt,
      kills: p.kills,
      deaths: p.deaths,
      streak: p.streak,
      hits: p.hits,
      shots: p.shots,
      weapon: p.weapon,
      ammo: p.ammo,
      reloadingUntil: p.reloadingUntil,
      connected: p.connected,
      isHost: p.id === room.hostId,
    });
  }
  return {
    code: room.code,
    phase: room.phase,
    settings: { ...room.settings },
    hostId: room.hostId,
    players,
    killFeed: room.killFeed.slice(0, 10),
    countdownEndsAt: room.countdownEndsAt,
    matchEndsAt: room.matchEndsAt,
    winnerId: room.winnerId,
    winnerTeam: room.winnerTeam,
    serverNow: Date.now(),
  };
}

function sendJson(ws: WebSocket | null, payload: ServerMessage): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(payload));
}

function broadcast(room: InternalRoom, payload: ServerMessage): void {
  const encoded = JSON.stringify(payload);
  for (const p of room.players.values()) {
    if (p.socket && p.socket.readyState === WebSocket.OPEN) {
      p.socket.send(encoded);
    }
  }
}

function broadcastState(room: InternalRoom): void {
  broadcast(room, { type: 'room:state', room: makeSnapshot(room) });
}

function clearRoomTimers(room: InternalRoom): void {
  if (room.countdownTimer) {
    clearTimeout(room.countdownTimer);
    room.countdownTimer = null;
  }
  if (room.endTimer) {
    clearTimeout(room.endTimer);
    room.endTimer = null;
  }
}

function computeWinner(room: InternalRoom): { winnerId: string | null; winnerTeam: TeamId | null } {
  if (room.settings.mode === 'TEAM') {
    let scoreA = 0;
    let scoreB = 0;
    for (const p of room.players.values()) {
      if (p.team === 'A') scoreA += p.kills;
      else scoreB += p.kills;
    }
    if (scoreA > scoreB) return { winnerId: null, winnerTeam: 'A' };
    if (scoreB > scoreA) return { winnerId: null, winnerTeam: 'B' };
    return { winnerId: null, winnerTeam: null };
  }
  const sorted = Array.from(room.players.values()).sort((a, b) => {
    if (b.kills !== a.kills) return b.kills - a.kills;
    return a.deaths - b.deaths;
  });
  return { winnerId: sorted[0]?.id ?? null, winnerTeam: null };
}

function finishMatch(room: InternalRoom): void {
  clearRoomTimers(room);
  room.phase = 'ENDED';
  room.countdownEndsAt = null;
  room.matchEndsAt = null;
  const result = computeWinner(room);
  room.winnerId = result.winnerId;
  room.winnerTeam = result.winnerTeam;
  broadcastState(room);
}

function pickBalancedTeam(room: InternalRoom): TeamId {
  let countA = 0;
  let countB = 0;
  for (const p of room.players.values()) {
    if (p.team === 'A') countA += 1;
    else countB += 1;
  }
  return countA <= countB ? 'A' : 'B';
}

function applySettings(target: RoomSettings, patch?: Partial<RoomSettings>): void {
  if (!patch || typeof patch !== 'object') return;
  if (typeof patch.mode === 'string' && VALID_MODES.has(patch.mode as GameMode)) {
    target.mode = patch.mode as GameMode;
  }
  if (typeof patch.durationSec === 'number' && VALID_DURATIONS.has(patch.durationSec)) {
    target.durationSec = patch.durationSec;
  }
  if (typeof patch.killLimit === 'number' && VALID_KILL_LIMITS.has(patch.killLimit)) {
    target.killLimit = patch.killLimit;
  }
}

function resetPlayerForMatch(player: InternalPlayer): void {
  const def = WEAPONS[player.weapon];
  player.hp = player.maxHp;
  player.alive = true;
  player.respawnAt = null;
  player.kills = 0;
  player.deaths = 0;
  player.streak = 0;
  player.hits = 0;
  player.shots = 0;
  player.ammo = def.magSize;
  player.reloadingUntil = null;
  player.lastFireAt = 0;
}

function ensureHost(room: InternalRoom): void {
  const host = room.players.get(room.hostId);
  if (host && host.connected) return;
  const nextConnected = Array.from(room.players.values()).find((p) => p.connected);
  if (nextConnected) {
    room.hostId = nextConnected.id;
  }
}

function detachPlayerFromCurrentRoom(ws: WebSocket, removePermanently: boolean): void {
  const session = socketSession.get(ws);
  if (!session) return;
  socketSession.delete(ws);

  const room = rooms.get(session.roomCode);
  if (!room) return;
  const player = room.players.get(session.playerId);
  if (!player) return;

  if (player.socket === ws) {
    player.socket = null;
  }

  if (removePermanently) {
    room.players.delete(player.id);
  } else {
    player.connected = false;
    player.disconnectedAt = Date.now();
  }

  const anyConnected = Array.from(room.players.values()).some((p) => p.connected);
  if (room.players.size === 0 || (removePermanently && !anyConnected)) {
    clearRoomTimers(room);
    rooms.delete(room.code);
    return;
  }

  ensureHost(room);
  broadcastState(room);
}

// Periodically handle respawns, reload completions, and clean up stale rooms
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    let dirty = false;

    for (const [pid, player] of room.players.entries()) {
      if (player.reloadingUntil && now >= player.reloadingUntil) {
        player.reloadingUntil = null;
        player.ammo = WEAPONS[player.weapon].magSize;
        dirty = true;
      }
      if (!player.alive && player.respawnAt && now >= player.respawnAt) {
        player.alive = true;
        player.respawnAt = null;
        player.hp = player.maxHp;
        player.ammo = WEAPONS[player.weapon].magSize;
        player.reloadingUntil = null;
        dirty = true;
      }
      if (!player.connected && player.disconnectedAt && now - player.disconnectedAt > 120000) {
        room.players.delete(pid);
        dirty = true;
      }
    }

    if (room.players.size === 0) {
      clearRoomTimers(room);
      rooms.delete(code);
      continue;
    }

    if (room.phase === 'ACTIVE' && room.matchEndsAt && now >= room.matchEndsAt) {
      finishMatch(room);
      continue;
    }

    if (dirty) {
      ensureHost(room);
      broadcastState(room);
    }
  }
}, 200);

function handleSocketMessage(ws: WebSocket, raw: Buffer | string): void {
  let msg: ClientMessage;
  try {
    const parsed: unknown = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || typeof (parsed as { type?: unknown }).type !== 'string') {
      sendJson(ws, { type: 'error', message: 'Invalid message format.' });
      return;
    }
    msg = parsed as ClientMessage;
  } catch {
    sendJson(ws, { type: 'error', message: 'Malformed JSON message.' });
    return;
  }

  switch (msg.type) {
    case 'room:create': {
      detachPlayerFromCurrentRoom(ws, true);
      if (rooms.size >= MAX_ROOMS) {
        sendJson(ws, { type: 'error', message: 'Server is full. Try joining an existing room.' });
        return;
      }

      const code = generateRoomCode();
      const playerId = crypto.randomUUID();
      const settings: RoomSettings = { mode: 'FFA', durationSec: 180, killLimit: 10 };
      applySettings(settings, msg.settings);

      const player: InternalPlayer = {
        id: playerId,
        name: sanitizeName(msg.playerName),
        colorId: sanitizeColor(msg.colorId),
        team: 'A',
        hp: 100,
        maxHp: 100,
        alive: true,
        respawnAt: null,
        kills: 0,
        deaths: 0,
        streak: 0,
        hits: 0,
        shots: 0,
        weapon: 'pulse',
        ammo: WEAPONS.pulse.magSize,
        reloadingUntil: null,
        connected: true,
        isHost: true,
        lastFireAt: 0,
        socket: ws,
        disconnectedAt: null,
      };

      const room: InternalRoom = {
        code,
        phase: 'LOBBY',
        settings,
        hostId: playerId,
        players: new Map([[playerId, player]]),
        killFeed: [],
        countdownEndsAt: null,
        matchEndsAt: null,
        winnerId: null,
        winnerTeam: null,
        countdownTimer: null,
        endTimer: null,
        createdAt: Date.now(),
      };

      rooms.set(code, room);
      socketSession.set(ws, { roomCode: code, playerId });
      sendJson(ws, { type: 'session:joined', playerId, room: makeSnapshot(room) });
      return;
    }

    case 'room:join': {
      const code = typeof msg.roomCode === 'string' ? msg.roomCode.trim().toUpperCase() : '';
      if (!ROOM_CODE_RE.test(code)) {
        sendJson(ws, { type: 'error', message: 'Enter a valid 4-character room code.' });
        return;
      }
      const room = rooms.get(code);
      if (!room) {
        sendJson(ws, { type: 'error', message: `Room ${code} was not found.` });
        return;
      }

      detachPlayerFromCurrentRoom(ws, true);

      // Allow seamless reconnect for an existing playerId in this room
      if (typeof msg.reconnectPlayerId === 'string') {
        const existing = room.players.get(msg.reconnectPlayerId);
        if (existing) {
          existing.socket = ws;
          existing.connected = true;
          existing.disconnectedAt = null;
          socketSession.set(ws, { roomCode: code, playerId: existing.id });
          ensureHost(room);
          sendJson(ws, { type: 'session:joined', playerId: existing.id, room: makeSnapshot(room) });
          broadcastState(room);
          return;
        }
      }

      const maxCap = room.settings.mode === 'DUEL' ? 2 : MAX_PLAYERS_PER_ROOM;
      if (room.players.size >= maxCap) {
        sendJson(ws, { type: 'error', message: `Room ${code} is full.` });
        return;
      }

      const usedColors = new Set<BeaconColorId>(Array.from(room.players.values()).map((p) => p.colorId));
      const playerId = crypto.randomUUID();
      const player: InternalPlayer = {
        id: playerId,
        name: sanitizeName(msg.playerName),
        colorId: sanitizeColor(msg.colorId, usedColors),
        team: pickBalancedTeam(room),
        hp: 100,
        maxHp: 100,
        alive: true,
        respawnAt: null,
        kills: 0,
        deaths: 0,
        streak: 0,
        hits: 0,
        shots: 0,
        weapon: 'pulse',
        ammo: WEAPONS.pulse.magSize,
        reloadingUntil: null,
        connected: true,
        isHost: false,
        lastFireAt: 0,
        socket: ws,
        disconnectedAt: null,
      };

      room.players.set(playerId, player);
      socketSession.set(ws, { roomCode: code, playerId });
      sendJson(ws, { type: 'session:joined', playerId, room: makeSnapshot(room) });
      broadcastState(room);
      return;
    }

    case 'room:leave': {
      detachPlayerFromCurrentRoom(ws, true);
      return;
    }

    case 'player:update': {
      const session = socketSession.get(ws);
      if (!session) return;
      const room = rooms.get(session.roomCode);
      const player = room?.players.get(session.playerId);
      if (!room || !player) return;

      if (msg.colorId && VALID_COLOR_IDS.has(msg.colorId)) {
        player.colorId = msg.colorId;
      }
      if ((msg.team === 'A' || msg.team === 'B') && room.phase === 'LOBBY') {
        player.team = msg.team;
      }
      if (msg.weapon && VALID_WEAPONS.has(msg.weapon) && player.weapon !== msg.weapon) {
        player.weapon = msg.weapon;
        player.ammo = WEAPONS[msg.weapon].magSize;
        player.reloadingUntil = null;
      }
      broadcastState(room);
      return;
    }

    case 'room:settings': {
      const session = socketSession.get(ws);
      if (!session) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.hostId !== session.playerId || room.phase !== 'LOBBY') return;
      applySettings(room.settings, msg.settings);
      broadcastState(room);
      return;
    }

    case 'match:start': {
      const session = socketSession.get(ws);
      if (!session) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.hostId !== session.playerId) return;
      if (room.phase !== 'LOBBY' && room.phase !== 'ENDED') return;

      clearRoomTimers(room);
      room.killFeed = [];
      room.winnerId = null;
      room.winnerTeam = null;
      for (const p of room.players.values()) {
        resetPlayerForMatch(p);
      }

      room.phase = 'COUNTDOWN';
      room.countdownEndsAt = Date.now() + COUNTDOWN_MS;
      room.matchEndsAt = null;
      broadcastState(room);

      room.countdownTimer = setTimeout(() => {
        room.phase = 'ACTIVE';
        room.countdownEndsAt = null;
        room.matchEndsAt = Date.now() + room.settings.durationSec * 1000;
        broadcastState(room);
        room.endTimer = setTimeout(() => {
          finishMatch(room);
        }, room.settings.durationSec * 1000);
      }, COUNTDOWN_MS);
      return;
    }

    case 'match:reset': {
      const session = socketSession.get(ws);
      if (!session) return;
      const room = rooms.get(session.roomCode);
      if (!room || room.hostId !== session.playerId) return;
      clearRoomTimers(room);
      room.phase = 'LOBBY';
      room.countdownEndsAt = null;
      room.matchEndsAt = null;
      room.winnerId = null;
      room.winnerTeam = null;
      room.killFeed = [];
      for (const p of room.players.values()) {
        resetPlayerForMatch(p);
      }
      broadcastState(room);
      return;
    }

    case 'combat:reload': {
      const session = socketSession.get(ws);
      if (!session) return;
      const room = rooms.get(session.roomCode);
      const player = room?.players.get(session.playerId);
      if (!room || !player || room.phase !== 'ACTIVE' || !player.alive) return;
      const def = WEAPONS[player.weapon];
      if (player.reloadingUntil || player.ammo >= def.magSize) return;
      player.reloadingUntil = Date.now() + def.reloadMs;
      broadcastState(room);
      return;
    }

    case 'combat:fire': {
      const session = socketSession.get(ws);
      if (!session) return;
      const room = rooms.get(session.roomCode);
      const shooter = room?.players.get(session.playerId);
      if (!room || !shooter || room.phase !== 'ACTIVE') return;

      const now = Date.now();
      if (!shooter.alive) return;

      const weaponId: WeaponId =
        typeof msg.weapon === 'string' && VALID_WEAPONS.has(msg.weapon as WeaponId)
          ? (msg.weapon as WeaponId)
          : shooter.weapon;
      const def = WEAPONS[weaponId];

      if (shooter.reloadingUntil && now < shooter.reloadingUntil) return;
      if (shooter.reloadingUntil && now >= shooter.reloadingUntil) {
        shooter.reloadingUntil = null;
        shooter.ammo = def.magSize;
      }
      if (shooter.ammo <= 0) {
        shooter.reloadingUntil = now + def.reloadMs;
        broadcastState(room);
        return;
      }
      // Server-side fire rate guard (small tolerance for network jitter)
      if (now - shooter.lastFireAt < Math.max(80, def.fireCooldownMs - 30)) return;

      shooter.lastFireAt = now;
      shooter.weapon = weaponId;
      shooter.ammo -= 1;
      shooter.shots += 1;
      if (shooter.ammo === 0) {
        shooter.reloadingUntil = now + def.reloadMs;
      }

      const targetId = typeof msg.targetPlayerId === 'string' ? msg.targetPlayerId : null;
      const target = targetId ? room.players.get(targetId) : undefined;
      const confidence =
        typeof msg.lockConfidence === 'number' && Number.isFinite(msg.lockConfidence)
          ? Math.max(0, Math.min(1, msg.lockConfidence))
          : 0;

      const validTarget =
        target &&
        target.id !== shooter.id &&
        target.alive &&
        (room.settings.mode !== 'TEAM' || target.team !== shooter.team) &&
        confidence >= 0.25;

      if (!validTarget || !target) {
        broadcast(room, { type: 'combat:miss', shooterId: shooter.id, weapon: weaponId });
        broadcastState(room);
        return;
      }

      const critical = Boolean(msg.critical && confidence >= 0.55);
      const scale = confidence >= 0.7 ? 1 : 0.85;
      const damage = Math.round((def.damage + (critical ? def.headshotBonus : 0)) * scale);

      shooter.hits += 1;
      target.hp = Math.max(0, target.hp - damage);
      let eliminated = false;

      if (target.hp === 0) {
        eliminated = true;
        target.alive = false;
        target.deaths += 1;
        target.streak = 0;
        target.respawnAt = now + RESPAWN_MS;
        shooter.kills += 1;
        shooter.streak += 1;

        room.killFeed.unshift({
          id: crypto.randomUUID(),
          killerId: shooter.id,
          killerName: shooter.name,
          victimId: target.id,
          victimName: target.name,
          weapon: weaponId,
          critical,
          timestamp: now,
        });
        room.killFeed = room.killFeed.slice(0, 12);
      }

      broadcast(room, {
        type: 'combat:hit',
        hit: {
          eventId: crypto.randomUUID(),
          shooterId: shooter.id,
          shooterName: shooter.name,
          targetId: target.id,
          targetName: target.name,
          damage,
          critical,
          eliminated,
          targetHp: target.hp,
          weapon: weaponId,
        },
      });

      // Check kill limit victory condition
      if (eliminated) {
        if (room.settings.mode === 'TEAM') {
          let teamKills = 0;
          for (const p of room.players.values()) {
            if (p.team === shooter.team) teamKills += p.kills;
          }
          if (teamKills >= room.settings.killLimit) {
            finishMatch(room);
            return;
          }
        } else if (shooter.kills >= room.settings.killLimit) {
          finishMatch(room);
          return;
        }
      }

      broadcastState(room);
      return;
    }

    default:
      sendJson(ws, { type: 'error', message: 'Unknown command.' });
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!ROOM_CODE_RE.test(code)) {
      res.status(400).json({ error: 'Invalid room code.' });
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    res.json({
      code: room.code,
      phase: room.phase,
      mode: room.settings.mode,
      playerCount: room.players.size,
      maxPlayers: room.settings.mode === 'DUEL' ? 2 : MAX_PLAYERS_PER_ROOM,
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      handleSocketMessage(ws, data as Buffer);
    });
    ws.on('close', () => {
      detachPlayerFromCurrentRoom(ws, false);
    });
    ws.on('error', () => {
      detachPlayerFromCurrentRoom(ws, false);
    });
  });

  const isProd = process.env.NODE_ENV === 'production';
  const distPath = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Crosshair AR server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
