import * as Y from 'yjs';

/**
 * Cheap upper estimate of a document's encoded size. Encoding the whole
 * document is linear in its size, so it is only done when the running estimate
 * crosses a limit.
 */
export class SizeMeter {
  private estimate = 0;
  private stale = true;
  private readonly doc: Y.Doc;
  private readonly keepsDeleted: boolean;

  /**
   * `keepsDeleted`: the document has an undo manager, which holds on to deleted
   * content that no other replica stores. Measure without it.
   */
  constructor(doc: Y.Doc, { keepsDeleted = false } = {}) {
    this.doc = doc;
    this.keepsDeleted = keepsDeleted;
    this.measure();
    doc.on('update', (update: Uint8Array) => {
      this.estimate += update.byteLength;
      this.stale = true;
    });
  }

  measure(): number {
    if (!this.stale) return this.estimate;
    let encoded = Y.encodeStateAsUpdate(this.doc);
    if (this.keepsDeleted) {
      const fresh = new Y.Doc();
      Y.applyUpdate(fresh, encoded);
      encoded = Y.encodeStateAsUpdate(fresh);
      fresh.destroy();
    }
    this.stale = false;
    return (this.estimate = encoded.byteLength);
  }

  /** True if the document could be larger than `limit` after `extra` more bytes. */
  mayExceed(limit: number, extra = 0): boolean {
    return this.estimate + extra > limit && this.measure() + extra > limit;
  }
}
