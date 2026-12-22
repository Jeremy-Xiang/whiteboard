export const PROTOCOL_VERSION = 1;

export const BOARD_ID_RE = /^[A-Za-z0-9_-]{22,64}$/;
export const SHAPE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Root Y.Map that holds every shape. */
export const SHAPES_KEY = 'shapes';

export const KINDS = ['stroke', 'rect', 'ellipse', 'arrow'] as const;
export type Kind = (typeof KINDS)[number];

/** Palette tokens, not hex values, so each theme can restyle them. */
export const COLORS = ['ink', 'red', 'orange', 'green', 'blue', 'purple'] as const;
export type Color = (typeof COLORS)[number];

export const STROKE_SIZES = ['s', 'm', 'l'] as const;
export type StrokeSize = (typeof STROKE_SIZES)[number];

/** Design choices (PLAN.md 3.5), not measurements. */
export const LIMITS = {
  maxConnections: 32,
  presencePerSecond: 10,
  serverMessagesPerSecond: 30,
  serverBurst: 60,
  /** Cursor and draft frames relayed per socket. Extra ones are dropped, not punished. */
  serverPresencePerSecond: 15,
  /** Same as serverBurst: a backlog delivered in one clump must not lose cursors. */
  serverPresenceBurst: 60,
  /** Sync step 1 per socket. Each reply can be the whole board; a client needs one. */
  serverStateRequestBurst: 4,
  serverStateRequestsPerSecond: 0.1,
  maxTextBytes: 16 * 1024,
  maxBinaryBytes: 3 * 1024 * 1024,
  /** Clients stop adding shapes at this encoded document size. */
  boardSoftBytes: 1.5 * 1024 * 1024,
  /** The server refuses changes that grow the document past this. */
  boardHardBytes: 2 * 1024 * 1024,
  maxStrokePoints: 2000,
} as const;

export type Limits = { -readonly [K in keyof typeof LIMITS]: number };

/** Largest absolute coordinate a shape or presence message may carry. */
export const MAX_COORD = 1e7;
export const MAX_NAME_LENGTH = 32;

export const CLOSE = {
  badMessage: 4000,
  unsupportedVersion: 4001,
  rateLimited: 4002,
  boardFull: 4003,
  roomFull: 4004,
  messageTooLarge: 4005,
} as const;
export type CloseCode = (typeof CLOSE)[keyof typeof CLOSE];

export const PING = 'ping';
export const PONG = 'pong';
