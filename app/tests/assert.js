// Minimal test registry and assertions; runs in browsers and in Node.

const registry = [];

export function test(name, fn) {
  registry.push({ name, fn });
}

export class AssertionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AssertionError';
  }
}

const show = (v) => {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
};

export function ok(cond, msg = 'expected truthy') {
  if (!cond) throw new AssertionError(msg);
}

export function eq(actual, expected, msg = '') {
  if (!Object.is(actual, expected)) {
    throw new AssertionError(`${msg} expected ${show(expected)}, got ${show(actual)}`.trim());
  }
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}

export function deepEq(actual, expected, msg = '') {
  if (!deepEqual(actual, expected)) {
    throw new AssertionError(`${msg} expected ${show(expected)}, got ${show(actual)}`.trim());
  }
}

export function near(actual, expected, tol, msg = '') {
  if (!(Math.abs(actual - expected) <= tol)) {
    throw new AssertionError(`${msg} expected ${expected} ± ${tol}, got ${actual}`.trim());
  }
}

export function throws(fn, check, msg = 'expected to throw') {
  try {
    fn();
  } catch (e) {
    if (check && !check(e)) throw new AssertionError(`${msg}: wrong error ${e && e.message}`);
    return e;
  }
  throw new AssertionError(msg);
}

export async function rejects(fnOrPromise, check, msg = 'expected to reject') {
  try {
    await (typeof fnOrPromise === 'function' ? fnOrPromise() : fnOrPromise);
  } catch (e) {
    if (check && !check(e)) throw new AssertionError(`${msg}: wrong error ${e && e.message}`);
    return e;
  }
  throw new AssertionError(msg);
}

/** Run every registered test in order. log(line) receives one line per test. */
export async function runAll(log = () => {}) {
  let passed = 0;
  const failures = [];
  for (const t of registry) {
    try {
      await t.fn();
      passed++;
      log(`ok   ${t.name}`);
    } catch (e) {
      failures.push({ name: t.name, error: e });
      log(`FAIL ${t.name}\n     ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e}`);
    }
  }
  log(`\n${passed} passed, ${failures.length} failed, ${registry.length} total`);
  return { passed, failed: failures.length, total: registry.length, failures };
}
