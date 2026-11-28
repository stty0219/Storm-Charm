// Rain-risk evaluation (docs/dashboard-draft.md section 4).
// Pure functions: no browser APIs, no DOM. Output is structured data; wording is the UI's job.
//
// Thresholds are the initial values from the 2025 Taipei station analysis (README section 12).
// Do not tune or add thresholds here without a decision recorded in the docs.

import { dewPointC } from './dewpoint.js';

// --- Thresholds (dashboard-draft section 4) ---------------------------------
export const HUMIDITY_MEDIUM_CPCT = 8500;        // humidity >= 85 %   -> medium
export const HUMIDITY_HIGH_CPCT = 9000;          // humidity >= 90 %   -> high
export const DEW_POINT_DEPRESSION_HIGH_C = 2;    // depression <= 2 °C -> high
export const TEMP_DROP_ENHANCE_CDEG = 200;       // 2-hour drop >= 2 °C -> enhanced (when level >= medium)
export const TEMP_DROP_WINDOW_S = 2 * 3600;      // "2 hours"

// PROVISIONAL (app/NOTES.md): how far from (at - 2 h) the reference sample may be.
// Not validated with real data.
export const TEMP_DROP_TOLERANCE_S = 10 * 60;

export const LEVELS = ['low', 'medium', 'high'];

/**
 * A sample is usable for evaluation when it has a time, a valid temperature and a
 * valid humidity, and the humidity is physically plausible (0 < RH <= 100 %);
 * implausible humidity is treated as suspect and skipped.
 */
function isEvaluable(p) {
  return (
    Number.isFinite(p.time_ms) &&
    p.temperature_cdeg != null &&
    p.humidity_cpct != null &&
    p.humidity_cpct > 0 &&
    p.humidity_cpct <= 10000
  );
}

/**
 * Find the sample with valid temperature closest in time to targetMs, within the tolerance.
 * Ties go to the earlier sample. Samples may span boot segments (only timestamps matter).
 */
function findReference(points, targetMs, toleranceMs) {
  let best = null;
  let bestDiff = Infinity;
  for (const p of points) {
    if (!Number.isFinite(p.time_ms) || p.temperature_cdeg == null) continue;
    const diff = Math.abs(p.time_ms - targetMs);
    if (diff > toleranceMs) continue;
    if (diff < bestDiff || (diff === bestDiff && p.time_ms < best.time_ms)) {
      best = p;
      bestDiff = diff;
    }
  }
  return best;
}

/**
 * Evaluate the risk level.
 *
 * @param {Array<{time_ms:number, temperature_cdeg:number|null, humidity_cpct:number|null}>} points
 *   Records with real time attached (see time.js attachTimes). Order does not matter.
 * @returns {null | {
 *   level: 'low'|'medium'|'high',
 *   enhanced: boolean,
 *   conditions: Array<{id:string, value:number, threshold:number}>,
 *   dewPoint: number, dewPointDepression: number,
 *   tempDrop: number|null, tempDropRefAt: number|null,
 *   historyRef: string[], at: number }}
 *   null when no evaluable sample exists.
 */
export function evaluateRisk(points) {
  let latest = null;
  for (const p of points) {
    if (!isEvaluable(p)) continue;
    if (latest === null || p.time_ms > latest.time_ms) latest = p;
  }
  if (latest === null) return null;

  const tC = latest.temperature_cdeg / 100;
  const rhPct = latest.humidity_cpct / 100;
  const dewPoint = dewPointC(tC, rhPct);
  const depression = tC - dewPoint;

  const conditions = [];
  let level = 'low';

  // Humidity: list only the highest humidity condition that holds.
  if (latest.humidity_cpct >= HUMIDITY_HIGH_CPCT) {
    level = 'high';
    conditions.push({ id: 'humidity_ge_90', value: rhPct, threshold: HUMIDITY_HIGH_CPCT / 100 });
  } else if (latest.humidity_cpct >= HUMIDITY_MEDIUM_CPCT) {
    level = 'medium';
    conditions.push({ id: 'humidity_ge_85', value: rhPct, threshold: HUMIDITY_MEDIUM_CPCT / 100 });
  }
  if (depression <= DEW_POINT_DEPRESSION_HIGH_C) {
    level = 'high';
    conditions.push({ id: 'dew_point_depression_le_2', value: depression, threshold: DEW_POINT_DEPRESSION_HIGH_C });
  }

  // Temperature drop: (temperature ~2 h before `at`) - (temperature at `at`), by timestamp.
  const ref = findReference(points, latest.time_ms - TEMP_DROP_WINDOW_S * 1000, TEMP_DROP_TOLERANCE_S * 1000);
  const dropCdeg = ref ? ref.temperature_cdeg - latest.temperature_cdeg : null;

  // Enhancement only applies when the level before enhancement is medium or higher.
  // Without a reference sample the enhancement is not evaluated (no drop is assumed).
  let enhanced = false;
  if (level !== 'low' && dropCdeg !== null && dropCdeg >= TEMP_DROP_ENHANCE_CDEG) {
    enhanced = true;
    conditions.push({ id: 'temp_drop_2h_ge_2', value: dropCdeg / 100, threshold: TEMP_DROP_ENHANCE_CDEG / 100 });
    if (level === 'medium') level = 'high';
  }

  const historyRef = enhanced ? [level, 'enhanced'] : [level];

  return {
    level,
    enhanced,
    conditions,
    dewPoint,
    dewPointDepression: depression,
    tempDrop: dropCdeg === null ? null : dropCdeg / 100,
    tempDropRefAt: ref ? ref.time_ms : null,
    historyRef,
    at: latest.time_ms,
  };
}
