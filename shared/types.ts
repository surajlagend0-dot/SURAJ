export type GameMode = 'FFA' | 'DUEL' | 'TEAM';

export type MatchPhase = 'LOBBY' | 'COUNTDOWN' | 'ACTIVE' | 'ENDED';

export type WeaponId = 'pulse' | 'rail' | 'scatter';

export type BeaconColorId = 'crimson' | 'volt' | 'cobalt' | 'amber' | 'violet' | 'emerald';

export type TeamId = 'A' | 'B';

export interface BeaconColorDef {
  id: BeaconColorId;
  label: string;
  hex: string;
  hue: number; // 0..360
  hueTolerance: number;
  minSat: number;
  minVal: number;
}

export const BEACON_COLORS: BeaconColorDef[] = [
  { id: 'crimson', label: 'Red', hex: '#EF4444', hue: 2, hueTolerance: 22, minSat: 0.42, minVal: 0.25 },
  { id: 'cobalt', label: 'Blue', hex: '#3B82F6', hue: 215, hueTolerance: 28, minSat: 0.40, minVal: 0.25 },
  { id: 'volt', label: 'Lime', hex: '#84CC16', hue: 84, hueTolerance: 28, minSat: 0.36, minVal: 0.28 },
  { id: 'amber', label: 'Amber', hex: '#F59E0B', hue: 38, hueTolerance: 22, minSat: 0.45, minVal: 0.32 },
  { id: 'emerald', label: 'Green', hex: '#10B981', hue: 158, hueTolerance: 26, minSat: 0.38, minVal: 0.24 },
  { id: 'violet', label: 'Purple', hex: '#A855F7', hue: 274, hueTolerance: 28, minSat: 0.36, minVal: 0.25 },
];

export interface WeaponDef {
  id: WeaponId;
  name: string;
  damage: number;
  headshotBonus: number;
  magSize: number;
  fireCooldownMs: number;
  reloadMs: number;
  zoom: number;
  spreadLabel: string;
  hitRadiusPx: number;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  pulse: {
    id: 'pulse',
    name: 'Pulse Rifle',
    damage: 20,
    headshotBonus: 12,
    magSize: 24,
    fireCooldownMs: 145,
    reloadMs: 1400,
    zoom: 1,
    spreadLabel: 'Auto',
    hitRadiusPx: 54,
  },
  rail: {
    id: 'rail',
    name: 'Rail Sniper',
    damage: 45,
    headshotBonus: 30,
    magSize: 6,
    fireCooldownMs: 680,
    reloadMs: 1900,
    zoom: 1.6,
    spreadLabel: 'Precision',
    hitRadiusPx: 36,
  },
  scatter: {
    id: 'scatter',
    name: 'Scatter Shot',
    damage: 34,
    headshotBonus: 14,
    magSize: 8,
    fireCooldownMs: 490,
    reloadMs: 1700,
    zoom: 1,
    spreadLabel: 'Wide',
    hitRadiusPx: 92,
  },
};

export interface PlayerSnapshot {
  id: string;
  name: string;
  colorId: BeaconColorId;
  team: TeamId;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawnAt: number | null;
  kills: number;
  deaths: number;
  streak: number;
  hits: number;
  shots: number;
  weapon: WeaponId;
  ammo: number;
  reloadingUntil: number | null;
  connected: boolean;
  isHost: boolean;
}

export interface KillFeedItem {
  id: string;
  killerId: string;
  killerName: string;
  victimId: string;
  victimName: string;
  weapon: WeaponId;
  critical: boolean;
  timestamp: number;
}

export interface RoomSettings {
  mode: GameMode;
  durationSec: number;
  killLimit: number;
}

export interface RoomSnapshot {
  code: string;
  phase: MatchPhase;
  settings: RoomSettings;
  hostId: string;
  players: PlayerSnapshot[];
  killFeed: KillFeedItem[];
  countdownEndsAt: number | null;
  matchEndsAt: number | null;
  winnerId: string | null;
  winnerTeam: TeamId | null;
  serverNow: number;
}

export interface CustomTargetColor {
  hue: number;
  sat: number;
  val: number;
  hex: string;
  label: string;
}

export interface ClientMessageCreate {
  type: 'room:create';
  playerName: string;
  colorId: BeaconColorId;
  settings?: Partial<RoomSettings>;
}

export interface ClientMessageJoin {
  type: 'room:join';
  roomCode: string;
  playerName: string;
  colorId: BeaconColorId;
  reconnectPlayerId?: string;
}

export interface ClientMessageLeave {
  type: 'room:leave';
}

export interface ClientMessageUpdateProfile {
  type: 'player:update';
  colorId?: BeaconColorId;
  team?: TeamId;
  weapon?: WeaponId;
}

export interface ClientMessageUpdateSettings {
  type: 'room:settings';
  settings: Partial<RoomSettings>;
}

export interface ClientMessageStartMatch {
  type: 'match:start';
}

export interface ClientMessageResetMatch {
  type: 'match:reset';
}

export interface ClientMessageFire {
  type: 'combat:fire';
  weapon: WeaponId;
  targetPlayerId: string | null;
  lockConfidence: number; // 0..1 from camera AR tracker
  critical: boolean;
}

export interface ClientMessageReload {
  type: 'combat:reload';
}

export type ClientMessage =
  | ClientMessageCreate
  | ClientMessageJoin
  | ClientMessageLeave
  | ClientMessageUpdateProfile
  | ClientMessageUpdateSettings
  | ClientMessageStartMatch
  | ClientMessageResetMatch
  | ClientMessageFire
  | ClientMessageReload;

export interface HitEventPayload {
  eventId: string;
  shooterId: string;
  shooterName: string;
  targetId: string;
  targetName: string;
  damage: number;
  critical: boolean;
  eliminated: boolean;
  targetHp: number;
  weapon: WeaponId;
}

export type ServerMessage =
  | { type: 'session:joined'; playerId: string; room: RoomSnapshot }
  | { type: 'room:state'; room: RoomSnapshot }
  | { type: 'combat:hit'; hit: HitEventPayload }
  | { type: 'combat:miss'; shooterId: string; weapon: WeaponId }
  | { type: 'error'; message: string };
