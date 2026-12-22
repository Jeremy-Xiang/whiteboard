import { BOARD_ID_RE, COLORS, newBoardId, openBoard, openMemoryBoard, randomIdentity, type Board, type Identity } from '@whiteboard/client';

const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

export const remember = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private windows may refuse; the setting then lasts for this visit.
  }
};

export const recall = stored;

export function loadIdentity(): Identity {
  try {
    const saved = JSON.parse(stored('wb-identity') ?? '') as Identity;
    const name = saved.name?.trim().slice(0, 32);
    if (name && COLORS.includes(saved.color)) return { name, color: saved.color };
  } catch {
    // Nothing usable stored.
  }
  const identity = randomIdentity();
  remember('wb-identity', JSON.stringify(identity));
  return identity;
}

/** The board ID from the URL. Visiting / makes a new one. Null if the link is broken. */
export function boardIdFromLocation(): string | null {
  const { pathname, search, hash } = window.location;
  if (pathname === '/' || pathname === '/index.html') {
    const id = newBoardId();
    window.history.replaceState(null, '', `/b/${id}${search}${hash}`);
    return id;
  }
  const id = /^\/b\/([^/]+)\/?$/.exec(pathname)?.[1];
  return id && BOARD_ID_RE.test(id) ? id : null;
}

export interface Session {
  board: Board;
  /** True when there is no server connection: nothing is shared or saved. */
  localOnly: boolean;
}

export function openSession(boardId: string, identity: Identity): Session {
  if (!(import.meta.env.DEV && new URLSearchParams(location.search).has('demo'))) {
    try {
      return { board: openBoard(boardId, identity), localOnly: false };
    } catch (error) {
      console.warn('No sync client yet, using a local board.', error);
    }
  }
  return { board: openMemoryBoard(identity, { boardId }), localOnly: true };
}
