import type { BeaconColorId, CustomTargetColor, PlayerSnapshot } from '../../shared/types';
import { BEACON_COLORS } from '../../shared/types';

export interface OpticalDetection {
  playerId: string;
  playerName: string;
  colorHex: string;
  // Normalized 0..1 coordinates inside the video frame
  cx: number;
  cy: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  confidence: number; // 0..1
  inReticle: boolean;
  critical: boolean; // upper third / center precision lock
  pixelCount: number;
  isCustomCalibrated: boolean;
  distanceMeters: number;
}

export interface MotionLock {
  cx: number;
  cy: number;
  intensity: number; // 0..1
}

const PROC_W = 160;
const PROC_H = 120;

export function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === rn) {
      h = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / delta + 2);
    } else {
      h = 60 * ((rn - gn) / delta + 4);
    }
  }
  if (h < 0) h += 360;

  const s = max === 0 ? 0 : delta / max;
  const v = max;
  return { h, s, v };
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function hueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b);
  return Math.min(diff, 360 - diff);
}

export class ARVisionTracker {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private prevLuma: Uint8Array;
  private hasPrevFrame = false;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = PROC_W;
    this.canvas.height = PROC_H;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.prevLuma = new Uint8Array(PROC_W * PROC_H);
  }

  public sampleCenterColor(video: HTMLVideoElement): CustomTargetColor | null {
    if (!this.ctx || video.readyState < 2) return null;
    this.ctx.drawImage(video, 0, 0, PROC_W, PROC_H);

    const sampleRadius = 7;
    const cx = Math.floor(PROC_W / 2);
    const cy = Math.floor(PROC_H / 2);
    const size = sampleRadius * 2 + 1;
    const img = this.ctx.getImageData(cx - sampleRadius, cy - sampleRadius, size, size).data;

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    for (let i = 0; i < img.length; i += 4) {
      rSum += img[i];
      gSum += img[i + 1];
      bSum += img[i + 2];
      count += 1;
    }
    if (count === 0) return null;

    const r = rSum / count;
    const g = gSum / count;
    const b = bSum / count;
    const hsv = rgbToHsv(r, g, b);
    return {
      hue: hsv.h,
      sat: Math.max(0.18, hsv.s),
      val: Math.max(0.16, hsv.v),
      hex: rgbToHex(r, g, b),
      label: 'Calibrated',
    };
  }

  public analyzeFrame(
    video: HTMLVideoElement,
    opponents: PlayerSnapshot[],
    customTarget: CustomTargetColor | null,
    calibratedOpponentId: string | null,
    hitRadiusNorm: number,
  ): { detections: OpticalDetection[]; motion: MotionLock | null } {
    if (!this.ctx || video.readyState < 2) {
      return { detections: [], motion: null };
    }

    this.ctx.drawImage(video, 0, 0, PROC_W, PROC_H);
    const data = this.ctx.getImageData(0, 0, PROC_W, PROC_H).data;

    const detections: OpticalDetection[] = [];

    // Prepare target color profiles
    const targets: Array<{
      player: PlayerSnapshot;
      hue: number;
      hueTol: number;
      minSat: number;
      minVal: number;
      hex: string;
      isCustom: boolean;
      sumX: number;
      sumY: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      count: number;
      centerHits: number;
    }> = [];

    const byColor = new Map<BeaconColorId, typeof BEACON_COLORS[number]>();
    for (const c of BEACON_COLORS) {
      byColor.set(c.id, c);
    }

    for (const opponent of opponents) {
      if (!opponent.alive) continue;
      if (customTarget && calibratedOpponentId === opponent.id) {
        targets.push({
          player: opponent,
          hue: customTarget.hue,
          hueTol: 20,
          minSat: Math.max(0.14, customTarget.sat * 0.45),
          minVal: Math.max(0.12, customTarget.val * 0.38),
          hex: customTarget.hex,
          isCustom: true,
          sumX: 0,
          sumY: 0,
          minX: PROC_W,
          minY: PROC_H,
          maxX: 0,
          maxY: 0,
          count: 0,
          centerHits: 0,
        });
      } else {
        const def = byColor.get(opponent.colorId);
        if (!def) continue;
        targets.push({
          player: opponent,
          hue: def.hue,
          hueTol: def.hueTolerance,
          minSat: def.minSat,
          minVal: def.minVal,
          hex: def.hex,
          isCustom: false,
          sumX: 0,
          sumY: 0,
          minX: PROC_W,
          minY: PROC_H,
          maxX: 0,
          maxY: 0,
          count: 0,
          centerHits: 0,
        });
      }
    }

    // Also compute motion energy near center for reticle responsiveness
    let motionSumX = 0;
    let motionSumY = 0;
    let motionCount = 0;

    // Sample every 2px in X and Y for ultra-fast mobile framerate
    for (let y = 4; y < PROC_H - 4; y += 2) {
      for (let x = 4; x < PROC_W - 4; x += 2) {
        const idx = y * PROC_W + x;
        const p = idx * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];

        const luma = (r * 77 + g * 150 + b * 29) >> 8;
        if (this.hasPrevFrame) {
          const diff = Math.abs(luma - this.prevLuma[idx]);
          if (diff > 28) {
            const nx = x / PROC_W;
            const ny = y / PROC_H;
            if (Math.hypot(nx - 0.5, ny - 0.5) < 0.24) {
              motionSumX += x;
              motionSumY += y;
              motionCount += 1;
            }
          }
        }
        this.prevLuma[idx] = luma;

        if (targets.length === 0) continue;
        const hsv = rgbToHsv(r, g, b);
        if (hsv.v < 0.12) continue;

        for (let t = 0; t < targets.length; t += 1) {
          const tgt = targets[t];
          if (hsv.s < tgt.minSat || hsv.v < tgt.minVal) continue;
          if (hueDistance(hsv.h, tgt.hue) <= tgt.hueTol) {
            tgt.count += 1;
            tgt.sumX += x;
            tgt.sumY += y;
            if (x < tgt.minX) tgt.minX = x;
            if (y < tgt.minY) tgt.minY = y;
            if (x > tgt.maxX) tgt.maxX = x;
            if (y > tgt.maxY) tgt.maxY = y;

            const dx = x / PROC_W - 0.5;
            const dy = y / PROC_H - 0.5;
            if (Math.hypot(dx, dy) <= hitRadiusNorm) {
              tgt.centerHits += 1;
            }
          }
        }
      }
    }

    this.hasPrevFrame = true;

    for (const tgt of targets) {
      // Minimum threshold of matched pixels to avoid random noise
      if (tgt.count < 14) continue;

      const cx = tgt.sumX / tgt.count / PROC_W;
      const cy = tgt.sumY / tgt.count / PROC_H;
      const minX = tgt.minX / PROC_W;
      const minY = tgt.minY / PROC_H;
      const maxX = tgt.maxX / PROC_W;
      const maxY = tgt.maxY / PROC_H;

      const boxW = Math.max(0.06, maxX - minX);
      const boxH = Math.max(0.08, maxY - minY);
      const distFromCrosshair = Math.hypot(cx - 0.5, cy - 0.5);

      const boxCoversCenter =
        0.5 >= minX - hitRadiusNorm * 0.5 &&
        0.5 <= maxX + hitRadiusNorm * 0.5 &&
        0.5 >= minY - hitRadiusNorm * 0.5 &&
        0.5 <= maxY + hitRadiusNorm * 0.5;

      const inReticle = tgt.centerHits >= 4 || distFromCrosshair <= hitRadiusNorm * 1.15 || boxCoversCenter;
      const areaScore = Math.min(1, tgt.count / 120);
      const centerScore = Math.max(0, 1 - distFromCrosshair / 0.42);
      const confidence = Math.min(1, areaScore * 0.55 + centerScore * 0.45 + (tgt.centerHits >= 8 ? 0.2 : 0));

      // Upper third of detected bounding box counts as precision/critical zone
      const headLineY = minY + boxH * 0.36;
      const critical = inReticle && Math.abs(0.5 - cx) <= boxW * 0.48 && 0.5 <= headLineY + 0.04;

      // Rough optical range estimate from apparent box height
      const distanceMeters = Math.max(1.2, Math.min(28, Number((2.4 / Math.max(0.08, boxH)).toFixed(1))));

      detections.push({
        playerId: tgt.player.id,
        playerName: tgt.player.name,
        colorHex: tgt.hex,
        cx,
        cy,
        minX,
        minY,
        maxX,
        maxY,
        confidence,
        inReticle,
        critical,
        pixelCount: tgt.count,
        isCustomCalibrated: tgt.isCustom,
        distanceMeters,
      });
    }

    detections.sort((a, b) => {
      if (a.inReticle !== b.inReticle) return a.inReticle ? -1 : 1;
      return b.confidence - a.confidence;
    });

    const motion: MotionLock | null =
      motionCount >= 18
        ? {
            cx: motionSumX / motionCount / PROC_W,
            cy: motionSumY / motionCount / PROC_H,
            intensity: Math.min(1, motionCount / 140),
          }
        : null;

    return { detections, motion };
  }
}
