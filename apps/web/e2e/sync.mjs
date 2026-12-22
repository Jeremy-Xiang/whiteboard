// Two browsers on one board through the real client and server, with the socket cut and stalled.
//   CHROMIUM=... BASE=http://127.0.0.1:5173 node apps/web/e2e/sync.mjs
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.env.BASE ?? 'http://127.0.0.1:5173';
const SHOTS = process.env.SHOTS ?? 'apps/web/e2e/screenshots';
mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failures = 0;
const check = (ok, name, extra = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${extra}`);
};

/** A browser whose WebSocket can be cut or have the server's replies held back. */
async function open(path) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 750 } });
  const net = { cut: false, stall: false, held: [], sockets: new Set() };
  await context.routeWebSocket(/\/api\/boards\//, (ws) => {
    if (net.cut) return void ws.close({ code: 1001 });
    const server = ws.connectToServer();
    net.sockets.add(ws);
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => (net.stall ? net.held.push(() => ws.send(m)) : ws.send(m)));
  });
  const page = await context.newPage();
  await page.goto(BASE + path);
  await page.waitForFunction(() => window.__board && window.__stage);
  return { context, page, net };
}
const shapes = (p) => p.evaluate(() => JSON.stringify(window.__board.getShapes()));
const count = async (p) => JSON.parse(await shapes(p)).length;
const sees = (page, text) =>
  page.locator('.status').getByText(text).waitFor({ timeout: 15000 }).then(() => true, () => false);
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 20000 }).then(() => true, () => false);
const drag = async (page, from, to) => {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 15 });
  await page.mouse.up();
};

const a = await open('/');
const path = new URL(a.page.url()).pathname;
const b = await open(path);
check(await sees(a.page, 'Saved'), 'status: saved');
check(await until(a.page, () => window.__board.getPeers().length === 1), 'each sees the other join');

await a.page.mouse.move(200, 300);
await a.page.mouse.down();
for (let i = 1; i <= 20; i++) {
  await a.page.mouse.move(200 + i * 12, 300 + Math.sin(i / 3) * 40);
  await a.page.waitForTimeout(30);
}
check(await until(b.page, () => window.__board.getPeers()[0]?.draft?.points.length > 9), 'peer sees the draft mid-stroke');
check(await until(b.page, () => window.__board.getPeers()[0]?.cursor), 'peer sees the cursor');
await b.page.waitForTimeout(300);
await b.page.screenshot({ path: `${SHOTS}/sync-peer-mid-stroke.png` });
await a.page.mouse.up();
check(await until(b.page, () => window.__board.getShapes().length === 1), 'peer receives the committed stroke');

await b.page.getByRole('button', { name: 'Rectangle' }).click();
await drag(b.page, [500, 200], [650, 300]);
check(await until(a.page, () => window.__board.getShapes().length === 2), 'shapes flow both ways');
await a.page.getByRole('button', { name: 'Undo' }).click();
check(await until(b.page, () => window.__board.getShapes().map((s) => s.kind).join() === 'rect'), "undo removes only the local user's work");

a.net.stall = true;
await drag(a.page, [200, 450], [320, 480]);
check(await sees(a.page, 'Saving'), 'status: syncing while the server has not acknowledged');
a.net.stall = false;
a.net.held.splice(0).forEach((send) => send());
check(await sees(a.page, 'Saved'), 'status: saved again');

a.net.cut = true;
for (const ws of a.net.sockets) ws.close({ code: 1001 });
a.net.sockets.clear();
check(await sees(a.page, 'Offline'), 'status: offline');
await drag(a.page, [200, 550], [320, 580]);
await drag(b.page, [700, 400], [800, 500]);
await a.page.screenshot({ path: `${SHOTS}/sync-offline.png` });
await a.page.waitForTimeout(500);
await a.page.reload();
await a.page.waitForFunction(() => window.__board && window.__stage);
check(await until(a.page, () => window.__board.getShapes().length === 3), 'offline edits survive a reload', String(await count(a.page)));

a.net.cut = false;
check(await sees(a.page, 'Saved'), 'status: saved after reconnect');
check(await until(a.page, () => window.__board.getShapes().length === 4), 'reconnected browser has everything', String(await count(a.page)));
check(await until(b.page, () => window.__board.getShapes().length === 4), 'other browser received the offline edits');
check((await shapes(a.page)) === (await shapes(b.page)), 'both boards are identical');

// A phone opening the link must see what was drawn on the wider screen.
const phone = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
const c = await phone.newPage();
await c.goto(BASE + path);
await c.waitForFunction(() => window.__board?.getShapes().length === 4 && window.__stage);
await c.waitForTimeout(400);
const inside = await c.evaluate(() => {
  const { x, y, zoom } = window.__stage.camera;
  return window.__board.getShapes().every((s) => (s.pos[0] - x) * zoom >= 0 && (s.pos[0] - x) * zoom <= innerWidth && (s.pos[1] - y) * zoom >= 0);
});
check(inside, 'phone joining an existing board sees the drawing');
await c.screenshot({ path: `${SHOTS}/sync-phone-join.png` });

await phone.close();
await a.context.close();
await b.context.close();
await browser.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
