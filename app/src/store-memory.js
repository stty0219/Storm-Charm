// In-memory store. Every method returns a Promise so an IndexedDB store with the
// same interface can replace it without changing callers.
//
// Interface:
//   getSyncState()            -> { boot_id, next_seq, last_completed_ms } | null
//   putSyncState(state)
//   putAnchor(anchor)         latest anchor per boot_id ({ boot_id, device_uptime_s, host_time_ms })
//   getAnchors()              -> anchor[]
//   ensureSegment(boot_id, createdMs)  create the segment if missing
//   getSegments()             -> [{ boot_id, created_ms }] in creation order
//   putRecords(records)       upsert by (boot_id, seq)
//   getRecords({ boot_id }?)  -> records ordered by segment, then seq

const clone = (v) => (v == null ? v : structuredClone(v));

export class MemoryStore {
  constructor() {
    this._syncState = null;
    this._anchors = new Map();
    this._segments = new Map();
    this._records = new Map(); // boot_id -> Map(seq -> record)
  }

  async getSyncState() {
    return clone(this._syncState);
  }

  async putSyncState(state) {
    this._syncState = clone(state);
  }

  async putAnchor(anchor) {
    this._anchors.set(anchor.boot_id, clone(anchor));
  }

  async getAnchors() {
    return [...this._anchors.values()].map(clone);
  }

  async ensureSegment(bootId, createdMs) {
    if (!this._segments.has(bootId)) {
      this._segments.set(bootId, { boot_id: bootId, created_ms: createdMs });
      this._records.set(bootId, new Map());
    }
  }

  async getSegments() {
    return [...this._segments.values()].map(clone);
  }

  async putRecords(records) {
    for (const r of records) {
      if (!this._records.has(r.boot_id)) {
        throw new Error(`no segment for boot_id ${r.boot_id}`);
      }
      this._records.get(r.boot_id).set(r.seq, clone(r));
    }
  }

  async getRecords({ boot_id } = {}) {
    const out = [];
    for (const seg of this._segments.values()) {
      if (boot_id !== undefined && seg.boot_id !== boot_id) continue;
      const recs = [...this._records.get(seg.boot_id).values()].sort((a, b) => a.seq - b.seq);
      for (const r of recs) out.push(clone(r));
    }
    return out;
  }
}
