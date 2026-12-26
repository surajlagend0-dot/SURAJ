import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BeaconColorId,
  ClientMessage,
  HitEventPayload,
  RoomSettings,
  RoomSnapshot,
  ServerMessage,
  TeamId,
  WeaponId,
} from '../../shared/types';

export type SocketStatus = 'connecting' | 'connected' | 'disconnected';

interface UseGameSocketOptions {
  onHit?: (hit: HitEventPayload) => void;
  onMiss?: (shooterId: string, weapon: WeaponId) => void;
  onError?: (message: string) => void;
}

export function useGameSocket(options: UseGameSocketOptions) {
  const [status, setStatus] = useState<SocketStatus>('connecting');
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [playerId, setPlayerId] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionRef = useRef<{ roomCode: string; playerId: string; playerName: string; colorId: BeaconColorId } | null>(null);
  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }, []);

  const connect = useCallback(() => {
    if (typeof window === 'undefined') return;
    const prev = wsRef.current;
    if (prev && (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;
    setStatus('connecting');
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      setStatus('connected');
      if (sessionRef.current) {
        const s = sessionRef.current;
        ws.send(
          JSON.stringify({
            type: 'room:join',
            roomCode: s.roomCode,
            playerName: s.playerName,
            colorId: s.colorId,
            reconnectPlayerId: s.playerId,
          } satisfies ClientMessage),
        );
      }
    };

    ws.onmessage = (event) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === 'session:joined') {
        setPlayerId(msg.playerId);
        setRoom(msg.room);
        const me = msg.room.players.find((p) => p.id === msg.playerId);
        sessionRef.current = {
          roomCode: msg.room.code,
          playerId: msg.playerId,
          playerName: me?.name ?? 'Player',
          colorId: me?.colorId ?? 'crimson',
        };
        return;
      }
      if (msg.type === 'room:state') {
        setRoom(msg.room);
        return;
      }
      if (msg.type === 'combat:hit') {
        callbacksRef.current.onHit?.(msg.hit);
        return;
      }
      if (msg.type === 'combat:miss') {
        callbacksRef.current.onMiss?.(msg.shooterId, msg.weapon);
        return;
      }
      if (msg.type === 'error') {
        callbacksRef.current.onError?.(msg.message);
      }
    };

    ws.onclose = () => {
      setStatus('disconnected');
      wsRef.current = null;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(() => {
        connect();
      }, 1600);
    };

    ws.onerror = () => {
      ws.close();
    };
  }, []);

  useEffect(() => {
    connect();
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) ws.close();
    };
  }, [connect]);

  const createRoom = useCallback(
    (playerName: string, colorId: BeaconColorId, settings?: Partial<RoomSettings>) => {
      return send({ type: 'room:create', playerName, colorId, settings });
    },
    [send],
  );

  const joinRoom = useCallback(
    (roomCode: string, playerName: string, colorId: BeaconColorId) => {
      return send({ type: 'room:join', roomCode, playerName, colorId });
    },
    [send],
  );

  const leaveRoom = useCallback(() => {
    sessionRef.current = null;
    send({ type: 'room:leave' });
    setRoom(null);
    setPlayerId(null);
  }, [send]);

  const updateProfile = useCallback(
    (patch: { colorId?: BeaconColorId; team?: TeamId; weapon?: WeaponId }) => {
      send({ type: 'player:update', ...patch });
    },
    [send],
  );

  const updateSettings = useCallback(
    (settings: Partial<RoomSettings>) => {
      send({ type: 'room:settings', settings });
    },
    [send],
  );

  const startMatch = useCallback(() => {
    send({ type: 'match:start' });
  }, [send]);

  const resetMatch = useCallback(() => {
    send({ type: 'match:reset' });
  }, [send]);

  const fireWeapon = useCallback(
    (weapon: WeaponId, targetPlayerId: string | null, lockConfidence: number, critical: boolean) => {
      send({ type: 'combat:fire', weapon, targetPlayerId, lockConfidence, critical });
    },
    [send],
  );

  const reloadWeapon = useCallback(() => {
    send({ type: 'combat:reload' });
  }, [send]);

  return {
    status,
    room,
    playerId,
    createRoom,
    joinRoom,
    leaveRoom,
    updateProfile,
    updateSettings,
    startMatch,
    resetMatch,
    fireWeapon,
    reloadWeapon,
  };
}
