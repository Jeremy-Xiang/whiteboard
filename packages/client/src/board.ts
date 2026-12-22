import type { Identity } from '@whiteboard/protocol';
import type { Board, OpenOptions } from './types';

/** Not implemented yet: arrives with milestone M3. */
export function openBoard(_boardId: string, _identity: Identity, _options?: OpenOptions): Board {
  throw new Error('openBoard is not implemented yet; use openMemoryBoard');
}
