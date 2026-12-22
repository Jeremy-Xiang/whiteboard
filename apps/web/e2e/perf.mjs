// Fills a board to the client's size limit and times frames while panning and drawing.
// Needs `vite` running (it uses the dev-only ?demo local board).
//   CHROMIUM=... BASE=http://127.0.0.1:5173 node apps/web/e2e/perf.mjs
import { chromium } from '@playwright/test';
import { execSync } from 'node:child_process';
import os from 'node:os';

const BASE = process.env.BASE ?? 'http://127.0.0.1:5173';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}/?demo`);
await page.waitForFunction(() => window.__board?.getPeers().length === 2);

const filled = await page.evaluate(() => {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let added = 0;
  while (!window.__board.isFull()) {
    const points = [0, 0, 0.5];
    for (let i = 1; i < 100; i++) points.push(points[points.length - 3] + random() * 8 - 3, points[points.length - 2] + random() * 8 - 4, 0.5);
    const result = window.__board.addShape({ kind: 'stroke', color: 'ink', size: 's', pos: [random() * 1400, random() * 850], points });
    if (!result.ok) break;
    added++;
  }
  return { added, shapes: window.__board.getShapes().length };
});
await page.waitForTimeout(1500);

async function frames(label, act) {
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = (now) => {
      window.__frames.push(now - last);
      last = now;
      window.__raf = requestAnimationFrame(tick);
    };
    window.__raf = requestAnimationFrame(tick);
  });
  await act();
  const times = await page.evaluate(() => {
    cancelAnimationFrame(window.__raf);
    return window.__frames.slice(1);
  });
  times.sort((a, b) => a - b);
  const at = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))].toFixed(1);
  console.log(`${label}: ${times.length} frames, median ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms`);
}

const commit = execSync('git rev-parse --short HEAD').toString().trim();
const dirty = execSync('git status --porcelain').toString().trim() ? ' plus uncommitted changes' : '';
console.log(`commit ${commit}${dirty}; ${new Date().toISOString()}`);
console.log(`${os.cpus()[0].model} x${os.cpus().length}, ${(os.totalmem() / 2 ** 30).toFixed(1)} GiB, ${os.type()} ${os.release()}, Node ${process.version}`);
console.log(`headless Chromium ${browser.version()}, 1440x900, no GPU assumed. Board full after ${filled.added} strokes of 100 points (${filled.shapes} shapes).`);

await page.mouse.move(700, 400);
await frames('pan (full redraw each frame)', async () => {
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel(i < 30 ? 8 : -8, 0);
    await page.waitForTimeout(16);
  }
});
await page.keyboard.press('e');
await frames('erase drag', async () => {
  await page.mouse.down();
  for (let i = 0; i < 40; i++) await page.mouse.move(200 + i * 20, 400);
  await page.mouse.up();
});
await page.keyboard.press('Control+z');
await page.keyboard.press('p');
await frames('pen drag (long stroke)', async () => {
  await page.mouse.move(200, 300);
  await page.mouse.down();
  for (let i = 0; i < 120; i++) await page.mouse.move(200 + i * 8, 300 + Math.sin(i / 6) * 120);
  await page.mouse.up();
});
await page.keyboard.press('Control+z');
await page.keyboard.press('v');
await frames('idle with two moving peers', () => page.waitForTimeout(1500));
await browser.close();
