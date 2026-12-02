'use strict';
// Node tests for js/swing.js. Run: node tests/agentA/swing.test.js
const assert = require('assert');
const path = require('path');
const SantaiSwing = require(path.join(__dirname, '../../js/swing.js'));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}

// deterministic PRNG
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// Build a sample stream. fn(tMs) -> {gx,gy,gz,ax,ay,az}. rate in Hz, jitter fraction of the period.
function stream(durMs, rate, fn, opts) {
  opts = opts || {};
  const r = rng(opts.seed || 1), out = [], per = 1000 / rate, jit = (opts.jitter || 0) * per;
  const noise = opts.noise == null ? 2 : opts.noise;
  for (let t = 0; t <= durMs; t += per) {
    const tt = t + (r() - 0.5) * 2 * jit + (opts.offset || 0);
    const v = fn(t);
    out.push({
      t: tt + 1000,
      ax: (v.ax || 0) + (r() - .5) * 0.2, ay: (v.ay || 0) + (r() - .5) * 0.2, az: 9.8 + (v.az || 0) + (r() - .5) * 0.2,
      gx: (v.gx || 0) + (r() - .5) * noise, gy: (v.gy || 0) + (r() - .5) * noise, gz: (v.gz || 0) + (r() - .5) * noise
    });
  }
  return out;
}

// A swing: bell shaped angular speed with direction (dx,dy,dz) (unit-ish), peak P deg/s at t0, width sigma ms.
function swingAt(t0, P, sigma, dir, lat) {
  dir = dir || { x: 1, y: 0.1, z: 0 };
  const n = Math.hypot(dir.x, dir.y, dir.z);
  return (t) => {
    const e = Math.exp(-0.5 * Math.pow((t - t0) / sigma, 2));
    const w = P * e;
    return { gx: w * dir.x / n, gy: w * dir.y / n, gz: w * dir.z / n, ax: (lat || 0) * e };
  };
}
function sum(...fns) {
  return (t) => {
    const o = { gx: 0, gy: 0, gz: 0, ax: 0, ay: 0, az: 0 };
    for (const f of fns) { const v = f(t); for (const k in o) o[k] += v[k] || 0; }
    return o;
  };
}

function run(samples, sens) {
  const swings = [];
  let cur = null;
  const det = SantaiSwing.createDetector({ onSwing(sw) { sw.firedAt = cur.t; swings.push(sw); } });
  if (sens) det.setSensitivity(sens);
  for (const s of samples) { cur = s; det.feed(s); }
  return swings;
}

const dirRight = { x: 0.5, y: 0.6, z: -0.6 }, dirLeft = { x: 0.5, y: -0.6, z: 0.6 };

console.log('SantaiSwing');

test('hard overhead swing: one swing, power >= 0.85, fires within 45 ms of peak', () => {
  for (const rate of [60, 120, 200]) {
    const sw = run(stream(1200, rate, swingAt(500, 2000, 45, { x: 1, y: 0.1, z: 0.05 })));
    assert.strictEqual(sw.length, 1, 'rate ' + rate + ' count ' + sw.length);
    assert.ok(sw[0].power >= 0.85, 'power ' + sw[0].power);
    assert.ok(sw[0].firedAt - 1000 - 500 <= 45 + 1000 / rate, 'late fire ' + (sw[0].firedAt - 1500));
    assert.ok(sw[0].peak > 1500);
  }
});

test('normal swing ~0.6 and gentle flick ~0.25', () => {
  const n = run(stream(1200, 100, swingAt(500, 900, 50)));
  assert.strictEqual(n.length, 1);
  assert.ok(n[0].power > 0.5 && n[0].power < 0.7, 'normal ' + n[0].power);
  const g = run(stream(1200, 100, swingAt(500, 400, 50)));
  assert.strictEqual(g.length, 1);
  assert.ok(g[0].power > 0.18 && g[0].power < 0.35, 'gentle ' + g[0].power);
});

test('slow lift and slow turn are ignored', () => {
  // lift: speed ramps to 220 deg/s over 1.2 s, then back down
  const lift = (t) => { const w = 220 * Math.sin(Math.PI * Math.min(1, t / 2400)); return { gx: w }; };
  assert.strictEqual(run(stream(2600, 60, lift)).length, 0);
  // slow turn above threshold but ramping slowly (0 -> 320 over 1.2 s, held 0.6 s)
  const turn = (t) => ({ gz: t < 1200 ? 320 * t / 1200 : (t < 1800 ? 320 : Math.max(0, 320 - (t - 1800) * 0.3)) });
  for (const rate of [30, 60, 120]) assert.strictEqual(run(stream(3000, rate, turn)).length, 0, 'turn at ' + rate);
});

test('phone put on a table (impact spike, tiny rotation) is ignored', () => {
  const put = (t) => {
    const imp = Math.exp(-0.5 * Math.pow((t - 800) / 15, 2));
    return { ax: 30 * imp, ay: 20 * imp, az: 40 * imp, gx: 150 * imp, gy: 80 * imp, gz: 40 * imp };
  };
  for (const rate of [30, 100, 200]) assert.strictEqual(run(stream(1600, rate, put)).length, 0);
});

