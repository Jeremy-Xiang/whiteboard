import type { LocalDraft, Peer } from '@whiteboard/client';
import type { PathShape, Shape, Vec2 } from '@whiteboard/protocol';
import { getStroke } from 'perfect-freehand';
import { INK, LINE_WIDTH, PEN_WIDTH, type Theme } from '../theme';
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

export function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, theme: Theme, offset: Vec2 = [0, 0], live = false): void {
  let path = live ? undefined : paths.get(shape);
  if (!path) {
    path = shapePath(shape, live);
    if (!live) paths.set(shape, path);
  }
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

export function drawDraft(ctx: CanvasRenderingContext2D, draft: LocalDraft, theme: Theme): void {
  if (draft.points.length < 3) return;
  drawShape(ctx, { ...draftToShape(draft), id: draft.id, z: 0 } as Shape, theme, [0, 0], true);
}

/** A peer's cursor: a marker nib in their ink, with their name. Screen coordinates. */
export function drawCursor(ctx: CanvasRenderingContext2D, [x, y]: Vec2, peer: Peer, theme: Theme): void {
  const color = INK[theme][peer.color];
  const paper = theme === 'light' ? '#ffffff' : '#15201f';
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(15, 6);
  ctx.lineTo(8, 9);
  ctx.lineTo(6, 16);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.strokeStyle = paper;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fill();
  ctx.font = '600 13px "Shantell Sans Variable", system-ui, sans-serif';
  const width = ctx.measureText(peer.name).width + 16;
  ctx.beginPath();
  ctx.roundRect(10, 16, width, 22, [3, 11, 11, 11]);
  ctx.fill();
  ctx.fillStyle = paper;
  ctx.textBaseline = 'middle';
  ctx.fillText(peer.name, 18, 28);
  ctx.restore();
}
