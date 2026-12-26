import { X } from 'lucide-react';
import { BEACON_COLORS, type BeaconColorId } from '../../shared/types';

interface BeaconShieldModalProps {
  open: boolean;
  playerName: string;
  colorId: BeaconColorId;
  onClose: () => void;
}

export function BeaconShieldModal({ open, playerName, colorId, onClose }: BeaconShieldModalProps) {
  if (!open) return null;
  const color = BEACON_COLORS.find((c) => c.id === colorId) ?? BEACON_COLORS[0];

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center p-6 select-none"
      style={{ backgroundColor: color.hex }}
      role="dialog"
      aria-label="Target beacon shield"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close beacon shield"
        className="absolute top-5 right-5 min-h-[48px] min-w-[48px] flex items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75 transition-colors cursor-pointer"
      >
        <X className="w-6 h-6" />
      </button>

      {/* High-contrast optical fiducial frame for easy camera color locking */}
      <div className="relative w-full max-w-xs aspect-[3/4] border-[6px] border-white/90 rounded-2xl flex flex-col items-center justify-center gap-4">
        <div className="w-24 h-24 border-4 border-white rounded-full flex items-center justify-center">
          <div className="w-8 h-8 rounded-full bg-white" />
        </div>
        <div className="text-center px-4">
          <p className="font-display text-4xl font-bold tracking-wide text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]">
            {playerName}
          </p>
          <p className="text-sm font-medium text-white/90 mt-1 drop-shadow-[0_1px_4px_rgba(0,0,0,0.45)]">
            Beacon · {color.label}
          </p>
        </div>
      </div>

      <p className="mt-6 text-sm font-medium text-white/95 bg-black/45 px-4 py-2 rounded-lg text-center max-w-xs">
        Face this screen toward your opponent so their camera can lock onto you.
      </p>
    </div>
  );
}
