// Trend series for charts (docs/dashboard-draft.md section 6).
// Sorted by time, invalid and suspect values skipped, lines broken at gaps and at segment changes.

import { dewPointDepressionC } from './dewpoint.js';

// PROVISIONAL (app/NOTES.md): a gap longer than GAP_FACTOR x sample_interval_s breaks the line.
export const GAP_FACTOR = 3;

// Humidity <= 0 or > 100 % is suspect: not drawn, not used (same rule as risk.js).
const suspectHumidity = (r) => r.humidity_cpct != null && (r.humidity_cpct <= 0 || r.humidity_cpct > 10000);
const never = () => false;

// value(record) -> number | null (null = invalid / reserved value); suspect(record) -> boolean
export const FIELDS = {
  temperature: {
    value: (r) => (r.temperature_cdeg == null ? null : r.temperature_cdeg / 100), // °C
    suspect: never,
  },
  humidity: {
    value: (r) => (r.humidity_cpct == null ? null : r.humidity_cpct / 100), // %RH
    suspect: suspectHumidity,
  },
  pressure: {
    value: (r) => (r.pressure_pa == null ? null : r.pressure_pa / 100), // hPa
    suspect: never,
  },
  dewPointDepression: {
    value: (r) =>
      r.temperature_cdeg == null || r.humidity_cpct == null
        ? null
        : dewPointDepressionC(r.temperature_cdeg / 100, r.humidity_cpct / 100), // °C
    suspect: suspectHumidity,
  },
};

/**
 * @param records records with time_ms and segment_id (see time.js attachTimes)
 * @param field key of FIELDS
 * @param sampleIntervalS from device info
 * @returns {{ runs: Array<Array<{t:number, v:number}>>, invalid: number, suspect: number }}
 *   runs: each run is drawn as one connected line.
 *   invalid: records skipped because the value was a reserved (read-failed) value.
 *   suspect: records skipped because the humidity was <= 0 or > 100 %.
 */
export function buildSeries(records, field, sampleIntervalS) {
  const f = FIELDS[field];
  if (!f) throw new Error(`unknown field ${field}`);
  const maxGapMs = GAP_FACTOR * sampleIntervalS * 1000;

  const pts = [];
  let invalid = 0;
  let suspect = 0;
  for (const r of records) {
    if (!Number.isFinite(r.time_ms)) continue;
    if (f.suspect(r)) {
      suspect++;
      continue;
    }
    const v = f.value(r);
    if (v === null || !Number.isFinite(v)) {
      invalid++;
      continue;
    }
    pts.push({ t: r.time_ms, v, segment_id: r.segment_id });
  }
  pts.sort((a, b) => a.t - b.t);

  const runs = [];
  let run = null;
  let prev = null;
  for (const p of pts) {
    if (prev === null || p.segment_id !== prev.segment_id || p.t - prev.t > maxGapMs) {
      run = [];
      runs.push(run);
    }
    run.push({ t: p.t, v: p.v });
    prev = p;
  }
  return { runs, invalid, suspect };
}
