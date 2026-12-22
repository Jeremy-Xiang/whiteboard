import { afterAll, beforeAll, expect, it } from 'vitest';
import { COLORS } from '../../packages/client/src';
import { boardId, converged, openTab, rect, saved, sleep, type Tab } from './helpers';
import { DevServer } from './server';

const server = new DevServer();
beforeAll(() => server.start());
afterAll(() => server.dispose());

/** mulberry32: small seeded generator, so a failure can be replayed. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const seeds = process.env.SEED ? [Number(process.env.SEED)] : [1, 20261222, Math.floor(Math.random() * 2 ** 31)];

it.each(seeds)('random edits and disconnects converge (seed %i)', async (seed) => {
  console.log(`seed ${seed} (replay with SEED=${seed})`);
  const random = rng(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  const id = boardId();
  const tabs: Tab[] = Array.from({ length: 4 }, () => openTab(() => server.ws, id, { random }));
  try {
    await saved(...tabs);
    for (let step = 0; step < 250; step++) {
      const tab = pick(tabs);
      const shapes = tab.board.getShapes();
      const roll = random();
      if (roll < 0.35) tab.board.addShape(rect(step));
      else if (roll < 0.55 && shapes.length) {
        tab.board.updateShape(pick(shapes).id, random() < 0.5 ? { pos: [step, step] } : { color: pick(COLORS) });
      } else if (roll < 0.65 && shapes.length) tab.board.deleteShapes([pick(shapes).id]);
      else if (roll < 0.72) tab.board.undo();
      else if (roll < 0.76) tab.board.redo();
      else if (roll < 0.82) tab.net.cut();
      else if (roll < 0.92) tab.net.restore();
      if (random() < 0.5) await sleep(Math.floor(random() * 12));
    }
    for (const tab of tabs) tab.net.restore();
    await saved(...tabs);
    await converged(...tabs);

    const fresh = openTab(() => server.ws, id);
    tabs.push(fresh);
    await saved(fresh);
    await converged(...tabs);
    for (const tab of tabs) expect(tab.net.closeCodes.filter((c) => c >= 4000), `seed ${seed}`).toEqual([]);
  } catch (error) {
    throw new Error(`failed with SEED=${seed}`, { cause: error });
  } finally {
    await Promise.all(tabs.map((t) => t.board.destroy()));
  }
});
