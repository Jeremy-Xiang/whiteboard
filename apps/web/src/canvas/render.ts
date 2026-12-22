import type { LocalDraft, Peer } from '@whiteboard/client';
import type { PathShape, Shape, Vec2 } from '@whiteboard/protocol';
import { getStroke } from 'perfect-freehand';
import { INK, LINE_WIDTH, ON_INK, PAPER, PEN_WIDTH, type Theme } from '../theme';
import { draftToShape } from './geometry';

const paths = new WeakMap<Shape, Path2D>();

function strokePath(shape: PathShape, live: boolean): Path2D {
  const p = shape.points;
  const input: number[][] = [];
  let simulate = true;
  for (let i = 0; i < p.length; i += 3) {
    input.push([p[i]!, p[i + 1]!, p[i + 2]!]);
    if (p[i + 2] !== 0.5) simulate = false;
  }
  const outline = getStroke(input, {
    size: PEN_WIDTH[shape.size],
    thinning: 0.5,
    smoothing: 0.6,
    streamline: 0.4,
    simulatePressure: simulate,
    last: !live,
  });
  const path = new Path2D();
  if (!outline.length) return path;
  path.moveTo(outline[0]![0]!, outline[0]![1]!);
  for (let i = 0; i < outline.length; i++) {
    const [ax, ay] = outline[i]!;
    const [bx, by] = outline[(i + 1) % outline.length]!;
    path.quadraticCurveTo(ax!, ay!, (ax! + bx!) / 2, (ay! + by!) / 2);
  }
  path.closePath();
  return path;
}

function shapePath(shape: Shape, live: boolean): Path2D {
  if (shape.kind === 'stroke') return strokePath(shape as PathShape, live);
  const path = new Path2D();
  if (shape.kind === 'rect') {
    const [w, h] = shape.dim;
    path.roundRect(0, 0, w, h, Math.min(6, w / 2, h / 2));
  } else if (shape.kind === 'ellipse') {
    const [w, h] = shape.dim;
    path.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else {
    const [x1, y1, x2, y2] = (shape as PathShape).points as [number, number, number, number];
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.min(LINE_WIDTH[shape.size] * 4 + 6, Math.hypot(x2 - x1, y2 - y1) * 0.5);
    path.moveTo(x1, y1);
    path.lineTo(x2, y2);
    for (const side of [-1, 1]) {
      path.moveTo(x2, y2);
      path.lineTo(x2 - head * Math.cos(angle + side * 0.5), y2 - head * Math.sin(angle + side * 0.5));
    }
  }
  return path;
}

/** Outlines of strokes still being drawn, kept until the next point arrives. */
const livePaths = new Map<string, { n: number; path: Path2D }>();

function pathOf(shape: Shape, live: boolean): Path2D {
  if (!live) {
    let path = paths.get(shape);
    if (!path) paths.set(shape, (path = shapePath(shape, false)));
    return path;
  }
  if (shape.kind !== 'stroke') return shapePath(shape, true);
  const n = (shape as PathShape).points.length;
  const kept = livePaths.get(shape.id);
  if (kept?.n === n) return kept.path;
  const path = shapePath(shape, true);
  if (livePaths.size > 64) livePaths.clear();
  livePaths.set(shape.id, { n, path });
  return path;
}

export function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, theme: Theme, offset: Vec2 = [0, 0], live = false): void {
  const path = pathOf(shape, live);
  const x = shape.pos[0] + offset[0];
  const y = shape.pos[1] + offset[1];
  ctx.translate(x, y);
  if (shape.kind === 'stroke') {
    ctx.fillStyle = INK[theme][shape.color];
    ctx.fill(path);
  } else {
    ctx.strokeStyle = INK[theme][shape.color];
    ctx.lineWidth = LINE_WIDTH[shape.size];
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke(path);
  }
  ctx.translate(-x, -y);
}

/**
 * Ink that has just landed is still wet: a soft bleed around it that draws in as it dries.
 * `wet` runs from 1 (just landed) to 0 (dry).
 */
export function drawWet(ctx: CanvasRenderingContext2D, shape: Shape, theme: Theme, wet: number, zoom: number): void {
  const path = pathOf(shape, false);
  const base = shape.kind === 'stroke' ? 0 : LINE_WIDTH[shape.size];
  ctx.save();
  ctx.translate(shape.pos[0], shape.pos[1]);
  ctx.strokeStyle = INK[theme][shape.color];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = 0.22 * wet;
  ctx.lineWidth = base + (4 + 14 * wet) / zoom;
  ctx.stroke(path);
  ctx.globalAlpha = 0.3 * wet;
  ctx.lineWidth = base + (2 + 5 * wet) / zoom;
  ctx.stroke(path);
  ctx.restore();
}

export function drawDraft(ctx: CanvasRenderingContext2D, draft: LocalDraft, theme: Theme): void {
  if (draft.points.length < 3) return;
  drawShape(ctx, { ...draftToShape(draft), id: draft.id, z: 0 } as Shape, theme, [0, 0], true);
}

/** A peer on the board: a bead of their ink with their name beside it. Screen coordinates. */
export function drawCursor(ctx: CanvasRenderingContext2D, [x, y]: Vec2, peer: Peer, theme: Theme): void {
  const color = INK[theme][peer.color];
  const paper = PAPER[theme];
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.arc(0, 0, peer.draft ? 4 : 6, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.strokeStyle = paper;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.fill();
  ctx.font = '650 13px "Shantell Sans Variable", system-ui, sans-serif';
  const width = ctx.measureText(peer.name).width + 18;
  ctx.beginPath();
  ctx.roundRect(12, 10, width, 24, 12);
  ctx.fill();
  ctx.fillStyle = ON_INK[theme];
  ctx.textBaseline = 'middle';
  ctx.fillText(peer.name, 21, 22.5);
  ctx.restore();
}
