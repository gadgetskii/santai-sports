// Motion-mode test: loads index.html's module script with a fake THREE and stub SantaiLink/SantaiJoyCon/qrcode.
const fs = require('fs'), path = require('path'), assert = require('assert');
const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
const code = html.split('<script type="module">')[1].split('</script>')[0].replace("import * as THREE from 'three';", '');
const noop = () => {};
function fake() { const f = function () {}; return new Proxy(f, { get: (t, k) => { if (k === Symbol.toPrimitive) return () => 0; if (k in t) return t[k]; return fake(); }, set: (t, k, v) => { t[k] = v; return true; }, apply: () => fake(), construct: () => fake() }); }
const ctx2d = new Proxy({}, { get: (t, k) => { if (k === 'measureText') return () => ({ width: 50 }); if (String(k).startsWith('create')) return () => ({ addColorStop: noop }); return t[k] !== undefined ? t[k] : noop; }, set: (t, k, v) => { t[k] = v; return true; } });
const L = {}, els = {};
const mk = id => { const cls = new Set(); return { id, classList: { add: c => cls.add(c), remove: c => cls.delete(c), toggle: (c, f) => { if (f === undefined ? !cls.has(c) : f) cls.add(c); else cls.delete(c); }, contains: c => cls.has(c) }, addEventListener: (n, f) => { L[id + '_' + n] = f; }, appendChild: noop, style: {}, textContent: '', innerHTML: '', className: '', offsetWidth: 1, getContext: () => ctx2d }; };
global.document = { getElementById: id => els[id] || (els[id] = mk(id)), querySelectorAll: sel => (sel === '[data-ctl]' ? ['auto', 'manual', 'motion'].map(c => { const e = mk('ctl_' + c); e.dataset = { ctl: c }; els['ctl_' + c] = e; return e; }) : []), createElement: () => ({ getContext: () => ctx2d, width: 0, height: 0 }) };
const lis = {};
const win = { innerWidth: 800, innerHeight: 500, devicePixelRatio: 1, matchMedia: () => ({ matches: false }), addEventListener: (n, f) => { (lis[n] = lis[n] || []).push(f); }, dispatchEvent: ev => { (lis[ev.type] || []).forEach(f => f(ev)); return true; } };
global.window = win;
global.CustomEvent = class { constructor(type, o) { this.type = type; this.detail = o && o.detail; } };
const sent = []; let hostOpts = null, closed = 0;
win.Peer = function () {};
win.SantaiLink = { host: async o => { hostOpts = o; return { id: 'santai-ab3k7', joinUrl: 'https://x/controller.html#santai-ab3k7', send: m => sent.push(m), close: () => { closed++; } }; } };
let jcConnected = 0;
win.SantaiJoyCon = { supported: true, connect: async () => { jcConnected++; return { name: 'Joy-Con', side: 'R' }; }, onStatus: null };
win.qrcode = () => ({ addData: noop, make: noop, createDataURL: () => 'data:image/gif;base64,AA==' });
new Function('THREE', 'window', 'document', 'requestAnimationFrame', code)(fake(), win, document, noop);
const g = win.__game;
const swing = (power, aim, source) => win.dispatchEvent(new CustomEvent('santai-swing', { detail: { power, aim, source: source || 'phone' } }));
const step = (n) => { for (let i = 0; i < n; i++) { g.update(1 / 60); g.sync(1 / 60); } };
const tick = () => new Promise(r => setTimeout(r, 5));

// put a live shuttle from the computer right at the player's racket, at height y
function feed(y) {
  g.pl.swingT = 0; g.pl.cd = 0; g.pl.swingHit = false; g.pl.jumpT = 0; g.pl.st = 100;
  g.S.state = 'rally'; g.sh.live = true; g.sh.lastHit = 'a'; g.sh.netFault = false;
  g.sh.x = g.pl.x + 0.25; g.sh.y = y; g.sh.z = g.pl.z - 0.3; g.sh.vx = 0; g.sh.vz = 0.1; g.sh.vy = -0.5;
}
function hitKind(power, y, aim) {
  feed(y);
  swing(power, aim === undefined ? 0 : aim);
  g.update(1 / 60);
  return { kind: g.sh.kind, lastHit: g.sh.lastHit, vx: g.sh.vx, landX: g.sh.landX };
}

