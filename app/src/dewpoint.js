// Dew point by the Magnus formula (docs/dashboard-draft.md section 5).
// Pure functions; no browser APIs.

export const MAGNUS_A = 17.62;
export const MAGNUS_B = 243.12; // °C

/**
 * Dew point in °C, or null when the input cannot be used.
 * Humidity <= 0 or > 100 % is treated as suspect data: returns null, no clamping.
 */
export function dewPointC(temperatureC, humidityPct) {
  if (!Number.isFinite(temperatureC) || !Number.isFinite(humidityPct)) return null;
  if (humidityPct <= 0 || humidityPct > 100) return null;
  const gamma = Math.log(humidityPct / 100) + (MAGNUS_A * temperatureC) / (MAGNUS_B + temperatureC);
  return (MAGNUS_B * gamma) / (MAGNUS_A - gamma);
}

/** Dew point depression T - Td in °C, or null. */
export function dewPointDepressionC(temperatureC, humidityPct) {
  const td = dewPointC(temperatureC, humidityPct);
  return td === null ? null : temperatureC - td;
}
