// Test helpers that wire the fake device to the real sync/store/time modules.
import { sync } from '../src/sync.js';
import { attachTimes } from '../src/time.js';

export const FAST_TIMEOUT_MS = 30;

export function syncFake(fake, store, opts = {}) {
  return sync({ transport: fake, store, now: () => fake.nowMs(), idleTimeoutMs: FAST_TIMEOUT_MS, ...opts });
}

export async function timedRecords(store) {
  return attachTimes(await store.getRecords(), await store.getAnchors());
}

export function seqsContiguous(records, from, to) {
  if (records.length !== to - from + 1) return false;
  return records.every((r, i) => r.seq === from + i);
}

export const hours = (h) => h * 3600;
