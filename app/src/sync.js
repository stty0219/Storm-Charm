// Incremental sync (docs/data-format-spec.md section 8).
// Depends only on a transport and a store; everything crossing the transport is bytes.
//
// Transport interface (implemented by app/fake/fake-device.js, later by Web Bluetooth):
//   readInfo()    -> Promise<Uint8Array>   device info characteristic (10 bytes)
//   readStatus()  -> Promise<Uint8Array>   device status characteristic (20 bytes)
//   readLive()    -> Promise<Uint8Array>   live value characteristic (12 bytes)
//   writeControl(bytes) -> Promise<void>   control characteristic (START_SYNC / STOP)
//   setPacketHandler(onPacket, onError)    data notifications; onPacket(Uint8Array),
//                                          onError(err) on disconnect. (null, null) detaches.
//
// Store interface: see store-memory.js.

import {
  DecodeError,
  decodeDataPacket,
  decodeInfo,
  decodeStatus,
  encodeStartSync,
  encodeStop,
} from './decoder.js';
import { makeAnchor } from './time.js';

// PROVISIONAL (app/NOTES.md): added during implementation, not from the spec.
export const SYNC_IDLE_TIMEOUT_MS = 5000; // no notification for this long -> re-request
export const SYNC_MAX_RETRIES = 5;        // re-requests per sync before giving up

export class SyncError extends Error {
  constructor(code, message, report = null, cause = undefined) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    this.report = report; // partial report; data already stored stays stored
    if (cause !== undefined) this.cause = cause;
  }
}

const TIMEOUT = Symbol('timeout');

/**
 * Run one sync.
 * @returns report {
 *   newSegment, segmentReason ('first'|'reboot'|'seq_mismatch'|null),
 *   seqMismatch ({ storedNextSeq, deviceNextSeq } when segmentReason is 'seq_mismatch', else null),
 *   segmentId, bootId, fromSeq, endSeq,
 *   skipped, retries, received, rejectedPackets, ignoredPackets,
 *   sinceLastSyncMs (null on first sync), batteryMv, info, status }
 * @throws SyncError with .report on failure (records received so far are kept).
 */
