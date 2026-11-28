import { test, eq, deepEq, throws } from './assert.js';
import * as F from './fixtures.js';
import {
  DecodeError,
  decodeDataPacket,
  decodeInfo,
  decodeLive,
  decodeSample,
  decodeStatus,
  encodeStartSync,
  encodeStop,
} from '../src/decoder.js';

const isDecodeError = (e) => e instanceof DecodeError;

test('decoder: spec section 3 sample vector', () => {
  deepEq(decodeSample(F.SAMPLE_SPEC), {
    uptime_s: 3600,
    pressure_pa: 101325,
    temperature_cdeg: 2345,
    humidity_cpct: 6120,
  });
});

test('decoder: live value uses the sample format', () => {
  eq(decodeLive(F.SAMPLE_SPEC).temperature_cdeg, 2345);
});

test('decoder: status reference bytes', () => {
  deepEq(decodeStatus(F.STATUS), {
    format_version: 1,
    flags: 0,
    boot_id: 0xa1b2c3d4,
    uptime_s: 86400,
    battery_mv: 3920,
    oldest_seq: 0,
    next_seq: 720,
  });
});

test('decoder: info reference bytes', () => {
  deepEq(decodeInfo(F.INFO), {
    sample_interval_s: 120,
    buffer_capacity: 5040,
    fw_major: 0,
    fw_minor: 1,
    fw_patch: 0,
    sample_size: 12,
  });
});

test('decoder: START_SYNC(100) and STOP encoding', () => {
  deepEq(Array.from(encodeStartSync(100)), Array.from(F.START_SYNC_100));
  deepEq(Array.from(encodeStop()), [0x02]);
  throws(() => encodeStartSync(-1), (e) => e instanceof RangeError);
  throws(() => encodeStartSync(2 ** 32), (e) => e instanceof RangeError);
});

test('decoder: data packet with two records', () => {
  const p = decodeDataPacket(F.PACKET_100_101, 12);
  eq(F.PACKET_100_101.length, 28);
  eq(p.firstSeq, 100);
  eq(p.isEndMarker, false);
  deepEq(p.records, [
    { uptime_s: 3600, pressure_pa: 101325, temperature_cdeg: 2345, humidity_cpct: 6120, seq: 100 },
    { uptime_s: 3720, pressure_pa: 101310, temperature_cdeg: 2350, humidity_cpct: 6180, seq: 101 },
  ]);
});

test('decoder: end marker', () => {
  const p = decodeDataPacket(F.END_720, 12);
  eq(p.firstSeq, 720);
  eq(p.isEndMarker, true);
  eq(p.records.length, 0);
});

test('decoder: reserved values make only those fields null, uptime kept', () => {
  deepEq(decodeSample(F.SAMPLE_ALL_FAILED), {
    uptime_s: 7200,
    pressure_pa: null,
    temperature_cdeg: null,
    humidity_cpct: null,
  });
  const onlyHum = Uint8Array.from(F.SAMPLE_SPEC);
  onlyHum[10] = 0xff;
  onlyHum[11] = 0xff;
  deepEq(decodeSample(onlyHum), { uptime_s: 3600, pressure_pa: 101325, temperature_cdeg: 2345, humidity_cpct: null });
});

test('decoder: negative temperature is read as signed', () => {
  deepEq(decodeSample(F.SAMPLE_NEGATIVE), {
    uptime_s: 120,
    pressure_pa: 100000,
    temperature_cdeg: -1234,
    humidity_cpct: 9500,
  });
});

test('decoder: packet length not 4 + n*12 rejects the whole packet', () => {
  throws(() => decodeDataPacket(F.PACKET_100_101.subarray(0, 27), 12), isDecodeError);
  throws(() => decodeDataPacket(F.PACKET_100_101.subarray(0, 3), 12), isDecodeError);
  throws(() => decodeDataPacket(new Uint8Array([...F.PACKET_100_101, 0]), 12), isDecodeError);
});

test('decoder: sample_size > 12 slices by sample_size and parses the first 12 bytes', () => {
  const pad = [0xaa, 0xbb, 0xcc, 0xdd];
  const bytes = new Uint8Array([...F.hex('64 00 00 00'), ...F.SAMPLE_SPEC, ...pad, ...F.SAMPLE_101, ...pad]);
  const p = decodeDataPacket(bytes, 16);
  eq(p.records.length, 2);
  eq(p.records[1].seq, 101);
  eq(p.records[1].humidity_cpct, 6180);
  throws(() => decodeDataPacket(F.PACKET_100_101, 16), isDecodeError); // 28 != 4 + n*16
});

test('decoder: status/info shorter than spec rejected, longer tail ignored', () => {
  throws(() => decodeStatus(F.STATUS.subarray(0, 19)), isDecodeError);
  throws(() => decodeInfo(F.INFO.subarray(0, 9)), isDecodeError);
  eq(decodeStatus(new Uint8Array([...F.STATUS, 0x11, 0x22])).next_seq, 720);
  eq(decodeInfo(new Uint8Array([...F.INFO, 0x33])).sample_size, 12);
  throws(() => decodeSample(F.SAMPLE_SPEC.subarray(0, 11)), isDecodeError);
});

test('decoder: format_version != 1 and sample_size < 12 rejected', () => {
  const v2 = Uint8Array.from(F.STATUS);
  v2[0] = 2;
  throws(() => decodeStatus(v2), isDecodeError);
  const small = Uint8Array.from(F.INFO);
  small[9] = 11;
  throws(() => decodeInfo(small), isDecodeError);
});
