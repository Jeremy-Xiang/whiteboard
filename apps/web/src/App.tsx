import { COLORS, STROKE_SIZES, type Color, type Identity, type StrokeSize } from '@whiteboard/client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Stage, type StageSettings, type Tool } from './canvas/stage';
import { loadIdentity, openSession, recall, remember, type Session } from './session';
import type { Theme } from './theme';
import { Invite } from './ui/Invite';
import { TOOLS, Tray } from './ui/Tray';
import { TopBar } from './ui/TopBar';

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = recall('wb-theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return [
    theme,
    () => {
      const next = theme === 'light' ? 'dark' : 'light';
      remember('wb-theme', next);
      setTheme(next);
    },
  ];
}

export function App({ boardId }: { boardId: string }) {
  const [identity, setIdentity] = useState(loadIdentity);
  const [session, setSession] = useState<Session | null>(null);
  const identityRef = useRef(identity);
  identityRef.current = identity;

  useEffect(() => {
    const next = openSession(boardId, identityRef.current);
    let stopDemo: (() => void) | undefined;
    if (import.meta.env.DEV) {
      Object.assign(window, { __board: next.board });
      if (new URLSearchParams(location.search).has('demo')) {
        void import('./demo').then((m) => (stopDemo = m.runDemo(next.board as never)));
      }
    }
    setSession(next);
    return () => {
      stopDemo?.();
      void next.board.destroy();
    };
  }, [boardId]);

  const changeIdentity = (next: Identity) => {
    setIdentity(next);
    remember('wb-identity', JSON.stringify(next));
    session?.board.setIdentity(next);
  };

  return session && <BoardView session={session} identity={identity} onIdentity={changeIdentity} />;
}

function BoardView({ session, identity, onIdentity }: { session: Session; identity: Identity; onIdentity(i: Identity): void }) {
  const { board, localOnly } = session;
  const status = useSyncExternalStore(useCallback((f) => board.subscribeStatus(f), [board]), () => board.getStatus());
  const peers = useSyncExternalStore(useCallback((f) => board.subscribePeers(f), [board]), () => board.getPeers());
  const shapes = useSyncExternalStore(useCallback((f) => board.subscribe(f), [board]), () => board.getShapes());

  const [theme, toggleTheme] = useTheme();
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState<Color>(identity.color);
  const [size, setSize] = useState<StrokeSize>('m');
  const [zoom, setZoom] = useState(1);
  const [notice, setNotice] = useState('');

  const host = useRef<HTMLElement>(null);
  const field = useRef<HTMLCanvasElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const top = useRef<HTMLCanvasElement>(null);
  const stage = useRef<Stage>(null);
  const settings: StageSettings = { tool, color, size, theme };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    const next = new Stage(host.current!, field.current!, base.current!, top.current!, board, settingsRef.current, {
      zoom: setZoom,
      notice: setNotice,
    });
    stage.current = next;
    if (import.meta.env.DEV) Object.assign(window, { __stage: next });
    return () => next.destroy();
  }, [board]);

  useEffect(() => stage.current?.update(settingsRef.current), [tool, color, size, theme]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('input, textarea')) return;
      const s = stage.current;
      const key = e.key.toLowerCase();
      if (e.metaKey || e.ctrlKey) {
        if (key === 'z') e.shiftKey ? board.redo() : board.undo();
        else if (key === 'y') board.redo();
        else return;
        e.preventDefault();
        return;
      }
      if (e.altKey) return;
      const chosen = TOOLS.find((t) => t.key.toLowerCase() === key);
      if (chosen) setTool(chosen.tool);
      else if (COLORS[Number(key) - 1]) setColor(COLORS[Number(key) - 1]!);
      else if (key === '[' || key === ']') {
        const step = key === '[' ? -1 : 1;
        setSize((now) => STROKE_SIZES[Math.min(2, Math.max(0, STROKE_SIZES.indexOf(now) + step))]!);
      } else if (e.code === 'Space') {
        if (target.closest('button')) return;
        s?.setSpace(true);
      } else if (key === 'delete' || key === 'backspace') s?.deleteSelected();
      else if (key === 'escape') s?.cancel();
      else if (key === '+' || key === '=') s?.zoomBy(1.25);
      else if (key === '-') s?.zoomBy(0.8);
      else if (key === '0') s?.home();
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', down);
    return () => removeEventListener('keydown', down);
  }, [board]);

  return (
    <div className="app" style={{ '--pen': `var(--ink-${color})` } as React.CSSProperties}>
      <main className="board" ref={host} aria-label="Drawing canvas">
        <canvas ref={field} className="field" />
        <canvas ref={base} />
        <canvas ref={top} />
      </main>

      <TopBar
        status={status}
        localOnly={localOnly}
        full={board.isFull()}
        peers={peers}
        identity={identity}
        theme={theme}
        onIdentity={onIdentity}
        onTheme={toggleTheme}
        onRetry={() => board.reconnect()}
      />

      {shapes.length === 0 && !peers.some((p) => p.draft) && (
        <Invite />
      )}

      <div className="history card" role="group" aria-label="History">
        {/* Re-rendered on every shape change, which is when these can flip. */}
        <button className="icon" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!board.canUndo()} onClick={() => board.undo()}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 7L4 12l5 5M4 12h11a5 5 0 0 1 0 10" transform="translate(0 -2)" />
          </svg>
        </button>
        <button className="icon" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!board.canRedo()} onClick={() => board.redo()}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15 7l5 5-5 5M20 12H9a5 5 0 0 0 0 10" transform="translate(0 -2)" />
          </svg>
        </button>
      </div>

      <div className="zoom card" role="group" aria-label="Zoom">
        <button className="icon zoom-step" aria-label="Zoom out" onClick={() => stage.current?.zoomBy(0.8)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 12h14" />
          </svg>
        </button>
        <button className="percent" title="Fit drawing (0)" aria-label={`Zoom ${Math.round(zoom * 100)}%. Fit drawing`} onClick={() => stage.current?.home()}>
          {Math.round(zoom * 100)}%
        </button>
        <button className="icon zoom-step" aria-label="Zoom in" onClick={() => stage.current?.zoomBy(1.25)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 12h14M12 5v14" />
          </svg>
        </button>
      </div>

      <p className="notice" role="alert">
        {notice}
      </p>

      <Tray tool={tool} color={color} size={size} onTool={setTool} onColor={setColor} onSize={setSize} />
    </div>
  );
}
