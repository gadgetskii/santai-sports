'use strict';
// Loads controller.html's inline script in a vm with a stubbed DOM, wired to a fake Peer network and a real
// game-side SantaiLink host. Also runs a syntax check on every inline script.
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const fake = require('./fakepeer.js');
const root = path.join(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'controller.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.ok(scripts.length >= 1, 'inline script found');
scripts.forEach((s, i) => new vm.Script(s, { filename: 'controller-inline-' + i + '.js' }));   // syntax check
['peerjs', 'js/swing.js', 'js/link.js'].forEach((n) => assert.ok(html.includes(n), 'page references ' + n));

globalThis.Peer = fake.Peer;
const HostLink = require(path.join(root, 'js/link.js'));
Object.assign(HostLink.config, { connectTimeoutMs: 500, helloGraceMs: 100, reconnectWindowMs: 1500, retryDelayMs: 60 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 1500) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('waitFor timeout'); await sleep(5); } };

function makeEnv(opts) {
  const els = {}, listeners = {};
  class El {
    constructor(id) { this.id = id; this.style = {}; this.value = ''; this.textContent = ''; this.innerHTML = ''; this.disabled = false; this.offsetWidth = 1;
      this._cl = new Set(); this._l = {}; this.tagName = 'DIV';
      const self = this; this.classList = { add: (c) => self._cl.add(c), remove: (c) => self._cl.delete(c), contains: (c) => self._cl.has(c),
        toggle: (c, on) => { (on === undefined ? !self._cl.has(c) : on) ? self._cl.add(c) : self._cl.delete(c); } }; }
    addEventListener(n, f) { (this._l[n] = this._l[n] || []).push(f); }
    fire(n, ev) { (this._l[n] || []).forEach((f) => f(ev || { preventDefault() {}, key: '' })); }
    set className(v) { this._cl = new Set(String(v).split(/\s+/).filter(Boolean)); } get className() { return [...this._cl].join(' '); }
  }
  const document = { getElementById: (id) => (els[id] = els[id] || new El(id)), addEventListener() {}, visibilityState: 'visible' };
  const store = {};
  const win = {
    addEventListener: (n, f) => { (listeners[n] = listeners[n] || []).push(f); },
    removeEventListener: (n, f) => { listeners[n] = (listeners[n] || []).filter((x) => x !== f); },
    DeviceMotionEvent: opts.motion === false ? undefined : (opts.ios ? { requestPermission: async () => opts.deny ? 'denied' : 'granted' } : function () {}),
  };
  if (opts.motion === false) delete win.DeviceMotionEvent;
  const vibrations = [];
  const ctx = vm.createContext({
    document, window: win, location: { hash: opts.hash || '', href: 'https://x.test/controller.html' },
    navigator: { userAgent: opts.ios ? 'iPhone' : 'Android', vibrate: (ms) => { vibrations.push(ms); return true; },
      wakeLock: { request: async () => ({ release() {} }) }, onLine: true },
    performance: { now: () => Date.now() }, localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } },
    setTimeout, clearTimeout, setInterval, clearInterval, Peer: fake.Peer, console, Date, Math, JSON, Promise,
    parseFloat, String, Object, Array, Error, RegExp,
  });
  if (win.DeviceMotionEvent) ctx.DeviceMotionEvent = win.DeviceMotionEvent;
  // the page script uses `window.xxx` and bare globals; mirror window listeners to `window` object above
  ctx.window = win;
  for (const f of ['js/swing.js', 'js/link.js']) vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  win.DeviceMotionEvent = ctx.DeviceMotionEvent;
  vm.runInContext(scripts[0], ctx, { filename: 'controller-inline.js' });
  return { els, listeners, ctx, vibrations, motion: (e) => (listeners.devicemotion || []).forEach((f) => f(e)) };
}

// feed a hard swing worth of devicemotion events (60 Hz)
function playSwing(env, t0) {
  for (let t = 0; t <= 900; t += 16.7) {
    const e = Math.exp(-0.5 * Math.pow((t - 400) / 45, 2));
    const w = 1500 * e;
    env.ctx.performance.now = () => t0 + t;
    env.motion({ rotationRate: { beta: w * 0.8, gamma: w * 0.4, alpha: -w * 0.3 }, accelerationIncludingGravity: { x: 3 * e, y: 1, z: 9.8 } });
  }
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok   ' + name); } catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.stack || e)); }
  fake.registry.forEach((p) => p.destroy()); fake.registry.clear();
}

