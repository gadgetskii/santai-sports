'use strict';
// Node tests for js/link.js with a fake Peer. Run: node tests/agentA/link.test.js
const assert = require('assert');
const path = require('path');
const fake = require('./fakepeer.js');
globalThis.Peer = fake.Peer;
const SantaiLink = require(path.join(__dirname, '../../js/link.js'));
Object.assign(SantaiLink.config, { connectTimeoutMs: 400, reconnectWindowMs: 1200, retryDelayMs: 60, helloGraceMs: 80, keepAliveMs: 50 });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 1000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('waitFor timeout'); await sleep(5); } };
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.stack || e)); }
  fake.registry.forEach((p) => p.destroy()); fake.registry.clear(); fake.stats.offlineMode = false; fake.stats.created.length = 0;
}

(async () => {
  console.log('SantaiLink');

  await test('host id format and joinUrl', async () => {
    const h = await SantaiLink.host({});
    assert.ok(/^[abcdefghjkmnpqrstuvwxyz23456789]{5}$/.test(h.id), h.id);
    assert.strictEqual(h.peerId, 'santai-' + h.id);
    assert.strictEqual(h.joinUrl, 'https://gadgetskii.github.io/santai-sports/controller.html#' + h.id);
    h.close();
  });

  await test('id collision (unavailable-id) retries with a new id', async () => {
    const orig = SantaiLink.randomCode; // collision is driven through the registry: pre-take every id the first 3 tries produce
    let n = 0;
    const realRandom = Math.random;
    // make the first three codes identical, pre-register that id
    const taken = new fake.Peer('santai-aaaaa'); await sleep(10);
    const seq = ['a', 'a', 'a'];
    Math.random = () => { const i = n++; return i < 15 ? 0 : realRandom(); };   // 15 draws = 3 codes of 'aaaaa'
    try {
      const h = await SantaiLink.host({});
      assert.notStrictEqual(h.id, 'aaaaa');
      assert.ok(fake.stats.created.filter((x) => x === 'santai-aaaaa').length >= 2, 'retried');
      h.close();
    } finally { Math.random = realRandom; }
  });

  await test('host gives up with a Malay error after too many collisions', async () => {
    const realRandom = Math.random; Math.random = () => 0;
    await new fake.Peer('santai-aaaaa'); await sleep(10);
    try { await SantaiLink.host({}); assert.fail('should reject'); }
    catch (e) { assert.ok(/Kod permainan sudah digunakan/.test(e.message), e.message); assert.strictEqual(e.code, 'taken'); }
    finally { Math.random = realRandom; }
  });

  await test('host accepts multiple connections; routing both ways; onConnect gets hello device', async () => {
    const got = { connect: [], msgs: [], disc: [] };
    const h = await SantaiLink.host({
      onConnect: (i) => got.connect.push(i), onDisconnect: (i) => got.disc.push(i), onMessage: (m, i) => got.msgs.push([m, i])
    });
    const fromA = [], fromB = [];
    const a = await SantaiLink.join(h.id, { onMessage: (m) => fromA.push(m) });
    const b = await SantaiLink.join('santai-' + h.id.toUpperCase(), { onMessage: (m) => fromB.push(m) });
    assert.ok(a.send({ type: 'hello', device: 'phone', name: 'A' }));
    assert.ok(b.send({ type: 'hello', device: 'joycon' }));
    await waitFor(() => got.connect.length === 2);
    assert.deepStrictEqual(got.connect.map((c) => c.device).sort(), ['joycon', 'phone']);
    assert.strictEqual(h.count, 2);
    a.send({ type: 'swing', power: 0.7, aim: -0.2, peak: 1000 });
    b.send({ type: 'tap' });
    await waitFor(() => got.msgs.filter(([m]) => m.type !== 'hello').length === 2);
    const sw = got.msgs.find(([m]) => m.type === 'swing');
    assert.strictEqual(sw[0].power, 0.7); assert.ok(sw[1].peerId);
    assert.strictEqual(h.send({ type: 'buzz', ms: 60 }), 2);
    await waitFor(() => fromA.length === 1 && fromB.length === 1);
    assert.deepStrictEqual(fromA[0], { type: 'buzz', ms: 60 });
    a.close();
    await waitFor(() => got.disc.length === 1);
    assert.strictEqual(h.count, 1);
    h.close();
  });

  await test('onConnect still fires (device unknown) if the phone never says hello', async () => {
    const connects = [];
    const h = await SantaiLink.host({ onConnect: (i) => connects.push(i) });
    await SantaiLink.join(h.id, {});
    await waitFor(() => connects.length === 1);
    assert.strictEqual(connects[0].device, 'unknown');
    h.close();
  });

  await test('wrong code -> peer-unavailable -> Malay "kod tidak dijumpai"', async () => {
    try { await SantaiLink.join('zzzzz', {}); assert.fail('should reject'); }
    catch (e) { assert.ok(/Kod tidak dijumpai/.test(e.message), e.message); assert.strictEqual(e.code, 'notFound'); }
  });

  await test('bad code format -> Malay message', async () => {
    for (const bad of ['', 'abc', 'ab-cd', 'abcdef', 'il0o1']) {
      try { await SantaiLink.join(bad, {}); assert.fail('should reject ' + bad); }
      catch (e) { assert.strictEqual(e.code, 'badCode'); assert.ok(/Kod tidak sah/.test(e.message)); }
    }
  });

  await test('no internet (network error / offline flag / no Peer lib)', async () => {
    fake.stats.offlineMode = true;
    try { await SantaiLink.join('abcde', {}); assert.fail('x'); } catch (e) { assert.ok(/internet/i.test(e.message), e.message); }
    try { await SantaiLink.host({}); assert.fail('x'); } catch (e) { assert.ok(/internet/i.test(e.message), e.message); }
    fake.stats.offlineMode = false;
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    try { await SantaiLink.join('abcde', {}); assert.fail('x'); } catch (e) { assert.ok(/Tiada sambungan internet/.test(e.message), e.message); }
    delete globalThis.navigator;   // (falls back to the built-in getter again)
    const P = globalThis.Peer; delete globalThis.Peer;
    try { await SantaiLink.host({}); assert.fail('x'); } catch (e) { assert.ok(/PeerJS/.test(e.message)); }
    globalThis.Peer = P;
  });

  await test('connect timeout -> Malay message', async () => {
    const P = globalThis.Peer;
    globalThis.Peer = class extends P { constructor() { super(); this._silent = true; } connect() { return new (class extends require('events') {})(); } };
    // a Peer whose connect() never opens and never errors
    globalThis.Peer.prototype.connect = function () { const e = new (require('events'))(); e.on = e.addListener; return e; };
    const h = new P('santai-bbbbb'); await sleep(10);
    try { await SantaiLink.join('bbbbb', {}); assert.fail('x'); } catch (e) { assert.strictEqual(e.code, 'timeout'); assert.ok(/terlalu lama/.test(e.message)); }
    globalThis.Peer = P;
  });

  await test('auto-reconnect: connection drops, phone reconnects, hello can be resent, host not double-notified', async () => {
    const ev = { conn: 0, disc: 0, msgs: [] };
    const h = await SantaiLink.host({ onConnect: () => ev.conn++, onDisconnect: () => ev.disc++, onMessage: (m) => ev.msgs.push(m) });
    const st = { reconnecting: 0, reconnected: 0, closed: 0 };
    let ctl;
    ctl = await SantaiLink.join(h.id, {
      onReconnecting: () => st.reconnecting++, onReconnect: () => { st.reconnected++; ctl.send({ type: 'hello', device: 'phone' }); },
      onClose: () => st.closed++
    });
    ctl.send({ type: 'hello', device: 'phone' });
    await waitFor(() => ev.conn === 1);
    // drop the link from the phone side's peer
    [...fake.registry.values()].find((p) => p.id.startsWith('rnd'))._dropAll();
    await waitFor(() => st.reconnected === 1, 2000);
    assert.strictEqual(st.reconnecting, 1); assert.strictEqual(st.closed, 0);
    assert.ok(ctl.connected);
    ctl.send({ type: 'tap' });
    await waitFor(() => ev.msgs.some((m) => m.type === 'tap'));
    assert.strictEqual(ev.conn - ev.disc, 1, 'host sees exactly one live phone (connect/disconnect balanced)');
    ctl.close(); h.close();
  });

  await test('reconnect gives up after the window and calls onClose with a Malay message', async () => {
    const h = await SantaiLink.host({});
    const st = { closed: null, reconnecting: 0 };
    const ctl = await SantaiLink.join(h.id, { onReconnecting: () => st.reconnecting++, onClose: (i) => { st.closed = i; } });
    h.close();                       // game disappears for good
    await waitFor(() => st.closed, 3000);
    assert.strictEqual(st.reconnecting, 1);
    assert.ok(/Sambungan terputus/.test(st.closed.message));
    assert.strictEqual(ctl.send({ type: 'tap' }), false);
  });

  await test('user close() does not trigger onClose or reconnect', async () => {
    const h = await SantaiLink.host({});
    let closed = 0, rec = 0;
    const ctl = await SantaiLink.join(h.id, { onClose: () => closed++, onReconnecting: () => rec++ });
    ctl.close(); await sleep(300);
    assert.strictEqual(closed, 0); assert.strictEqual(rec, 0);
    h.close();
  });

  await test('string JSON payloads are parsed, junk ignored', async () => {
    const msgs = [];
    const h = await SantaiLink.host({ onMessage: (m) => msgs.push(m) });
    const ctl = await SantaiLink.join(h.id, {});
    const raw = [...fake.registry.values()].find((p) => p.id.startsWith('rnd')).conns[0];
    raw.other.emit('data', '{"type":"tap"}'); raw.other.emit('data', 'not json'); raw.other.emit('data', 42);
    assert.deepStrictEqual(msgs.map((m) => m.type), ['tap']);
    ctl.close(); h.close();
  });

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