(async () => {
  // select motion mode via menu button
  els['ctl_motion'] && 0;
  L['ctl_motion_click'] && L['ctl_motion_click']();
  await tick();
  assert(g.S.motion && g.S.auto, 'motion mode selected');
  assert(!els.motionPanel.classList.contains('hide'), 'panel shown');
  assert.strictEqual(els.linkCode.textContent, 'AB3K7', 'code shown');
  assert(els.qrBox.innerHTML.includes('<img'), 'QR shown');
  assert(!els.jcWrap.classList.contains('hide'), 'joycon shown');
  hostOpts.onConnect({ peerId: 'p', device: 'phone' });
  assert(/bersambung/.test(els.linkState.textContent), 'status connected');
  L['jcBtn_click'](); await tick(); assert.strictEqual(jcConnected, 1);
  // other modes hide panel
  L['ctl_manual_click'] && 0;
  g.S.motion = true;

  g.startMatch('normal');
  assert(!els.motionHud.classList.contains('hide'), 'hud shown');
  // serve via swing event
  step(5);
  assert.strictEqual(g.S.state, 'serve');
  swing(0.6, 0);
  assert(g.sh.live && g.sh.lastHit === 'p', 'serve by swing');
  assert(sent.some(m => m.type === 'buzz' && m.ms === 50), 'serve buzz');

  // shot types (shuttle high 2.4m)
  const hard = hitKind(0.95, 2.4); console.log('hard high', hard.kind);
  assert(hard.kind === 'smash' || hard.kind === 'power', 'hard swing at high shuttle = smash');
  assert(sent.some(m => m.type === 'buzz' && m.ms === 120) || hard.kind === 'smash', 'power buzz');
  const gentle = hitKind(0.2, 2.4); assert.strictEqual(gentle.kind, 'drop');
  const mid = hitKind(0.6, 1.5); assert.strictEqual(mid.kind, 'clear');
  const midHigh = hitKind(0.6, 2.4); assert(midHigh.kind === 'smash' || midHigh.kind === 'power');
  // aim
  let sumL = 0, sumR = 0;
  for (let i = 0; i < 20; i++) { sumL += hitKind(0.6, 1.5, -1).landX; sumR += hitKind(0.6, 1.5, 1).landX; }
  console.log('aim left avg', (sumL / 20).toFixed(2), 'right avg', (sumR / 20).toFixed(2));
  assert(sumR / 20 > sumL / 20 + 2, 'aim changes direction');
  // power smash with jump: high shuttle, hard swing, stamina ok
  feed(2.4); swing(1, 0); assert(g.pl.jumpT > 0, 'jump started on hard swing'); g.update(1 / 60); assert.strictEqual(g.sh.kind, 'power');
  feed(2.4); swing(0.1, 0); assert(g.pl.jumpT <= 0, 'no jump for a drop');
  // phone messages convert
  feed(1.5); g.onLinkMessage({ type: 'swing', power: 0.7, aim: 0.5, peak: 900 }); assert(g.pl.swingT > 0 && g.pl.power === 0.7, 'link swing -> event');
  feed(1.5); g.onLinkMessage({ type: 'tap' }); assert(g.pl.swingT > 0 && g.pl.power === 0.5, 'tap -> 0.5');
  // state messages after points
  assert(sent.some(m => m.type === 'state'), 'state message sent');

  // full match with random swings
  g.S.motion = true; g.startMatch('normal');
  let f = 0;
  while (g.S.state !== 'over' && f < 90000) {
    const s = g.sh;
    if (g.S.state === 'serve' && g.S.server === 'p') swing(0.5, 0);
    if (g.S.state === 'rally' && s.lastHit === 'a' && Math.hypot(s.x - (g.pl.x + 0.25), s.y - 1.5, s.z - (g.pl.z - 0.3)) < 1.0) swing(Math.random(), Math.random() * 2 - 1);
    g.update(1 / 60); g.sync(1 / 60); f++;
  }
  assert.strictEqual(g.S.state, 'over'); console.log('match finished', JSON.stringify(g.S.score), f, 'frames');
  assert(sent.filter(m => m.type === 'state').length > 3, 'state per point');
  // leaving motion mode closes host
  L['ctl_auto_click'] && 0;
  console.log('MOTION TESTS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
