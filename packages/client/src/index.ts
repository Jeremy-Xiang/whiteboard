export * from './types';
export {
  COLORS,
  KINDS,
  STROKE_SIZES,
  LIMITS,
  BOARD_ID_RE,
  newBoardId,
  randomId,
  validateShape,
  type Color,
  type Kind,
  type StrokeSize,
  type Shape,
  type BoxShape,
  type PathShape,
  type Vec2,
  type Identity,
  type PeerIdentity,
} from '@whiteboard/protocol';
export { openBoard } from './board';
export { openMemoryBoard, createLink, MemoryBoard, type FakePeer, type Link, type MemoryBoardOptions } from './memory';
export { randomIdentity } from './identity';
