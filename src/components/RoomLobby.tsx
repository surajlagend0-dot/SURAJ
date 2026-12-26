import { useState } from 'react';
import { Camera, Check, Copy, LogOut, Play, Shield, Users } from 'lucide-react';
import {
  BEACON_COLORS,
  type BeaconColorId,
  type GameMode,
  type RoomSettings,
  type RoomSnapshot,
  type TeamId,
} from '../../shared/types';

interface RoomLobbyProps {
  room: RoomSnapshot;
  playerId: string;
  onUpdateProfile: (patch: { colorId?: BeaconColorId; team?: TeamId }) => void;
  onUpdateSettings: (settings: Partial<RoomSettings>) => void;
  onStartMatch: () => void;
  onOpenBeacon: () => void;
  onLeave: () => void;
  onPreviewCamera: () => void;
}

const MODES: Array<{ id: GameMode; label: string }> = [
  { id: 'FFA', label: 'Free For All' },
  { id: 'DUEL', label: '1v1 Duel' },
  { id: 'TEAM', label: 'Team Clash' },
];

const DURATIONS = [
  { sec: 60, label: '1 min' },
  { sec: 120, label: '2 min' },
  { sec: 180, label: '3 min' },
  { sec: 300, label: '5 min' },
];

const KILL_LIMITS = [5, 10, 15, 25];

