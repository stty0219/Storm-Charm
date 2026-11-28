// Fake Storm Charm device. Implements the transport interface described in
// app/src/sync.js and talks to the app only in bytes.
//
// Must not import anything from app/src/. The byte encoder below is written
// independently from app/src/decoder.js on purpose (manual shifts, own constants)
// so that a mistake on one side cannot be cancelled by the same mistake on the other.
//
// ASSUMPTION (not yet specified for the firmware, see app/NOTES.md):
//   a new START_SYNC aborts the notification stream of the previous START_SYNC.
//   Optionally (staleOnRestart) one already-sent packet of the aborted stream is
//   delivered again after the new START_SYNC, to model a packet still in flight.

import { Weather, mulberry32 } from './weather.js';

const RECORD_BYTES = 12;
const STATUS_BYTES = 20;
const INFO_BYTES = 10;
const HEADER_BYTES = 4;
const OP_START_SYNC = 0x01;
const OP_STOP = 0x02;
const RAW_TEMP_FAILED = -32768;
const RAW_HUM_FAILED = 65535;
const RAW_PRES_FAILED = 0;

// --- independent little-endian writers --------------------------------------
function wU8(b, o, v) {
  b[o] = v & 0xff;
}
function wU16(b, o, v) {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
}
function wI16(b, o, v) {
  wU16(b, o, v < 0 ? 0x10000 + v : v);
}
function wU32(b, o, v) {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
}
function rU32(b, o) {
  return b[o] + b[o + 1] * 0x100 + b[o + 2] * 0x10000 + b[o + 3] * 0x1000000;
}

/** Encode one sample record { uptime_s, pressure_pa, temperature_cdeg, humidity_cpct } into 12 bytes. */
export function encodeRecord(rec, out = new Uint8Array(RECORD_BYTES), at = 0) {
  wU32(out, at, rec.uptime_s);
  wU32(out, at + 4, rec.pressure_pa);
  wI16(out, at + 8, rec.temperature_cdeg);
  wU16(out, at + 10, rec.humidity_cpct);
  return out;
}

const yieldTick = () => new Promise((r) => queueMicrotask(r));

export class FakeDevice {
  constructor({
    seed = 1,
    sampleIntervalS = 120,
    bufferCapacity = 5040,
    notifyBytes = 241,        // usable notification bytes (MTU - 3); 20 = default ATT MTU
    sampleSize = RECORD_BYTES, // > 12 pads each record with zeros (format extension test)
    batteryMv = 4100,
    firmware = [0, 1, 0],
    epochMs = Date.UTC(2026, 5, 1, 0, 0, 0),
    staleOnRestart = false,
    weather = {},
  } = {}) {
    this.sampleIntervalS = sampleIntervalS;
    this.bufferCapacity = bufferCapacity;
    this.sampleSize = sampleSize;
    this.recordsPerPacket = Math.floor((notifyBytes - HEADER_BYTES) / sampleSize);
    if (this.recordsPerPacket < 1) throw new Error('notifyBytes too small for one record');
    this.batteryMv = batteryMv;
    this.firmware = firmware;
    this.epochMs = epochMs;
    this.staleOnRestart = staleOnRestart;

    this.rng = mulberry32(seed);
    this.weather = new Weather({ seed: (seed ^ 0x5bd1e995) >>> 0, ...weather });
    this.simTimeS = 0;

    this.connected = true;
    this.controlLog = [];      // every control write, as byte arrays
    this.onPacketSent = null;  // test hook: (index) => void, after each packet leaves the device
    this._handler = null;
    this._errorHandler = null;
    this._gen = 0;
    this._streamActive = false;
    this._lastDelivered = null;
    this._packetsSent = 0;
    this._dropAfter = 0;
    this._dropCount = 0;
    this._failAfter = null;
    this._failFields = [];

    this._boot();
  }

  _boot() {
    this.bootId = Math.floor(this.rng() * 0x100000000) >>> 0;
    this.uptimeS = 0;
    this.nextSampleUptimeS = 0;
    this.pauseUntilUptimeS = 0;
    this.nextSeq = 0;
    this.ring = new Uint8Array(this.bufferCapacity * this.sampleSize);
    this._abortStream();
    this._pendingStale = null; // nothing survives a reboot
  }