test('walking jiggle is ignored', () => {
  const walk = (t) => ({
    gx: 85 * Math.sin(2 * Math.PI * 1.9 * t / 1000), gy: 60 * Math.sin(2 * Math.PI * 3.8 * t / 1000 + 1),
    gz: 40 * Math.sin(2 * Math.PI * 1.9 * t / 1000 + 2), ax: 4 * Math.sin(2 * Math.PI * 3.8 * t / 1000)
  });
  for (const rate of [30, 60, 200]) assert.strictEqual(run(stream(8000, rate, walk, { jitter: 0.3 })).length, 0);
});

test('two swings 200 ms apart -> one; 600 ms apart -> two', () => {
  const quick = sum(swingAt(500, 1400, 40), swingAt(700, 1400, 40));
  assert.strictEqual(run(stream(1600, 100, quick)).length, 1);
  const slower = sum(swingAt(500, 1400, 40), swingAt(1100, 1400, 40));
  assert.strictEqual(run(stream(2000, 100, slower)).length, 2);
});

test('left vs right aim', () => {
  for (const rate of [30, 60, 120]) {
    const R = run(stream(1200, rate, swingAt(500, 1300, 45, dirRight, 12)));
    const L = run(stream(1200, rate, swingAt(500, 1300, 45, dirLeft, -12)));
    assert.strictEqual(R.length, 1); assert.strictEqual(L.length, 1);
    assert.ok(R[0].aim > 0.3, 'right ' + R[0].aim + ' @' + rate);
    assert.ok(L[0].aim < -0.3, 'left ' + L[0].aim + ' @' + rate);
  }
  // straight overhead -> unclear
  const S = run(stream(1200, 100, swingAt(500, 1300, 45, { x: 1, y: 0.02, z: 0.02 })));
  assert.ok(Math.abs(S[0].aim) < 0.25, 'straight ' + S[0].aim);
});

test('works at 30, 60, 120, 200 Hz with irregular timestamps', () => {
  for (const rate of [30, 60, 120, 200]) {
    for (const seed of [1, 2, 3]) {
      const sw = run(stream(1400, rate, swingAt(600, 1100, 50, dirRight, 8), { jitter: 0.4, seed, offset: seed * 3.7 }));
      assert.strictEqual(sw.length, 1, rate + 'Hz seed ' + seed + ' count ' + sw.length);
      assert.ok(sw[0].power > 0.5 && sw[0].power < 0.85, rate + 'Hz power ' + sw[0].power);
    }
  }
});

test('duplicate / out-of-order timestamps and bad samples do not crash or fire', () => {
  const det = SantaiSwing.createDetector({ onSwing() { throw new Error('should not fire'); } });
  det.feed({ t: 1, gx: 0, gy: 0, gz: 0 }); det.feed({ t: 1, gx: 999, gy: 0, gz: 0 });
  det.feed({ t: 0, gx: 999 }); det.feed(null); det.feed({}); det.feed({ t: NaN });
  det.feed({ t: 5, gx: NaN, gy: undefined, gz: null });
});

test('sensitivity changes the threshold', () => {
  const weak = stream(1200, 100, swingAt(500, 190, 50));
  assert.strictEqual(run(weak, 1).length, 0);
  assert.strictEqual(run(weak, 1.6).length, 1);
  const mid = stream(1200, 100, swingAt(500, 400, 50));
  assert.strictEqual(run(mid, 0.5).length, 0);
  assert.strictEqual(run(mid, 1).length, 1);
  // out-of-range sensitivity is clamped, not fatal
  const d = SantaiSwing.createDetector({}); d.setSensitivity(99); d.setSensitivity('x'); d.setSensitivity(-3);
});

test('reset clears state and refractory', () => {
  const swings = []; const det = SantaiSwing.createDetector({ onSwing: (s) => swings.push(s) });
  const s1 = stream(1200, 100, swingAt(500, 1400, 45));
  s1.forEach((s) => det.feed(s));
  assert.strictEqual(swings.length, 1);
  det.reset();
  stream(1200, 100, swingAt(500, 1400, 45)).forEach((s) => det.feed(s));   // same timestamps again
  assert.strictEqual(swings.length, 2);
});

test('a gap in samples (app paused) does not produce a swing', () => {
  const a = stream(500, 60, () => ({ gx: 0 }));
  const b = stream(500, 60, () => ({ gx: 700 }), { offset: 5000 });   // jumps in already "fast"
  assert.strictEqual(run(a.concat(b)).length, 0);
});

test('swing with a backswing wind-up still fires once on the forward stroke, aim keeps its sign', () => {
  const f = sum(swingAt(300, 230, 90, dirLeft, -3), swingAt(650, 1400, 45, dirRight, 12));
  for (const rate of [30, 60, 200]) {
    const sw = run(stream(1500, rate, f));
    assert.strictEqual(sw.length, 1, rate + 'Hz count ' + sw.length);
    assert.ok(sw[0].power > 0.8 && sw[0].aim > 0.2, JSON.stringify(sw[0]));
  }
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
