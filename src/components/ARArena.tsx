import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Crosshair,
  FlipHorizontal2,
  LogOut,
  Pipette,
  RotateCcw,
  Shield,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  BEACON_COLORS,
  WEAPONS,
  type BeaconColorId,
  type CustomTargetColor,
  type HitEventPayload,
  type PlayerSnapshot,
  type RoomSnapshot,
  type WeaponId,
} from '../../shared/types';
import { ARVisionTracker, type OpticalDetection } from '../lib/vision';
import { soundFx } from '../lib/audio';

interface PracticeDrone {
  id: string;
  name: string;
  yaw: number; // degrees -180..180
  pitch: number; // degrees -40..40
  hp: number;
  maxHp: number;
  speed: number;
  phaseOffset: number;
  colorHex: string;
  radiusDeg: number;
  respawnAt: number | null;
}

interface FloatingDamage {
  id: string;
  text: string;
  critical: boolean;
  xPct: number;
  yPct: number;
}

interface TracerBeam {
  id: number;
  targetX: number;
  targetY: number;
  hit: boolean;
  color: string;
  createdAt: number;
}

interface ARArenaProps {
  mode: 'multiplayer' | 'practice';
  room: RoomSnapshot | null;
  playerId: string | null;
  localPlayerName: string;
  localColorId: BeaconColorId;
  lastHitEvent: HitEventPayload | null;
  onFireMultiplayer: (weapon: WeaponId, targetPlayerId: string | null, confidence: number, critical: boolean) => void;
  onReloadMultiplayer: () => void;
  onSelectWeaponMultiplayer: (weapon: WeaponId) => void;
  onStartRematch: () => void;
  onReturnLobby: () => void;
  onExit: () => void;
  onOpenBeacon: () => void;
}

function normalizeAngle(deg: number): number {
  let a = deg;
  while (a > 180) a -= 360;
  while (a < -180) a += 360;
  return a;
}

