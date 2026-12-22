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

const GLYPHS: Record<Exclude<Tool, 'eraser'>, string> = {
  select: 'M16 46l0 20 5-5 4 9 4-2-4-8 7 0z',
  pen: 'M15 66c2-14 7-18 9-10s6 6 10-8',
  rect: 'M15 50h18v15h-18z',
  ellipse: 'M24 49a9.5 8.5 0 1 0 .1 0z',
  arrow: 'M16 66l16-16M21 49h12v12',
};

/** A marker standing in the tray. Its tip and collar take the current ink. */
function Marker({ tool }: { tool: Tool }) {
  if (tool === 'eraser') {
    return (
      <svg viewBox="0 0 48 100" aria-hidden="true">
        <rect className="felt" x="7" y="34" width="34" height="14" rx="3" />
        <path className="eraser-body" d="M6 46h36v54H6z" />
        <path className="eraser-grip" d="M13 62h22M13 70h22" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 48 100" aria-hidden="true">
      <path className="tip" d={tool === 'select' ? 'M19 22a5 7 0 0 1 10 0z' : 'M20 22v-9l8-7v16z'} />
      <path className="neck" d="M16 22h16l3 10H13z" />
      <rect className="barrel" x="9" y="32" width="30" height="80" rx="4" />
      <rect className="collar" x="9" y="34" width="30" height="7" />
      <path className="shine" d="M14 45v55" />
      <path className="glyph" d={GLYPHS[tool]} />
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
            <Marker tool={tool} />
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
