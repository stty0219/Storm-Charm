// Trend series for charts (docs/dashboard-draft.md section 6).
// Sorted by time, invalid values skipped, lines broken at gaps and at reboots.

import { dewPointDepressionC } from './dewpoint.js';

// PROVISIONAL (app/NOTES.md): a gap longer than GAP_FACTOR x sample_interval_s breaks the line.
export const GAP_FACTOR = 3;

export const FIELDS = {
  temperature: (r) => (r.temperature_cdeg == null ? null : r.temperature_cdeg / 100), // °C
  humidity: (r) => (r.humidity_cpct == null ? null : r.humidity_cpct / 100),          // %RH
  pressure: (r) => (r.pressure_pa == null ? null : r.pressure_pa / 100),              // hPa
  dewPointDepression: (r) =>
    r.temperature_cdeg == null || r.humidity_cpct == null
      ? null
      : dewPointDepressionC(r.temperature_cdeg / 100, r.humidity_cpct / 100),        // °C
};

/**
 * @param records records with time_ms and boot_id (see time.js attachTimes)
 * @param field key of FIELDS or a function record -> number|null
 * @param sampleIntervalS from device info
 * @returns Array of runs; each run is [{ t, v }] to be drawn as one connected line.
 */
export function buildSeries(records, field, sampleIntervalS) {
  const get = typeof field === 'function' ? field : FIELDS[field];
  if (!get) throw new Error(`unknown field ${field}`);
  const maxGapMs = GAP_FACTOR * sampleIntervalS * 1000;

  const pts = [];
  for (const r of records) {
    if (!Number.isFinite(r.time_ms)) continue;
    const v = get(r);
    if (v === null || !Number.isFinite(v)) continue;
    pts.push({ t: r.time_ms, v, boot_id: r.boot_id });
  }
  pts.sort((a, b) => a.t - b.t);

  const runs = [];
  let run = null;
  let prev = null;
  for (const p of pts) {
    const breakHere = prev === null || p.boot_id !== prev.boot_id || p.t - prev.t > maxGapMs;
    if (breakHere) {
      run = [];
      runs.push(run);
    }
    run.push({ t: p.t, v: p.v });
    prev = p;
  }
  return runs;
}
