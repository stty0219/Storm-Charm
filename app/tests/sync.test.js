// Sync mechanics beyond the numbered scenarios.
import { test, eq, ok, deepEq, rejects } from './assert.js';
import * as F from './fixtures.js';
import { FakeDevice } from '../fake/fake-device.js';
import { MemoryStore } from '../src/store-memory.js';
import { sync, SyncError } from '../src/sync.js';
import { syncFake, timedRecords, seqsContiguous, hours, FAST_TIMEOUT_MS } from './helpers.js';

const START = (seq) => [1, seq & 0xff, (seq >>> 8) & 0xff, (seq >>> 16) & 0xff, (seq >>> 24) & 0xff];

test('sync: first sync starts at oldest_seq and stores all records', async () => {
  const fake = new FakeDevice({ seed: 11 });
  fake.advance(hours(2)); // 61 samples
  const store = new MemoryStore();
  const r = await syncFake(fake, store);
  eq(r.newSegment, true);
  eq(r.segmentReason, 'first');
  eq(r.fromSeq, 0);
  eq(r.endSeq, 61);
  eq(r.received, 61);
  eq(r.retries, 0);
  eq(r.sinceLastSyncMs, null);
  deepEq(fake.controlLog, [START(0)]);
  ok(seqsContiguous(await store.getRecords(), 0, 60));
});

test('sync: no new data still sends START_SYNC and finishes on the end marker', async () => {
  const fake = new FakeDevice({ seed: 12 });
  fake.advance(hours(1));
  const store = new MemoryStore();
  await syncFake(fake, store);
  fake.controlLog.length = 0;
  const r = await syncFake(fake, store);
  eq(r.newSegment, false);
  eq(r.fromSeq, r.status.next_seq);
  eq(r.received, 0);
  eq(r.endSeq, 31);
  eq(r.retries, 0);
  deepEq(fake.controlLog, [START(31)]);
});

test('sync: samples taken during sync are received (end marker, not status next_seq, ends it)', async () => {
  const fake = new FakeDevice({ seed: 13, notifyBytes: 20 }); // 1 record per packet
  fake.advance(hours(1)); // 31 samples
  fake.onPacketSent = (i) => {
    if (i === 5) fake.advance(600); // 5 more samples while streaming
  };
  const store = new MemoryStore();
  const r = await syncFake(fake, store);
  eq(r.status.next_seq, 31);
  eq(r.endSeq, 36);
  eq(r.received, 36);
  ok(seqsContiguous(await store.getRecords(), 0, 35));
});

test('sync: lost end marker -> idle timeout -> re-request -> done', async () => {
  const fake = new FakeDevice({ seed: 14 });
  fake.advance(hours(1)); // 31 samples = 2 packets of 19 + end marker
  fake.dropNextPackets(1, { after: 2 });
  const store = new MemoryStore();
  const r = await syncFake(fake, store);
  eq(r.retries, 1);
  eq(r.received, 31);
  deepEq(fake.controlLog, [START(0), [2], START(31)]);
});

test('sync: stale packet with already-received seqs after re-request is ignored', async () => {
  const fake = new FakeDevice({ seed: 15 });
  fake.advance(hours(4)); // 121 samples, 7 packets of up to 19
  fake.dropNextPackets(1, { after: 2 }); // seq 38..56 lost
  fake.onPacketSent = (i) => {
    if (i === 3) fake.queueStalePacket(0, 19); // old packet arrives after the re-request
  };
  const store = new MemoryStore();
  const r = await syncFake(fake, store);
  eq(r.retries, 1);
  eq(r.ignoredPackets, 1);
  eq(r.received, 121);
  ok(seqsContiguous(await store.getRecords(), 0, 120));
});

test('sync: in-flight packet beyond the gap costs one extra re-request but still completes', async () => {
  // staleOnRestart: the last packet sent before STOP arrives after the new START_SYNC.
  // Its first_seq is beyond the gap, so it is indistinguishable from another loss (app/NOTES.md).
  const fake = new FakeDevice({ seed: 15, staleOnRestart: true });
  fake.advance(hours(4));
  fake.dropNextPackets(1, { after: 2 });
  const store = new MemoryStore();
  const r = await syncFake(fake, store);
  eq(r.retries, 2);
  eq(r.received, 121);
  ok(seqsContiguous(await store.getRecords(), 0, 120));
});

test('sync: buffer wraps during sync -> re-read status reports skipped, not endless retries', async () => {
  const fake = new FakeDevice({ seed: 16, bufferCapacity: 50, notifyBytes: 20 });
  fake.advance(49 * 120); // 50 samples, buffer full
  fake.onPacketSent = (i) => {
    if (i === 2) fake.advance(20 * 120); // 20 more: seq 0..19 overwritten while streaming
  };
  const store = new MemoryStore();
  const r = await syncFake(fake, store);
  eq(r.retries, 1);
  eq(r.skipped, 20 - 3); // seq 0..2 were already received
  eq(r.received, 3 + 50);
  const recs = await store.getRecords();
  deepEq(recs.slice(0, 4).map((x) => x.seq), [0, 1, 2, 20]);
  ok(seqsContiguous(recs.slice(3), 20, 69));
});

test('sync: retry limit stops instead of looping forever', async () => {
  const fake = new FakeDevice({ seed: 17 });
  fake.advance(hours(1));
  fake.dropNextPackets(1000);
  const store = new MemoryStore();
  const e = await rejects(syncFake(fake, store, { maxRetries: 3 }), (x) => x instanceof SyncError);
  eq(e.code, 'retry_limit');
  eq(e.report.retries, 4);
});

