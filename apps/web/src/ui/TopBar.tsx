import { COLORS, type Identity, type Peer, type Status } from '@whiteboard/client';
import { useEffect, useRef, useState } from 'react';
import { COLOR_NAMES, type Theme } from '../theme';

export function describeStatus(status: Status, localOnly: boolean, full = false): { tone: string; text: string } {
  if (status.state === 'readOnly') {
    const text = {
      'board-full': 'Board full. Erase to make room.',
      'unsupported-version': 'Out of date. Reload the page.',
      'message-too-large': 'Change too large to send.',
      'bad-board-id': 'This board link is not valid.',
    }[status.reason];
    return { tone: 'stopped', text };
  }
  if (full) return { tone: 'stopped', text: 'Board full. Erase to make room.' };
  if (localOnly) return { tone: 'local', text: 'Local preview, not saved' };
  if (status.state === 'offline') {
    const text =
      status.reason === 'room-full'
        ? 'Board is crowded. Retrying.'
        : status.reason === 'rate-limited'
          ? 'Slowing down. Retrying.'
          : 'Offline. Changes kept here.';
    return { tone: 'offline', text };
  }
  if (status.state === 'saved') return { tone: 'saved', text: 'Saved' };
  return { tone: 'syncing', text: status.state === 'syncing' ? 'Saving…' : 'Connecting…' };
}

const swatch = (color: string) => ({ '--swatch': `var(--ink-${color})` }) as React.CSSProperties;

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      ref.current?.querySelector('button')?.focus();
    };
    addEventListener('pointerdown', away, true);
    addEventListener('keydown', escape);
    return () => {
      removeEventListener('pointerdown', away, true);
      removeEventListener('keydown', escape);
    };
  }, [open]);
  return { open, setOpen, ref };
}

function Me({ identity, onChange }: { identity: Identity; onChange(identity: Identity): void }) {
  const { open, setOpen, ref } = usePopover();
  const [name, setName] = useState(identity.name);
  return (
    <div className="pop-anchor" ref={ref}>
      <button
        className="me chip"
        style={swatch(identity.color)}
        aria-label={`You are ${identity.name}. Change name or color`}
        aria-expanded={open}
        onClick={() => {
          setName(identity.name);
          setOpen(!open);
        }}
      >
        <span className="face">{[...identity.name][0]?.toUpperCase()}</span>
        <span className="me-name">{identity.name}</span>
      </button>
      {open && (
        <div className="popover">
          <label>
            Your name
            <input
              value={name}
              maxLength={32}
              autoFocus
              onChange={(e) => {
                setName(e.target.value);
                const trimmed = e.target.value.trim();
                if (trimmed) onChange({ ...identity, name: trimmed });
              }}
              onKeyDown={(e) => e.key === 'Enter' && setOpen(false)}
            />
          </label>
          <div className="inks" role="group" aria-label="Your color">
            {COLORS.map((color) => (
              <button
                key={color}
                className="ink"
                style={swatch(color)}
                aria-label={COLOR_NAMES[color]}
                aria-pressed={identity.color === color}
                onClick={() => onChange({ ...identity, color })}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Share() {
  const { open, setOpen, ref } = usePopover();
  const [copied, setCopied] = useState(true);
  const link = `${location.origin}${location.pathname}`;
  const share = async () => {
    setOpen(true);
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="pop-anchor" ref={ref}>
      <button className="share" onClick={share} aria-expanded={open}>
        Share
      </button>
      {open && (
        <div className="popover" role="status">
          <strong>{copied ? 'Link copied' : 'Copy this link'}</strong>
          <input readOnly value={link} aria-label="Board link" onFocus={(e) => e.target.select()} />
          <p>Anyone with this link can draw on and erase this board.</p>
        </div>
      )}
    </div>
  );
}

export function TopBar(props: {
  status: Status;
  localOnly: boolean;
  full: boolean;
  peers: readonly Peer[];
  identity: Identity;
  theme: Theme;
  onIdentity(identity: Identity): void;
  onTheme(): void;
  onRetry(): void;
}) {
  const { tone, text } = describeStatus(props.status, props.localOnly, props.full);
  // Trying again cannot fix an out-of-date page or a broken link, so no button there.
  const retry =
    props.status.state === 'offline' ||
    (props.status.state === 'readOnly' && ['board-full', 'message-too-large'].includes(props.status.reason));
  const shown = props.peers.slice(0, 3);
  return (
    <header className="topbar">
      <div className={`status card tone-${tone}`}>
        <h1>whiteboard</h1>
        <p role="status">
          <span className="dot" aria-hidden="true" />
          {text}
        </p>
        {retry && !props.localOnly && (
          <button className="retry" onClick={props.onRetry}>
            Retry
          </button>
        )}
      </div>
      <div className="people card">
        {shown.length > 0 && (
          <ul aria-label="Also here">
            {shown.map((peer) => (
              <li key={peer.peerId} className="face" style={swatch(peer.color)} title={peer.name}>
                <span aria-hidden="true">{[...peer.name][0]?.toUpperCase()}</span>
                <span className="sr">{peer.name}</span>
              </li>
            ))}
            {props.peers.length > shown.length && <li className="more">+{props.peers.length - shown.length}</li>}
          </ul>
        )}
        <Me identity={props.identity} onChange={props.onIdentity} />
        <Share />
        <button
          className="icon"
          aria-label={props.theme === 'light' ? 'Use dark theme' : 'Use light theme'}
          title={props.theme === 'light' ? 'Dark theme' : 'Light theme'}
          onClick={props.onTheme}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {props.theme === 'light' ? (
              <path d="M19 14.5A8 8 0 0 1 9.5 5a8 8 0 1 0 9.5 9.5z" />
            ) : (
              <path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19" />
            )}
          </svg>
        </button>
      </div>
    </header>
  );
}
