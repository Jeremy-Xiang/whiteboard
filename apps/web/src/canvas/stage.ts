import type { Board, LocalDraft } from '@whiteboard/client';
import { LIMITS, randomId, type Color, type Shape, type StrokeSize, type Vec2 } from '@whiteboard/client';
import { INK, type Theme } from '../theme';
import { bounds, constrain, draftToShape, hits, pick, toBoard, toScreen, zoomAt, type Box, type Camera } from './geometry';
import { dotGap, Field, type Bloom } from './field';
import { drawCursor, drawDraft, drawShape, drawWet } from './render';

export type Tool = 'select' | 'pen' | 'rect' | 'ellipse' | 'arrow' | 'eraser';

export interface StageSettings {
  tool: Tool;
  color: Color;
  size: StrokeSize;
  theme: Theme;
}

export interface StageEvents {
  zoom(zoom: number): void;
  notice(message: string): void;
}

type Action =
  | { type: 'draw'; pointer: number; draft: LocalDraft }
  | { type: 'move'; pointer: number; shape: Shape; from: Vec2; offset: Vec2 }
  | { type: 'erase'; pointer: number; ids: Set<string>; last: Vec2 }
  | { type: 'pan'; pointer: number; last: Vec2 }
  | { type: 'pinch'; ids: [number, number] };

/** How long fresh ink stays wet. */
const DRY_MS = 1100;

/** The canvas: camera, pointer gestures and drawing. React only hosts it. */
export class Stage {
  camera: Camera = { x: 0, y: 0, zoom: 1 };
  private settings: StageSettings;
  private action: Action | null = null;
  private selected: string | null = null;
  /** False until the first drawing has been brought into view, or the user touches the canvas. */
  private framed = false;
  private pointers = new Map<number, Vec2>();
  private penDown = false;
  private space = false;
  private cursor: Vec2 | null = null;
  private eased = new Map<string, Vec2>();
  private boxes = new WeakMap<Shape, Box>();
  private width = 0;
  private height = 0;
  private dirtyBase = true;
  private frame = 0;
  private readonly cleanup: (() => void)[] = [];
  private readonly canvases: HTMLCanvasElement[];
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** Time spent in the last full redraw, for the performance script. */
  lastDrawMs = 0;
  private readonly field: Field;
  /** Shapes whose ink is still drying, by ID, with the time they landed. */
  private wet = new Map<string, number>();
  private known: Set<string>;
  /** Peers who have not yet shown where they are; they ripple in once they do. */
  private arrived = new Set<string>();

  constructor(
    private readonly host: HTMLElement,
    fieldCanvas: HTMLCanvasElement,
    private readonly base: HTMLCanvasElement,
    private readonly top: HTMLCanvasElement,
    private readonly board: Board,
    settings: StageSettings,
    private readonly events: StageEvents,
  ) {
    this.settings = settings;
    this.field = new Field(fieldCanvas);
    this.canvases = [base, top];
    this.known = new Set(board.getShapes().map((s) => s.id));
    const listen = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement | Window,
      type: K,
      handler: (e: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, handler as EventListener, options);
      this.cleanup.push(() => target.removeEventListener(type, handler as EventListener, options));
    };
    listen(host, 'pointerdown', (e) => this.down(e));
    listen(host, 'pointermove', (e) => this.move(e));
    listen(host, 'pointerup', (e) => this.up(e));
    listen(host, 'pointercancel', (e) => this.up(e, true));
    listen(host, 'pointerleave', () => {
      if (!this.action) this.setCursor(null);
    });
    // Stops the browser seeing a swipe here as a fling, which would swallow the next tap on a tool.
    listen(host, 'touchstart', (e) => e.preventDefault(), { passive: false });
    listen(host, 'wheel', (e) => this.wheel(e), { passive: false });
    listen(host, 'contextmenu', (e) => e.preventDefault());
    listen(window, 'keyup', (e) => {
      if (e.code === 'Space') this.setSpace(false);
    });
    listen(window, 'blur', () => this.setSpace(false));

