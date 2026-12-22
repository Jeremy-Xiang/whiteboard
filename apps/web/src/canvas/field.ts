import type { Vec2 } from '@whiteboard/protocol';
import { toScreen, type Camera } from './geometry';

/** Board units between dots at 100% zoom. */
const GAP = 28;
const REST = 1.1;

/** Screen pixels between dots. Zoomed far out, every fourth dot is kept so the paper never turns grey. */
export function dotGap(zoom: number): number {
  let gap = GAP * zoom;
  while (gap < 18) gap *= 4;
  return gap;
}

/** A hand on the paper: dots near it swell and take its ink. Screen coordinates. */
export interface Bloom {
  at: Vec2;
  color: string;
  /** Reach in screen pixels. */
  reach: number;
}

interface Ripple {
  /** Board coordinates, so a ripple stays put while the camera moves. */
  at: Vec2;
  color: string;
  born: number;
  /** Final radius in screen pixels. */
  reach: number;
  life: number;
}

const BAND = 44;
const MAX_RIPPLES = 12;
/** Patch position and size snap to this, so the canvas is seldom resized. */
const STEP = 96;

/**
 * The dot grid as a live surface. The resting grid is a CSS background and costs
 * nothing; this canvas paints only the dots that a hand or a ripple is touching,
 * and covers only that patch of paper, so it stays cheap to composite.
 */
export class Field {
  private ripples: Ripple[] = [];
  private shown = false;
  private patch = { x: -1, y: -1, w: 0, h: 0, ratio: 0 };

  constructor(private readonly canvas: HTMLCanvasElement) {
    canvas.style.display = 'none';
  }

  /** A ring through the dots, for ink landing and for people arriving. */
  ripple(at: Vec2, color: string, reach = 150, life = 900): void {
    if (this.ripples.length >= MAX_RIPPLES) this.ripples.shift();
    this.ripples.push({ at, color, born: performance.now(), reach, life });
  }

  /** Paints one frame. Returns true while something is still moving. */
  draw(camera: Camera, width: number, height: number, blooms: readonly Bloom[], now: number): boolean {
    this.ripples = this.ripples.filter((r) => now - r.born < r.life);
    const gap = dotGap(camera.zoom);
    const marks: { cx: number; cy: number; reach: number }[] = [];
    for (const ripple of this.ripples) {
      const t = (now - ripple.born) / ripple.life;
      const [cx, cy] = toScreen(camera, ...ripple.at);
      marks.push({ cx, cy, reach: ripple.reach * (1 - (1 - t) ** 3) + BAND });
    }
    // Zoomed out the dots thin, so a hand reaches further to still touch a few.
    for (const bloom of blooms) marks.push({ cx: bloom.at[0], cy: bloom.at[1], reach: Math.max(bloom.reach, gap * 2.4) });

    let x1 = width;
    let y1 = height;
    let x2 = 0;
    let y2 = 0;
    for (const { cx, cy, reach } of marks) {
      x1 = Math.min(x1, cx - reach - 8);
      y1 = Math.min(y1, cy - reach - 8);
      x2 = Math.max(x2, cx + reach + 8);
      y2 = Math.max(y2, cy + reach + 8);
    }
    x1 = Math.max(0, Math.floor(x1 / STEP) * STEP);
    y1 = Math.max(0, Math.floor(y1 / STEP) * STEP);
    x2 = Math.min(width, x2);
    y2 = Math.min(height, y2);
    if (x2 <= x1 || y2 <= y1) {
      if (this.shown) this.canvas.style.display = 'none';
      this.shown = false;
      return this.ripples.length > 0;
    }
    const ctx = this.place(x1, y1, Math.ceil((x2 - x1) / STEP) * STEP, Math.ceil((y2 - y1) / STEP) * STEP);

    // Dots sit where board coordinates are whole multiples of the gap.
    const ox = (((-camera.x * camera.zoom) % gap) + gap) % gap;
    const oy = (((-camera.y * camera.zoom) % gap) + gap) % gap;
    const each = (cx: number, cy: number, reach: number, dot: (x: number, y: number, d: number) => void) => {
      const i1 = Math.max(0, Math.ceil((cx - reach - ox) / gap));
      const i2 = Math.min(Math.floor((width - ox) / gap), Math.floor((cx + reach - ox) / gap));
      const j1 = Math.max(0, Math.ceil((cy - reach - oy) / gap));
      const j2 = Math.min(Math.floor((height - oy) / gap), Math.floor((cy + reach - oy) / gap));
      for (let j = j1; j <= j2; j++) {
        for (let i = i1; i <= i2; i++) {
          const x = ox + i * gap;
          const y = oy + j * gap;
          const d = Math.hypot(x - cx, y - cy);
          if (d < reach) dot(x, y, d);
        }
      }
    };

    this.ripples.forEach((ripple, index) => {
      const t = (now - ripple.born) / ripple.life;
      const { cx, cy, reach } = marks[index]!;
      const radius = reach - BAND;
      ctx.fillStyle = ripple.color;
      ctx.globalAlpha = Math.min(1, (1 - t) * 1.6);
      ctx.beginPath();
      each(cx, cy, reach, (x, y, d) => {
        const crest = 1 - Math.abs(d - radius) / BAND;
        if (crest <= 0) return;
        const r = REST + 4.2 * crest * crest * (1 - t * 0.6);
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      });
      ctx.fill();
    });

    ctx.globalAlpha = 1;
    blooms.forEach((bloom, index) => {
      const { cx, cy, reach } = marks[this.ripples.length + index]!;
      ctx.fillStyle = bloom.color;
      ctx.beginPath();
      each(cx, cy, reach, (x, y, d) => {
        const near = 1 - d / reach;
        const r = REST * (1 - near) + 5.2 * near ** 1.7;
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      });
      ctx.fill();
    });
    return this.ripples.length > 0;
  }

  /** Moves the canvas over a patch of the board and returns a cleared context in screen coordinates. */
  private place(x: number, y: number, w: number, h: number): CanvasRenderingContext2D {
    const { canvas, patch } = this;
    const ratio = window.devicePixelRatio || 1;
    const ctx = canvas.getContext('2d')!;
    if (patch.w !== w || patch.h !== h || patch.ratio !== ratio) {
      // Setting the size also clears it.
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    } else {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    if (patch.x !== x || patch.y !== y) canvas.style.translate = `${x}px ${y}px`;
    this.patch = { x, y, w, h, ratio };
    if (!this.shown) canvas.style.display = '';
    this.shown = true;
    ctx.setTransform(ratio, 0, 0, ratio, -x * ratio, -y * ratio);
    return ctx;
  }
}
