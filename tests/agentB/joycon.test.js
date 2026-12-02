'use strict';
const assert = require('assert');
const { EventTarget: ET, Event } = globalThis;

// ---- environment stubs ----
const bus = new ET();
globalThis.addEventListener = (...a) => bus.addEventListener(...a);
globalThis.dispatchEvent = (e) => bus.dispatchEvent(e);
if (!globalThis.CustomEvent) globalThis.CustomEvent = class extends Event { constructor(t, o) { super(t); this.detail = o && o.detail; } };
const hid = new ET();
const requests = [];
hid.nextDevices = [];
hid.requestDevice = async (opts) => { requests.push(opts); return hid.nextDevices.shift() || []; };
Object.defineProperty(globalThis, 'navigator', { value: { hid }, configurable: true });

// SantaiSwing stub: records samples, fires a swing when gyro magnitude > 600
globalThis.SantaiSwing = {
  detectors: [],
  createDetector(o) {
    const d = { samples: [], fired: false, feed(s) { d.samples.push(s); const m = Math.hypot(s.gx, s.gy, s.gz); if (m > 600 && !d.fired) { d.fired = true; o.onSwing({ power: 0.7, aim: 0.2, peak: m }); } }, reset() {} };
    SantaiSwing.detectors.push(d); return d;
  }
};

const J = require('../../js/joycon.js');
const I = J._internal;
J.config.retryMs = 40; J.config.cmdGapMs = 2; J.config.maxRetries = 3; J.config.zeroFramesVerdict = 9;

class FakeDevice extends ET {
  constructor(p) { super(); Object.assign(this, { vendorId: 0x057e, productId: 0x2007, productName: 'Joy-Con (R)', opened: false, sent: [] }, p); }
  async open() { this.opened = true; }
  async close() { this.opened = false; }
  async sendReport(id, data) { this.sent.push({ id, data: Uint8Array.from(data) }); if (this.onSend) this.onSend(id, data); }
  emit(reportId, bytes) { const e = new Event('inputreport'); e.reportId = reportId; e.data = new DataView(Uint8Array.from(bytes).buffer); this.dispatchEvent(e); }
}
function i16(v) { v = v & 0xffff; return [v & 255, v >> 8]; }
function report30(frames, right = 0, left = 0, shared = 0) {
  const b = new Array(48).fill(0);
  b[2] = right; b[3] = shared; b[4] = left;
  frames.forEach((f, k) => { [f.ax, f.ay, f.az, f.gx, f.gy, f.gz].forEach((v, j) => { const [lo, hi] = i16(v); b[12 + k * 12 + j * 2] = lo; b[13 + k * 12 + j * 2] = hi; }); });
  return b;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const events = []; bus.addEventListener('santai-swing', e => events.push(e.detail));
const tests = [];
const test = (n, f) => tests.push([n, f]);

test('output report layout', () => {
  const d = I.buildSubcommand(17, 0x40, [1]);
  assert.strictEqual(d.length, 48);
  assert.strictEqual(d[0], 1);            // counter wraps at 16
  assert.deepStrictEqual([...d.slice(1, 9)], [0, 1, 0x40, 0x40, 0, 1, 0x40, 0x40]);
  assert.strictEqual(d[9], 0x40); assert.strictEqual(d[10], 1);
});
test('parse + unit conversion', () => {
  const p = I.parseReport30(report30([{ ax: 4096, ay: -4096, az: 0, gx: 1000, gy: -1000, gz: 32767 }, { ax: 1, ay: 2, az: 3, gx: 4, gy: 5, gz: 6 }, { ax: 0, ay: 0, az: 0, gx: 0, gy: 0, gz: 0 }], 0x08, 0x40, 0x10));
  assert.strictEqual(p.frames.length, 3);
  assert.deepStrictEqual(p.frames[0], { ax: 4096, ay: -4096, az: 0, gx: 1000, gy: -1000, gz: 32767 });
  assert.deepStrictEqual(p.buttons, { right: 8, shared: 0x10, left: 0x40 });
  const c = I.convertFrame({ ax: 4096, ay: 0, az: 0, gx: 1000, gy: 0, gz: 0 }, 'R');
  // 4096 raw ~ 1 G (0.000244*4096 = 0.9994)
  assert.ok(Math.abs(Math.hypot(c.ax, c.ay, c.az) - 9.8) < 0.05);
  assert.ok(Math.abs(Math.hypot(c.gx, c.gy, c.gz) - 61.03) < 0.01);
  assert.strictEqual(I.parseReport30([1, 2, 3]), null);
});
test('axis mapping', () => {
  // Right: raw +X (trigger end) -> phone -Y ; raw +Y -> phone +X ; z kept
  let c = I.convertFrame({ ax: 100, ay: 0, az: 0, gx: 0, gy: 0, gz: 0 }, 'R'); assert.ok(c.ay < 0 && c.ax === 0);
  c = I.convertFrame({ ax: 100, ay: 0, az: 0, gx: 0, gy: 0, gz: 0 }, 'L'); assert.ok(c.ay > 0 && c.ax === 0);
  c = I.convertFrame({ ax: 0, ay: 100, az: 0, gx: 0, gy: 0, gz: 0 }, 'R'); assert.ok(c.ax > 0);
  c = I.convertFrame({ ax: 0, ay: 100, az: 0, gx: 0, gy: 0, gz: 0 }, 'L'); assert.ok(c.ax < 0);
  c = I.convertFrame({ ax: 0, ay: 0, az: 100, gx: 0, gy: 0, gz: 50 }, 'L'); assert.ok(c.az > 0 && c.gz > 0);
  for (const s of ['L', 'R']) { const m = I.MAPS[s]; const det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]); assert.strictEqual(det, 1); }
  assert.strictEqual(I.sideFromProduct(0x2006), 'L'); assert.strictEqual(I.sideFromProduct(0x2007), 'R');
  assert.strictEqual(I.sideFromProduct(0x9999, 'Foo (L)'), 'L');
});

