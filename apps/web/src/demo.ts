/** Development only (?demo): two scripted people drawing, for screenshots and checks. */
import type { MemoryBoard } from '@whiteboard/client';

export function runDemo(board: MemoryBoard): () => void {
  const [cx, cy] = [innerWidth / 2, innerHeight / 2 - 60];
  const k = Math.min(1, innerWidth / 900);
  const at = (x: number, y: number): [number, number] => [cx + x * k, cy + y * k];
  const maya = board.addPeer({ name: 'Maya', color: 'blue' });
  const theo = board.addPeer({ name: 'Theo', color: 'red' });
  const curve = (x: number, y: number, fn: (t: number) => [number, number]) => {
    const points: number[] = [];
    for (let i = 0; i <= 60; i++) {
      const [dx, dy] = fn(i / 60);
      points.push(dx * k, dy * k, 0.5);
    }
    return { kind: 'stroke' as const, pos: at(x, y), points };
  };

  maya.addShape({ kind: 'rect', color: 'ink', size: 'm', pos: at(-340, -130), dim: [200 * k, 110 * k] });
  maya.addShape({ kind: 'ellipse', color: 'blue', size: 'm', pos: at(100, -150), dim: [220 * k, 140 * k] });
  maya.addShape({ kind: 'arrow', color: 'ink', size: 'm', pos: at(-120, -76), points: [0, 0, 200 * k, -6 * k] });
  theo.addShape({ ...curve(-300, -68, (t) => [t * 120, Math.sin(t * 22) * 12]), color: 'ink', size: 's' });
  theo.addShape({ ...curve(140, -85, (t) => [t * 140, Math.sin(t * 9) * 16]), color: 'green', size: 'm' });
  theo.addShape({ ...curve(-250, 90, (t) => [t * 460, Math.sin(t * Math.PI) * 60 + Math.sin(t * 14) * 8]), color: 'orange', size: 'l' });

  let tick = 0;
  const points: number[] = [];
  const timer = setInterval(() => {
    const t = (tick++ % 50) / 50;
    const [x, y] = at(-60 + t * 190, 190 + Math.sin(t * 12) * 26);
    if (t === 0) points.length = 0;
    points.push(x, y, 0.5);
    theo.moveCursor([x, y]);
    theo.setDraft({ id: 'demo-draft', kind: 'stroke', color: 'red', size: 'm', points: points.slice() });
    maya.moveCursor(at(230 + Math.cos(tick / 9) * 60, 20 + Math.sin(tick / 7) * 30));
  }, 100);
  return () => clearInterval(timer);
}