  get oldestSeq() {
    return Math.max(0, this.nextSeq - this.bufferCapacity);
  }

  /** Host wall-clock time matching the simulation (for tests). */
  nowMs() {
    return this.epochMs + this.simTimeS * 1000;
  }

  // --- simulation controls --------------------------------------------------

  /** Let `seconds` pass; takes a sample at every multiple of the interval (first one at uptime 0). */
  advance(seconds) {
    const end = this.uptimeS + seconds;
    while (this.nextSampleUptimeS <= end) {
      this.simTimeS += this.nextSampleUptimeS - this.uptimeS;
      this.uptimeS = this.nextSampleUptimeS;
      if (this.uptimeS >= this.pauseUntilUptimeS) this._takeSample();
      this.nextSampleUptimeS += this.sampleIntervalS;
    }
    this.simTimeS += end - this.uptimeS;
    this.uptimeS = end;
  }

  /** Reboot: new boot_id, uptime and seq back to 0, RAM buffer cleared. offSeconds = time powered off. */
  reboot({ offSeconds = 0 } = {}) {
    this.simTimeS += offSeconds;
    this._boot();
  }

  /** No samples are taken for the next `seconds` (time and uptime keep running). */
  pauseSampling(seconds) {
    this.pauseUntilUptimeS = this.uptimeS + seconds;
  }

  /** The next n samples fail to read the given fields (reserved values are written). */
  failNextSamples(n, fields = ['temperature', 'humidity', 'pressure']) {
    for (let i = 0; i < n; i++) this._failFields.push(fields);
  }

  setBattery(mv) {
    this.batteryMv = mv;
  }

  /** Drop the next n notification packets, after letting `after` packets through. */
  dropNextPackets(n, { after = 0 } = {}) {
    this._dropAfter = after;
    this._dropCount = n;
  }

  /** Lose the connection after `n` more packets have been delivered. */
  failAfterPackets(n) {
    this._failAfter = n;
  }

  disconnect() {
    if (!this.connected) return;
    this.connected = false;
    this._abortStream();
    const onErr = this._errorHandler;
    if (onErr) onErr(new Error('fake device: connection lost'));
  }

  reconnect() {
    this.connected = true;
    this._failAfter = null;
  }

  _takeSample() {
    const w = this.weather.at(this.simTimeS);
    const failed = this._failFields.length ? this._failFields.shift() : [];
    const rec = {
      uptime_s: this.uptimeS,
      pressure_pa: failed.includes('pressure') ? RAW_PRES_FAILED : Math.round(w.pressureHpa * 100),
      temperature_cdeg: failed.includes('temperature') ? RAW_TEMP_FAILED : Math.round(w.tempC * 100),
      humidity_cpct: failed.includes('humidity')
        ? RAW_HUM_FAILED
        : Math.min(10000, Math.max(0, Math.round(w.humidityPct * 100))),
    };
    const slot = (this.nextSeq % this.bufferCapacity) * this.sampleSize;
    this.ring.fill(0, slot, slot + this.sampleSize);
    encodeRecord(rec, this.ring, slot);
    this.nextSeq++;
  }

  // --- transport interface ----------------------------------------------------

  _checkConnected() {
    if (!this.connected) throw new Error('fake device: not connected');
  }

  async readInfo() {
    this._checkConnected();
    const b = new Uint8Array(INFO_BYTES);
    wU16(b, 0, this.sampleIntervalS);
    wU32(b, 2, this.bufferCapacity);
    wU8(b, 6, this.firmware[0]);
    wU8(b, 7, this.firmware[1]);
    wU8(b, 8, this.firmware[2]);
    wU8(b, 9, this.sampleSize);
    return b;
  }

  async readStatus() {
    this._checkConnected();
    const b = new Uint8Array(STATUS_BYTES);
    wU8(b, 0, 1); // format_version
    wU8(b, 1, 0); // flags
    wU32(b, 2, this.bootId);
    wU32(b, 6, this.uptimeS);
    wU16(b, 10, this.batteryMv);
    wU32(b, 12, this.oldestSeq);
    wU32(b, 16, this.nextSeq);
    return b;
  }

