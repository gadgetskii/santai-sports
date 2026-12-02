/* Santai Sports - PeerJS wrapper (global SantaiLink). Requires global `Peer` (PeerJS 1.5.x).
 * Game screen: SantaiLink.host(handlers) -> { id, peerId, joinUrl, send, close, connections, count }
 * Phone:       SantaiLink.join(code, handlers) -> { send, close, connected, code }
 * host.id is the short 5-character code; join() accepts the short code or the full "santai-xxxxx" id.
 * All rejections are Error objects with a Malay `message` and a `code` (PeerJS error type or own code).
 */
(function (root) {
  'use strict';

  var PREFIX = 'santai-';
  var ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';   // a-z and 2-9 without i, l, o (confusing)
  var DEFAULT_BASE = 'https://gadgetskii.github.io/santai-sports/';

  var cfg = {
    connectTimeoutMs: 15000,
    reconnectWindowMs: 30000,
    retryDelayMs: 1500,
    helloGraceMs: 2000,
    maxIdTries: 10,
    keepAliveMs: 3000
  };

  var MSG = {
    noPeer: 'Pustaka sambungan (PeerJS) gagal dimuatkan. Semak internet anda dan muat semula halaman.',
    offline: 'Tiada sambungan internet. Semak Wi-Fi atau data mudah alih anda.',
    notFound: 'Kod tidak dijumpai. Semak kod pada skrin permainan dan cuba lagi.',
    badCode: 'Kod tidak sah. Kod mempunyai 5 aksara.',
    timeout: 'Sambungan mengambil masa terlalu lama. Cuba lagi.',
    server: 'Pelayan sambungan tidak dapat dihubungi. Cuba sebentar lagi.',
    taken: 'Kod permainan sudah digunakan. Cuba lagi.',
    browser: 'Pelayar anda tidak menyokong sambungan ini. Cuba Chrome atau Safari yang terkini.',
    closed: 'Sambungan ditutup oleh permainan.',
    lost: 'Sambungan terputus dan tidak dapat disambung semula.',
    generic: 'Ralat sambungan. Cuba lagi.'
  };

  function makeErr(code, extra) {
    var e = new Error(MSG[code] || MSG.generic);
    e.code = code;
    if (extra) e.detail = extra;
    return e;
  }

  // Map a PeerJS error (or Error) to our Malay Error.
  function mapError(err) {
    var type = err && err.type;
    switch (type) {
      case 'peer-unavailable': return makeErr('notFound', type);
      case 'unavailable-id': return makeErr('taken', type);
      case 'network': return makeErr('offline', type);
      case 'server-error':
      case 'socket-error':
      case 'socket-closed': return makeErr(offline() ? 'offline' : 'server', type);
      case 'browser-incompatible': return makeErr('browser', type);
      case 'timeout': return makeErr('timeout', type);
      case 'closed': return makeErr('closed', type);
      default:
        if (err instanceof Error && err.code && MSG[err.code]) return err;
        var e = makeErr('generic', type || (err && err.message));
        return e;
    }
  }

  function offline() {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  function hasPeer() { return typeof Peer !== 'undefined'; }

  function randomCode() {
    var s = '';
    for (var i = 0; i < 5; i++) s += ALPHABET.charAt(Math.floor(Math.random() * ALPHABET.length));
    return s;
  }

  function normalizeCode(c) {
    c = String(c == null ? '' : c).trim().toLowerCase();
    if (c.charAt(0) === '#') c = c.slice(1);
    if (c.indexOf(PREFIX) === 0) c = c.slice(PREFIX.length);
    return /^[a-z2-9]{5}$/.test(c) ? c : '';
  }

  function safeDestroy(p) { try { if (p && !p.destroyed) p.destroy(); } catch (e) { /* ignore */ } }
  function safeClose(c) { try { if (c) c.close(); } catch (e) { /* ignore */ } }

  function parseData(d) {
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { return null; } }
    return d && typeof d === 'object' ? d : null;
  }

  function baseUrl() {
    try {
      if (typeof location !== 'undefined' && /^https?:/.test(location.href)) {
        return new URL('./', location.href).href;
      }
    } catch (e) { /* fall through */ }
    return DEFAULT_BASE;
  }

  // ---------------------------------------------------------------- host
  function host(handlers) {
    handlers = handlers || {};
    return new Promise(function (resolve, reject) {
      if (!hasPeer()) return reject(makeErr('noPeer'));
      if (offline()) return reject(makeErr('offline'));

      var tries = 0, settled = false, peer = null, timer = null, keepTimer = null, closed = false;
      var recs = {};   // peerId -> { conn, device, announced, stale, graceTimer }

      var h = {
        id: '', peerId: '', joinUrl: '',
        send: send, close: close, connections: connections,
        get count() { return Object.keys(recs).length; }
      };

      function info(rec, pid) { return { peerId: pid, device: rec.device || 'unknown' }; }

      function call(name, a, b) {
        try { if (typeof handlers[name] === 'function') handlers[name](a, b); } catch (e) { /* ignore */ }
      }

      function announce(rec, pid) {
        if (rec.announced || rec.stale) return;
        rec.announced = true;
        clearTimeout(rec.graceTimer);
        call('onConnect', info(rec, pid));
      }

      function handleConn(conn) {
        var pid = conn.peer;
        var rec = { conn: conn, device: null, announced: false, stale: false, graceTimer: null };
        var old = recs[pid];
        if (old) {                       // same phone reconnecting: swap silently
          old.stale = true; clearTimeout(old.graceTimer);
          rec.announced = old.announced; rec.device = old.device;
          safeClose(old.conn);
        }
        recs[pid] = rec;

        function startGrace() {
          if (rec.announced || rec.graceTimer) return;
          rec.graceTimer = setTimeout(function () { announce(rec, pid); }, cfg.helloGraceMs);
        }
        conn.on('open', startGrace);
        if (conn.open) startGrace();
        conn.on('data', function (data) {
          var msg = parseData(data);
          if (!msg || rec.stale) return;
          if (msg.type === 'hello' && msg.device) rec.device = String(msg.device);
          announce(rec, pid);
          call('onMessage', msg, info(rec, pid));
        });
        conn.on('close', function () {
          clearTimeout(rec.graceTimer);
          if (rec.stale || recs[pid] !== rec) return;
          delete recs[pid];
          if (rec.announced) call('onDisconnect', info(rec, pid));
        });
        conn.on('error', function () { /* the close event follows if the link is dead */ });
      }

      function send(msg) {
        var n = 0;
        Object.keys(recs).forEach(function (pid) {
          var c = recs[pid].conn;
          if (c && c.open !== false) { try { c.send(msg); n++; } catch (e) { /* ignore */ } }
        });
        return n;
      }

      function connections() {
        return Object.keys(recs).map(function (pid) { return info(recs[pid], pid); });
      }

      function close() {
        closed = true;
        clearTimeout(timer); clearInterval(keepTimer);
        Object.keys(recs).forEach(function (pid) {
          recs[pid].stale = true; clearTimeout(recs[pid].graceTimer); safeClose(recs[pid].conn);
        });
        recs = {};
        safeDestroy(peer);
      }

      function fail(err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        closed = true;
        reject(err);
      }

      function attempt() {
        tries++;
        var code = randomCode();
        var p;
        try { p = new Peer(PREFIX + code); } catch (e) { return fail(mapError(e)); }
        peer = p;
        timer = setTimeout(function () {
          if (settled || peer !== p) return;
          safeDestroy(p); fail(makeErr('timeout'));
        }, cfg.connectTimeoutMs);

        p.on('open', function () {
          if (peer !== p || settled || closed) return;
          clearTimeout(timer);
          settled = true;
          h.id = code; h.peerId = PREFIX + code;
          h.joinUrl = baseUrl() + 'controller.html#' + code;
          p.on('connection', handleConn);
          p.on('disconnected', function () {
            if (closed) return;
            try { if (!p.destroyed) p.reconnect(); } catch (e) { /* keepAlive retries */ }
          });
          p.on('close', function () { if (!closed) call('onError', makeErr('lost')); });
          keepTimer = setInterval(function () {
            if (closed) return;
            try { if (p.disconnected && !p.destroyed) p.reconnect(); } catch (e) { /* ignore */ }
          }, cfg.keepAliveMs);
          resolve(h);
        });

        p.on('error', function (err) {
          if (peer !== p || closed && settled) return;
          if (!settled) {
            clearTimeout(timer);
            safeDestroy(p);
            if (err && err.type === 'unavailable-id' && tries < cfg.maxIdTries) { attempt(); return; }
            return fail(mapError(err));
          }
          // after open: report, keepAlive handles signalling reconnects
          call('onError', mapError(err));
        });
      }

      attempt();
    });
  }

  // ---------------------------------------------------------------- join
  // One connection attempt with its own fresh Peer. Resolves { peer, conn } or rejects with a Malay Error.
  function openOnce(code, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var done = false, peer = null, timer = null;
      function failIt(err) {
        if (done) return;
        done = true; clearTimeout(timer); safeDestroy(peer); reject(err);
      }
      try { peer = new Peer(); } catch (e) { return reject(mapError(e)); }
      timer = setTimeout(function () { failIt(makeErr('timeout')); }, timeoutMs);
      peer.on('error', function (err) { failIt(mapError(err)); });
      peer.on('open', function () {
        if (done) return;
        var conn;
        try { conn = peer.connect(PREFIX + code, { serialization: 'json', reliable: true }); }
        catch (e) { return failIt(mapError(e)); }
        conn.on('open', function () {
          if (done) return;
          done = true; clearTimeout(timer);
          resolve({ peer: peer, conn: conn });
        });
        conn.on('error', function (err) { failIt(mapError(err)); });
        conn.on('close', function () { failIt(makeErr('closed')); });
      });
    });
  }

  function join(codeIn, handlers) {
    handlers = handlers || {};
    return new Promise(function (resolve, reject) {
      if (!hasPeer()) return reject(makeErr('noPeer'));
      var code = normalizeCode(codeIn);
      if (!code) return reject(makeErr('badCode'));
      if (offline()) return reject(makeErr('offline'));

      var cur = null, userClosed = false, reconnecting = false, finished = false, retryTimer = null;

      function call(name, a) {
        try { if (typeof handlers[name] === 'function') handlers[name](a); } catch (e) { /* ignore */ }
      }

      var ctl = {
        code: code,
        get connected() { return !!(cur && cur.conn && cur.conn.open !== false && !reconnecting && !finished); },
        send: function (msg) {
          if (!ctl.connected) return false;
          try { cur.conn.send(msg); return true; } catch (e) { return false; }
        },
        close: function () {
          userClosed = true; finished = true;
          clearTimeout(retryTimer);
          if (cur) { safeClose(cur.conn); safeDestroy(cur.peer); }
        }
      };

      function wire(r) {
        cur = r;
        r.conn.on('data', function (d) {
          if (cur !== r) return;
          var m = parseData(d);
          if (m) call('onMessage', m);
        });
        r.conn.on('close', function () { if (cur === r) lost(); });
        r.conn.on('error', function () { /* close follows */ });
        r.peer.on('error', function () { /* data link may still be fine */ });
        r.peer.on('disconnected', function () {
          try { if (!r.peer.destroyed) r.peer.reconnect(); } catch (e) { /* ignore */ }
        });
        r.peer.on('close', function () { if (cur === r) lost(); });
      }

      function finalClose(reason) {
        if (finished) return;
        finished = true;
        call('onClose', { reason: reason, message: MSG.lost });
      }

      function lost() {
        if (userClosed || finished || reconnecting) return;
        reconnecting = true;
        call('onReconnecting');
        var deadline = Date.now() + cfg.reconnectWindowMs;
        (function loop() {
          if (userClosed || finished) return;
          var left = deadline - Date.now();
          if (left <= 0) { reconnecting = false; return finalClose('timeout'); }
          if (cur) { safeClose(cur.conn); safeDestroy(cur.peer); }
          openOnce(code, Math.min(cfg.connectTimeoutMs, left)).then(function (r) {
            if (userClosed || finished) { safeDestroy(r.peer); return; }
            reconnecting = false;
            wire(r);
            call('onReconnect');
          }, function () {
            retryTimer = setTimeout(loop, cfg.retryDelayMs);
          });
        })();
      }

      openOnce(code, cfg.connectTimeoutMs).then(function (r) {
        wire(r);
        resolve(ctl);
      }, reject);
    });
  }

  var api = { host: host, join: join, config: cfg, messages: MSG, normalizeCode: normalizeCode,
              randomCode: randomCode, PREFIX: PREFIX, version: 1 };
  root.SantaiLink = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