test('sync: sample_size 16 (format extension) gives the same values as sample_size 12', async () => {
  const a = new FakeDevice({ seed: 18 });
  const b = new FakeDevice({ seed: 18, sampleSize: 16 });
  a.advance(hours(3));
  b.advance(hours(3));
  const sa = new MemoryStore();
  const sb = new MemoryStore();
  await syncFake(a, sa);
  const rb = await syncFake(b, sb);
  eq(rb.info.sample_size, 16);
  deepEq(await sb.getRecords(), await sa.getRecords());
});

test('sync: negative temperatures survive the whole path', async () => {
  const fake = new FakeDevice({ seed: 19, weather: { meanTempC: -8, meanDewPointC: -11 } });
  fake.advance(hours(2));
  const store = new MemoryStore();
  await syncFake(fake, store);
  const recs = await store.getRecords();
  ok(recs.every((r) => r.temperature_cdeg < 0 && r.temperature_cdeg > -1500), 'all negative');
});

test('sync: same boot_id but stored next_seq ahead of the device -> new segment, old data kept, flagged', async () => {
  // Model two boots that drew the same random boot_id.
  const fake = new FakeDevice({ seed: 20 });
  fake.advance(hours(3)); // seq 0..90
  const store = new MemoryStore();
  const first = await syncFake(fake, store);
  eq(first.seqMismatch, null);
  const sameBoot = fake.bootId;
  fake.reboot();
  fake.bootId = sameBoot; // collision
  fake.advance(hours(1)); // seq 0..30
  const r = await syncFake(fake, store);
  eq(r.newSegment, true);
  eq(r.segmentReason, 'seq_mismatch');
  deepEq(r.seqMismatch, { storedNextSeq: 91, deviceNextSeq: 31 });
  eq(r.fromSeq, 0);
  eq(r.received, 31);
  ok(r.segmentId !== first.segmentId, 'separate segment');
  const segs = await store.getSegments();
  deepEq(segs.map((s) => s.boot_id), [sameBoot, sameBoot]);
  eq((await store.getRecords({ segment_id: first.segmentId })).length, 91); // old data kept
  ok(seqsContiguous(await store.getRecords({ segment_id: r.segmentId }), 0, 30));
  // the two segments keep their own anchors and times
  const recs = await timedRecords(store);
  const oldSeq0 = recs.find((x) => x.segment_id === first.segmentId && x.seq === 0);
  const newSeq0 = recs.find((x) => x.segment_id === r.segmentId && x.seq === 0);
  eq(newSeq0.time_ms - oldSeq0.time_ms, hours(3) * 1000);
  // a following sync continues the new segment normally
  fake.advance(hours(1));
  const next = await syncFake(fake, store);
  eq(next.newSegment, false);
  eq(next.segmentId, r.segmentId);
  eq(next.fromSeq, 31);
});

// A scripted transport replays given bytes, for cases the fake cannot produce.
function scripted(packets) {
  let onPacket = null;
  return {
    readInfo: async () => F.INFO,
    readStatus: async () => F.STATUS,
    readLive: async () => F.SAMPLE_SPEC,
    setPacketHandler(p) {
      onPacket = p;
    },
    async writeControl(bytes) {
      if (bytes[0] !== 1) return;
      queueMicrotask(() => packets.forEach((p) => onPacket && onPacket(p)));
    },
  };
}

test('sync: end marker below already received seq is an error (data kept)', async () => {
  const store = new MemoryStore();
  const t = scripted([F.PACKET_100_101, F.hex('64 00 00 00')]);
  const seg = await store.createSegment(0xa1b2c3d4, 0);
  await store.putSyncState({ segment_id: seg, boot_id: 0xa1b2c3d4, next_seq: 100, last_completed_ms: 0 });
  const e = await rejects(
    sync({ transport: t, store, now: () => 1e12, idleTimeoutMs: FAST_TIMEOUT_MS }),
    (x) => x instanceof SyncError,
  );
  eq(e.code, 'end_marker_behind');
  eq((await store.getRecords()).length, 2);
  eq((await store.getSyncState()).next_seq, 102);
});

test('sync: malformed packet is rejected whole and re-requested', async () => {
  const store = new MemoryStore();
  const bad = F.PACKET_100_101.subarray(0, 27);
  let calls = 0;
  const t = scripted([]);
  t.writeControl = async (bytes) => {
    if (bytes[0] !== 1) return;
    calls++;
    const seq = bytes[1] | (bytes[2] << 8);
    const pkts = calls === 1 ? [bad, F.hex('D0 02 00 00')] : [F.PACKET_100_101, F.hex('66 00 00 00')];
    eq(seq, 100);
    queueMicrotask(() => pkts.forEach((p) => t._p(p)));
  };
  t.setPacketHandler = (p) => {
    t._p = p || (() => {});
  };
  const seg = await store.createSegment(0xa1b2c3d4, 0);
  await store.putSyncState({ segment_id: seg, boot_id: 0xa1b2c3d4, next_seq: 100, last_completed_ms: 0 });
  const r = await sync({ transport: t, store, now: () => 1e12, idleTimeoutMs: FAST_TIMEOUT_MS });
  eq(r.rejectedPackets, 1);
  eq(r.retries, 1);
  eq(r.received, 2);
  eq(r.endSeq, 102);
});
