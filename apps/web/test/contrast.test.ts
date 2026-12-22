import { COLORS } from '@whiteboard/client';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOARD_BG, INK } from '../src/theme';

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const [light, dark] = [css.slice(css.indexOf(':root {')), css.slice(css.indexOf(":root[data-theme='dark']"))];
const token = (block: string, name: string) => new RegExp(`--${name}: (#[0-9a-f]{6})`).exec(block)![1]!;

describe('WCAG AA text contrast', () => {
  for (const [theme, block] of [['light', light], ['dark', dark]] as const) {
    it(theme, () => {
      for (const fg of ['text', 'soft']) {
        for (const bg of ['card', 'board']) expect(contrast(token(block, fg), token(block, bg))).toBeGreaterThanOrEqual(4.5);
      }
      for (const color of COLORS) {
        // Names on ink: avatars, cursor tags, the Share button.
        expect(contrast(token(block, 'on-ink'), token(block, `ink-${color}`)), color).toBeGreaterThanOrEqual(4.5);
        expect(token(block, `ink-${color}`)).toBe(INK[theme][color]);
      }
      expect(token(block, 'board')).toBe(BOARD_BG[theme]);
    });
  }
});
