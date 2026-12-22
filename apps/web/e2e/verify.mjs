// Browser checks for the web app.
// Start `vite` (and, for --sync, the server on :8787), then:
//   CHROMIUM=/path/to/chromium BASE=http://127.0.0.1:5173 node apps/web/e2e/verify.mjs [--sync]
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

async function open(options, path = '/') {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(BASE + path);
  await page.waitForSelector('.tray');
  await page.waitForFunction(() => window.__board && window.__stage);
  await page.evaluate(() => document.fonts.ready);
  return { context, page, errors };
}
const shapes = (page) => page.evaluate(() => window.__board.getShapes());
const drag = async (page, from, to, steps = 12) => {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps });
  await page.mouse.up();
};
const tool = (page, name) => page.getByRole('button', { name, exact: true }).click();

/** No control sits on another, and nothing sticks out of the viewport. */
async function layout(page, label) {
  const problems = await page.evaluate(() => {
    const out = [];
    const items = [...document.querySelectorAll('.topbar .card, .history, .zoom, .markers, .ledge')].map((el) => ({
      name: el.className,
      r: el.getBoundingClientRect(),
    }));
    for (const b of document.querySelectorAll('button')) {
      const r = b.getBoundingClientRect();
      if (!r.width) continue;
      if (r.left < 0 || r.right > innerWidth + 0.5 || r.top < 0 || r.bottom > innerHeight + 0.5)
        out.push(`off screen: ${b.getAttribute('aria-label') ?? b.textContent}`);
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      if (!b.contains(hit)) out.push(`covered: ${b.getAttribute('aria-label') ?? b.textContent}`);
    }
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const [a, b] = [items[i].r, items[j].r];
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
          out.push(`overlap: ${items[i].name} / ${items[j].name}`);
      }
    if (document.documentElement.scrollWidth > innerWidth) out.push('horizontal scroll');
    return out;
  });
  // Disabled buttons are still hit-testable, so every button is expected to pass.
  check(problems.length === 0, `layout ${label}`, problems.join('; '));
}

// ---- desktop, mouse ----
{
  const { context, page, errors } = await open({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] }, '/?demo');
  // ?demo gives a local board with fake peers; clear it for the single-user checks.
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOTS}/desktop-light-people.png` });
  await page.getByRole('button', { name: 'Use dark theme' }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/desktop-dark-people.png` });
  check(errors.length === 0, 'no console errors (demo)', errors.join('|'));
  await context.close();
}
{
  const { context, page, errors } = await open({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  check(/\/b\/[A-Za-z0-9_-]{22}/.test(page.url()), 'visiting / creates a board URL');
  await page.screenshot({ path: `${SHOTS}/desktop-light-empty.png` });
  await layout(page, 'desktop');

  await drag(page, [300, 300], [420, 360]);
  await tool(page, 'Rectangle');
  await drag(page, [500, 250], [650, 350]);
  await tool(page, 'Ellipse');
  await drag(page, [700, 250], [850, 350]);
  await tool(page, 'Arrow');
  await drag(page, [500, 450], [650, 500]);
  let all = await shapes(page);
  check(all.map((s) => s.kind).join() === 'stroke,rect,ellipse,arrow', 'all drawing tools create shapes', all.map((s) => s.kind).join());

  await page.keyboard.press('Control+z');
  check((await shapes(page)).length === 3, 'undo');
  await page.keyboard.press('Control+Shift+z');
  check((await shapes(page)).length === 4, 'redo');
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Redo' }).click();
  check((await shapes(page)).length === 4, 'undo and redo buttons');

  await page.keyboard.press('v');
  await drag(page, [500, 300], [540, 320]);
  const rect = (await shapes(page)).find((s) => s.kind === 'rect');
  check(rect.pos[0] === 540 && rect.pos[1] === 270, 'select and move', JSON.stringify(rect.pos));
  await page.keyboard.press('3');
  check((await shapes(page)).find((s) => s.kind === 'rect').color === 'orange', 'recolor selection');
  await page.screenshot({ path: `${SHOTS}/desktop-light-selected.png` });
  await page.keyboard.press('Delete');
  check((await shapes(page)).length === 3, 'delete selection');
  await page.keyboard.press('e');
  await drag(page, [680, 300], [720, 300]);
  check((await shapes(page)).length === 2, 'eraser removes a whole shape');
  await page.keyboard.press('Control+z');
  check((await shapes(page)).length === 3, 'one undo restores an erase gesture');

  // Coordinates at two zoom levels.
  await page.keyboard.press('r');
  for (const factor of [2, 0.5]) {
    const expected = await page.evaluate((factor) => {
      const s = window.__stage;
      s.setCamera({ x: 100, y: 50, zoom: factor });
      return { pos: [900 / factor + 100, 500 / factor + 50], dim: [100 / factor, 80 / factor] };
    }, factor);
    await drag(page, [900, 500], [1000, 580]);
    const last = (await shapes(page)).at(-1);
    check(JSON.stringify([last.pos, last.dim]) === JSON.stringify([expected.pos, expected.dim]), `coordinates at zoom ${factor}`, JSON.stringify(last.pos));
  }
  await page.evaluate(() => window.__stage.setCamera({ x: 0, y: 0, zoom: 1 }));
  await page.mouse.move(700, 450);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -50);
  await page.keyboard.up('Control');
  await page.waitForTimeout(100);
  const zoomed = await page.evaluate(() => window.__stage.camera.zoom);
  check(zoomed > 1, 'ctrl+wheel zooms', zoomed.toFixed(2));
  await page.keyboard.down('Space');
  const before = await page.evaluate(() => window.__stage.camera.x);
  const count = (await shapes(page)).length;
  await drag(page, [700, 450], [600, 450]);
  await page.keyboard.up('Space');
  check((await page.evaluate(() => window.__stage.camera.x)) > before && (await shapes(page)).length === count, 'space+drag pans');

  await page.getByRole('button', { name: 'Share' }).click();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check(clip === page.url().split('?')[0], 'share copies the link');
  check(await page.getByText('Anyone with this link can draw on and erase').isVisible(), 'share warns about access');
  await page.screenshot({ path: `${SHOTS}/desktop-light-share.png` });
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /Change name or color/ }).click();
  await page.getByLabel('Your name').fill('<img src=x onerror=alert(1)>');
  check((await page.locator('.topbar img').count()) === 0, 'names are not inserted as HTML');
  await page.getByLabel('Your name').fill('Jo');
  await page.keyboard.press('Enter');

  await page.goto(`${BASE}/b/short`);
  check(await page.getByText('This board link is not valid').isVisible(), 'broken link message');
  check(errors.length === 0, 'no console errors (desktop)', errors.join('|'));
  await context.close();
}

