// The numbered fake-device scenarios. Each runs the full path:
// fake device (bytes) -> decoder -> sync -> memory store -> time -> risk / series.
// These prove the code does what the rules say; they say nothing about forecast skill.
import { test, eq, ok, deepEq, rejects } from './assert.js';
import { FakeDevice } from '../fake/fake-device.js';
import { dewPointForHumidity, ramp } from '../fake/weather.js';
import { MemoryStore } from '../src/store-memory.js';
import { SyncError } from '../src/sync.js';
import { evaluateRisk } from '../src/risk.js';
import { buildSeries } from '../src/series.js';
import { syncFake, timedRecords, seqsContiguous, hours } from './helpers.js';

const OVERCAST = { tempAmplitudeC: 0, dewPointAmplitudeC: 0 };

/** Risk evaluated as if "now" were each sample's time (only data up to then). */
function riskTimeline(recs) {
  const sorted = [...recs].sort((a, b) => a.time_ms - b.time_ms);
  return sorted.map((r, i) => evaluateRisk(sorted.slice(0, i + 1)));
}

test('scenario 1: sunny and stable -> low, no false alarm over 48 h', async () => {
  const fake = new FakeDevice({ seed: 101 }); // 20-28 °C diurnal, dew point ~15 °C
  fake.advance(hours(48));
  const store = new MemoryStore();
  await syncFake(fake, store);
  const timeline = riskTimeline(await timedRecords(store));
  eq(timeline.length, 1441);
  ok(timeline.every((r) => r.level === 'low' && r.conditions.length === 0 && !r.enhanced), 'all low');
});

test('scenario 2: humidity climbs to >= 85 % then >= 90 % -> medium then high', async () => {
  const T = 22;
  const td75 = dewPointForHumidity(T, 75);
  const td87 = dewPointForHumidity(T, 87);
  const td93 = dewPointForHumidity(T, 93);
  const fake = new FakeDevice({
    seed: 102,
    weather: {
      ...OVERCAST,
      meanTempC: T,
      meanDewPointC: td75,
      dewPointOffset: ramp([[hours(2), 0], [hours(3), td87 - td75], [hours(6), td87 - td75], [hours(7), td93 - td75]]),
    },
  });
  fake.advance(hours(9));
  const store = new MemoryStore();
  await syncFake(fake, store);
  const recs = await timedRecords(store);
  const atHour = (h) => evaluateRisk(recs.filter((r) => r.time_ms <= fake.epochMs + hours(h) * 1000));

  const early = atHour(1.5);
  eq(early.level, 'low');
  const mid = atHour(5);
  eq(mid.level, 'medium');
  deepEq(mid.conditions.map((c) => c.id), ['humidity_ge_85']);
  ok(mid.dewPointDepression > 2, `depression ${mid.dewPointDepression}`);
  const late = atHour(9);
  eq(late.level, 'high');
  eq(late.conditions[0].id, 'humidity_ge_90');
  eq(late.enhanced, false);

  // medium appears before high, and high never appears before medium
  const levels = riskTimeline(recs).map((r) => r.level);
  const firstMedium = levels.indexOf('medium');
  const firstHigh = levels.indexOf('high');
  ok(firstMedium > 0 && firstHigh > firstMedium, `medium at ${firstMedium}, high at ${firstHigh}`);
});

test('scenario 3: humidity >= 85 % and 2-hour drop >= 2 °C -> enhanced, medium raised to high', async () => {
  const T = 22;
  // Depression 2.25 °C keeps RH in the medium band (~86.7 %) and above the dew point path.
  // Cooling air that also dries (falling dew point) keeps RH roughly constant during the drop.
  const td = T - 2.25;
  const drop = ramp([[hours(4), 0], [hours(5.5), -3]]);
  const fake = new FakeDevice({
    seed: 103,
    weather: { ...OVERCAST, meanTempC: T, meanDewPointC: td, tempOffset: drop, dewPointOffset: drop },
  });
  fake.advance(hours(6));
  const store = new MemoryStore();
  await syncFake(fake, store);
  const recs = await timedRecords(store);
  const atHour = (h) => evaluateRisk(recs.filter((r) => r.time_ms <= fake.epochMs + hours(h) * 1000));

  const before = atHour(3.9);
  eq(before.level, 'medium');
  eq(before.enhanced, false);
  ok(Math.abs(before.tempDrop) < 0.3, `no drop yet: ${before.tempDrop}`);

  const after = atHour(6); // reference at 4 h, just before the drop started
  ok(after.tempDrop >= 2.5, `drop ${after.tempDrop}`);
  ok(after.dewPointDepression > 2, 'not high through the dew point path');
  ok(after.conditions.every((c) => c.id !== 'humidity_ge_90'), 'not high through humidity');
  eq(after.enhanced, true);
  eq(after.level, 'high');
  deepEq(after.historyRef, ['high', 'enhanced']);
  deepEq(after.conditions.map((c) => c.id), ['humidity_ge_85', 'temp_drop_2h_ge_2']);
});

