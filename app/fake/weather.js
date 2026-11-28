// Deterministic random source and a simple physical weather model for the fake device.
// Must not import anything from app/src/.
//
// Model: temperature and dew point are the state. Relative humidity is derived from them
// (Magnus), so humidity falls when temperature rises at constant moisture, i.e. humidity
// and temperature are roughly anti-correlated, and the dew point the app recomputes from
// (T, RH) matches the model's dew point. Pressure has a semi-diurnal cycle plus small noise.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal from two uniforms (Box-Muller). Always consumes two draws. */
export function gaussian(rng) {
  const u = Math.max(rng(), 1e-12);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Magnus coefficients, used here only to turn (T, Td) into RH for the model.
const A = 17.62;
const B = 243.12;

export function relativeHumidityPct(tempC, dewPointC) {
  return 100 * Math.exp((A * dewPointC) / (B + dewPointC) - (A * tempC) / (B + tempC));
}

/** Dew point that gives relative humidity rh (%) at temperature t (°C); helper for scenarios. */
export function dewPointForHumidity(tempC, rhPct) {
  const g = Math.log(rhPct / 100) + (A * tempC) / (B + tempC);
  return (B * g) / (A - g);
}

const ZERO = () => 0;

export class Weather {
  constructor({
    seed = 1,
    startHour = 0,              // local hour of day at simulated time 0
    meanTempC = 24,
    tempAmplitudeC = 4,         // diurnal half-range; max around 15:00
    meanDewPointC = 15,
    dewPointAmplitudeC = 0.5,
    meanPressureHpa = 1010,
    pressureAmplitudeHpa = 1.0, // semi-diurnal; peaks around 10:00 and 22:00
    tempNoiseC = 0.05,
    dewPointNoiseC = 0.05,
    pressureNoiseHpa = 0.05,
    tempOffset = ZERO,          // (tS) => °C, scenario adjustments
    dewPointOffset = ZERO,      // (tS) => °C
    pressureOffset = ZERO,      // (tS) => hPa
  } = {}) {
    Object.assign(this, {
      startHour, meanTempC, tempAmplitudeC, meanDewPointC, dewPointAmplitudeC,
      meanPressureHpa, pressureAmplitudeHpa, tempNoiseC, dewPointNoiseC, pressureNoiseHpa,
      tempOffset, dewPointOffset, pressureOffset,
    });
    this.rng = mulberry32(seed);
  }

  /** Weather at simulated time tS (seconds). noise=false gives the smooth value and draws nothing. */
  at(tS, { noise = true } = {}) {
    const hour = (this.startHour + tS / 3600) % 24;
    const diurnal = Math.cos((2 * Math.PI * (hour - 15)) / 24);
    const semi = Math.cos((2 * Math.PI * (hour - 10)) / 12);
    const nT = noise ? gaussian(this.rng) : 0;
    const nD = noise ? gaussian(this.rng) : 0;
    const nP = noise ? gaussian(this.rng) : 0;

    const tempC = this.meanTempC + this.tempAmplitudeC * diurnal + this.tempOffset(tS) + this.tempNoiseC * nT;
    let dewPointC = this.meanDewPointC + this.dewPointAmplitudeC * diurnal + this.dewPointOffset(tS) + this.dewPointNoiseC * nD;
    if (dewPointC > tempC) dewPointC = tempC; // saturated
    const humidityPct = relativeHumidityPct(tempC, dewPointC);
    const pressureHpa = this.meanPressureHpa + this.pressureAmplitudeHpa * semi + this.pressureOffset(tS) + this.pressureNoiseHpa * nP;
    return { tempC, dewPointC, humidityPct, pressureHpa };
  }
}

/** Piecewise-linear ramp helper for scenario offsets: ramp(t, [[t0, v0], [t1, v1], ...]). */
export function ramp(points) {
  return (t) => {
    if (t <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [t1, v1] = points[i];
      if (t <= t1) {
        const [t0, v0] = points[i - 1];
        return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
      }
    }
    return points[points.length - 1][1];
  };
}
