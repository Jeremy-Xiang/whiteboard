import type { Color, StrokeSize } from '@whiteboard/protocol';

export type Theme = 'light' | 'dark';

/** Canvas inks per theme. The same values are mirrored as CSS variables in styles.css. */
export const INK: Record<Theme, Record<Color, string>> = {
  light: { ink: '#1a2138', red: '#c9243f', orange: '#a85400', green: '#0a7a55', blue: '#2457d6', purple: '#7a3cc6' },
  dark: { ink: '#eef1fa', red: '#ff8a94', orange: '#ffb35c', green: '#5fdca6', blue: '#8fb4ff', purple: '#c8a4ff' },
};

export const BOARD_BG: Record<Theme, string> = { light: '#f4f5f9', dark: '#141a2e' };
/** The ring that lifts a peer's bead off the ink beneath it, and the text set on ink. */
export const PAPER: Record<Theme, string> = { light: '#ffffff', dark: '#141a2e' };
export const ON_INK: Record<Theme, string> = { light: '#ffffff', dark: '#121728' };

export const COLOR_NAMES: Record<Color, string> = {
  ink: 'Ink', red: 'Red', orange: 'Orange', green: 'Green', blue: 'Blue', purple: 'Purple',
};

/** Freehand diameter and outline width, in board units. */
export const PEN_WIDTH: Record<StrokeSize, number> = { s: 4, m: 8, l: 18 };
export const LINE_WIDTH: Record<StrokeSize, number> = { s: 2.5, m: 4.5, l: 9 };

export const SIZE_NAMES: Record<StrokeSize, string> = { s: 'Thin', m: 'Medium', l: 'Thick' };