test('scenario 4: dew point depression <= 2 °C -> high through the other path', async () => {
  const T = 5;
  const fake = new FakeDevice({ seed: 104, weather: { ...OVERCAST, meanTempC: T, meanDewPointC: T - 1.8 } });
  fake.advance(hours(3));
  const store = new MemoryStore();
  await syncFake(fake, store);
  const r = evaluateRisk(await timedRecords(store));
  eq(r.level, 'high');
  ok(r.dewPointDepression <= 2, `depression ${r.dewPointDepression}`);
  deepEq(r.conditions.map((c) => c.id), ['humidity_ge_85', 'dew_point_depression_le_2']);
  eq(r.enhanced, false);
});

test('scenario 5: reboot mid-way -> new boot_id, new segment, seq and uptime restart at 0', async () => {
  const fake = new FakeDevice({ seed: 105 });
  fake.advance(hours(2)); // 61 samples
  const store = new MemoryStore();
  const first = await syncFake(fake, store);
  const oldBoot = first.bootId;
  fake.advance(hours(1)); // 30 samples that are never synced (lost with RAM)
  fake.reboot({ offSeconds: 600 });
  fake.advance(hours(1)); // 31 samples
  const r = await syncFake(fake, store);
  eq(r.newSegment, true);
  eq(r.segmentReason, 'reboot');
  ok(r.bootId !== oldBoot, 'boot_id changed');
  eq(r.fromSeq, 0);
  eq(r.received, 31);
  const segs = await store.getSegments();
  deepEq(segs.map((s) => s.boot_id), [oldBoot, r.bootId]);
  ok(r.segmentId !== first.segmentId, 'new segment id');
  const newRecs = await store.getRecords({ segment_id: r.segmentId });
  eq(newRecs[0].seq, 0);
  eq(newRecs[0].uptime_s, 0);
  eq((await store.getRecords({ segment_id: first.segmentId })).length, 61);

  const recs = await timedRecords(store);
  const { runs } = buildSeries(recs, 'temperature', 120);
  eq(runs.length, 2); // line broken at the reboot
  // new segment's first sample is placed after the old segment's last one
  const lastOld = recs.filter((x) => x.boot_id === oldBoot).at(-1).time_ms;
  const firstNew = recs.filter((x) => x.boot_id === r.bootId)[0].time_ms;
  eq(firstNew - lastOld, (hours(1) + 600) * 1000);
});

test('scenario 6: sampling gap and sensor failures -> skipped values, times kept, series broken at gap', async () => {
  const fake = new FakeDevice({ seed: 106 });
  fake.advance(hours(1)); // seq 0..30
  fake.failNextSamples(1); // seq 31: all three fields fail
  fake.failNextSamples(1, ['humidity']); // seq 32: humidity only
  fake.advance(hours(1)); // seq 31..60
  fake.pauseSampling(1800); // no samples for 30 min
  fake.advance(hours(1)); // samples resume after the pause
  fake.failNextSamples(1, ['temperature']); // last sample fails
  fake.advance(120);
  const store = new MemoryStore();
  await syncFake(fake, store);
  const recs = await timedRecords(store);

  const s31 = recs.find((x) => x.seq === 31);
  deepEq([s31.temperature_cdeg, s31.humidity_cpct, s31.pressure_pa], [null, null, null]);
  eq(s31.uptime_s, 31 * 120);
  ok(Number.isFinite(s31.time_ms), 'time kept');
  const s32 = recs.find((x) => x.seq === 32);
  eq(s32.humidity_cpct, null);
  ok(s32.temperature_cdeg !== null && s32.pressure_pa !== null, 'other fields of seq 32 valid');

  const { runs: tRuns, invalid: tInvalid } = buildSeries(recs, 'temperature', 120);
  eq(tRuns.length, 2, 'broken only at the 30 min gap');
  eq(tRuns[0].length + tRuns[1].length, recs.filter((x) => x.temperature_cdeg !== null).length);
  const { runs: hRuns, invalid: hInvalid } = buildSeries(recs, 'humidity', 120);
  eq(hRuns.length, 2);
  eq(tInvalid, 2); // seq 31 and the last sample
  eq(hInvalid, 2); // seq 31 and seq 32

  const last = recs.at(-1);
  eq(last.temperature_cdeg, null);
  const risk = evaluateRisk(recs);
  eq(risk.at, recs.at(-2).time_ms); // latest sample with valid T and RH
  ok(risk.at < last.time_ms, 'UI can tell the evaluation is not from the newest sample');
});