async function connectWith(dev, opts) {
  hid.nextDevices = [[dev]]; requests.length = 0;
  return J.connect(opts);
}

test('connect: filters, enable commands, retry, motion swing', async () => {
  const dev = new FakeDevice(); events.length = 0; SantaiSwing.detectors.length = 0;
  const statuses = []; J.onStatus = t => statuses.push(t);
  const info = await connectWith(dev);
  assert.deepStrictEqual(info.side, 'R');
  assert.strictEqual(requests.length, 1);
  assert.deepStrictEqual(requests[0].filters.map(f => f.productId), [0x2006, 0x2007, 0x2009, 0x200e]);
  assert.ok(requests[0].filters.every(f => f.vendorId === 0x057e));
  await sleep(30);
  const subs = dev.sent.map(s => s.data[9]);
  assert.deepStrictEqual(subs.slice(0, 4), [0x40, 0x03, 0x48, 0x30]);
  assert.strictEqual(dev.sent[0].id, 1);
  assert.deepStrictEqual([...dev.sent[1].data.slice(10, 11)], [0x30]);
  assert.deepStrictEqual(dev.sent.slice(0, 4).map(s => s.data[0]), [0, 1, 2, 3]);
  const before = dev.sent.length;
  await sleep(60);                          // no 0x30 yet -> watchdog resends
  assert.ok(dev.sent.length > before, 'retry resend');
  // stream: still then a swing
  const still = { ax: 0, ay: -4096, az: 0, gx: 0, gy: 0, gz: 0 };
  for (let k = 0; k < 5; k++) dev.emit(0x30, report30([still, still, still]));
  assert.strictEqual(J.verdict, 'berjaya');
  assert.ok(statuses.some(s => /bersedia/.test(s)));
  dev.emit(0x30, report30([still, { ...still, gx: 12000 }, still]));   // 12000*0.061 = 732 dps
  assert.strictEqual(events.length, 1);
  assert.deepStrictEqual(events[0], { power: 0.7, aim: 0.2, source: 'joycon' });
  const det = SantaiSwing.detectors[0];
  assert.strictEqual(det.samples.length, 18);
  assert.ok(det.samples[0].t < det.samples[2].t);
  // gravity (R, -X raw => phone +Y... raw ay=-4096 => phone x = ay? check magnitude only)
  assert.ok(Math.abs(Math.hypot(det.samples[0].ax, det.samples[0].ay, det.samples[0].az) - 9.8) < 0.05);
  // button swing + rising-edge only
  events.length = 0;
  dev.emit(0x30, report30([still, still, still], 0x08)); dev.emit(0x30, report30([still, still, still], 0x08));
  assert.strictEqual(events.length, 1); assert.strictEqual(events[0].power, 0.5);
  const rep = J.getReport(); assert.ok(/0x57e/i.test(rep.replace('0x057e', '0x57e')) && /0x2007/.test(rep) && /Report ID/.test(rep));
  assert.ok(J.getInfo().sampleRate >= 0);
  // disconnect
  const disc = new Event('disconnect'); disc.device = dev; hid.dispatchEvent(disc);
  assert.ok(/terputus/.test(J.lastStatus));
  J.disconnect();
});
test('clone sending only 0x3F -> butang sahaja', async () => {
  const dev = new FakeDevice({ productId: 0x1234, productName: 'Generic Pad' }); events.length = 0;
  await connectWith(dev);
  dev.emit(0x3f, [0, 0, 8, 0, 0, 0, 0, 0, 0]);
  await sleep(200);
  assert.strictEqual(J.verdict, 'butang');
  assert.ok(/butang sahaja, tiada data gerakan/.test(J.lastStatus));
  dev.emit(0x3f, [0x01, 0, 8, 0, 0, 0, 0, 0, 0]);
  assert.strictEqual(events.length, 1); assert.strictEqual(events[0].source, 'joycon');
  J.disconnect();
});
test('all-zero IMU -> butang sahaja, no samples fed', async () => {
  const dev = new FakeDevice(); events.length = 0; SantaiSwing.detectors.length = 0;
  await connectWith(dev);
  const z = { ax: 0, ay: 0, az: 0, gx: 0, gy: 0, gz: 0 };
  for (let k = 0; k < 5; k++) dev.emit(0x30, report30([z, z, z]));
  assert.strictEqual(J.verdict, 'butang');
  assert.ok(/butang sahaja/.test(J.lastStatus));
  assert.strictEqual(SantaiSwing.detectors[0].samples.length, 0);
  J.disconnect();
});
test('silent device -> tiada data', async () => {
  const dev = new FakeDevice(); await connectWith(dev); await sleep(300);
  assert.strictEqual(J.verdict, 'tiada'); assert.ok(/Tiada data/.test(J.lastStatus));
  J.disconnect();
});
test('fallback picker and error messages', async () => {
  const dev = new FakeDevice({ productId: 0x5555, productName: 'Clone' });
  hid.nextDevices = [[], [dev]]; requests.length = 0;
  const r = await J.connect(); assert.strictEqual(requests.length, 2);
  assert.deepStrictEqual(requests[1].filters, [{ usagePage: 1, usage: 5 }]); assert.strictEqual(r.name, 'Clone'); J.disconnect();
  hid.nextDevices = []; await assert.rejects(J.connect(), /Tiada peranti/);
  hid.nextDevices = [[dev]]; requests.length = 0; await J.connect({ wide: true }); assert.strictEqual(requests.length, 1); assert.deepStrictEqual(requests[0].filters, [{ usagePage: 1, usage: 5 }]); J.disconnect();
  const bad = new FakeDevice(); bad.open = async () => { throw new Error('Failed to open'); }; hid.nextDevices = [[bad]];
  await assert.rejects(J.connect(), /Gagal membuka/);
  hid.requestDevice = async () => { const e = new Error('x'); e.name = 'NotAllowedError'; throw e; };
  await assert.rejects(J.connect(), /Klik butang sambung/);
});

(async () => {
  let fail = 0;
  for (const [n, f] of tests) { try { await f(); console.log('ok   ' + n); } catch (e) { fail++; console.log('FAIL ' + n + '\n' + (e.stack || e)); } }
  console.log(fail ? fail + ' failed' : 'all ' + tests.length + ' passed');
  process.exit(fail ? 1 : 0);
})();