function createInitialDrones(): PracticeDrone[] {
  return [
    { id: 'd1', name: 'Drone A1', yaw: 0, pitch: 2, hp: 60, maxHp: 60, speed: 0.9, phaseOffset: 0.2, colorHex: '#FF4524', radiusDeg: 8.5, respawnAt: null },
    { id: 'd2', name: 'Drone B2', yaw: -32, pitch: 8, hp: 80, maxHp: 80, speed: 1.2, phaseOffset: 1.7, colorHex: '#3B82F6', radiusDeg: 8, respawnAt: null },
    { id: 'd3', name: 'Drone C3', yaw: 36, pitch: -4, hp: 60, maxHp: 60, speed: 1.05, phaseOffset: 3.1, colorHex: '#F59E0B', radiusDeg: 8.2, respawnAt: null },
    { id: 'd4', name: 'Drone D4', yaw: 85, pitch: 6, hp: 100, maxHp: 100, speed: 0.75, phaseOffset: 4.5, colorHex: '#10B981', radiusDeg: 9.2, respawnAt: null },
  ];
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function ARArena({
  mode,
  room,
  playerId,
  localPlayerName,
  localColorId,
  lastHitEvent,
  onFireMultiplayer,
  onReloadMultiplayer,
  onSelectWeaponMultiplayer,
  onStartRematch,
  onReturnLobby,
  onExit,
  onOpenBeacon,
}: ARArenaProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const visionRef = useRef<ARVisionTracker | null>(null);
  const detectionsRef = useRef<OpticalDetection[]>([]);
  const lockedTargetRef = useRef<OpticalDetection | null>(null);
  const dronesRef = useRef<PracticeDrone[]>(createInitialDrones());
  const tracersRef = useRef<TracerBeam[]>([]);
  const tracerSeqRef = useRef(0);
  const autoFireTimerRef = useRef<number | null>(null);
  const lastLockSoundRef = useRef(0);
  const prevLockIdRef = useRef<string | null>(null);
  const lastShotRef = useRef(0);
  const viewYawRef = useRef(0);
  const viewPitchRef = useRef(0);
  const baseGyroRef = useRef<{ alpha: number; beta: number } | null>(null);
  const dragRef = useRef<{ active: boolean; lastX: number; lastY: number }>({ active: false, lastX: 0, lastY: 0 });
  const lastCountdownBeepRef = useRef<number | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraState, setCameraState] = useState<'starting' | 'ready' | 'denied' | 'simulated'>('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [localWeapon, setLocalWeapon] = useState<WeaponId>('pulse');
  const [practiceAmmo, setPracticeAmmo] = useState(WEAPONS.pulse.magSize);
  const [practiceReloadUntil, setPracticeReloadUntil] = useState<number | null>(null);
  const [practiceScore, setPracticeScore] = useState(0);
  const [practiceKills, setPracticeKills] = useState(0);
  const [practiceHits, setPracticeHits] = useState(0);
  const [practiceShots, setPracticeShots] = useState(0);
  const [practiceStreak, setPracticeStreak] = useState(0);
  const [customTarget, setCustomTarget] = useState<CustomTargetColor | null>(null);
  const [calibratedOpponentId, setCalibratedOpponentId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [damageFlash, setDamageFlash] = useState(0);
  const [hitMarker, setHitMarker] = useState<{ id: number; critical: boolean } | null>(null);
  const [muzzleFlash, setMuzzleFlash] = useState(0);
  const [recoilTick, setRecoilTick] = useState(0);
  const [floatingDamages, setFloatingDamages] = useState<FloatingDamage[]>([]);
  const [lockedLabel, setLockedLabel] = useState<{ name: string; distance: number; critical: boolean; hex: string } | null>(null);
  const [gyroActive, setGyroActive] = useState(false);
  const [needsGyroPermission, setNeedsGyroPermission] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((curr) => (curr === message ? null : curr));
    }, 2400);
  }, []);

  const me = useMemo(
    () => (mode === 'multiplayer' && room && playerId ? room.players.find((p) => p.id === playerId) ?? null : null),
    [mode, room, playerId],
  );

  const opponents = useMemo<PlayerSnapshot[]>(() => {
    if (mode !== 'multiplayer' || !room || !playerId) return [];
    const myTeam = me?.team;
    return room.players.filter((p) => {
      if (p.id === playerId) return false;
      if (room.settings.mode === 'TEAM' && myTeam && p.team === myTeam) return false;
      return true;
    });
  }, [mode, room, playerId, me]);

  const activeWeapon: WeaponId = mode === 'multiplayer' && me ? me.weapon : localWeapon;
  const weaponDef = WEAPONS[activeWeapon];
  const currentAmmo = mode === 'multiplayer' && me ? me.ammo : practiceAmmo;
  const reloadingUntil = mode === 'multiplayer' && me ? me.reloadingUntil : practiceReloadUntil;
  const isReloading = Boolean(reloadingUntil && nowTick < reloadingUntil);
  const isAlive = mode === 'multiplayer' && me ? me.alive : true;
  const matchPhase = mode === 'multiplayer' && room ? room.phase : 'ACTIVE';
  const isHost = mode === 'multiplayer' && room && playerId ? room.hostId === playerId : false;

  // Periodic UI clock for timer, reload progress, respawn countdown
  useEffect(() => {
    const id = window.setInterval(() => {
      const t = Date.now();
      setNowTick(t);
      if (mode === 'practice' && practiceReloadUntil && t >= practiceReloadUntil) {
        setPracticeReloadUntil(null);
        setPracticeAmmo(WEAPONS[localWeapon].magSize);
      }
    }, 100);
    return () => window.clearInterval(id);
  }, [mode, practiceReloadUntil, localWeapon]);

  // Countdown sound effect
  useEffect(() => {
    if (mode !== 'multiplayer' || !room) return;
    if (room.phase === 'COUNTDOWN' && room.countdownEndsAt) {
      const secLeft = Math.ceil((room.countdownEndsAt - nowTick) / 1000);
      if (secLeft >= 1 && secLeft <= 3 && lastCountdownBeepRef.current !== secLeft) {
        lastCountdownBeepRef.current = secLeft;
        soundFx.playCountdown(false);
      }
    } else if (room.phase === 'ACTIVE' && lastCountdownBeepRef.current !== null && lastCountdownBeepRef.current !== 0) {
      lastCountdownBeepRef.current = 0;
      soundFx.playCountdown(true);
    }
  }, [mode, room, nowTick]);

  // React to server-confirmed hits
  useEffect(() => {
    if (!lastHitEvent || mode !== 'multiplayer' || !playerId) return;
    if (lastHitEvent.shooterId === playerId) {
      setHitMarker({ id: Date.now(), critical: lastHitEvent.critical });
      if (lastHitEvent.eliminated) {
        soundFx.playElimination();
        if (navigator.vibrate) navigator.vibrate([40, 30, 70]);
        showToast(`Eliminated ${lastHitEvent.targetName}`);
      } else {
        soundFx.playHit(lastHitEvent.critical);
        if (navigator.vibrate) navigator.vibrate(25);
      }
      const fid = `${Date.now()}-${Math.random()}`;
      setFloatingDamages((prev) => [
        ...prev.slice(-5),
        {
          id: fid,
          text: lastHitEvent.critical ? `CRIT -${lastHitEvent.damage}` : `-${lastHitEvent.damage}`,
          critical: lastHitEvent.critical,
          xPct: 50 + (Math.random() * 8 - 4),
          yPct: 44 + (Math.random() * 4 - 2),
        },
      ]);
      window.setTimeout(() => {
        setFloatingDamages((prev) => prev.filter((item) => item.id !== fid));
      }, 720);
    }
    if (lastHitEvent.targetId === playerId) {
      setDamageFlash((n) => n + 1);
      soundFx.playDamageTaken();
      if (navigator.vibrate) navigator.vibrate(lastHitEvent.eliminated ? [120, 40, 120] : 85);
    }
  }, [lastHitEvent, mode, playerId, showToast]);

  // Start / restart live camera stream
  const startCamera = useCallback(async (facing: 'environment' | 'user') => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraState('denied');
      setCameraError('Camera access is not supported in this browser.');
      return;
    }

    setCameraState('starting');
    setCameraError(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setCameraState('ready');
    } catch {
      // Try relaxed fallback (laptop webcams sometimes reject facingMode constraint)
      try {
        const fallbackStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        streamRef.current = fallbackStream;
        if (videoRef.current) {
          videoRef.current.srcObject = fallbackStream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCameraState('ready');
      } catch {
        setCameraState('denied');
        setCameraError('Allow camera access to aim and shoot real opponents through your lens.');
      }
    }
  }, []);

  useEffect(() => {
    void startCamera(facingMode);
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [facingMode, startCamera]);

  // DeviceOrientation gyroscope support for Practice AR spatial drones
  useEffect(() => {
    if (mode !== 'practice') return;

    const DOE = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof DOE?.requestPermission === 'function') {
      setNeedsGyroPermission(true);
      return;
    }

    const handleOrientation = (e: DeviceOrientationEvent) => {
      if (e.alpha === null || e.beta === null) return;
      if (!baseGyroRef.current) {
        baseGyroRef.current = { alpha: e.alpha, beta: e.beta };
      }
      const dYaw = normalizeAngle(baseGyroRef.current.alpha - e.alpha);
      const dPitch = Math.max(-42, Math.min(42, (e.beta - baseGyroRef.current.beta) * 0.85));
      viewYawRef.current = dYaw;
      viewPitchRef.current = dPitch;
      setGyroActive(true);
    };

    window.addEventListener('deviceorientation', handleOrientation);
    return () => window.removeEventListener('deviceorientation', handleOrientation);
  }, [mode]);

  const requestGyroPermission = useCallback(async () => {
    const DOE = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof DOE?.requestPermission !== 'function') return;
    try {
      const res = await DOE.requestPermission();
      if (res === 'granted') {
        setNeedsGyroPermission(false);
        const handleOrientation = (e: DeviceOrientationEvent) => {
          if (e.alpha === null || e.beta === null) return;
          if (!baseGyroRef.current) {
            baseGyroRef.current = { alpha: e.alpha, beta: e.beta };
          }
          viewYawRef.current = normalizeAngle(baseGyroRef.current.alpha - e.alpha);
          viewPitchRef.current = Math.max(-42, Math.min(42, (e.beta - baseGyroRef.current.beta) * 0.85));
          setGyroActive(true);
        };
        window.addEventListener('deviceorientation', handleOrientation);
        showToast('Motion tracking active');
      }
    } catch {
      showToast('Use drag to look around');
    }
  }, [showToast]);

  // Keep refs fresh for requestAnimationFrame loop
  const opponentsRef = useRef(opponents);
  opponentsRef.current = opponents;
  const customTargetRef = useRef(customTarget);
  customTargetRef.current = customTarget;
  const calibratedOpponentIdRef = useRef(calibratedOpponentId);
  calibratedOpponentIdRef.current = calibratedOpponentId;
  const activeWeaponRef = useRef(activeWeapon);
  activeWeaponRef.current = activeWeapon;
  const cameraStateRef = useRef(cameraState);
  cameraStateRef.current = cameraState;

  // Main 60 FPS AR overlay rendering & real-time optical target tracking loop
  useEffect(() => {
    if (!visionRef.current) {
      visionRef.current = new ARVisionTracker();
    }

    let rafId = 0;
    let lastVisionAt = 0;
    let lastLabelSyncAt = 0;

    const render = (nowPerf: number) => {
      const canvas = canvasRef.current;
      const video = videoRef.current;
      if (canvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (w > 0 && h > 0 && (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr))) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);

          const weapon = WEAPONS[activeWeaponRef.current];
          const hitRadiusNorm = Math.min(0.24, weapon.hitRadiusPx / Math.max(360, Math.min(w, h)));

          // Subtle simulated grid if camera unavailable
          if (cameraStateRef.current === 'simulated') {
            ctx.fillStyle = '#0B0F14';
            ctx.fillRect(0, 0, w, h);
            const spacing = 48;
            const offsetX = ((-viewYawRef.current * 4) % spacing + spacing) % spacing;
            const offsetY = ((viewPitchRef.current * 4) % spacing + spacing) % spacing;
            ctx.strokeStyle = 'rgba(255,255,255,0.06)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let x = offsetX; x < w; x += spacing) {
              ctx.moveTo(x, 0);
              ctx.lineTo(x, h);
            }
            for (let y = offsetY; y < h; y += spacing) {
              ctx.moveTo(0, y);
              ctx.lineTo(w, y);
            }
            ctx.stroke();
          }

          if (mode === 'multiplayer') {
            // Optical real-life target tracking (~20Hz vision pass, 60Hz overlay draw)
            if (cameraStateRef.current === 'ready' && video && nowPerf - lastVisionAt >= 50) {
              lastVisionAt = nowPerf;
              const { detections } = visionRef.current!.analyzeFrame(
                video,
                opponentsRef.current,
                customTargetRef.current,
                calibratedOpponentIdRef.current,
                hitRadiusNorm,
              );
              detectionsRef.current = detections;
              const primary = detections.find((d) => d.inReticle) ?? null;
              lockedTargetRef.current = primary;

              if (primary && prevLockIdRef.current !== primary.playerId && nowPerf - lastLockSoundRef.current > 450) {
                soundFx.playLockAcquire();
                lastLockSoundRef.current = nowPerf;
              }
              prevLockIdRef.current = primary ? primary.playerId : null;
            }

            // Draw AR target brackets over detected real-life opponents
            for (const det of detectionsRef.current) {
              const bx = det.minX * w;
              const by = det.minY * h;
              const bw = Math.max(44, (det.maxX - det.minX) * w);
              const bh = Math.max(58, (det.maxY - det.minY) * h);
              const cx = det.cx * w;
              const cy = det.cy * h;
              const bracketLen = Math.min(20, bw * 0.28, bh * 0.28);

              ctx.strokeStyle = det.inReticle ? '#FF4524' : det.colorHex;
              ctx.lineWidth = det.inReticle ? 3 : 2;
              ctx.beginPath();
              // Top-left
              ctx.moveTo(bx, by + bracketLen);
              ctx.lineTo(bx, by);
              ctx.lineTo(bx + bracketLen, by);
              // Top-right
              ctx.moveTo(bx + bw - bracketLen, by);
              ctx.lineTo(bx + bw, by);
              ctx.lineTo(bx + bw, by + bracketLen);
              // Bottom-left
              ctx.moveTo(bx, by + bh - bracketLen);
              ctx.lineTo(bx, by + bh);
              ctx.lineTo(bx + bracketLen, by + bh);
              // Bottom-right
              ctx.moveTo(bx + bw - bracketLen, by + bh);
              ctx.lineTo(bx + bw, by + bh);
              ctx.lineTo(bx + bw, by + bh - bracketLen);
              ctx.stroke();

              // Precision critical zone tick (upper third)
              const headY = by + bh * 0.28;
              ctx.strokeStyle = det.critical ? '#FDE047' : 'rgba(255,255,255,0.45)';
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.moveTo(cx - 10, headY);
              ctx.lineTo(cx + 10, headY);
              ctx.stroke();

              // Label above bracket
              const label = `${det.playerName} · ${det.distanceMeters.toFixed(1)}m`;
              ctx.font = '600 12px "DM Sans", sans-serif';
              const tw = ctx.measureText(label).width;
              const lx = Math.max(8, Math.min(w - tw - 18, bx));
              const ly = Math.max(24, by - 8);
              ctx.fillStyle = det.inReticle ? 'rgba(255,69,36,0.92)' : 'rgba(13,16,20,0.78)';
              ctx.fillRect(lx, ly - 17, tw + 12, 20);
              ctx.fillStyle = '#FFFFFF';
              ctx.fillText(label, lx + 6, ly - 3);
            }

            if (nowPerf - lastLabelSyncAt > 120) {
              lastLabelSyncAt = nowPerf;
              const p = lockedTargetRef.current;
              setLockedLabel(
                p
                  ? {
                      name: p.playerName,
                      distance: p.distanceMeters,
                      critical: p.critical,
                      hex: p.colorHex,
                    }
                  : null,
              );
            }
          } else {
            // Practice AR spatial drones anchored in real-world yaw/pitch
            const nowMs = Date.now();
            const fovX = 64 / weapon.zoom;
            const fovY = fovX * (h / Math.max(1, w));
            let reticleDrone: PracticeDrone | null = null;
            let reticleCrit = false;
            let bestOffCenter = Infinity;

            for (const drone of dronesRef.current) {
              if (drone.respawnAt) {
                if (nowMs >= drone.respawnAt) {
                  drone.respawnAt = null;
                  drone.hp = drone.maxHp;
                  drone.yaw = normalizeAngle(viewYawRef.current + (Math.random() * 110 - 55));
                  drone.pitch = Math.random() * 26 - 10;
                } else {
                  continue;
                }
              }

              // Gentle living hover orbit
              const t = nowPerf * 0.001 * drone.speed + drone.phaseOffset;
              const yaw = normalizeAngle(drone.yaw + Math.sin(t) * 6);
              const pitch = drone.pitch + Math.cos(t * 1.3) * 3.5;

              const dy = normalizeAngle(yaw - viewYawRef.current);
              const dp = pitch - viewPitchRef.current;

              // Off-screen directional pointer so player knows which way to turn
              if (Math.abs(dy) > fovX * 0.52 || Math.abs(dp) > fovY * 0.52) {
                const angle = Math.atan2(-dp, dy);
                const ex = w / 2 + Math.cos(angle) * (Math.min(w, h) * 0.42);
                const ey = h / 2 + Math.sin(angle) * (Math.min(w, h) * 0.42);
                ctx.save();
                ctx.translate(ex, ey);
                ctx.rotate(angle);
                ctx.fillStyle = drone.colorHex;
                ctx.beginPath();
                ctx.moveTo(10, 0);
                ctx.lineTo(-6, -6);
                ctx.lineTo(-3, 0);
                ctx.lineTo(-6, 6);
                ctx.closePath();
                ctx.fill();
                ctx.restore();
                continue;
              }

              const sx = w / 2 + (dy / fovX) * w;
              const sy = h / 2 - (dp / fovY) * h;
              const radiusPx = Math.max(24, (drone.radiusDeg / fovX) * w);
              const dist = Math.hypot(sx - w / 2, sy - h / 2);
              const isLocked = dist <= radiusPx + weapon.hitRadiusPx * 0.35;
              const isCrit = dist <= radiusPx * 0.42;

              if (isLocked && dist < bestOffCenter) {
                bestOffCenter = dist;
                reticleDrone = drone;
                reticleCrit = isCrit;
              }

              // Outer holographic target ring
              ctx.strokeStyle = isLocked ? '#FF4524' : drone.colorHex;
              ctx.lineWidth = isLocked ? 3 : 2;
              ctx.beginPath();
              ctx.arc(sx, sy, radiusPx, 0, Math.PI * 2);
              ctx.stroke();

              // Inner tactical diamond + core
              ctx.fillStyle = isLocked ? 'rgba(255,69,36,0.22)' : 'rgba(13,16,20,0.45)';
              ctx.beginPath();
              ctx.arc(sx, sy, radiusPx * 0.85, 0, Math.PI * 2);
              ctx.fill();

              ctx.strokeStyle = 'rgba(255,255,255,0.85)';
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.arc(sx, sy, radiusPx * 0.34, 0, Math.PI * 2);
              ctx.stroke();

              ctx.fillStyle = isCrit ? '#FDE047' : drone.colorHex;
              ctx.beginPath();
              ctx.arc(sx, sy, 5, 0, Math.PI * 2);
              ctx.fill();

              // Corner ticks
              const tk = radiusPx + 8;
              ctx.strokeStyle = 'rgba(255,255,255,0.6)';
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.moveTo(sx - tk, sy);
              ctx.lineTo(sx - radiusPx + 2, sy);
              ctx.moveTo(sx + tk, sy);
              ctx.lineTo(sx + radiusPx - 2, sy);
              ctx.moveTo(sx, sy - tk);
              ctx.lineTo(sx, sy - radiusPx + 2);
              ctx.moveTo(sx, sy + tk);
              ctx.lineTo(sx, sy + radiusPx - 2);
              ctx.stroke();

              // HP bar above drone
              const barW = Math.max(46, radiusPx * 1.4);
              const hpPct = Math.max(0, drone.hp / drone.maxHp);
              ctx.fillStyle = 'rgba(0,0,0,0.65)';
              ctx.fillRect(sx - barW / 2, sy - radiusPx - 18, barW, 5);
              ctx.fillStyle = isLocked ? '#FF4524' : drone.colorHex;
              ctx.fillRect(sx - barW / 2, sy - radiusPx - 18, barW * hpPct, 5);

              ctx.font = '600 11px "DM Sans", sans-serif';
              ctx.fillStyle = '#FFFFFF';
              ctx.textAlign = 'center';
              ctx.fillText(drone.name, sx, sy - radiusPx - 23);
              ctx.textAlign = 'left';
            }

            lockedTargetRef.current = reticleDrone
              ? {
                  playerId: reticleDrone.id,
                  playerName: reticleDrone.name,
                  colorHex: reticleDrone.colorHex,
                  cx: 0.5,
                  cy: 0.5,
                  minX: 0.4,
                  minY: 0.4,
                  maxX: 0.6,
                  maxY: 0.6,
                  confidence: 1,
                  inReticle: true,
                  critical: reticleCrit,
                  pixelCount: 100,
                  isCustomCalibrated: false,
                  distanceMeters: Number((5 + (reticleDrone.radiusDeg === 8 ? 3 : 0)).toFixed(1)),
                }
              : null;

            if (nowPerf - lastLabelSyncAt > 100) {
              lastLabelSyncAt = nowPerf;
              setLockedLabel(
                reticleDrone
                  ? {
                      name: reticleDrone.name,
                      distance: 6.2,
                      critical: reticleCrit,
                      hex: reticleDrone.colorHex,
                    }
                  : null,
              );
            }
          }

          // Draw active tracer laser beams
          const beamNow = Date.now();
          tracersRef.current = tracersRef.current.filter((b) => beamNow - b.createdAt < 140);
          for (const beam of tracersRef.current) {
            const age = (beamNow - beam.createdAt) / 140;
            ctx.strokeStyle = beam.hit ? `rgba(255, 69, 36, ${1 - age})` : `rgba(255, 255, 255, ${(1 - age) * 0.7})`;
            ctx.lineWidth = beam.hit ? 4 * (1 - age * 0.5) : 2.5 * (1 - age * 0.5);
            ctx.beginPath();
            ctx.moveTo(w / 2, h - 76);
            ctx.lineTo(beam.targetX * w, beam.targetY * h);
            ctx.stroke();
          }
        }
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [mode]);

  const handleReload = useCallback(() => {
    soundFx.unlock();
    if (mode === 'multiplayer') {
      if (isReloading || currentAmmo >= weaponDef.magSize) return;
      soundFx.playReload();
      onReloadMultiplayer();
      return;
    }
    if (practiceReloadUntil || practiceAmmo >= WEAPONS[localWeapon].magSize) return;
    soundFx.playReload();
    setPracticeReloadUntil(Date.now() + WEAPONS[localWeapon].reloadMs);
  }, [mode, isReloading, currentAmmo, weaponDef.magSize, onReloadMultiplayer, practiceReloadUntil, practiceAmmo, localWeapon]);

  const handleFire = useCallback(() => {
    soundFx.unlock();
    if (matchPhase !== 'ACTIVE' || !isAlive) return;
    const now = Date.now();
    const wDef = WEAPONS[activeWeaponRef.current];
    if (isReloading) return;
    if (currentAmmo <= 0) {
      handleReload();
      return;
    }
    if (now - lastShotRef.current < wDef.fireCooldownMs) return;
    lastShotRef.current = now;

    soundFx.playShot(wDef.id);
    setRecoilTick((n) => n + 1);
    setMuzzleFlash((n) => n + 1);

    const locked = lockedTargetRef.current;
    tracerSeqRef.current += 1;
    tracersRef.current.push({
      id: tracerSeqRef.current,
      targetX: locked ? locked.cx : 0.5,
      targetY: locked ? locked.cy : 0.5,
      hit: Boolean(locked),
      color: locked?.colorHex ?? '#FFFFFF',
      createdAt: now,
    });

    if (mode === 'multiplayer') {
      onFireMultiplayer(wDef.id, locked?.playerId ?? null, locked?.confidence ?? 0, Boolean(locked?.critical));
      return;
    }

    // Practice drone hit evaluation
    setPracticeShots((s) => s + 1);
    const nextAmmo = Math.max(0, practiceAmmo - 1);
    setPracticeAmmo(nextAmmo);
    if (nextAmmo === 0) {
      setPracticeReloadUntil(now + wDef.reloadMs);
      soundFx.playReload();
    }

    if (!locked) {
      setPracticeStreak(0);
      return;
    }

    const drone = dronesRef.current.find((d) => d.id === locked.playerId);
    if (!drone || drone.respawnAt) return;

    const dmg = wDef.damage + (locked.critical ? wDef.headshotBonus : 0);
    drone.hp = Math.max(0, drone.hp - dmg);
    setPracticeHits((h) => h + 1);
    setHitMarker({ id: now, critical: locked.critical });

    const fid = `${now}-${Math.random()}`;
    setFloatingDamages((prev) => [
      ...prev.slice(-5),
      {
        id: fid,
        text: locked.critical ? `CRIT -${dmg}` : `-${dmg}`,
        critical: locked.critical,
        xPct: 50 + (Math.random() * 8 - 4),
        yPct: 44 + (Math.random() * 4 - 2),
      },
    ]);
    window.setTimeout(() => {
      setFloatingDamages((prev) => prev.filter((item) => item.id !== fid));
    }, 720);

    if (drone.hp === 0) {
      drone.respawnAt = now + 2200;
      setPracticeKills((k) => k + 1);
      setPracticeStreak((st) => st + 1);
      setPracticeScore((sc) => sc + (locked.critical ? 150 : 100));
      soundFx.playElimination();
      if (navigator.vibrate) navigator.vibrate([35, 25, 60]);
      showToast(`${drone.name} eliminated`);
    } else {
      soundFx.playHit(locked.critical);
      setPracticeScore((sc) => sc + 20);
      if (navigator.vibrate) navigator.vibrate(20);
    }
  }, [matchPhase, isAlive, isReloading, currentAmmo, handleReload, mode, onFireMultiplayer, practiceAmmo, showToast]);

  const startAutoFire = useCallback(() => {
    handleFire();
    if (autoFireTimerRef.current) window.clearInterval(autoFireTimerRef.current);
    if (activeWeaponRef.current === 'pulse') {
      autoFireTimerRef.current = window.setInterval(() => {
        handleFire();
      }, WEAPONS.pulse.fireCooldownMs + 10);
    }
  }, [handleFire]);

  const stopAutoFire = useCallback(() => {
    if (autoFireTimerRef.current) {
      window.clearInterval(autoFireTimerRef.current);
      autoFireTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopAutoFire(), [stopAutoFire]);

  const switchWeapon = useCallback(
    (w: WeaponId) => {
      soundFx.unlock();
      if (mode === 'multiplayer') {
        onSelectWeaponMultiplayer(w);
      } else {
        setLocalWeapon(w);
        setPracticeAmmo(WEAPONS[w].magSize);
        setPracticeReloadUntil(null);
      }
    },
    [mode, onSelectWeaponMultiplayer],
  );

  // Calibrate real-life opponent shirt color from center crosshair
  const handleCalibrate = useCallback(() => {
    if (mode === 'practice') {
      baseGyroRef.current = null;
      viewYawRef.current = 0;
      viewPitchRef.current = 0;
      showToast('AR view recentered');
      return;
    }
    const video = videoRef.current;
    if (!video || cameraState !== 'ready' || !visionRef.current) {
      showToast('Camera must be active to calibrate');
      return;
    }
    if (opponents.length === 0) {
      showToast('Waiting for an opponent to join');
      return;
    }
    const sample = visionRef.current.sampleCenterColor(video);
    if (!sample) {
      showToast('Hold steady on the target');
      return;
    }
    const idx = opponents.findIndex((o) => o.id === calibratedOpponentId);
    const nextOpp = opponents[(idx + 1) % opponents.length];
    setCustomTarget(sample);
    setCalibratedOpponentId(nextOpp.id);
    soundFx.playLockAcquire();
    showToast(`Locked ${nextOpp.name}'s color`);
  }, [mode, cameraState, opponents, calibratedOpponentId, showToast]);

  // Desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.code === 'Space') {
        e.preventDefault();
        handleFire();
      } else if (e.key === 'r' || e.key === 'R') {
        handleReload();
      } else if (e.key === '1') {
        switchWeapon('pulse');
      } else if (e.key === '2') {
        switchWeapon('rail');
      } else if (e.key === '3') {
        switchWeapon('scatter');
      } else if (e.key === 'c' || e.key === 'C') {
        handleCalibrate();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleFire, handleReload, switchWeapon, handleCalibrate]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    soundFx.setMuted(next);
  };

  // Drag-to-aim handlers (Practice mode fallback when gyro is absent)
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== 'practice') return;
    dragRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
  };
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (mode !== 'practice' || !dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.lastX;
    const dy = e.clientY - dragRef.current.lastY;
    dragRef.current.lastX = e.clientX;
    dragRef.current.lastY = e.clientY;
    viewYawRef.current = normalizeAngle(viewYawRef.current - dx * 0.16);
    viewPitchRef.current = Math.max(-40, Math.min(40, viewPitchRef.current + dy * 0.14));
  };
  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  const timeLeftMs = room?.matchEndsAt ? room.matchEndsAt - nowTick : 0;
  const countdownSec = room?.countdownEndsAt ? Math.max(1, Math.ceil((room.countdownEndsAt - nowTick) / 1000)) : 0;
  const respawnSec = me?.respawnAt ? Math.max(0.1, (me.respawnAt - nowTick) / 1000) : 0;
  const myColorHex = BEACON_COLORS.find((c) => c.id === (me?.colorId ?? localColorId))?.hex ?? '#EF4444';

  const sortedLeaderboard = useMemo(() => {
    if (!room) return [];
    return [...room.players].sort((a, b) => {
      if (b.kills !== a.kills) return b.kills - a.kills;
      return a.deaths - b.deaths;
    });
  }, [room]);

  return (
    <div
      className="fixed inset-0 bg-[#07090C] overflow-hidden select-none text-white touch-none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      {/* Live Rear/Front Camera Feed */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`absolute inset-0 w-full h-full object-cover transition-transform duration-200 ${
          facingMode === 'user' ? 'scale-x-[-1]' : ''
        }`}
        style={{
          transform: `${facingMode === 'user' ? 'scaleX(-1) ' : ''}scale(${weaponDef.zoom})`,
        }}
      />

      {/* Subtle Optical Lens Vignette */}
      <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(circle_at_center,transparent_46%,rgba(0,0,0,0.52)_100%)]" />

      {/* AR Canvas Layer: Target Brackets, Spatial Drones, Tracers */}
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />

      {/* Camera Permission / Fallback Overlay */}
      {(cameraState === 'denied' || cameraState === 'starting') && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#0D1014]/92 p-6">
          <div className="max-w-sm w-full bg-[#161B22] rounded-2xl p-6 text-center flex flex-col items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-[#FF4524]/15 text-[#FF4524] flex items-center justify-center">
              <Camera className="w-6 h-6" />
            </div>
            <h2 className="font-display text-3xl font-bold tracking-tight">
              {cameraState === 'starting' ? 'Opening Camera' : 'Camera Needed'}
            </h2>
            <p className="text-sm text-white/70 leading-relaxed">
              {cameraState === 'starting'
                ? 'Allow camera access in your browser prompt to turn on the augmented reality view.'
                : cameraError ?? 'Camera access is blocked right now.'}
            </p>
            <div className="w-full flex flex-col gap-2.5 mt-1">
              {cameraState === 'denied' && (
                <button
                  type="button"
                  onClick={() => void startCamera(facingMode)}
                  className="w-full min-h-[48px] rounded-xl bg-[#FF4524] hover:bg-[#E83A1C] text-white font-semibold text-sm cursor-pointer"
                >
                  Retry Camera
                </button>
              )}
              <button
                type="button"
                onClick={() => setCameraState('simulated')}
                className="w-full min-h-[44px] rounded-xl bg-white/10 hover:bg-white/15 text-white text-sm font-medium cursor-pointer"
              >
                Use Simulated View
              </button>
              <button
                type="button"
                onClick={onExit}
                className="w-full min-h-[40px] rounded-xl text-white/65 hover:text-white text-sm font-medium cursor-pointer"
              >
                Back to Lobby
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Damage Flash Vignette */}
      {damageFlash > 0 && (
        <div
          key={damageFlash}
          className="absolute inset-0 pointer-events-none z-20 animate-hit-vignette shadow-[inset_0_0_110px_42px_rgba(239,68,68,0.85)]"
        />
      )}

      {/* Center AR Crosshair Reticle */}
      <div
        key={`reticle-${recoilTick}`}
        className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none z-10 flex items-center justify-center ${
          recoilTick > 0 ? 'animate-recoil-kick' : ''
        }`}
      >
        <div
          className={`relative rounded-full transition-colors duration-100 ${
            lockedLabel ? 'border-2 border-[#FF4524]' : 'border border-white/70'
          }`}
          style={{
            width: activeWeapon === 'scatter' ? 116 : activeWeapon === 'rail' ? 68 : 82,
            height: activeWeapon === 'scatter' ? 116 : activeWeapon === 'rail' ? 68 : 82,
          }}
        >
          {/* Precision horizontal / vertical reticle ticks */}
          <span className="absolute left-1/2 -top-2.5 -translate-x-1/2 w-[2px] h-3.5 bg-white/90" />
          <span className="absolute left-1/2 -bottom-2.5 -translate-x-1/2 w-[2px] h-3.5 bg-white/90" />
          <span className="absolute top-1/2 -left-2.5 -translate-y-1/2 h-[2px] w-3.5 bg-white/90" />
          <span className="absolute top-1/2 -right-2.5 -translate-y-1/2 h-[2px] w-3.5 bg-white/90" />
          {/* Center dot */}
          <span
            className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-2 h-2 rounded-full ${
              lockedLabel?.critical ? 'bg-yellow-300' : lockedLabel ? 'bg-[#FF4524]' : 'bg-white'
            }`}
          />
          {/* Hit marker X flash */}
          {hitMarker && Date.now() - hitMarker.id < 160 && (
            <div className="absolute inset-0 flex items-center justify-center">
              <span
                className={`absolute w-8 h-[2.5px] rotate-45 ${
                  hitMarker.critical ? 'bg-yellow-300' : 'bg-[#FF4524]'
                }`}
              />
              <span
                className={`absolute w-8 h-[2.5px] -rotate-45 ${
                  hitMarker.critical ? 'bg-yellow-300' : 'bg-[#FF4524]'
                }`}
              />
            </div>
          )}
        </div>

        {/* Lock readout directly beneath reticle */}
        {lockedLabel && (
          <div className="absolute top-full mt-3 px-2.5 py-0.5 rounded bg-black/75 text-xs font-medium whitespace-nowrap flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: lockedLabel.hex }} />
            <span>{lockedLabel.name}</span>
            <span className="text-white/55 font-mono-num">{lockedLabel.distance.toFixed(1)}m</span>
            {lockedLabel.critical ? <span className="text-yellow-300">CRIT</span> : null}
          </div>
        )}
      </div>

      {/* Floating Damage Numbers */}
      <div className="absolute inset-0 pointer-events-none z-20">
        {floatingDamages.map((item) => (
          <div
            key={item.id}
            className={`absolute animate-damage-float font-display text-2xl font-bold tracking-wide drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)] ${
              item.critical ? 'text-yellow-300' : 'text-[#FF6B4A]'
            }`}
            style={{ left: `${item.xPct}%`, top: `${item.yPct}%` }}
          >
            {item.text}
          </div>
        ))}
      </div>

      {/* Muzzle Flash */}
      {muzzleFlash > 0 && (
        <div
          key={muzzleFlash}
          className="absolute left-1/2 bottom-28 pointer-events-none z-10 w-24 h-24 rounded-full animate-muzzle-flash bg-[radial-gradient(circle,rgba(255,244,214,0.9)_0%,rgba(255,69,36,0.55)_40%,transparent_72%)]"
        />
      )}

      {/* TOP HUD BAR (compact for mobile viewport) */}
      <header className="absolute top-0 left-0 right-0 z-20 ar-safe-top px-3 sm:px-5 pointer-events-none">
        <div className="flex items-start justify-between gap-3">
          {/* Left: HP / Score */}
          <div className="bg-black/50 backdrop-blur-md rounded-xl px-3 py-2 pointer-events-auto min-w-[140px]">
            {mode === 'multiplayer' && me ? (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="font-medium truncate max-w-[90px]">{me.name}</span>
                  <span className="font-mono-num text-white/90">
                    {me.hp}/{me.maxHp} HP
                  </span>
                </div>
                <div className="h-2 w-full bg-white/15 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-150 ${
                      me.hp <= 30 ? 'bg-red-500' : me.hp <= 60 ? 'bg-amber-400' : 'bg-emerald-400'
                    }`}
                    style={{ width: `${(me.hp / me.maxHp) * 100}%` }}
                  />
                </div>
                <div className="text-[11px] text-white/70 font-mono-num">
                  Kills {me.kills} · Deaths {me.deaths}
                </div>
              </div>
            ) : (
              <div className="flex flex-col">
                <div className="text-[11px] text-white/60">Practice · {localPlayerName}</div>
                <div className="font-display text-2xl font-bold leading-tight font-mono-num">
                  {practiceScore} <span className="text-xs font-sans font-medium text-white/60">pts</span>
                </div>
                <div className="text-[11px] text-white/70 font-mono-num">
                  Kills {practiceKills} · Acc {practiceShots > 0 ? Math.round((practiceHits / practiceShots) * 100) : 0}%
                </div>
              </div>
            )}
          </div>

          {/* Center: Match Timer / Mode */}
          <div className="bg-black/50 backdrop-blur-md rounded-xl px-3.5 py-1.5 text-center hidden sm:block">
            <div className="font-display text-2xl font-bold leading-none font-mono-num">
              {mode === 'multiplayer' ? formatClock(timeLeftMs) : `Streak ${practiceStreak}`}
            </div>
            <div className="text-[11px] text-white/65 mt-0.5">
              {mode === 'multiplayer' && room ? `Room ${room.code}` : gyroActive ? 'Gyro AR' : 'Drag Aim'}
            </div>
          </div>

          {/* Right: Compact utility buttons */}
          <div className="flex items-center gap-1.5 pointer-events-auto">
            {mode === 'multiplayer' && (
              <button
                type="button"
                onClick={onOpenBeacon}
                aria-label="Show beacon shield"
                title="Beacon Shield"
                className="min-h-[42px] min-w-[42px] rounded-xl bg-black/50 backdrop-blur-md hover:bg-black/70 flex items-center justify-center cursor-pointer"
              >
                <Shield className="w-4 h-4" style={{ color: myColorHex }} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
              aria-label="Flip camera"
              title="Flip Camera"
              className="min-h-[42px] min-w-[42px] rounded-xl bg-black/50 backdrop-blur-md hover:bg-black/70 flex items-center justify-center cursor-pointer"
            >
              <FlipHorizontal2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? 'Unmute sound' : 'Mute sound'}
              title={muted ? 'Unmute' : 'Mute'}
              className="min-h-[42px] min-w-[42px] rounded-xl bg-black/50 backdrop-blur-md hover:bg-black/70 flex items-center justify-center cursor-pointer"
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={onExit}
              aria-label="Exit match"
              title="Exit"
              className="min-h-[42px] min-w-[42px] rounded-xl bg-black/50 backdrop-blur-md hover:bg-black/70 flex items-center justify-center cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile compact clock & live kill feed */}
        <div className="mt-2 flex items-start justify-between gap-2">
          <div className="sm:hidden bg-black/45 backdrop-blur-sm rounded-lg px-2.5 py-1 font-mono-num text-xs font-semibold">
            {mode === 'multiplayer' ? formatClock(timeLeftMs) : `Streak ${practiceStreak}`}
          </div>
          {mode === 'multiplayer' && room && room.killFeed.length > 0 && (
            <div className="ml-auto flex flex-col items-end gap-1 max-w-[230px]">
              {room.killFeed.slice(0, 3).map((item) => (
                <div
                  key={item.id}
                  className="bg-black/55 backdrop-blur-sm rounded-md px-2 py-0.5 text-[11px] text-white/90 truncate"
                >
                  <span className="font-semibold">{item.killerName}</span>
                  <span className="text-white/55 mx-1">{item.critical ? 'crit' : 'eliminated'}</span>
                  <span className="font-semibold">{item.victimName}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </header>

      {/* Toast Notification */}
      {toast && (
        <div className="absolute top-24 left-1/2 -translate-x-1/2 z-30 bg-black/80 backdrop-blur-md text-white text-xs font-medium px-3.5 py-1.5 rounded-lg whitespace-nowrap pointer-events-none">
          {toast}
        </div>
      )}

      {/* iOS Gyroscope Activation Button */}
      {mode === 'practice' && needsGyroPermission && (
        <button
          type="button"
          onClick={() => void requestGyroPermission()}
          className="absolute top-24 right-4 z-30 min-h-[40px] px-3 rounded-lg bg-[#FF4524] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <Crosshair className="w-3.5 h-3.5" />
          Enable Motion Aim
        </button>
      )}

      {/* BOTTOM THUMB-ZONE CONTROLS */}
      <footer className="absolute bottom-0 left-0 right-0 z-20 ar-safe-bottom px-3 sm:px-6 pointer-events-none">
        <div className="max-w-5xl mx-auto flex items-end justify-between gap-3">
          {/* Left: Calibrate + Weapon Switcher */}
          <div className="flex flex-col gap-2 pointer-events-auto">
            <button
              type="button"
              onClick={handleCalibrate}
              className="min-h-[42px] px-3 rounded-xl bg-black/55 backdrop-blur-md hover:bg-black/75 text-xs font-medium flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
            >
              {mode === 'multiplayer' ? (
                <>
                  <Pipette className="w-4 h-4 text-[#FF4524]" />
                  <span>{customTarget ? 'Recalibrate' : 'Lock Color'}</span>
                  {customTarget && (
                    <span
                      className="w-3 h-3 rounded-sm ring-1 ring-white/40"
                      style={{ backgroundColor: customTarget.hex }}
                    />
                  )}
                </>
              ) : (
                <>
                  <Crosshair className="w-4 h-4 text-[#FF4524]" />
                  <span>Recenter</span>
                </>
              )}
            </button>

            <div className="flex items-center gap-1 p-1 bg-black/55 backdrop-blur-md rounded-xl">
              {(['pulse', 'rail', 'scatter'] as WeaponId[]).map((wid) => {
                const selected = activeWeapon === wid;
                const wLabel = wid === 'pulse' ? 'Pulse' : wid === 'rail' ? 'Sniper' : 'Scatter';
                return (
                  <button
                    key={wid}
                    type="button"
                    onClick={() => switchWeapon(wid)}
                    className={`min-h-[38px] px-2.5 sm:px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      selected ? 'bg-white text-[#0D1014]' : 'text-white/75 hover:text-white'
                    }`}
                  >
                    {wLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right: Ammo + Reload + Primary Fire Trigger */}
          <div className="flex items-end gap-2.5 sm:gap-3 pointer-events-auto">
            <div className="flex flex-col items-end gap-1.5">
              <div className="bg-black/55 backdrop-blur-md rounded-lg px-2.5 py-1 text-right">
                <div className="font-mono-num text-sm font-semibold leading-tight">
                  {isReloading ? 'Reloading' : `${currentAmmo}/${weaponDef.magSize}`}
                </div>
                <div className="text-[10px] text-white/60">
                  {weaponDef.spreadLabel} · {weaponDef.zoom > 1 ? `${weaponDef.zoom}x` : '1x'}
                </div>
              </div>
              <button
                type="button"
                onClick={handleReload}
                disabled={isReloading || currentAmmo >= weaponDef.magSize}
                aria-label="Reload weapon"
                className="min-h-[42px] px-3 rounded-xl bg-black/55 backdrop-blur-md hover:bg-black/75 disabled:opacity-45 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reload
              </button>
            </div>

            <button
              type="button"
              onPointerDown={(e) => {
                e.stopPropagation();
                startAutoFire();
              }}
              onPointerUp={(e) => {
                e.stopPropagation();
                stopAutoFire();
              }}
              onPointerLeave={stopAutoFire}
              onPointerCancel={stopAutoFire}
              disabled={!isAlive || matchPhase !== 'ACTIVE'}
              aria-label="Fire weapon"
              className="w-20 h-20 sm:w-22 sm:h-22 rounded-full bg-[#FF4524] hover:bg-[#E83A1C] active:scale-95 disabled:opacity-45 text-white font-display text-2xl font-bold tracking-wide shadow-[0_8px_28px_rgba(255,69,36,0.45)] flex items-center justify-center transition-transform cursor-pointer ring-4 ring-white/25"
            >
              FIRE
            </button>
          </div>
        </div>
      </footer>

      {/* Countdown Overlay */}
      {matchPhase === 'COUNTDOWN' && (
        <div className="absolute inset-0 z-30 bg-black/55 backdrop-blur-sm flex flex-col items-center justify-center gap-3 pointer-events-none">
          <p className="text-sm text-white/75 font-medium">Match starts in</p>
          <p className="font-display text-8xl font-bold leading-none font-mono-num">{countdownSec}</p>
          <p className="text-xs text-white/60">Aim your camera at your opponent’s beacon color</p>
        </div>
      )}

      {/* Respawn Overlay */}
      {mode === 'multiplayer' && matchPhase === 'ACTIVE' && !isAlive && (
        <div className="absolute inset-0 z-30 bg-black/60 backdrop-blur-sm flex flex-col items-center justify-center gap-2 pointer-events-none">
          <p className="text-sm text-red-400 font-semibold">Eliminated</p>
          <p className="font-display text-6xl font-bold font-mono-num">{respawnSec.toFixed(1)}s</p>
          <p className="text-xs text-white/65">Respawning shortly</p>
        </div>
      )}

      {/* Match Ended Scoreboard Overlay */}
      {mode === 'multiplayer' && room && matchPhase === 'ENDED' && (
        <div className="absolute inset-0 z-40 bg-[#0D1014]/92 backdrop-blur-md flex items-center justify-center p-4 sm:p-6">
          <div className="w-full max-w-lg bg-[#161B22] rounded-2xl p-6 sm:p-8 flex flex-col gap-6">
            <div>
              <p className="text-xs text-white/55">Match Finished · Room {room.code}</p>
              <h2 className="font-display text-4xl sm:text-5xl font-bold tracking-tight mt-1">
                {room.settings.mode === 'TEAM'
                  ? room.winnerTeam
                    ? `Team ${room.winnerTeam} Wins`
                    : 'Draw Match'
                  : sortedLeaderboard[0]
                    ? `${sortedLeaderboard[0].name} Wins`
                    : 'Match Complete'}
              </h2>
            </div>

            <div className="divide-y divide-white/10 border-t border-b border-white/10 max-h-64 overflow-y-auto">
              {sortedLeaderboard.map((p, idx) => {
                const c = BEACON_COLORS.find((col) => col.id === p.colorId) ?? BEACON_COLORS[0];
                const acc = p.shots > 0 ? Math.round((p.hits / p.shots) * 100) : 0;
                return (
                  <div key={p.id} className="py-3 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-5 text-sm font-mono-num text-white/50">{idx + 1}.</span>
                      <span className="w-3.5 h-3.5 rounded-sm shrink-0" style={{ backgroundColor: c.hex }} />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">{p.name}</p>
                        <p className="text-[11px] text-white/50">
                          {room.settings.mode === 'TEAM' ? `Team ${p.team} · ` : ''}Accuracy {acc}%
                        </p>
                      </div>
                    </div>
                    <div className="text-right font-mono-num text-sm shrink-0">
                      <span className="font-semibold text-white">{p.kills}</span>
                      <span className="text-white/45 mx-1">/</span>
                      <span className="text-white/65">{p.deaths}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              {isHost ? (
                <>
                  <button
                    type="button"
                    onClick={onStartRematch}
                    className="flex-1 min-h-[48px] rounded-xl bg-[#FF4524] hover:bg-[#E83A1C] text-white font-semibold text-sm cursor-pointer"
                  >
                    Play Again
                  </button>
                  <button
                    type="button"
                    onClick={onReturnLobby}
                    className="flex-1 min-h-[48px] rounded-xl bg-white/10 hover:bg-white/15 text-white font-medium text-sm cursor-pointer"
                  >
                    Back to Lobby
                  </button>
                </>
              ) : (
                <div className="flex-1 min-h-[48px] rounded-xl bg-white/5 text-white/70 text-sm flex items-center justify-center">
                  Waiting for host to start rematch
                </div>
              )}
              <button
                type="button"
                onClick={onExit}
                className="min-h-[48px] px-5 rounded-xl bg-[#0D1014] hover:bg-black text-white/80 text-sm font-medium cursor-pointer"
              >
                Leave
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
