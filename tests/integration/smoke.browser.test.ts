import { chromium, type Browser } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { DevServer } from './server';

const server = new DevServer();
let browser: Browser;

beforeAll(async () => {
  await server.start();
  // Set WHITEBOARD_CHROMIUM to use a preinstalled browser.
  browser = await chromium.launch({ executablePath: process.env.WHITEBOARD_CHROMIUM || undefined });
});

afterAll(async () => {
  await browser?.close();
  await server.dispose();
});

it('a headless browser loads the page on / and on a board route', async () => {
  const page = await browser.newPage();
  for (const path of ['/', '/b/abcdefghijklmnopqrstuv']) {
    const response = await page.goto(server.http + path);
    expect(response!.status()).toBe(200);
    expect(await page.title()).toBe('whiteboard');
  }
  expect(await page.evaluate(() => fetch('/api/health').then((r) => r.json()))).toEqual({ ok: true, protocol: 1 });
});
