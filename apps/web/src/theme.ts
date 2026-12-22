import type { Color, StrokeSize } from '@whiteboard/protocol';

export type Theme = 'light' | 'dark';

/** Canvas inks per theme. The same values are mirrored as CSS variables in styles.css. */
export const INK: Record<Theme, Record<Color, string>> = {
  light: { ink: '#1b2330', red: '#cc2438', orange: '#ad5300', green: '#0b7a52', blue: '#1f5fd6', purple: '#7b3fc4' },
  dark: { ink: '#eef3ee', red: '#ff8a8f', orange: '#ffb257', green: '#63dba4', blue: '#85b6ff', purple: '#c9a2ff' },
};

export const BOARD_BG: Record<Theme, string> = { light: '#f7f9f8', dark: '#1d2a2e' };

export const COLOR_NAMES: Record<Color, string> = {
  ink: 'Ink', red: 'Red', orange: 'Orange', green: 'Green', blue: 'Blue', purple: 'Purple',
};

/** Freehand diameter and outline width, in board units. */
export const PEN_WIDTH: Record<StrokeSize, number> = { s: 4, m: 8, l: 18 };
export const LINE_WIDTH: Record<StrokeSize, number> = { s: 2.5, m: 4.5, l: 9 };

export const SIZE_NAMES: Record<StrokeSize, string> = { s: 'Thin', m: 'Medium', l: 'Thick' };