export function RoomLobby({
  room,
  playerId,
  onUpdateProfile,
  onUpdateSettings,
  onStartMatch,
  onOpenBeacon,
  onLeave,
  onPreviewCamera,
}: RoomLobbyProps) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const me = room.players.find((p) => p.id === playerId);
  const isHost = room.hostId === playerId;

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  const copyInviteLink = async () => {
    try {
      const url = `${window.location.origin}${window.location.pathname}?room=${room.code}`;
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[#0D1014] text-[#F3F4F6] flex flex-col">
      <header className="sticky top-0 z-20 bg-[#0D1014]/90 backdrop-blur-md border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-display text-2xl font-bold tracking-tight whitespace-nowrap shrink-0">
              Crosshair AR
            </span>
            <span className="text-white/25" aria-hidden="true">/</span>
            <span className="text-sm text-white/70 truncate">Room Lobby</span>
          </div>
          <button
            type="button"
            onClick={onLeave}
            className="min-h-[40px] px-3 py-1.5 text-sm font-medium text-white/75 hover:text-white flex items-center gap-2 rounded-lg hover:bg-white/5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Leave Room
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-10 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10">
        {/* Left column: Room Code + Player Roster */}
        <section className="lg:col-span-7 flex flex-col gap-8">
          <div className="pb-6 border-b border-white/10 flex flex-col sm:flex-row sm:items-end justify-between gap-6">
            <div>
              <p className="text-xs text-white/55 mb-1">Share this code with players nearby</p>
              <div className="flex items-center gap-4">
                <h1 className="font-display text-6xl sm:text-7xl font-bold tracking-[0.12em] leading-none font-mono-num">
                  {room.code}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={copyCode}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-[#161B22] hover:bg-[#1E242E] border border-white/10 text-sm font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedCode ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                {copiedCode ? 'Copied Code' : 'Copy Code'}
              </button>
              <button
                type="button"
                onClick={copyInviteLink}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-[#161B22] hover:bg-[#1E242E] border border-white/10 text-sm font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedLink ? <Check className="w-4 h-4 text-emerald-400" /> : <Users className="w-4 h-4" />}
                {copiedLink ? 'Link Copied' : 'Copy Invite Link'}
              </button>
            </div>
          </div>

          {/* Player List */}
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold">
                Players ({room.players.length}/{room.settings.mode === 'DUEL' ? 2 : 12})
              </h2>
              <span className="text-xs text-white/55">
                {room.settings.mode === 'TEAM' ? 'Team Clash' : room.settings.mode === 'DUEL' ? '1v1 Duel' : 'Free For All'}
              </span>
            </div>

            <div className="divide-y divide-white/10 border-t border-b border-white/10">
              {room.players.map((p) => {
                const color = BEACON_COLORS.find((c) => c.id === p.colorId) ?? BEACON_COLORS[0];
                const isSelf = p.id === playerId;
                return (
                  <div key={p.id} className="py-3.5 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-5 h-5 rounded-md shrink-0 ring-1 ring-white/25"
                        style={{ backgroundColor: color.hex }}
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <p className="text-base font-medium truncate">
                          {p.name}
                          {isSelf ? <span className="text-white/50 text-sm ml-1.5">(You)</span> : null}
                        </p>
                        <p className="text-xs text-white/55">
                          {color.label} beacon
                          {p.isHost ? ' · Host' : ''}
                          {!p.connected ? ' · Reconnecting' : ''}
                        </p>
                      </div>
                    </div>

                    {room.settings.mode === 'TEAM' ? (
                      isSelf ? (
                        <div className="flex items-center gap-1 p-1 bg-[#161B22] rounded-lg shrink-0">
                          {(['A', 'B'] as TeamId[]).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => onUpdateProfile({ team: t })}
                              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                p.team === t ? 'bg-[#F3F4F6] text-[#0D1014]' : 'text-white/65 hover:text-white'
                              }`}
                            >
                              Team {t}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-white/65 shrink-0">Team {p.team}</span>
                      )
                    ) : (
                      <span className="text-xs text-white/55 shrink-0">{color.label}</span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Your Beacon Color */}
          <div>
            <h2 className="text-sm font-medium text-white/80 mb-1">Your beacon color</h2>
            <p className="text-xs text-white/50 mb-4">
              Match the color of your shirt or use the fullscreen Beacon Shield so opponents can lock onto you with their camera.
            </p>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
              {BEACON_COLORS.map((c) => {
                const selected = me?.colorId === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onUpdateProfile({ colorId: c.id })}
                    className={`min-h-[48px] px-3 py-2 rounded-lg flex items-center justify-center gap-2 text-sm font-medium transition-all cursor-pointer ${
                      selected
                        ? 'bg-white/15 ring-2 ring-white text-white'
                        : 'bg-[#161B22] hover:bg-[#1E242E] text-white/75'
                    }`}
                  >
                    <span className="w-3.5 h-3.5 rounded-sm shrink-0" style={{ backgroundColor: c.hex }} />
                    <span>{c.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Right column: Match Setup & Launch */}
        <aside className="lg:col-span-5 flex flex-col gap-6">
          <div className="bg-[#161B22] rounded-2xl p-6 flex flex-col gap-6">
            <div>
              <h2 className="text-lg font-semibold">Match Settings</h2>
              <p className="text-xs text-white/55 mt-0.5">
                {isHost ? 'Adjust the rules before starting the camera match.' : 'Waiting for the host to start the match.'}
              </p>
            </div>

            <div>
              <p className="text-xs text-white/60 mb-2">Mode</p>
              <div className="grid grid-cols-3 gap-1 p-1 bg-[#0D1014] rounded-lg">
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    disabled={!isHost}
                    onClick={() => onUpdateSettings({ mode: m.id })}
                    className={`min-h-[40px] px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      room.settings.mode === m.id
                        ? 'bg-[#262D38] text-white'
                        : 'text-white/55 hover:text-white'
                    } ${isHost ? 'cursor-pointer' : 'cursor-default opacity-80'}`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="text-xs text-white/60 mb-2">Duration</p>
              <div className="grid grid-cols-4 gap-1 p-1 bg-[#0D1014] rounded-lg">
                {DURATIONS.map((d) => (
                  <button
                    key={d.sec}
                    type="button"
                    disabled={!isHost}
                    onClick={() => onUpdateSettings({ durationSec: d.sec })}
                    className={`min-h-[40px] px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 font-mono-num ${
                      room.settings.durationSec === d.sec
                        ? 'bg-[#262D38] text-white'
                        : 'text-white/55 hover:text-white'
                    } ${isHost ? 'cursor-pointer' : 'cursor-default opacity-80'}`}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="text-xs text-white/60 mb-2">Kill Limit</p>
              <div className="grid grid-cols-4 gap-1 p-1 bg-[#0D1014] rounded-lg">
                {KILL_LIMITS.map((limit) => (
                  <button
                    key={limit}
                    type="button"
                    disabled={!isHost}
                    onClick={() => onUpdateSettings({ killLimit: limit })}
                    className={`min-h-[40px] px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 font-mono-num ${
                      room.settings.killLimit === limit
                        ? 'bg-[#262D38] text-white'
                        : 'text-white/55 hover:text-white'
                    } ${isHost ? 'cursor-pointer' : 'cursor-default opacity-80'}`}
                  >
                    {limit}
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-2 flex flex-col gap-3">
              {isHost ? (
                <button
                  type="button"
                  onClick={onStartMatch}
                  className="w-full min-h-[52px] rounded-xl bg-[#FF4524] hover:bg-[#E83A1C] active:scale-[0.99] text-white font-semibold text-base flex items-center justify-center gap-2 transition-all cursor-pointer"
                >
                  <Play className="w-5 h-5 fill-current" />
                  Start Match &amp; Open Camera
                </button>
              ) : (
                <div className="w-full min-h-[52px] rounded-xl bg-white/5 border border-white/10 text-white/75 text-sm font-medium flex items-center justify-center text-center px-4">
                  Waiting for {room.players.find((p) => p.isHost)?.name ?? 'host'} to start
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={onOpenBeacon}
                  className="min-h-[44px] rounded-lg bg-[#0D1014] hover:bg-black border border-white/10 text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Shield className="w-4 h-4" />
                  Beacon Shield
                </button>
                <button
                  type="button"
                  onClick={onPreviewCamera}
                  className="min-h-[44px] rounded-lg bg-[#0D1014] hover:bg-black border border-white/10 text-sm font-medium flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  Test Camera
                </button>
              </div>
            </div>
          </div>

          <div className="text-xs text-white/50 leading-relaxed px-1">
            Tip: In real life, each player opens this room on their own phone. Start the match, aim your camera at your opponent’s colored beacon or tap Calibrate to lock onto their shirt color, then fire.
          </div>
        </aside>
      </main>
    </div>
  );
}
