import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  BOARD_ID_RE,
  LIMITS,
  SizeMeter,
  compareShapes,
  decodeSyncFrame,
  encodeMessage,
  encodeStep1,
  encodeUpdate,
  newBoardId,
  parseClientMessage,
  parseServerMessage,
  validateShape,
  SYNC_STEP1,
  SYNC_UPDATE,
} from '../src';

const base = { pos: [1, 2], color: 'ink', size: 'm', z: 1 };
const rect = { ...base, kind: 'rect', dim: [10, 20] };
const stroke = { ...base, kind: 'stroke', points: [0, 0, 0.5, 1, 1, 0.5] };
const arrow = { ...base, kind: 'arrow', points: [0, 0, 5, 5] };

describe('validateShape', () => {
  it('accepts each kind', () => {
    for (const s of [rect, { ...rect, kind: 'ellipse' }, stroke, arrow]) {
      expect(validateShape('a', s)).toEqual({ id: 'a', ...s });
    }
  });

  it('drops unknown keys and copies arrays', () => {
    const out = validateShape('a', { ...stroke, extra: '<img>' });
    expect(out).not.toHaveProperty('extra');
    expect((out as { points: number[] }).points).not.toBe(stroke.points);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['unknown kind', { ...rect, kind: 'text' }],
    ['hex color', { ...rect, color: '#ff0000' }],
    ['unknown size', { ...rect, size: 'xl' }],
    ['missing pos', { ...rect, pos: undefined }],
    ['NaN pos', { ...rect, pos: [NaN, 0] }],
    ['huge coordinate', { ...rect, pos: [1e9, 0] }],
    ['negative dim', { ...rect, dim: [-1, 1] }],
    ['string z', { ...rect, z: '1' }],
    ['stroke without triples', { ...stroke, points: [0, 0] }],
    ['empty stroke', { ...stroke, points: [] }],
    ['too many points', { ...stroke, points: new Array((LIMITS.maxStrokePoints + 1) * 3).fill(0) }],
    ['arrow with 6 numbers', { ...arrow, points: [0, 0, 1, 1, 2, 2] }],
    ['non-number point', { ...stroke, points: [0, 0, '1'] }],
  ])('rejects %s', (_label, raw) => {
    expect(validateShape('a', raw)).toBeNull();
  });

  it('rejects bad IDs', () => {
    expect(validateShape('', rect)).toBeNull();
    expect(validateShape('<x>', rect)).toBeNull();
  });

  it('orders by z then ID', () => {
    const at = (id: string, z: number) => validateShape(id, { ...rect, z })!;
    expect([at('b', 1), at('a', 2), at('a0', 1)].sort(compareShapes).map((s) => s.id)).toEqual(['a0', 'b', 'a']);
  });
});

describe('text messages', () => {
  const draft = { id: 'd', kind: 'stroke', color: 'red', size: 's', from: 0, points: [1, 2, 0.5] };

  it('round-trips client messages and trims names', () => {
    expect(parseClientMessage(JSON.stringify({ t: 'hello', name: '  Ada ', color: 'blue' }))).toEqual({
      t: 'hello',
      name: 'Ada',
      color: 'blue',
    });
    const presence = { t: 'presence', cursor: [1, 2], draft } as const;
    expect(parseClientMessage(JSON.stringify(presence))).toEqual(presence);
    expect(parseClientMessage('{"t":"presence","cursor":null,"draft":null}')).toEqual({
      t: 'presence',
      cursor: null,
      draft: null,
    });
  });

  it.each([
    'not json',
    '[]',
    '{"t":"nope"}',
    '{"t":"hello","name":"","color":"ink"}',
    `{"t":"hello","name":"${'x'.repeat(33)}","color":"ink"}`,
    '{"t":"hello","name":"a","color":"pink"}',
    '{"t":"presence","cursor":[1],"draft":null}',
    '{"t":"presence","draft":null}',
    JSON.stringify({ t: 'presence', cursor: null, draft: { ...draft, from: -1 } }),
    JSON.stringify({ t: 'presence', cursor: null, draft: { ...draft, from: LIMITS.maxStrokePoints } }),
    JSON.stringify({ t: 'presence', cursor: null, draft: { ...draft, kind: 'rect' } }),
  ])('rejects client message %s', (text) => {
    expect(parseClientMessage(text)).toBeNull();
  });

  it('round-trips server messages', () => {
    const messages = [
      { t: 'welcome', peerId: 'p1', peers: [{ peerId: 'p2', name: 'Bo', color: 'ink' }], limits: { ...LIMITS } },
      { t: 'peer-join', peerId: 'p2', name: 'Bo', color: 'ink' },
      { t: 'peer-leave', peerId: 'p2' },
      { t: 'presence', peerId: 'p2', cursor: [0, 0], draft: null },
      { t: 'ack', n: 3 },
      { t: 'error', code: 4003, message: 'Board is full' },
    ] as const;
    for (const m of messages) expect(parseServerMessage(encodeMessage(m as never))).toEqual(m);
    expect(parseServerMessage('{"t":"ack","n":"3"}')).toBeNull();
  });
});

describe('binary frames', () => {
  it('decodes what it encodes', () => {
    const doc = new Y.Doc();
    expect(decodeSyncFrame(encodeStep1(doc))?.type).toBe(SYNC_STEP1);
    const update = Y.encodeStateAsUpdate(doc);
    expect(decodeSyncFrame(encodeUpdate(update))).toEqual({ type: SYNC_UPDATE, payload: update });
  });

  it('rejects truncated, trailing and unknown input', () => {
    const good = encodeUpdate(new Uint8Array([0, 0]));
    expect(decodeSyncFrame(good.slice(0, -1))).toBeNull();
    expect(decodeSyncFrame(new Uint8Array([...good, 1]))).toBeNull();
    expect(decodeSyncFrame(new Uint8Array([7, 0]))).toBeNull();
    expect(decodeSyncFrame(new Uint8Array())).toBeNull();
  });
});

describe('ids and size', () => {
  it('makes valid, distinct board IDs', () => {
    const ids = new Set(Array.from({ length: 100 }, newBoardId));
    expect(ids.size).toBe(100);
    for (const id of ids) expect(id).toMatch(BOARD_ID_RE);
  });

  it('measures exactly only when the estimate crosses the limit', () => {
    const doc = new Y.Doc();
    const meter = new SizeMeter(doc);
    expect(meter.mayExceed(1000)).toBe(false);
    doc.getMap('m').set('k', 'x'.repeat(2000));
    expect(meter.mayExceed(1000)).toBe(true);
    doc.getMap('m').delete('k');
    expect(meter.mayExceed(1000)).toBe(false);
  });
});