// ---- status indicator, scripted on a local board ----
{
  const { context, page } = await open({ viewport: { width: 1000, height: 700 } }, '/?demo');
  const cases = [
    [{ state: 'offline' }, 'Local preview'],
    [{ state: 'readOnly', reason: 'board-full' }, 'Board full'],
    [{ state: 'readOnly', reason: 'unsupported-version' }, 'Reload the page'],
  ];
  for (const [status, text] of cases) {
    await page.evaluate((s) => window.__board.setStatus(s), status);
    check(await page.getByText(text).first().isVisible(), `status shows "${text}"`);
  }
  const n = (await shapes(page)).length;
  await drag(page, [100, 500], [200, 550]);
  check((await shapes(page)).length === n, 'read only blocks drawing');
  await context.close();
}

// ---- phones, touch ----
for (const width of [390, 360]) {
  const { context, page, errors } = await open({ viewport: { width, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const cdp = await context.newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const swipe = async (from, to) => {
    await touch('touchStart', [from]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8]]);
    await touch('touchEnd', []);
    await page.waitForTimeout(60);
  };
  await page.screenshot({ path: `${SHOTS}/phone${width}-light-empty.png` });
  await layout(page, `${width}px`);
  const tap = (name) => page.getByRole('button', { name, exact: true }).tap();
  await swipe([60, 180], [200, 230]);
  await tap('Rectangle');
  await swipe([80, 280], [220, 360]);
  await tap('Ellipse');
  await swipe([140, 400], [280, 480]);
  await tap('Arrow');
  await swipe([80, 500], [220, 530]);
  const drawn = (await shapes(page)).map((s) => s.kind).join();
  check(drawn === 'stroke,rect,ellipse,arrow', `touch tools draw at ${width}`, drawn);
  await tap('Select and move');
  await swipe([80, 320], [100, 320]);
  check((await shapes(page)).find((s) => s.kind === 'rect')?.pos[0] === 100, `touch move at ${width}`);
  await tap('Pen');
  await touch('touchStart', [[120, 300]]);
  await touch('touchStart', [[120, 300], [220, 300]]);
  for (let i = 1; i <= 6; i++) await touch('touchMove', [[120 - i * 8, 300], [220 + i * 8, 300]]);
  await touch('touchEnd', []);
  await page.waitForTimeout(100);
  const zoom = await page.evaluate(() => window.__stage.camera.zoom);
  check(zoom > 1.5 && (await shapes(page)).length === 4, `pinch zooms without drawing at ${width}`, zoom.toFixed(2));
  await tap('Eraser');
  await page.evaluate(() => window.__stage.setCamera({ x: 0, y: 0, zoom: 1 }));
  await swipe([40, 180], [120, 210]);
  check((await shapes(page)).length === 3, `touch erase at ${width}`);
  await page.screenshot({ path: `${SHOTS}/phone${width}-light-drawn.png` });
  await page.getByRole('button', { name: 'Use dark theme' }).tap();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/phone${width}-dark-drawn.png` });
  check(errors.length === 0, `no console errors (${width})`, errors.join('|'));
  await context.close();
  const demo = await open({ viewport: { width, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, '/?demo');
  await demo.page.waitForTimeout(2500);
  await demo.page.screenshot({ path: `${SHOTS}/phone${width}-light-people.png` });
  await layout(demo.page, `${width}px with peers`);
  await demo.context.close();
}

await browser.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