test('scenario 7: buffer wrap -> from oldest_seq, reports how many were overwritten', async () => {
  const fake = new FakeDevice({ seed: 107, bufferCapacity: 50 });
  fake.advance(29 * 120); // seq 0..29
  const store = new MemoryStore();
  await syncFake(fake, store);
  fake.advance(60 * 120); // seq 30..89; oldest becomes 40
  fake.controlLog.length = 0;
  const r = await syncFake(fake, store);
  eq(r.status.oldest_seq, 40);
  eq(r.skipped, 10);
  eq(r.fromSeq, 40);
  eq(r.received, 50);
  deepEq(fake.controlLog[0], [1, 40, 0, 0, 0]);
  const recs = await store.getRecords();
  ok(seqsContiguous(recs.slice(0, 30), 0, 29) && seqsContiguous(recs.slice(30), 40, 89));
});

test('scenario 8: dropped packets -> first_seq gap detected, re-requested, complete', async () => {
  for (const notifyBytes of [241, 20]) {
    const fake = new FakeDevice({ seed: 108, notifyBytes });
    fake.advance(hours(6)); // 181 samples
    fake.dropNextPackets(2, { after: 3 });
    const store = new MemoryStore();
    const r = await syncFake(fake, store);
    eq(r.retries, 1, `notify ${notifyBytes}`);
    eq(r.received, 181);
    ok(seqsContiguous(await store.getRecords(), 0, 180), `contiguous with notify ${notifyBytes}`);
    const perPacket = notifyBytes === 241 ? 19 : 1;
    deepEq(fake.controlLog.slice(-2), [[2], [1, 3 * perPacket, 0, 0, 0]]);
  }
});

test('scenario 9: battery drops -> battery_mv in status follows', async () => {
  const fake = new FakeDevice({ seed: 109, batteryMv: 4150 });
  fake.advance(hours(1));
  const store = new MemoryStore();
  eq((await syncFake(fake, store)).batteryMv, 4150);
  fake.setBattery(3650);
  fake.advance(hours(1));
  const r = await syncFake(fake, store);
  eq(r.batteryMv, 3650);
  eq(r.status.battery_mv, 3650);
});

test('scenario 10: more than 24 h without sync -> report gives time since last completed sync', async () => {
  const fake = new FakeDevice({ seed: 110 });
  fake.advance(hours(1));
  const store = new MemoryStore();
  eq((await syncFake(fake, store)).sinceLastSyncMs, null);
  fake.advance(hours(25));
  const r = await syncFake(fake, store);
  eq(r.sinceLastSyncMs, hours(25) * 1000);
  ok(r.sinceLastSyncMs > 24 * 3600 * 1000);
});

test('scenario 11: connection lost mid-sync -> data kept, next sync resumes at last contiguous seq + 1', async () => {
  const fake = new FakeDevice({ seed: 111 });
  fake.advance(299 * 120); // 300 samples, 16 packets of 19
  fake.failAfterPackets(5);
  const store = new MemoryStore();
  const e = await rejects(syncFake(fake, store), (x) => x instanceof SyncError);
  eq(e.code, 'transport');
  eq(e.report.received, 95);
  ok(seqsContiguous(await store.getRecords(), 0, 94));

  fake.reconnect();
  const r = await syncFake(fake, store);
  eq(r.newSegment, false);
  eq(r.fromSeq, 95);
  eq(r.received, 205);
  ok(seqsContiguous(await store.getRecords(), 0, 299));
  eq(r.sinceLastSyncMs, null); // the interrupted sync never completed
});
