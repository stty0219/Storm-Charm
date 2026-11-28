// Anchor-based time conversion (spec section 6).
// The device has no real-time clock; each sync records an anchor
// (boot_id, device_uptime_s, host_time_ms) and
//   real time = host_time - (device_uptime_s - record.uptime_s)

export function makeAnchor(bootId, deviceUptimeS, hostTimeMs) {
  return { boot_id: bootId, device_uptime_s: deviceUptimeS, host_time_ms: hostTimeMs };
}

/** Real time (ms since epoch) of a record's uptime_s, using an anchor of the same boot. */
export function uptimeToHostMs(anchor, uptimeS) {
  return anchor.host_time_ms - (anchor.device_uptime_s - uptimeS) * 1000;
}

/**
 * Attach time_ms to records. anchors: array of anchors (latest per segment_id).
 * Records whose segment has no anchor get time_ms = null.
 */
export function attachTimes(records, anchors) {
  const bySegment = new Map(anchors.map((a) => [a.segment_id, a]));
  return records.map((r) => {
    const a = bySegment.get(r.segment_id);
    return { ...r, time_ms: a ? uptimeToHostMs(a, r.uptime_s) : null };
  });
}
