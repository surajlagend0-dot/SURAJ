import { useCallback, useEffect, useState } from 'react';
import { Camera, Crosshair, Users } from 'lucide-react';
import {
  BEACON_COLORS,
  WEAPONS,
  type BeaconColorId,
  type HitEventPayload,
  type WeaponId,
} from '../shared/types';
import { useGameSocket } from './lib/useGameSocket';
import { soundFx } from './lib/audio';
import { RoomLobby } from './components/RoomLobby';
import { ARArena } from './components/ARArena';
import { BeaconShieldModal } from './components/BeaconShieldModal';

const HERO_BACKDROP_SRC = '/src/assets/images/arena_lobby_backdrop_1798307284444.jpg';

type ScreenView = 'home' | 'practice' | 'camera-preview';

export default function App() {
  const [playerName, setPlayerName] = useState<string>(() => {
    try {
      return window.localStorage.getItem('crosshair_ar_name') || '';
    } catch {
      return '';
    }
  });
  const [colorId, setColorId] = useState<BeaconColorId>(() => {
    try {
      const saved = window.localStorage.getItem('crosshair_ar_color') as BeaconColorId | null;
      return saved && BEACON_COLORS.some((c) => c.id === saved) ? saved : 'crimson';
    } catch {
      return 'crimson';
    }
  });
  const [joinCode, setJoinCode] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [view, setView] = useState<ScreenView>('home');
  const [beaconOpen, setBeaconOpen] = useState(false);
  const [lastHitEvent, setLastHitEvent] = useState<HitEventPayload | null>(null);
  const [backdropFailed, setBackdropFailed] = useState(false);

  // Pre-fill room code from shared invite URL (?room=K7M4)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('room');
    if (code) {
      setJoinCode(code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4));
    }
  }, []);

  const handleHit = useCallback((hit: HitEventPayload) => {
    setLastHitEvent(hit);
  }, []);

  const handleSocketError = useCallback((message: string) => {
    setErrorMsg(message);
    window.setTimeout(() => {
      setErrorMsg((curr) => (curr === message ? null : curr));
    }, 4000);
  }, []);

  const {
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
  } = useGameSocket({
    onHit: handleHit,
    onError: handleSocketError,
  });

  const resolvedName = playerName.trim() || 'Player';

  const persistProfile = (name: string, color: BeaconColorId) => {
    try {
      window.localStorage.setItem('crosshair_ar_name', name);
      window.localStorage.setItem('crosshair_ar_color', color);
    } catch {
      // Storage unavailable
    }
  };

  const handleCreateRoom = () => {
    soundFx.unlock();
    setErrorMsg(null);
    persistProfile(resolvedName, colorId);
    const ok = createRoom(resolvedName, colorId);
    if (!ok) {
      setErrorMsg('Connecting to game server. Try again in a moment.');
    }
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    soundFx.unlock();
    setErrorMsg(null);
    const cleaned = joinCode.trim().toUpperCase();
    if (cleaned.length !== 4) {
      setErrorMsg('Enter a 4-character room code to join.');
      return;
    }
    persistProfile(resolvedName, colorId);
    const ok = joinRoom(cleaned, resolvedName, colorId);
    if (!ok) {
      setErrorMsg('Connecting to game server. Try again in a moment.');
    }
  };

  const handleStartPractice = () => {
    soundFx.unlock();
    persistProfile(resolvedName, colorId);
    setView('practice');
  };

  const handleLeaveRoom = () => {
    leaveRoom();
    setView('home');
  };

  const handleWeaponSelect = (weapon: WeaponId) => {
    updateProfile({ weapon });
  };

  // Active multiplayer match camera view (Countdown / Active / Ended)
  if (room && playerId && (room.phase !== 'LOBBY' || view === 'camera-preview')) {
    const me = room.players.find((p) => p.id === playerId);
    return (
      <>
        <ARArena
          mode={view === 'camera-preview' && room.phase === 'LOBBY' ? 'practice' : 'multiplayer'}
          room={room}
          playerId={playerId}
          localPlayerName={me?.name ?? resolvedName}
          localColorId={me?.colorId ?? colorId}
          lastHitEvent={lastHitEvent}
          onFireMultiplayer={fireWeapon}
          onReloadMultiplayer={reloadWeapon}
          onSelectWeaponMultiplayer={handleWeaponSelect}
          onStartRematch={startMatch}
          onReturnLobby={() => {
            setView('home');
            resetMatch();
          }}
          onExit={() => {
            if (view === 'camera-preview' && room.phase === 'LOBBY') {
              setView('home');
            } else {
              handleLeaveRoom();
            }
          }}
          onOpenBeacon={() => setBeaconOpen(true)}
        />
        <BeaconShieldModal
          open={beaconOpen}
          playerName={me?.name ?? resolvedName}
          colorId={me?.colorId ?? colorId}
          onClose={() => setBeaconOpen(false)}
        />
      </>
    );
  }

  // Multiplayer Waiting Lobby
  if (room && playerId && room.phase === 'LOBBY') {
    const me = room.players.find((p) => p.id === playerId);
    return (
      <>
        <RoomLobby
          room={room}
          playerId={playerId}
          onUpdateProfile={(patch) => {
            if (patch.colorId) setColorId(patch.colorId);
            updateProfile(patch);
          }}
          onUpdateSettings={updateSettings}
          onStartMatch={() => {
            soundFx.unlock();
            setView('home');
            startMatch();
          }}
          onOpenBeacon={() => setBeaconOpen(true)}
          onLeave={handleLeaveRoom}
          onPreviewCamera={() => {
            soundFx.unlock();
            setView('camera-preview');
          }}
        />
        <BeaconShieldModal
          open={beaconOpen}
          playerName={me?.name ?? resolvedName}
          colorId={me?.colorId ?? colorId}
          onClose={() => setBeaconOpen(false)}
        />
      </>
    );
  }

  // Solo AR Practice Camera View
  if (view === 'practice') {
    return (
      <>
        <ARArena
          mode="practice"
          room={null}
          playerId={null}
          localPlayerName={resolvedName}
          localColorId={colorId}
          lastHitEvent={null}
          onFireMultiplayer={fireWeapon}
          onReloadMultiplayer={reloadWeapon}
          onSelectWeaponMultiplayer={handleWeaponSelect}
          onStartRematch={() => undefined}
          onReturnLobby={() => setView('home')}
          onExit={() => setView('home')}
          onOpenBeacon={() => setBeaconOpen(true)}
        />
        <BeaconShieldModal
          open={beaconOpen}
          playerName={resolvedName}
          colorId={colorId}
          onClose={() => setBeaconOpen(false)}
        />
      </>
    );
  }

  // Home Launch Screen
  return (
    <div className="min-h-[100dvh] bg-[#0D1014] text-[#F3F4F6] flex flex-col">
      {/* Three-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-[#0D1014]/85 backdrop-blur-md border-b border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-10 h-16 flex items-center justify-between gap-8">
          <a
            href="#play"
            className="font-display text-2xl font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            Crosshair AR
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-white/70">
            <a href="#play" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Play
            </a>
            <a href="#how-it-works" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#loadout" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Loadout
            </a>
          </nav>

          <button
            type="button"
            onClick={handleStartPractice}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-[#FF4524] hover:bg-[#E83A1C] text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Start Camera
          </button>
        </div>
      </header>

      {/* Hero Split Section with Moody Arena Backdrop */}
      <main id="play" className="flex-1">
        <section className="relative overflow-hidden border-b border-white/10">
          {!backdropFailed ? (
            <img
              src={HERO_BACKDROP_SRC}
              alt="Indoor tactical arena with overhead beams"
              referrerPolicy="no-referrer"
              onError={() => setBackdropFailed(true)}
              className="absolute inset-0 w-full h-full object-cover object-center opacity-55"
            />
          ) : (
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_70%_30%,#27231E_0%,#0D1014_65%)]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-r from-[#0D1014] via-[#0D1014]/82 to-[#0D1014]/65" />

          <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-10 py-14 sm:py-20 lg:py-24 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            {/* Left Copy Anchor */}
            <div className="lg:col-span-7 flex flex-col gap-5">
              <p className="text-sm font-medium text-white/65">
                Live Camera Multiplayer · Real-World AR Combat
              </p>
              <h1
                className="font-display font-bold tracking-tight text-white leading-[0.98]"
                style={{ fontSize: 'clamp(2.85rem, 5.8vw, 4.75rem)', textWrap: 'balance' }}
              >
                Turn your real room into a live shooting arena.
              </h1>
              <p className="text-base sm:text-lg text-white/75 leading-relaxed max-w-xl">
                Start a match and your camera turns on right away. Aim through the AR visor, lock onto your real opponent’s beacon color or shirt, and eliminate them live in multiplayer.
              </p>

              <div className="pt-2 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-white/60">
                <span>Rear &amp; Front Camera</span>
                <span aria-hidden="true">·</span>
                <span>1-Tap Color Lock</span>
                <span aria-hidden="true">·</span>
                <span>Up to 12 Players</span>
              </div>
            </div>

            {/* Right Interactive Launch Panel */}
            <div className="lg:col-span-5">
              <div className="bg-[#161B22]/95 backdrop-blur-md rounded-2xl p-6 sm:p-7 flex flex-col gap-5 shadow-2xl shadow-black/40 border border-white/10">
                <div>
                  <h2 className="text-lg font-semibold text-white">Join or host a match</h2>
                  <p className="text-xs text-white/55 mt-0.5">
                    Pick your beacon color so friends can track you on camera.
                  </p>
                </div>

                <div>
                  <label htmlFor="player-name" className="block text-xs font-medium text-white/70 mb-1.5">
                    Your Name
                  </label>
                  <input
                    id="player-name"
                    type="text"
                    maxLength={16}
                    value={playerName}
                    onChange={(e) => setPlayerName(e.target.value)}
                    placeholder="e.g. Suraj"
                    className="w-full min-h-[46px] px-3.5 rounded-lg bg-[#0D1014] border border-white/12 focus:border-[#FF4524] focus:outline-none text-sm text-white placeholder:text-white/35 transition-colors"
                  />
                </div>

                <div>
                  <span className="block text-xs font-medium text-white/70 mb-2">
                    Beacon Color
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {BEACON_COLORS.map((c) => {
                      const active = colorId === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setColorId(c.id)}
                          className={`min-h-[42px] px-2.5 rounded-lg flex items-center justify-center gap-2 text-xs font-medium transition-all cursor-pointer ${
                            active
                              ? 'bg-white/15 ring-2 ring-white text-white'
                              : 'bg-[#0D1014] hover:bg-black text-white/70 border border-white/8'
                          }`}
                        >
                          <span
                            className="w-3 h-3 rounded-sm shrink-0"
                            style={{ backgroundColor: c.hex }}
                            aria-hidden="true"
                          />
                          <span>{c.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {errorMsg && (
                  <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2" role="alert">
                    {errorMsg}
                  </p>
                )}

                <div className="flex flex-col gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleCreateRoom}
                    disabled={status !== 'connected'}
                    className="w-full min-h-[50px] rounded-xl bg-[#FF4524] hover:bg-[#E83A1C] disabled:opacity-55 active:scale-[0.99] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all cursor-pointer"
                  >
                    <Users className="w-4 h-4" />
                    Create Multiplayer Room
                  </button>

                  <form onSubmit={handleJoinRoom} className="flex items-stretch gap-2">
                    <input
                      type="text"
                      maxLength={4}
                      value={joinCode}
                      onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                      placeholder="Code"
                      aria-label="Room code"
                      className="flex-1 min-w-0 min-h-[46px] px-3.5 rounded-lg bg-[#0D1014] border border-white/12 focus:border-white/40 focus:outline-none text-sm font-mono-num tracking-[0.2em] uppercase text-white placeholder:tracking-normal placeholder:text-white/35"
                    />
                    <button
                      type="submit"
                      disabled={status !== 'connected'}
                      className="min-h-[46px] px-5 rounded-lg bg-white/12 hover:bg-white/20 disabled:opacity-50 text-white text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                    >
                      Join Room
                    </button>
                  </form>

                  <div className="relative flex items-center justify-center py-1">
                    <span className="h-px bg-white/10 w-full" />
                    <span className="px-3 text-xs text-white/45 shrink-0">or</span>
                    <span className="h-px bg-white/10 w-full" />
                  </div>

                  <button
                    type="button"
                    onClick={handleStartPractice}
                    className="w-full min-h-[46px] rounded-xl bg-[#0D1014] hover:bg-black border border-white/12 text-white text-sm font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Camera className="w-4 h-4 text-[#FF4524]" />
                    Practice AR (Camera On)
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* How It Works */}
        <section id="how-it-works" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-10 py-16 sm:py-20 border-b border-white/10">
          <div className="max-w-xl mb-12">
            <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
              How Real-Life AR Play Works
            </h2>
            <p className="text-sm sm:text-base text-white/65 mt-2">
              Play outdoors, in a courtyard, or indoors with friends using just your phone browsers.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8 lg:gap-12">
            <div className="pt-5 border-t border-white/15">
              <p className="text-xs font-mono-num text-white/50 mb-2">01</p>
              <h3 className="text-lg font-semibold text-white mb-2">Open the same room</h3>
              <p className="text-sm text-white/65 leading-relaxed">
                Create a room and share the 4-character code. When the host starts the match, everyone’s live camera activates with a 3-second countdown.
              </p>
            </div>
            <div className="pt-5 border-t border-white/15">
              <p className="text-xs font-mono-num text-white/50 mb-2">02</p>
              <h3 className="text-lg font-semibold text-white mb-2">Lock your opponent’s color</h3>
              <p className="text-sm text-white/65 leading-relaxed">
                Wear your chosen beacon color, show your fullscreen Beacon Shield, or aim at your friend’s shirt and tap Lock Color to calibrate instantaneously.
              </p>
            </div>
            <div className="pt-5 border-t border-white/15">
              <p className="text-xs font-mono-num text-white/50 mb-2">03</p>
              <h3 className="text-lg font-semibold text-white mb-2">Aim, shoot, and score</h3>
              <p className="text-sm text-white/65 leading-relaxed">
                Line up the real target inside your reticle and pull the trigger. Every hit, critical shot, elimination, and respawn syncs live to all players.
              </p>
            </div>
          </div>
        </section>

        {/* Weapons / Loadout Comparison */}
        <section id="loadout" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-10 py-16 sm:py-20">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
            <div>
              <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
                AR Visor Loadout
              </h2>
              <p className="text-sm sm:text-base text-white/65 mt-2">
                Switch weapons mid-match right from your thumb bar.
              </p>
            </div>
            <button
              type="button"
              onClick={handleStartPractice}
              className="min-h-[44px] px-4 rounded-lg bg-[#161B22] hover:bg-[#1E242E] border border-white/10 text-sm font-medium flex items-center gap-2 self-start sm:self-auto cursor-pointer whitespace-nowrap"
            >
              <Crosshair className="w-4 h-4 text-[#FF4524]" />
              Test Weapons in AR
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-white/15 text-xs text-white/55">
                  <th className="py-3 pr-6 font-medium">Weapon</th>
                  <th className="py-3 px-4 font-medium">Damage</th>
                  <th className="py-3 px-4 font-medium">Critical Bonus</th>
                  <th className="py-3 px-4 font-medium">Magazine</th>
                  <th className="py-3 px-4 font-medium">Optic Zoom</th>
                  <th className="py-3 pl-4 font-medium text-right">Style</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 text-sm">
                {(['pulse', 'rail', 'scatter'] as WeaponId[]).map((wid) => {
                  const w = WEAPONS[wid];
                  return (
                    <tr key={wid} className="hover:bg-white/[0.02]">
                      <td className="py-4 pr-6 font-semibold text-white whitespace-nowrap">{w.name}</td>
                      <td className="py-4 px-4 font-mono-num text-white/85">{w.damage} HP</td>
                      <td className="py-4 px-4 font-mono-num text-white/85">+{w.headshotBonus} HP</td>
                      <td className="py-4 px-4 font-mono-num text-white/85">{w.magSize} rounds</td>
                      <td className="py-4 px-4 font-mono-num text-white/85">{w.zoom}x</td>
                      <td className="py-4 pl-4 text-right text-white/65 whitespace-nowrap">{w.spreadLabel}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/10 py-6">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-white/45">
          <span>Crosshair AR</span>
          <span>Play safely and stay aware of your real-world surroundings.</span>
        </div>
      </footer>
    </div>
  );
}
