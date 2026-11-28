// Unit tests for time conversion, dew point, risk rules, series and the memory store.
import { test, eq, ok, near, deepEq } from './assert.js';
import * as F from './fixtures.js';
import { decodeSample, decodeStatus } from '../src/decoder.js';
import { makeAnchor, uptimeToHostMs, attachTimes } from '../src/time.js';
import { dewPointC, dewPointDepressionC } from '../src/dewpoint.js';
import { evaluateRisk, TEMP_DROP_TOLERANCE_S } from '../src/risk.js';
import { buildSeries, GAP_FACTOR } from '../src/series.js';
import { MemoryStore } from '../src/store-memory.js';

const H = 3600 * 1000;
const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);

// --- time --------------------------------------------------------------------

test('time: anchor from the status vector, record at uptime 3600 = host_time - 82800 s', () => {
  const st = decodeStatus(F.STATUS);
  const anchor = makeAnchor(st.boot_id, st.uptime_s, T0);
  const rec = decodeSample(F.SAMPLE_SPEC);
  eq(uptimeToHostMs(anchor, rec.uptime_s), T0 - 82800 * 1000);
});

test('time: attachTimes uses the anchor of each segment (same boot_id, different segments)', () => {
  const recs = [
    { segment_id: 1, boot_id: 9, uptime_s: 100 },
    { segment_id: 2, boot_id: 9, uptime_s: 100 },
    { segment_id: 3, boot_id: 9, uptime_s: 100 },
  ];
  const out = attachTimes(recs, [
    { ...makeAnchor(9, 200, T0), segment_id: 1 },
    { ...makeAnchor(9, 1100, T0), segment_id: 2 },
  ]);
  eq(out[0].time_ms, T0 - 100 * 1000);
  eq(out[1].time_ms, T0 - 1000 * 1000);
  eq(out[2].time_ms, null);
});

// --- dew point -----------------------------------------------------------------

test('dewpoint: dashboard-draft section 5 vectors (2 decimals)', () => {
  const vectors = [
    [25.0, 60, 16.69, 8.31],
    [21.4, 90, 19.69, 1.71],
    [21.4, 92, 20.05, 1.35],
  ];
  for (const [t, rh, td, dep] of vectors) {
    near(dewPointC(t, rh), td, 0.005, `Td(${t}, ${rh})`);
    near(dewPointDepressionC(t, rh), dep, 0.005, `T-Td(${t}, ${rh})`);
  }
});

test('dewpoint: humidity <= 0 or > 100 returns null (no clamping)', () => {
  eq(dewPointC(20, 0), null);
  eq(dewPointC(20, -1), null);
  eq(dewPointC(20, 100.01), null);
  eq(dewPointC(NaN, 50), null);
  near(dewPointC(20, 100), 20, 1e-9);
  ok(dewPointC(-10, 80) < -10, 'negative temperature works');
});

// --- risk ----------------------------------------------------------------------

const pt = (minutes, tC, rhPct) => ({
  time_ms: T0 + minutes * 60000,
  temperature_cdeg: Math.round(tC * 100),
  humidity_cpct: Math.round(rhPct * 100),
});

test('risk: no evaluable sample -> null', () => {
  eq(evaluateRisk([]), null);
  eq(evaluateRisk([{ time_ms: T0, temperature_cdeg: null, humidity_cpct: 5000 }]), null);
});

test('risk: dry -> low with no conditions', () => {
  const r = evaluateRisk([pt(0, 25, 60)]);
  eq(r.level, 'low');
  eq(r.enhanced, false);
  deepEq(r.conditions, []);
  deepEq(r.historyRef, ['low']);
  near(r.dewPoint, 16.69, 0.005);
  near(r.dewPointDepression, 8.31, 0.005);
  eq(r.at, T0);
});

test('risk: humidity thresholds are >= (85.00 medium, 90.00 high)', () => {
  eq(evaluateRisk([pt(0, 30, 84.99)]).level, 'low');
  const m = evaluateRisk([pt(0, 30, 85.0)]);
  eq(m.level, 'medium');
  deepEq(m.conditions.map((c) => c.id), ['humidity_ge_85']);
  deepEq(m.conditions[0], { id: 'humidity_ge_85', value: 85, threshold: 85 });
  const h = evaluateRisk([pt(0, 30, 90.0)]);
  eq(h.level, 'high');
  eq(h.conditions[0].id, 'humidity_ge_90');
});

