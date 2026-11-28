// Reference byte vectors. Derived by hand from docs/data-format-spec.md field tables
// (little-endian), independently of both the decoder and the fake device's encoder.

export function hex(s) {
  const parts = s.trim().split(/\s+/).filter(Boolean);
  return Uint8Array.from(parts.map((p) => parseInt(p, 16)));
}

// Spec section 3 sample: uptime 3600 (0x0E10), 101325 Pa (0x018BCD), 2345 (0x0929), 6120 (0x17E8)
export const SAMPLE_SPEC = hex('10 0E 00 00 CD 8B 01 00 29 09 E8 17');

// seq 101: 3720 s (0x0E88), 101310 Pa (0x018BBE), 2350 (0x092E), 6180 (0x1824)
export const SAMPLE_101 = hex('88 0E 00 00 BE 8B 01 00 2E 09 24 18');

// Status: v1, flags 0, boot_id 0xA1B2C3D4, uptime 86400 (0x015180), 3920 mV (0x0F50),
// oldest 0, next 720 (0x02D0)
export const STATUS = hex('01 00 D4 C3 B2 A1 80 51 01 00 50 0F 00 00 00 00 D0 02 00 00');

// Info: 120 s (0x78), capacity 5040 (0x13B0), firmware 0.1.0, sample_size 12
export const INFO = hex('78 00 B0 13 00 00 00 01 00 0C');

// START_SYNC(100): opcode 0x01, from_seq 100 (0x64)
export const START_SYNC_100 = hex('01 64 00 00 00');

// Data notification: first_seq 100 + two records (28 bytes)
export const PACKET_100_101 = new Uint8Array([...hex('64 00 00 00'), ...SAMPLE_SPEC, ...SAMPLE_101]);

// End marker: first_seq = next_seq = 720 (0x02D0), no records
export const END_720 = hex('D0 02 00 00');

// All three measurements failed: uptime 7200 (0x1C20), pressure 0, temp 0x8000, humidity 0xFFFF
export const SAMPLE_ALL_FAILED = hex('20 1C 00 00 00 00 00 00 00 80 FF FF');

// Negative temperature: uptime 120 (0x78), 100000 Pa (0x0186A0), -1234 (0xFB2E), 9500 (0x251C)
export const SAMPLE_NEGATIVE = hex('78 00 00 00 A0 86 01 00 2E FB 1C 25');
