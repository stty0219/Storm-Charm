// In-memory store. Every method returns a Promise so an IndexedDB store with the
// same interface can replace it without changing callers.
//
// Segments have their own segment_id (not boot_id): a new segment can share the
// boot_id of an older one (data inconsistency case in sync.js), and their records
// and anchors must not overwrite each other.
//
// Interface:
//   getSyncState()            -> { segment_id, boot_id, next_seq, last_completed_ms } | null
//   putSyncState(state)
//   createSegment(boot_id, createdMs) -> segment_id (new, increasing)
//   getSegments()             -> [{ segment_id, boot_id, created_ms }] in creation order
//   putAnchor(anchor)         latest anchor per segment ({ segment_id, boot_id, device_uptime_s, host_time_ms })
//   getAnchors()              -> anchor[]
//   putRecords(records)       upsert by (segment_id, seq)
//   getRecords({ segment_id }?) -> records ordered by segment, then seq

const clone = (v) => (v == null ? v : structuredClone(v));

export class MemoryStore {
  constructor() {
    this._syncState = null;
    this._nextSegmentId = 1;
    this._segments = new Map(); // segment_id -> segment
    this._anchors = new Map();  // segment_id -> anchor
    this._records = new Map();  // segment_id -> Map(seq -> record)
  }

  async getSyncState() {
    return clone(this._syncState);
  }

  async putSyncState(state) {
    this._syncState = clone(state);
  }

  async createSegment(bootId, createdMs) {
    const id = this._nextSegmentId++;
    this._segments.set(id, { segment_id: id, boot_id: bootId, created_ms: createdMs });
    this._records.set(id, new Map());
    return id;
  }

  async getSegments() {
    return [...this._segments.values()].map(clone);
  }

  async putAnchor(anchor) {
    if (!this._segments.has(anchor.segment_id)) throw new Error(`no segment ${anchor.segment_id}`);
    this._anchors.set(anchor.segment_id, clone(anchor));
  }

  async getAnchors() {
    return [...this._anchors.values()].map(clone);
  }

  async putRecords(records) {
    for (const r of records) {
      const seg = this._records.get(r.segment_id);
      if (!seg) throw new Error(`no segment ${r.segment_id}`);
      seg.set(r.seq, clone(r));
    }
  }

  async getRecords({ segment_id } = {}) {
    const out = [];
    for (const id of this._segments.keys()) {
      if (segment_id !== undefined && id !== segment_id) continue;
      const recs = [...this._records.get(id).values()].sort((a, b) => a.seq - b.seq);
      for (const r of recs) out.push(clone(r));
    }
    return out;
  }
}