    const observer = new ResizeObserver(() => this.resize());
    observer.observe(host);
    this.cleanup.push(() => observer.disconnect());
    this.cleanup.push(
      board.subscribe(() => {
        if (this.selected && !this.shape(this.selected)) this.selected = null;
        this.frameOnce();
        this.landed();
        this.invalidate(true);
      }),
      board.subscribePeers(() => this.invalidate()),
    );
    void document.fonts?.ready.then(() => this.invalidate());
    this.resize();
    this.frameOnce();
    host.dataset.tool = settings.tool;
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    for (const fn of this.cleanup) fn();
  }

  update(next: StageSettings): void {
    const previous = this.settings;
    this.settings = next;
    if (next.tool !== previous.tool) {
      this.cancel();
      if (next.tool !== 'select') this.selected = null;
      this.host.dataset.tool = next.tool;
    } else if (this.selected) {
      // With a shape selected, picking an ink or width restyles it.
      if (next.color !== previous.color) this.board.updateShape(this.selected, { color: next.color });
      if (next.size !== previous.size) this.board.updateShape(this.selected, { size: next.size });
    }
    this.invalidate(true);
  }

  setSpace(on: boolean): void {
    this.space = on;
    this.host.toggleAttribute('data-panning', on);
  }

  deleteSelected(): void {
    if (!this.selected) return;
    this.board.deleteShapes([this.selected]);
    this.selected = null;
    this.invalidate();
  }

  /** Escape: drop the gesture in progress and the selection. */
  cancel(): void {
    this.action = null;
    this.selected = null;
    this.publish();
    this.invalidate(true);
  }

  zoomBy(factor: number): void {
    this.setCamera(zoomAt(this.camera, this.width / 2, this.height / 2, this.camera.zoom * factor));
  }

  /** Back to 100%, centered on the drawing if there is one. */
  home(): void {
    const shapes = this.board.getShapes();
    if (!shapes.length) return this.setCamera({ x: 0, y: 0, zoom: 1 });
    const all = shapes.map((s) => this.box(s));
    const x1 = Math.min(...all.map((b) => b.x1));
    const y1 = Math.min(...all.map((b) => b.y1));
    const x2 = Math.max(...all.map((b) => b.x2));
    const y2 = Math.max(...all.map((b) => b.y2));
    const zoom = Math.max(0.1, Math.min(1, this.width / (x2 - x1 + 80), this.height / (y2 - y1 + 240)));
    this.setCamera({ x: (x1 + x2) / 2 - this.width / 2 / zoom, y: (y1 + y2) / 2 - this.height / 2 / zoom, zoom });
  }

  /** Someone opening a shared link on a smaller screen should still see the drawing. */
  private frameOnce(): void {
    const shapes = this.board.getShapes();
    if (this.framed || !shapes.length) return;
    this.framed = true;
    const { x, y, zoom } = this.camera;
    const hidden = shapes.some((shape) => {
      const box = this.box(shape);
      return box.x1 < x || box.y1 < y || box.x2 > x + this.width / zoom || box.y2 > y + this.height / zoom;
    });
    if (hidden) this.home();
  }

  setCamera(camera: Camera): void {
    this.camera = camera;
    this.events.zoom(camera.zoom);
    this.invalidate(true);
  }

  /** New ink ripples the paper and stays wet for a moment. A whole board loading at once does neither. */
  private landed(): void {
    const shapes = this.board.getShapes();
    const fresh = shapes.filter((s) => !this.known.has(s.id));
    this.known = new Set(shapes.map((s) => s.id));
    if (this.reducedMotion || !fresh.length || fresh.length > 6) return;
    const now = performance.now();
    for (const shape of fresh) {
      this.wet.set(shape.id, now);
      let at: Vec2;
      if ('dim' in shape) at = [shape.pos[0] + shape.dim[0] / 2, shape.pos[1] + shape.dim[1] / 2];
      else {
        const p = shape.points;
        const step = shape.kind === 'stroke' ? 3 : 2;
        at = [shape.pos[0] + p[p.length - step]!, shape.pos[1] + p[p.length - step + 1]!];
      }
      this.field.ripple(at, INK[this.settings.theme][shape.color]);
    }
  }

  private shape(id: string): Shape | undefined {
    return this.board.getShapes().find((s) => s.id === id);
  }

  private box(shape: Shape): Box {
    let box = this.boxes.get(shape);
    if (!box) this.boxes.set(shape, (box = bounds(shape)));
    return box;
  }

  private local(e: { clientX: number; clientY: number }): Vec2 {
    const rect = this.host.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  private point(e: { clientX: number; clientY: number }): Vec2 {
    return toBoard(this.camera, ...this.local(e));
  }

  private setCursor(cursor: Vec2 | null): void {
    this.cursor = cursor;
    this.publish();
    this.invalidate();
  }

  private publish(): void {
    const draft = this.action?.type === 'draw' ? this.action.draft : null;
    this.board.setPresence({ cursor: this.cursor, draft: draft && { ...draft, points: draft.points.slice() } });
  }

  private down(e: PointerEvent): void {
    if (e.pointerType === 'pen') this.penDown = true;
    else if (e.pointerType === 'touch' && this.penDown) return; // resting palm
    this.framed = true;
    this.host.setPointerCapture(e.pointerId);
    const screen = this.local(e);
    this.pointers.set(e.pointerId, screen);

    if (e.pointerType === 'touch' && this.pointers.size === 2) {
      // A second finger turns the gesture into pan and zoom; the first is dropped.
      this.action = { type: 'pinch', ids: [...this.pointers.keys()] as [number, number] };
      this.publish();
      this.invalidate(true);
      return;
    }
    if (this.action) return;

    const pointer = e.pointerId;
    if (e.button === 1 || e.button === 2 || this.space) {
      this.action = { type: 'pan', pointer, last: screen };
      return;
    }
    const at = toBoard(this.camera, ...screen);
    const { tool, color, size } = this.settings;

    if (tool === 'select') {
      const hit = pick(this.board.getShapes(), at, 8 / this.camera.zoom);
      this.selected = hit?.id ?? null;
      this.action = hit
        ? { type: 'move', pointer, shape: hit, from: at, offset: [0, 0] }
        : { type: 'pan', pointer, last: screen };
      this.invalidate(true);
      return;
    }
    const status = this.board.getStatus();
    if (tool === 'eraser') {
      this.action = { type: 'erase', pointer, ids: new Set(), last: at };
      this.erase(at);
      return;
    }
    if (status.state === 'readOnly' || this.board.isFull()) {
      this.events.notice(
        status.state === 'readOnly' && status.reason !== 'board-full'
          ? 'This board is read only right now.'
          : 'The board is full. Erase something to keep drawing.',
      );
      return;
    }
    const points = tool === 'pen' ? [...at, this.pressure(e)] : [...at, ...at];
    this.action = { type: 'draw', pointer, draft: { id: randomId(), kind: tool === 'pen' ? 'stroke' : tool, color, size, points } };
    this.publish();
    this.invalidate();
  }

  private pressure(e: PointerEvent): number {
    // 0.5 everywhere means "no real pressure"; the renderer then simulates it.
    return e.pointerType === 'pen' && e.pressure > 0 ? Math.round(e.pressure * 100) / 100 : 0.5;
  }

  private move(e: PointerEvent): void {
    const screen = this.local(e);
    const at = toBoard(this.camera, ...screen);
    const action = this.action;
    const before = this.pointers.get(e.pointerId);
    if (before) this.pointers.set(e.pointerId, screen);

    if (action?.type === 'pinch') {
      if (!before || !action.ids.includes(e.pointerId)) return;
      const other = this.pointers.get(action.ids[action.ids[0] === e.pointerId ? 1 : 0]);
      if (!other) return;
      const mid = (p: Vec2): Vec2 => [(p[0] + other[0]) / 2, (p[1] + other[1]) / 2];
      const span = (p: Vec2) => Math.hypot(p[0] - other[0], p[1] - other[1]) || 1;
      const from = mid(before);
      const to = mid(screen);
      const zoomed = zoomAt(this.camera, from[0], from[1], (this.camera.zoom * span(screen)) / span(before));
      this.setCamera({ ...zoomed, x: zoomed.x - (to[0] - from[0]) / zoomed.zoom, y: zoomed.y - (to[1] - from[1]) / zoomed.zoom });
      return;
    }
    if (action && action.pointer !== e.pointerId) return;
    this.cursor = at;
    if (!action) this.invalidate();

    if (action?.type === 'pan') {
      const [lx, ly] = action.last;
      action.last = screen;
      this.setCamera({ ...this.camera, x: this.camera.x - (screen[0] - lx) / this.camera.zoom, y: this.camera.y - (screen[1] - ly) / this.camera.zoom });
      return;
    }
    if (action?.type === 'draw') {
      const draft = action.draft;
      if (draft.kind === 'stroke') {
        const samples = e.getCoalescedEvents?.() ?? [];
        for (const sample of samples.length ? samples : [e]) this.extend(action, this.point(sample), this.pressure(sample));
      } else {
        const start: Vec2 = [draft.points[0]!, draft.points[1]!];
        draft.points = [...start, ...(e.shiftKey ? constrain(draft.kind, start, at) : at)];
      }
      this.invalidate();
    } else if (action?.type === 'move') {
      action.offset = [at[0] - action.from[0], at[1] - action.from[1]];
      this.invalidate();
    } else if (action?.type === 'erase') {
      // Sample along the path so a fast swipe does not skip over thin lines.
      const [ax, ay] = action.last;
      const steps = Math.min(64, Math.ceil((Math.hypot(at[0] - ax, at[1] - ay) * this.camera.zoom) / 6) || 1);
      for (let i = 1; i <= steps; i++) this.erase([ax + ((at[0] - ax) * i) / steps, ay + ((at[1] - ay) * i) / steps]);
      action.last = at;
    }
    this.publish();
  }

  private extend(action: Extract<Action, { type: 'draw' }>, at: Vec2, pressure: number): void {
    const points = action.draft.points;
    const n = points.length;
    if (Math.hypot(at[0] - points[n - 3]!, at[1] - points[n - 2]!) * this.camera.zoom < 1) return;
    points.push(at[0], at[1], pressure);
    if (points.length >= LIMITS.maxStrokePoints * 3) {
      // Commit this piece and carry on from its last point.
      this.commit(action.draft);
      action.draft = { ...action.draft, id: randomId(), points: points.slice(-3) };
    }
  }

  private erase(at: Vec2): void {
    const action = this.action;
    if (action?.type !== 'erase') return;
    let changed = false;
    for (const shape of this.board.getShapes()) {
      if (!action.ids.has(shape.id) && hits(shape, at, 10 / this.camera.zoom)) {
        action.ids.add(shape.id);
        changed = true;
      }
    }
    this.invalidate(changed);
  }

  private commit(draft: LocalDraft): void {
    const result = this.board.addShape(draftToShape(draft));
    if (!result.ok) {
      this.events.notice(
        result.reason === 'board-full' ? 'The board is full. Erase something to keep drawing.' : 'That shape could not be added.',
      );
    }
  }

  private up(e: PointerEvent, cancelled = false): void {
    if (e.pointerType === 'pen') this.penDown = false;
    if (!this.pointers.delete(e.pointerId)) return;
    const action = this.action;
    if (!action) return;
    if (action.type === 'pinch') {
      if (action.ids.includes(e.pointerId)) this.action = null;
      return;
    }
    if (action.pointer !== e.pointerId) return;
    this.action = null;

    if (!cancelled) {
      if (action.type === 'draw') {
        const p = action.draft.points;
        const tiny = action.draft.kind !== 'stroke' && Math.hypot(p[2]! - p[0]!, p[3]! - p[1]!) * this.camera.zoom < 4;
        if (!tiny) this.commit(action.draft);
      } else if (action.type === 'move' && Math.hypot(...action.offset) * this.camera.zoom >= 2) {
        const now = this.shape(action.shape.id);
        if (now) this.board.updateShape(now.id, { pos: [now.pos[0] + action.offset[0], now.pos[1] + action.offset[1]] });
      } else if (action.type === 'erase' && action.ids.size) {
        this.board.deleteShapes([...action.ids]);
      }
    }
    if (e.pointerType === 'touch') this.cursor = null;
    this.publish();
    this.invalidate(true);
  }

  private wheel(e: WheelEvent): void {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey || e.metaKey) {
      const delta = Math.max(-60, Math.min(60, e.deltaY * unit));
      this.setCamera(zoomAt(this.camera, ...this.local(e), this.camera.zoom * Math.exp(-delta / 200)));
    } else {
      const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit;
      const dy = (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit;
      this.setCamera({ ...this.camera, x: this.camera.x + dx / this.camera.zoom, y: this.camera.y + dy / this.camera.zoom });
    }
  }

  private resize(): void {
    const { width, height } = this.host.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    this.width = width;
    this.height = height;
    for (const canvas of this.canvases) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    this.invalidate(true);
  }

  invalidate(base = false): void {
    this.dirtyBase ||= base;
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private prepare(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
    const ctx = canvas.getContext('2d')!;
    const ratio = window.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const { x, y, zoom } = this.camera;
    ctx.setTransform(ratio * zoom, 0, 0, ratio * zoom, -x * zoom * ratio, -y * zoom * ratio);
    return ctx;
  }

  private draw(): void {
    const { theme } = this.settings;
    const action = this.action;
    const shapes = this.board.getShapes();

    if (this.dirtyBase) {
      const started = performance.now();
      this.dirtyBase = false;
      const { x, y, zoom } = this.camera;
      const gap = dotGap(zoom);
      this.host.style.backgroundSize = `${gap}px ${gap}px`;
      this.host.style.backgroundPosition = `${-x * zoom - gap / 2}px ${-y * zoom - gap / 2}px`;
      const ctx = this.prepare(this.base);
      const right = x + this.width / zoom;
      const bottom = y + this.height / zoom;
      for (const shape of shapes) {
        if (action?.type === 'move' && action.shape.id === shape.id) continue;
        const box = this.box(shape);
        if (box.x2 < x || box.y2 < y || box.x1 > right || box.y1 > bottom) continue;
        ctx.globalAlpha = action?.type === 'erase' && action.ids.has(shape.id) ? 0.18 : 1;
        drawShape(ctx, shape, theme);
      }
      this.lastDrawMs = performance.now() - started;
    }

    const ctx = this.prepare(this.top);
    const peers = this.board.getPeers();
    const now = performance.now();
    let moving = false;
    if (this.wet.size) {
      for (const [id, landed] of this.wet) {
        const age = (now - landed) / DRY_MS;
        const shape = age < 1 && !(action?.type === 'move' && action.shape.id === id) ? this.shape(id) : undefined;
        if (!shape) this.wet.delete(id);
        else drawWet(ctx, shape, theme, (1 - age) ** 2, this.camera.zoom);
      }
      moving = this.wet.size > 0;
    }
    const ids = new Set(peers.some((p) => p.draft) ? shapes.map((s) => s.id) : []);
    for (const peer of peers) if (peer.draft && !ids.has(peer.draft.id)) drawDraft(ctx, peer.draft, theme);
    if (action?.type === 'draw') drawDraft(ctx, action.draft, theme);
    if (action?.type === 'move') drawShape(ctx, action.shape, theme, action.offset);

    const ratio = window.devicePixelRatio || 1;
    const selected = this.selected ? this.shape(this.selected) : undefined;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (selected) {
      const box = this.box(selected);
      const [ox, oy] = action?.type === 'move' ? action.offset : [0, 0];
      const [x1, y1] = toScreen(this.camera, box.x1 + ox, box.y1 + oy);
      const [x2, y2] = toScreen(this.camera, box.x2 + ox, box.y2 + oy);
      ctx.strokeStyle = theme === 'light' ? '#1f5fd6' : '#85b6ff';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 5]);
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.setLineDash([]);
    }

    const blooms: Bloom[] = [];
    const inks = INK[theme];
    const { tool } = this.settings;
    const drawing = action?.type === 'draw';
    if (this.cursor && (drawing || (!action && (tool === 'pen' || tool === 'rect' || tool === 'ellipse' || tool === 'arrow')))) {
      blooms.push({ at: toScreen(this.camera, ...this.cursor), color: inks[this.settings.color], reach: drawing ? 132 : 104 });
    }
    const present = new Set<string>();
    for (const peer of peers) {
      if (!peer.cursor) continue;
      present.add(peer.peerId);
      // Cursors arrive about ten times a second; glide between positions.
      let [x, y] = this.eased.get(peer.peerId) ?? peer.cursor;
      const k = this.reducedMotion ? 1 : 0.35;
      x += (peer.cursor[0] - x) * k;
      y += (peer.cursor[1] - y) * k;
      if (Math.hypot(peer.cursor[0] - x, peer.cursor[1] - y) * this.camera.zoom > 0.5) moving = true;
      this.eased.set(peer.peerId, [x, y]);
      const at = toScreen(this.camera, x, y);
      if (!this.arrived.has(peer.peerId)) {
        // The first time someone shows where they are, the paper carries it outward.
        this.arrived.add(peer.peerId);
        if (!this.reducedMotion) this.field.ripple(peer.cursor, inks[peer.color], 460, 1500);
      }
      // While they draw, the paper takes the ink in their hand; otherwise their own color.
      blooms.push({ at, color: inks[peer.draft?.color ?? peer.color], reach: peer.draft ? 150 : 118 });
      drawCursor(ctx, at, peer, theme);
    }
    for (const id of this.eased.keys()) if (!present.has(id)) this.eased.delete(id);
    if (this.arrived.size > peers.length) {
      const here = new Set(peers.map((p) => p.peerId));
      for (const id of this.arrived) if (!here.has(id)) this.arrived.delete(id);
    }
    if (this.field.draw(this.camera, this.width, this.height, blooms, now)) moving = true;
    if (moving) this.invalidate();
  }
}
