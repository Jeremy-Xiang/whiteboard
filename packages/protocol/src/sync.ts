/**
 * Binary frames: one y-protocols sync message per frame (step 1, step 2 or
 * update), with no outer wrapper.
 */
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

export const SYNC_STEP1 = syncProtocol.messageYjsSyncStep1;
export const SYNC_STEP2 = syncProtocol.messageYjsSyncStep2;
export const SYNC_UPDATE = syncProtocol.messageYjsUpdate;

export interface SyncFrame {
  type: number;
  /** A state vector for step 1, a document update otherwise. */
  payload: Uint8Array;
}

/** Returns null for anything that is not exactly one well-formed sync message. */
export function decodeSyncFrame(data: Uint8Array): SyncFrame | null {
  try {
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);
    if (type !== SYNC_STEP1 && type !== SYNC_STEP2 && type !== SYNC_UPDATE) return null;
    const payload = decoding.readVarUint8Array(decoder);
    return decoding.hasContent(decoder) || decoder.pos !== data.length ? null : { type, payload };
  } catch {
    return null;
  }
}

function encode(write: (encoder: encoding.Encoder) => void): Uint8Array<ArrayBuffer> {
  const encoder = encoding.createEncoder();
  write(encoder);
  return new Uint8Array(encoding.toUint8Array(encoder));
}

export const encodeStep1 = (doc: Y.Doc) => encode((e) => syncProtocol.writeSyncStep1(e, doc));
export const encodeStep2 = (doc: Y.Doc, stateVector: Uint8Array) =>
  encode((e) => syncProtocol.writeSyncStep2(e, doc, stateVector));
export const encodeUpdate = (update: Uint8Array) => encode((e) => syncProtocol.writeUpdate(e, update));