  async readLive() {
    this._checkConnected();
    const w = this.weather.at(this.simTimeS, { noise: false });
    return encodeRecord({
      uptime_s: this.uptimeS,
      pressure_pa: Math.round(w.pressureHpa * 100),
      temperature_cdeg: Math.round(w.tempC * 100),
      humidity_cpct: Math.min(10000, Math.max(0, Math.round(w.humidityPct * 100))),
    });
  }

  setPacketHandler(onPacket, onError) {
    this._handler = onPacket || null;
    this._errorHandler = onError || null;
  }

  async writeControl(bytes) {
    this._checkConnected();
    const cmd = Array.from(bytes);
    this.controlLog.push(cmd);
    if (cmd[0] === OP_START_SYNC) {
      if (cmd.length < 5) throw new Error('fake device: START_SYNC needs 4 parameter bytes');
      this._startStream(rU32(cmd, 1));
    } else if (cmd[0] === OP_STOP) {
      this._abortStream();
    } else {
      throw new Error(`fake device: unknown command 0x${(cmd[0] ?? 0).toString(16)}`);
    }
  }

  // --- notification stream ---------------------------------------------------

  _abortStream() {
    // Remember the last packet of an interrupted stream as "still in flight" (one-shot).
    if (this._streamActive && this.staleOnRestart && this._lastDelivered) {
      this._pendingStale = this._lastDelivered;
      this.staleOnRestart = false;
    }
    this._gen++;
    this._streamActive = false;
  }

  _startStream(fromSeq) {
    this._abortStream(); // ASSUMPTION: new START_SYNC aborts the previous stream
    const stale = this._pendingStale || null;
    this._pendingStale = null;
    this._streamActive = true;
    this._runStream(this._gen, fromSeq, stale);
  }

  async _runStream(gen, fromSeq, stale) {
    await yieldTick();
    if (stale && gen === this._gen && this.connected && this._handler) {
      this._handler(Uint8Array.from(stale)); // in-flight packet of the aborted stream
    }
    let cursor = fromSeq;
    for (;;) {
      await yieldTick();
      if (gen !== this._gen || !this.connected) return;
      if (cursor < this.oldestSeq) cursor = this.oldestSeq; // spec 7.4: clamp to oldest_seq
      if (cursor >= this.nextSeq) {
        const end = new Uint8Array(HEADER_BYTES);
        wU32(end, 0, this.nextSeq);
        this._streamActive = false;
        this._send(end);
        return;
      }
      const n = Math.min(this.recordsPerPacket, this.nextSeq - cursor);
      const pkt = this._buildPacket(cursor, n);
      cursor += n;
      this._send(pkt);
    }
  }

  _buildPacket(firstSeq, n) {
    const pkt = new Uint8Array(HEADER_BYTES + n * this.sampleSize);
    wU32(pkt, 0, firstSeq);
    for (let i = 0; i < n; i++) {
      const slot = ((firstSeq + i) % this.bufferCapacity) * this.sampleSize;
      pkt.set(this.ring.subarray(slot, slot + this.sampleSize), HEADER_BYTES + i * this.sampleSize);
    }
    return pkt;
  }

  /** Deliver an old packet (records firstSeq.. firstSeq+n-1) right after the next START_SYNC. */
  queueStalePacket(firstSeq, n) {
    this._pendingStale = this._buildPacket(firstSeq, n);
  }

  _send(pkt) {
    const index = this._packetsSent++;
    let dropped = false;
    if (this._dropCount > 0) {
      if (this._dropAfter > 0) this._dropAfter--;
      else {
        this._dropCount--;
        dropped = true;
      }
    }
    if (!dropped && this._handler) {
      this._handler(Uint8Array.from(pkt));
      this._lastDelivered = pkt;
      if (this._failAfter !== null && --this._failAfter <= 0) {
        this.disconnect();
        return;
      }
    }
    if (this.onPacketSent) this.onPacketSent(index);
  }
}
