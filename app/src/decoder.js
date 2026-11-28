// Byte <-> field conversion for the Storm Charm BLE protocol.
// Source of truth: docs/data-format-spec.md (format_version 1). All multi-byte
// integers are little-endian.
//
// This module must NOT be imported by app/fake/ (the fake device has its own
// independent encoder so that mistakes on one side cannot cancel out).

export const FORMAT_VERSION = 1;
export const SAMPLE_SIZE = 12;          // bytes of the v1 sample record we understand
export const STATUS_SIZE = 20;
export const INFO_SIZE = 10;
export const PACKET_HEADER_SIZE = 4;    // first_seq

export const CMD_START_SYNC = 0x01;
export const CMD_STOP = 0x02;

// Reserved "sensor read failed" values (spec section 3).
export const TEMPERATURE_INVALID = -32768; // 0x8000 read as int16
export const HUMIDITY_INVALID = 0xffff;
export const PRESSURE_INVALID = 0;

export class DecodeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DecodeError';
  }
}

function view(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new DecodeError('expected Uint8Array');
  }
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function sampleAt(dv, offset) {
  const uptime = dv.getUint32(offset + 0, true);
  const pressure = dv.getUint32(offset + 4, true);
  const temperature = dv.getInt16(offset + 8, true);
  const humidity = dv.getUint16(offset + 10, true);
  return {
    uptime_s: uptime,
    pressure_pa: pressure === PRESSURE_INVALID ? null : pressure,
    temperature_cdeg: temperature === TEMPERATURE_INVALID ? null : temperature,
    humidity_cpct: humidity === HUMIDITY_INVALID ? null : humidity,
  };
}

/**
 * Decode one 12-byte sample record (also used for the live-value characteristic).
 * Longer input: trailing bytes are ignored (spec section 9).
 * A reserved value makes only that field null; uptime_s is always kept.
 */
export function decodeSample(bytes) {
  if (bytes.length < SAMPLE_SIZE) {
    throw new DecodeError(`sample too short: ${bytes.length} < ${SAMPLE_SIZE}`);
  }
  return sampleAt(view(bytes), 0);
}

export const decodeLive = decodeSample;

/** Decode the 20-byte device status. Shorter is rejected; extra tail bytes are ignored. */
export function decodeStatus(bytes) {
  if (bytes.length < STATUS_SIZE) {
    throw new DecodeError(`status too short: ${bytes.length} < ${STATUS_SIZE}`);
  }
  const dv = view(bytes);
  const formatVersion = dv.getUint8(0);
  if (formatVersion !== FORMAT_VERSION) {
    throw new DecodeError(`unsupported format_version ${formatVersion}`);
  }
  return {
    format_version: formatVersion,
    flags: dv.getUint8(1), // reserved; callers must not rely on it
    boot_id: dv.getUint32(2, true),
    uptime_s: dv.getUint32(6, true),
    battery_mv: dv.getUint16(10, true),
    oldest_seq: dv.getUint32(12, true),
    next_seq: dv.getUint32(16, true),
  };
}

/** Decode the 10-byte static device info. Shorter is rejected; extra tail bytes are ignored. */
export function decodeInfo(bytes) {
  if (bytes.length < INFO_SIZE) {
    throw new DecodeError(`info too short: ${bytes.length} < ${INFO_SIZE}`);
  }
  const dv = view(bytes);
  const info = {
    sample_interval_s: dv.getUint16(0, true),
    buffer_capacity: dv.getUint32(2, true),
    fw_major: dv.getUint8(6),
    fw_minor: dv.getUint8(7),
    fw_patch: dv.getUint8(8),
    sample_size: dv.getUint8(9),
  };
  if (info.sample_size < SAMPLE_SIZE) {
    throw new DecodeError(`sample_size ${info.sample_size} < ${SAMPLE_SIZE}`);
  }
  return info;
}

/**
 * Decode one data notification: first_seq (uint32) + n records of sampleSize bytes.
 * Records are sliced by sampleSize; only the first 12 bytes of each are parsed.
 * A length that is not 4 + n * sampleSize rejects the whole packet.
 * n = 0 is the end marker.
 */
export function decodeDataPacket(bytes, sampleSize) {
  if (!Number.isInteger(sampleSize) || sampleSize < SAMPLE_SIZE) {
    throw new DecodeError(`invalid sample_size ${sampleSize}`);
  }
  if (bytes.length < PACKET_HEADER_SIZE) {
    throw new DecodeError(`packet too short: ${bytes.length}`);
  }
  const body = bytes.length - PACKET_HEADER_SIZE;
  if (body % sampleSize !== 0) {
    throw new DecodeError(`packet length ${bytes.length} is not 4 + n * ${sampleSize}`);
  }
  const dv = view(bytes);
  const firstSeq = dv.getUint32(0, true);
  const count = body / sampleSize;
  const records = [];
  for (let i = 0; i < count; i++) {
    const rec = sampleAt(dv, PACKET_HEADER_SIZE + i * sampleSize);
    rec.seq = firstSeq + i;
    records.push(rec);
  }
  return { firstSeq, records, isEndMarker: count === 0 };
}

function checkUint32(n, name) {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) {
    throw new RangeError(`${name} must be a uint32, got ${n}`);
  }
}

/** Control: START_SYNC(from_seq) -> 5 bytes. */
export function encodeStartSync(fromSeq) {
  checkUint32(fromSeq, 'fromSeq');
  const out = new Uint8Array(5);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, CMD_START_SYNC);
  dv.setUint32(1, fromSeq, true);
  return out;
}

/** Control: STOP -> 1 byte. */
export function encodeStop() {
  return Uint8Array.of(CMD_STOP);
}