export async function sync({
  transport,
  store,
  now = () => Date.now(),
  idleTimeoutMs = SYNC_IDLE_TIMEOUT_MS,
  maxRetries = SYNC_MAX_RETRIES,
}) {
  const info = decodeInfo(await transport.readInfo());
  const status = decodeStatus(await transport.readStatus());
  const startMs = now();
  const bootId = status.boot_id;

  const prev = await store.getSyncState();
  let segmentReason = null;
  let seqMismatch = null;
  let fromSeq;
  let skipped = 0;
  if (!prev) {
    segmentReason = 'first';
    fromSeq = status.oldest_seq;
  } else if (prev.boot_id !== bootId) {
    segmentReason = 'reboot';
    fromSeq = status.oldest_seq;
  } else if (prev.next_seq > status.next_seq) {
    // Same boot_id but our stored position is ahead of the device: data inconsistency
    // (e.g. two boots drew the same random boot_id). Start a new segment, keep old data.
    // Added during implementation; pending confirmation (app/NOTES.md).
    segmentReason = 'seq_mismatch';
    seqMismatch = { storedNextSeq: prev.next_seq, deviceNextSeq: status.next_seq };
    fromSeq = status.oldest_seq;
  } else {
    fromSeq = prev.next_seq;
    if (fromSeq < status.oldest_seq) {
      skipped = status.oldest_seq - fromSeq; // overwritten in the ring buffer before we synced
      fromSeq = status.oldest_seq;
    }
  }
  const segmentId = segmentReason ? await store.createSegment(bootId, startMs) : prev.segment_id;
  await store.putAnchor({ ...makeAnchor(bootId, status.uptime_s, startMs), segment_id: segmentId });
  const lastCompletedMs = prev ? prev.last_completed_ms : null;

  const report = {
    newSegment: segmentReason !== null,
    segmentReason,
    seqMismatch,
    segmentId,
    bootId,
    fromSeq,
    endSeq: null,
    skipped,
    retries: 0,
    received: 0,
    rejectedPackets: 0,
    ignoredPackets: 0,
    sinceLastSyncMs: lastCompletedMs == null ? null : startMs - lastCompletedMs,
    batteryMv: status.battery_mv,
    info,
    status,
  };

  let expected = fromSeq; // next seq we need; everything below it is stored contiguously
  const saveProgress = () =>
    store.putSyncState({ segment_id: segmentId, boot_id: bootId, next_seq: expected, last_completed_ms: lastCompletedMs });
  await saveProgress();

  // Notification queue. Packets are copied on arrival.
  const queue = [];
  let waiter = null;
  let transportError = null;
  const wake = () => {
    if (waiter) {
      const w = waiter;
      waiter = null;
      w();
    }
  };
  const onPacket = (bytes) => {
    queue.push(Uint8Array.from(bytes));
    wake();
  };
  const onError = (err) => {
    transportError = err || new Error('transport error');
    wake();
  };
  // Packets that arrived before a disconnect are still processed (and stored) first.
  const nextEvent = () => {
    if (queue.length) return Promise.resolve(queue.shift());
    if (transportError) return Promise.reject(transportError);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiter = null;
        resolve(TIMEOUT);
      }, idleTimeoutMs);
      waiter = () => {
        clearTimeout(timer);
        if (queue.length) resolve(queue.shift());
        else reject(transportError);
      };
    });
  };

  // Gap or silence: STOP, re-read status to tell overwrite from loss, START_SYNC from the gap.
  const restart = async () => {
    report.retries++;
    if (report.retries > maxRetries) {
      throw new SyncError('retry_limit', `gave up after ${maxRetries} re-requests at seq ${expected}`);
    }
    await transport.writeControl(encodeStop());
    const st = decodeStatus(await transport.readStatus());
    if (st.boot_id !== bootId) {
      throw new SyncError('rebooted_during_sync', 'device boot_id changed during sync');
    }
    if (expected < st.oldest_seq) {
      report.skipped += st.oldest_seq - expected;
      expected = st.oldest_seq;
      await saveProgress();
    }
    queue.length = 0; // anything queued so far belongs to the aborted stream
    await transport.writeControl(encodeStartSync(expected));
  };

  transport.setPacketHandler(onPacket, onError);
  try {
    queue.length = 0;
    await transport.writeControl(encodeStartSync(expected));
    for (;;) {
      const ev = await nextEvent();
      if (ev === TIMEOUT) {
        await restart();
        continue;
      }
      let pkt;
      try {
        pkt = decodeDataPacket(ev, info.sample_size);
      } catch (e) {
        if (!(e instanceof DecodeError)) throw e;
        report.rejectedPackets++; // whole packet rejected; the gap check re-requests it
        continue;
      }

      if (pkt.isEndMarker) {
        if (pkt.firstSeq === expected) {
          report.endSeq = expected;
          break;
        }
        if (pkt.firstSeq > expected) {
          await restart(); // trailing data packets were lost
          continue;
        }
        throw new SyncError(
          'end_marker_behind',
          `end marker first_seq ${pkt.firstSeq} is below already received seq ${expected - 1}`,
        );
      }

      const lastSeq = pkt.firstSeq + pkt.records.length - 1;
      if (lastSeq < expected) {
        report.ignoredPackets++; // stale or duplicate packet
        continue;
      }
      if (pkt.firstSeq > expected) {
        await restart(); // missing packets
        continue;
      }
      const fresh = pkt.records
        .filter((r) => r.seq >= expected) // drop the overlapping part
        .map((r) => ({ segment_id: segmentId, boot_id: bootId, ...r }));
      await store.putRecords(fresh);
      report.received += fresh.length;
      expected = lastSeq + 1;
      await saveProgress();
    }
  } catch (e) {
    if (e instanceof SyncError) {
      e.report = report;
      throw e;
    }
    throw new SyncError('transport', `sync interrupted: ${e && e.message}`, report, e);
  } finally {
    transport.setPacketHandler(null, null);
  }

  await store.putSyncState({ segment_id: segmentId, boot_id: bootId, next_seq: expected, last_completed_ms: now() });
  return report;
}