test('risk: dew point depression <= 2 gives high below 90 % humidity', () => {
  // 5 °C, 88.5 %: depression ~1.73 °C
  const r = evaluateRisk([pt(0, 5, 88.5)]);
  eq(r.level, 'high');
  deepEq(r.conditions.map((c) => c.id), ['humidity_ge_85', 'dew_point_depression_le_2']);
  ok(r.dewPointDepression <= 2);
});

test('risk: latest sample with valid T and RH is used, its time returned as at', () => {
  const r = evaluateRisk([
    pt(0, 22, 70),
    pt(2, 22, 92),
    { time_ms: T0 + 4 * 60000, temperature_cdeg: null, humidity_cpct: 5000 },
    { time_ms: T0 + 6 * 60000, temperature_cdeg: 2000, humidity_cpct: 10500 }, // implausible RH: skipped
  ]);
  eq(r.at, T0 + 2 * 60000);
  eq(r.level, 'high');
});

test('risk: temperature drop uses timestamps (closest to at-2h within tolerance)', () => {
  const pts = [pt(-125, 25, 86), pt(-118, 24, 86), pt(-100, 26, 86), pt(0, 22, 86)];
  const r = evaluateRisk(pts);
  // closest to -120 min is -118 (2 min away) -> drop 24 - 22 = 2
  near(r.tempDrop, 2, 1e-9);
  eq(r.tempDropRefAt, T0 - 118 * 60000);
  eq(r.enhanced, true);
  eq(r.level, 'high'); // medium raised to high
  deepEq(r.historyRef, ['high', 'enhanced']);
  deepEq(r.conditions.map((c) => c.id), ['humidity_ge_85', 'temp_drop_2h_ge_2']);
});

test('risk: drop of 1.99 °C does not enhance', () => {
  const r = evaluateRisk([pt(-120, 23.99, 86), pt(0, 22, 86)]);
  near(r.tempDrop, 1.99, 1e-9);
  eq(r.enhanced, false);
  eq(r.level, 'medium');
});

test('risk: no sample within ±tolerance of at-2h -> drop not evaluated, no enhancement', () => {
  const tolMin = TEMP_DROP_TOLERANCE_S / 60;
  const r = evaluateRisk([pt(-120 - tolMin - 1, 30, 86), pt(-120 + tolMin + 1, 30, 86), pt(0, 22, 86)]);
  eq(r.tempDrop, null);
  eq(r.tempDropRefAt, null);
  eq(r.enhanced, false);
  eq(r.level, 'medium');
  // exactly on the tolerance edge is still accepted
  const edge = evaluateRisk([pt(-120 - tolMin, 30, 86), pt(0, 22, 86)]);
  near(edge.tempDrop, 8, 1e-9);
});

test('risk: temperature drop alone does not trigger (low stays low)', () => {
  const r = evaluateRisk([pt(-120, 30, 50), pt(0, 25, 60)]);
  near(r.tempDrop, 5, 1e-9);
  eq(r.enhanced, false);
  eq(r.level, 'low');
});

test('risk: enhancement on top of high stays high and is flagged', () => {
  const r = evaluateRisk([pt(-120, 25, 92), pt(0, 22, 92)]);
  eq(r.level, 'high');
  eq(r.enhanced, true);
  deepEq(r.historyRef, ['high', 'enhanced']);
});

test('risk: negative temperatures', () => {
  const r = evaluateRisk([pt(-120, -1, 90), pt(0, -4, 91)]);
  eq(r.level, 'high');
  near(r.tempDrop, 3, 1e-9);
  ok(r.dewPoint < -4);
});

// --- series ----------------------------------------------------------------------