(async () => {
  console.log('controller.html');
  await test('inline scripts parse; hash code is prefilled (uppercase)', async () => {
    const env = makeEnv({ hash: '#santai-k3m9p' });
    assert.strictEqual(env.els.codeInput.value, 'K3M9P');
    const env2 = makeEnv({ hash: '#abcde' });
    assert.strictEqual(env2.els.codeInput.value, 'ABCDE');
  });

  await test('full flow (Android): MULA -> hello -> swing -> game; buzz + state come back', async () => {
    const got = [], conns = [];
    const host = await HostLink.host({ onConnect: (i) => conns.push(i), onMessage: (m) => got.push(m) });
    const env = makeEnv({ hash: '#' + host.id });
    env.els.startBtn.fire('click');
    await waitFor(() => env.els.screenPlay.classList.contains('on'));
    await waitFor(() => conns.length === 1);
    assert.strictEqual(conns[0].device, 'phone');
    assert.strictEqual(env.els.statusText.textContent, 'Bersambung');
    assert.ok((env.listeners.devicemotion || []).length === 1, 'devicemotion listener attached');
    playSwing(env, 10000);
    await waitFor(() => got.some((m) => m.type === 'swing'));
    const sw = got.find((m) => m.type === 'swing');
    assert.ok(sw.power > 0.8 && sw.power <= 1, 'power ' + sw.power);
    assert.ok(typeof sw.aim === 'number' && typeof sw.peak === 'number');
    assert.strictEqual(env.els.powerNum.textContent, String(Math.round(sw.power * 100)));
    host.send({ type: 'buzz', ms: 60 }); host.send({ type: 'state', text: 'Servis! Hayun sekarang' });
    await waitFor(() => env.els.stateLine.textContent === 'Servis! Hayun sekarang');
    assert.ok(env.vibrations.includes(60), 'buzz vibrates ' + env.vibrations);
    host.close();
  });

  await test('iOS: permission requested inside click; denied -> TAP mode that sends tap', async () => {
    const got = [];
    const host = await HostLink.host({ onMessage: (m) => got.push(m) });
    const env = makeEnv({ hash: '#' + host.id, ios: true, deny: true });
    env.els.startBtn.fire('click');
    await waitFor(() => env.els.screenPlay.classList.contains('on'));
    assert.ok(env.els.tapBtn.classList.contains('on'), 'tap button visible');
    assert.ok(/ditolak/.test(env.els.how.textContent));
    assert.ok(!(env.listeners.devicemotion || []).length);
    env.els.tapBtn.fire('pointerdown');
    await waitFor(() => got.some((m) => m.type === 'tap'));
    host.close();
  });

  await test('motion API present but no sensor data -> falls back to TAP after 2 s', async () => {
    const host = await HostLink.host({});
    const env = makeEnv({ hash: '#' + host.id });
    env.els.startBtn.fire('click');
    await waitFor(() => env.els.screenPlay.classList.contains('on'));
    env.motion({ rotationRate: null, accelerationIncludingGravity: null });   // desktop-style empty event
    await waitFor(() => env.els.tapBtn.classList.contains('on'), 3000);
    host.close();
  });

  await test('wrong code shows the Malay error on the join screen and re-enables MULA', async () => {
    const env = makeEnv({ hash: '#zzzzz' });
    env.els.startBtn.fire('click');
    await waitFor(() => /Kod tidak dijumpai/.test(env.els.joinErr.textContent));
    assert.strictEqual(env.els.startBtn.disabled, false);
    assert.ok(env.els.screenJoin.classList.contains('on'));
  });

  await test('short code is rejected without connecting', async () => {
    const env = makeEnv({ hash: '#ab' });
    env.els.codeInput.value = 'AB'; env.els.startBtn.fire('click');
    assert.ok(/5 aksara/.test(env.els.joinErr.textContent));
  });

  await test('sensitivity slider reaches the detector (weak flick only counts at high sensitivity)', async () => {
    const got = [];
    const host = await HostLink.host({ onMessage: (m) => got.push(m) });
    const env = makeEnv({ hash: '#' + host.id });
    env.els.startBtn.fire('click');
    await waitFor(() => env.els.screenPlay.classList.contains('on'));
    const weak = (t0) => { for (let t = 0; t <= 900; t += 16.7) { const w = 170 * Math.exp(-0.5 * Math.pow((t - 400) / 45, 2));
      env.ctx.performance.now = () => t0 + t; env.motion({ rotationRate: { beta: w, gamma: 0, alpha: 0 }, accelerationIncludingGravity: { x: 0, y: 0, z: 9.8 } }); } };
    weak(20000); await sleep(50);
    assert.ok(!got.some((m) => m.type === 'swing'), 'ignored at 1.0x');
    env.els.sens.value = '1.8'; env.els.sens.fire('input');
    weak(30000);
    await waitFor(() => got.some((m) => m.type === 'swing'));
    host.close();
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
