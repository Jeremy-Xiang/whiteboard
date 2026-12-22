import { COLORS, STROKE_SIZES, type Color, type StrokeSize } from '@whiteboard/client';
import type { Tool } from '../canvas/stage';
import { COLOR_NAMES, SIZE_NAMES } from '../theme';

export const TOOLS: { tool: Tool; label: string; key: string }[] = [
  { tool: 'select', label: 'Select and move', key: 'V' },
  { tool: 'pen', label: 'Pen', key: 'P' },
  { tool: 'rect', label: 'Rectangle', key: 'R' },
  { tool: 'ellipse', label: 'Ellipse', key: 'O' },
  { tool: 'arrow', label: 'Arrow', key: 'A' },
  { tool: 'eraser', label: 'Eraser', key: 'E' },
];

const GLYPHS: Record<Tool, string> = {
  select: 'M6 4l0 15 4.2-3.8 2.8 6 2.6-1.2-2.8-5.9 5.4-.3z',
  pen: 'M4 19c1.5-9 4.5-12 6-6s4 5 6.5-4.5s2.5-3 3.5-2.5',
  rect: 'M5 6.5h14v11h-14z',
  ellipse: 'M12 5.5c4.400 0 8 2.900 8 6.5s-3.600 6.5-8 6.5-8-2.900-8-6.5 3.600-6.5 8-6.5z',
  arrow: 'M5 19l14-14M9 5h10v10',
  eraser: 'M8.5 19.5l-4.5-4.5 10-10 6 6-8.5 8.5zM9.5 9.5l6 6M11.5 19.5h8.5',
};

function Glyph({ tool }: { tool: Tool }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={GLYPHS[tool]} />
    </svg>
  );
}

export function Tray(props: {
  tool: Tool;
  color: Color;
  size: StrokeSize;
  onTool(tool: Tool): void;
  onColor(color: Color): void;
  onSize(size: StrokeSize): void;
}) {
  return (
    <div className="tray" role="toolbar" aria-label="Drawing tools">
      <div className="markers">
        {TOOLS.map(({ tool, label, key }) => (
          <button
            key={tool}
            className={`marker marker-${tool}`}
            aria-label={label}
            aria-pressed={props.tool === tool}
            aria-keyshortcuts={key}
            onClick={() => props.onTool(tool)}
          >
            <Glyph tool={tool} />
            <span className="tip-label" aria-hidden="true">
              {label} <kbd>{key}</kbd>
            </span>
          </button>
        ))}
      </div>
      <div className="ledge">
        <div className="inks" role="group" aria-label="Ink color">
          {COLORS.map((color, i) => (
            <button
              key={color}
              className="ink"
              style={{ '--swatch': `var(--ink-${color})` } as React.CSSProperties}
              aria-label={`${COLOR_NAMES[color]} ink`}
              aria-pressed={props.color === color}
              title={`${COLOR_NAMES[color]} (${i + 1})`}
              onClick={() => props.onColor(color)}
            />
          ))}
        </div>
        <div className="sizes" role="group" aria-label="Line width">
          {STROKE_SIZES.map((size) => (
            <button
              key={size}
              className={`width width-${size}`}
              aria-label={`${SIZE_NAMES[size]} line`}
              aria-pressed={props.size === size}
              title={`${SIZE_NAMES[size]} ([ and ])`}
              onClick={() => props.onSize(size)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