test('series: sorted, invalid skipped, broken at gaps > GAP_FACTOR x interval and at segment change', () => {
  const iv = 120;
  const rec = (seg, s, temp) => ({
    segment_id: seg,
    boot_id: 5,
    time_ms: T0 + s * 1000,
    temperature_cdeg: temp,
    humidity_cpct: 5000,
    pressure_pa: 101000,
  });
  const recs = [
    rec(1, 240, 2000),
    rec(1, 0, 2000),
    rec(1, 120, null), // invalid: skipped, gap 240 s <= 360 s keeps the line
    rec(1, 240 + GAP_FACTOR * iv, 2100), // exactly 3x: still connected
    rec(1, 240 + GAP_FACTOR * iv + GAP_FACTOR * iv + 1, 2200), // > 3x: break
    rec(2, 240 + GAP_FACTOR * iv * 2 + 1 + 120, 2300), // new segment (same boot_id): break
  ];
  const s = buildSeries(recs, 'temperature', iv);
  deepEq(s.runs.map((r) => r.map((p) => p.v)), [[20, 20, 21], [22], [23]]);
  eq(s.invalid, 1);
  eq(s.suspect, 0);
  eq(buildSeries(recs, 'pressure', iv).runs[0][0].v, 1010);
});

test('series: dew point depression series skips invalid humidity', () => {
  const s = buildSeries(
    [
      { segment_id: 1, time_ms: T0, temperature_cdeg: 2500, humidity_cpct: 6000 },
      { segment_id: 1, time_ms: T0 + 120000, temperature_cdeg: 2500, humidity_cpct: null },
    ],
    'dewPointDepression',
    120,
  );
  eq(s.runs.length, 1);
  eq(s.runs[0].length, 1);
  eq(s.invalid, 1);
  near(s.runs[0][0].v, 8.31, 0.005);
});

test('series: humidity <= 0 or > 100 % is suspect: not drawn, counted separately', () => {
  const rec = (s, hum) => ({ segment_id: 1, time_ms: T0 + s * 1000, temperature_cdeg: 2500, humidity_cpct: hum, pressure_pa: 101000 });
  const recs = [rec(0, 6000), rec(120, 0), rec(240, 10001), rec(360, 10000), rec(480, null), rec(600, 6100)];
  const h = buildSeries(recs, 'humidity', 120);
  deepEq(h.runs.map((r) => r.map((p) => p.v)), [[60, 100, 61]]); // 100.00 % is plausible
  eq(h.suspect, 2);
  eq(h.invalid, 1);
  const d = buildSeries(recs, 'dewPointDepression', 120);
  eq(d.suspect, 2);
  eq(d.runs.flat().length, 3);
  const t = buildSeries(recs, 'temperature', 120); // suspect humidity does not affect temperature
  eq(t.runs.flat().length, 6);
  eq(t.suspect, 0);
});

// --- store -------------------------------------------------------------------------

test('store: async interface, segments by segment_id, upsert by (segment_id, seq), returns copies', async () => {
  const s = new MemoryStore();
  eq(await s.getSyncState(), null);
  const a = await s.createSegment(7, T0);
  const b = await s.createSegment(7, T0 + 1); // same boot_id, separate segment
  ok(a !== b, 'distinct segment ids');
  await s.putRecords([{ segment_id: a, seq: 1, uptime_s: 120 }, { segment_id: a, seq: 0, uptime_s: 0 }]);
  await s.putRecords([{ segment_id: a, seq: 1, uptime_s: 120, x: 1 }]);
  await s.putRecords([{ segment_id: b, seq: 0, uptime_s: 0, y: 2 }]); // does not overwrite segment a
  const recs = await s.getRecords({ segment_id: a });
  deepEq(recs.map((r) => r.seq), [0, 1]);
  eq(recs[1].x, 1);
  eq(recs[0].y, undefined);
  recs[0].seq = 99;
  eq((await s.getRecords({ segment_id: a }))[0].seq, 0);
  eq((await s.getRecords()).length, 3);
  deepEq(await s.getSegments(), [
    { segment_id: a, boot_id: 7, created_ms: T0 },
    { segment_id: b, boot_id: 7, created_ms: T0 + 1 },
  ]);
  ok(s.getAnchors() instanceof Promise);
});
