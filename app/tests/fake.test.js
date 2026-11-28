// The fake device's own encoder is checked against the hand-derived spec bytes,
// so encoder and decoder are each verified against an independent reference.
import { test, eq, ok, deepEq, near } from './assert.js';
import * as F from './fixtures.js';
import { FakeDevice, encodeRecord } from '../fake/fake-device.js';
import { mulberry32 } from '../fake/weather.js';
import { decodeInfo, decodeStatus, decodeSample } from '../src/decoder.js';
import { dewPointC } from '../src/dewpoint.js';
import { MemoryStore } from '../src/store-memory.js';
import { syncFake, hours } from './helpers.js';

test('fake: encoder matches spec sample, negative and failed vectors', () => {
  deepEq(
    Array.from(encodeRecord({ uptime_s: 3600, pressure_pa: 101325, temperature_cdeg: 2345, humidity_cpct: 6120 })),
    Array.from(F.SAMPLE_SPEC),
  );
  deepEq(
    Array.from(encodeRecord({ uptime_s: 120, pressure_pa: 100000, temperature_cdeg: -1234, humidity_cpct: 9500 })),
    Array.from(F.SAMPLE_NEGATIVE),
  );
  deepEq(
    Array.from(encodeRecord({ uptime_s: 7200, pressure_pa: 0, temperature_cdeg: -32768, humidity_cpct: 65535 })),
    Array.from(F.SAMPLE_ALL_FAILED),
  );
});

test('fake: status and info bytes match the reference layout', async () => {
  const fake = new FakeDevice({ batteryMv: 3920 });
  fake.bootId = 0xa1b2c3d4;
  fake.advance(86400 - 1); // samples at 0..86280 -> 720 samples
  fake.advance(1);         // uptime 86400 takes sample #721
  // rebuild a state that matches the reference vector exactly
  const f2 = new FakeDevice({ batteryMv: 3920 });
  f2.bootId = 0xa1b2c3d4;
  f2.advance(719 * 120);
  f2.uptimeS = 86400;
  deepEq(Array.from(await f2.readStatus()), Array.from(F.STATUS));
  deepEq(Array.from(await f2.readInfo()), Array.from(F.INFO));
  eq(decodeStatus(await fake.readStatus()).next_seq, 721);
});

test('fake: same seed -> identical bytes; different seed -> different', async () => {
  const run = async (seed) => {
    const fake = new FakeDevice({ seed });
    fake.advance(hours(6));
    const packets = [];
    fake.setPacketHandler((b) => packets.push(Array.from(b)), null);
    await fake.writeControl(Uint8Array.of(1, 0, 0, 0, 0));
    for (let i = 0; i < 100 && !(packets.length && packets[packets.length - 1].length === 4); i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    return JSON.stringify([Array.from(await fake.readStatus()), packets]);
  };
  eq(await run(42), await run(42));
  ok((await run(42)) !== (await run(43)));
  const a = mulberry32(7);
  const b = mulberry32(7);
  for (let i = 0; i < 5; i++) eq(a(), b());
});

test('fake: weather is physically coherent (diurnal T, RH anti-correlated, dew point consistent)', async () => {
  const fake = new FakeDevice({ seed: 3 });
  fake.advance(hours(48));
  const store = new MemoryStore();
  await syncFake(fake, store);
  const recs = await store.getRecords();
  const T = recs.map((r) => r.temperature_cdeg / 100);
  const RH = recs.map((r) => r.humidity_cpct / 100);
  const P = recs.map((r) => r.pressure_pa / 100);
  const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const mT = mean(T);
  const mR = mean(RH);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < T.length; i++) {
    sxy += (T[i] - mT) * (RH[i] - mR);
    sxx += (T[i] - mT) ** 2;
    syy += (RH[i] - mR) ** 2;
  }
  const corr = sxy / Math.sqrt(sxx * syy);
  ok(corr < -0.9, `T/RH correlation ${corr}`);
  near(Math.max(...T) - Math.min(...T), 8, 0.6, 'diurnal temperature range');
  near(Math.max(...P) - Math.min(...P), 2, 0.4, 'pressure semi-diurnal range');
  // the app's dew point from (T, RH) matches the model's moisture (15 ± 0.5 °C diurnal)
  for (const r of recs) {
    const td = dewPointC(r.temperature_cdeg / 100, r.humidity_cpct / 100);
    ok(td > 14.2 && td < 15.8, `dew point ${td}`);
  }
});

test('fake: readLive returns 12 bytes in sample format at current uptime', async () => {
  const fake = new FakeDevice({ weather: { meanTempC: -8 } });
  fake.advance(1000);
  const live = await fake.readLive();
  eq(live.length, 12);
  const s = decodeSample(live);
  eq(s.uptime_s, 1000);
  ok(s.temperature_cdeg < 0, 'negative temperature survives encode/decode');
  eq(decodeInfo(await fake.readInfo()).sample_interval_s, 120);
});
