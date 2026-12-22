// Two real clients on one board: a laptop with a mouse and a phone with touch.
// Checks that each sees the other, and saves a screenshot of each mid-stroke.
// Needs `npm run dev` and `vite` running.
//   CHROMIUM=... BASE=http://127.0.0.1:5173 SHOTS=dir node apps/web/e2e/together.mjs
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE ?? 'http://127.0.0.1:5173';
const SHOTS = process.env.SHOTS ?? 'apps/web/e2e/screenshots';
const THEME = process.env.THEME ?? 'light';
mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failures = 0;
const check = (ok, name, extra = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`);
};
const errors = [];
async function open(options, url) {
  const context = await browser.newContext({ colorScheme: THEME, ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  await page.waitForFunction(() => window.__board && window.__stage);
  await page.evaluate(() => document.fonts.ready);
  return { context, page };
}
const count = (page) => page.evaluate(() => window.__board.getShapes().length);
const peers = (page) => page.evaluate(() => window.__board.getPeers().length);
/** Pixels on the first canvas (the dot field) that are not empty. */
const lit = (page) =>
  page.evaluate(() => {
    const c = document.querySelector('.board .field');
    if (c.style.display === 'none' || !c.width) return 0;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  });

const laptop = await open({ viewport: { width: 1440, height: 900 } }, BASE);
const url = laptop.page.url();
const lp = laptop.page;
const curve = async (fn, steps = 40, lift = true) => {
  await lp.mouse.move(...fn(0));
  await lp.mouse.down();
  for (let i = 1; i <= steps; i++) await lp.mouse.move(...fn(i / steps));
  if (lift) await lp.mouse.up();
};

await lp.screenshot({ path: `${SHOTS}/empty.png` });
check((await lit(lp)) === 0, 'field is blank before the pointer arrives');
await lp.mouse.move(720, 330);
await lp.waitForTimeout(120);
check((await lit(lp)) > 0, 'dots bloom under the pointer');
await lp.screenshot({ path: `${SHOTS}/empty-hover.png` });

// A small sketch: a box, an arrow to a circle, a wavy underline.
await lp.keyboard.press('r');
await curve((t) => [430 + t * 210, 300 + t * 130], 8);
await lp.keyboard.press('a');
await lp.keyboard.press('4');
await curve((t) => [660 + t * 150, 365 - t * 10], 8);
await lp.keyboard.press('o');
await lp.keyboard.press('5');
await curve((t) => [830 + t * 190, 290 + t * 150], 8);
await lp.keyboard.press('p');
await lp.keyboard.press('2');
await curve((t) => [450 + t * 170, 368 + Math.sin(t * 16) * 10]);
check((await count(lp)) === 4, 'laptop drew four shapes');

const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, url);
const pp = phone.page;
await pp.waitForFunction(() => window.__board.getShapes().length === 4, null, { timeout: 15000 });
check(true, 'phone received the board');
await lp.waitForFunction(() => window.__board.getPeers().length === 1, null, { timeout: 15000 });
check((await peers(pp)) === 1, 'each sees one other person');

const cdp = await phone.context.newCDPSession(pp);
const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
const toPhone = (x, y) => pp.evaluate(([x, y]) => { const c = window.__stage.camera; return [(x - c.x) * c.zoom, (y - c.y) * c.zoom]; }, [x, y]);

// The phone draws a loop under the sketch; the laptop is photographed while the stroke is still in the air.
await pp.getByRole('button', { name: 'Purple ink' }).tap();
const loop = (t) => [470 + t * 520, 520 + Math.sin(t * 14) * 34 - t * 20];
await touch('touchStart', [await toPhone(...loop(0))]);
for (let i = 1; i <= 26; i++) {
  await touch('touchMove', [await toPhone(...loop(i / 40))]);
  await pp.waitForTimeout(30);
}
await lp.mouse.move(1010, 640);
await lp.waitForTimeout(400);
check((await lp.evaluate(() => window.__board.getPeers()[0]?.draft?.points.length ?? 0)) > 6, 'laptop sees the phone stroke before it is finished');
await lp.screenshot({ path: `${SHOTS}/desktop.png` });
for (let i = 27; i <= 40; i++) await touch('touchMove', [await toPhone(...loop(i / 40))]);
await touch('touchEnd', []);
await lp.waitForFunction(() => window.__board.getShapes().length === 5, null, { timeout: 5000 });
check(true, 'phone stroke lands on the laptop');
await lp.waitForTimeout(250);
await lp.screenshot({ path: `${SHOTS}/desktop-landed.png` });

// The laptop draws; the phone is photographed mid-stroke.
await lp.keyboard.press('4');
const hill = (t) => [470 + t * 420, 250 - Math.sin(t * Math.PI) * 50 + Math.sin(t * 20) * 5];
await curve((t) => hill(t * 0.7), 30, false);
await pp.waitForTimeout(400);
check((await pp.evaluate(() => window.__board.getPeers()[0]?.draft?.points.length ?? 0)) > 6, 'phone sees the laptop stroke before it is finished');
await pp.screenshot({ path: `${SHOTS}/phone.png` });
await lp.mouse.up();
await pp.waitForFunction(() => window.__board.getShapes().length === 6, null, { timeout: 5000 });
check(true, 'laptop stroke lands on the phone');
await pp.waitForTimeout(1800);
await lp.mouse.move(5, 895);
await lp.waitForTimeout(300);
await pp.screenshot({ path: `${SHOTS}/phone-settled.png` });
check((await lit(pp)) === 0, 'field goes quiet again when nobody is on it', String(await lit(pp)));

check(errors.length === 0, 'no console errors', errors.join('|'));
await browser.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
