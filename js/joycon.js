/* Santai Sports - Joy-Con over WebHID. Global: SantaiJoyCon (see docs/CONTRACT.md section 5).
 *
 * Protocol notes (dekuNukem/Nintendo_Switch_Reverse_Engineering):
 *  - Output report 0x01 data (after report id): [packetCounter(0..15), 8 rumble bytes, subcommand, args...]
 *    Neutral rumble = 00 01 40 40 00 01 40 40.
 *  - Subcommands: 0x40 enable IMU (arg 1), 0x03 input report mode (0x30 = full, 60 Hz),
 *    0x48 enable vibration (arg 1), 0x30 player lights (arg bitmask).
 *  - Input report 0x30 (offsets in the doc include the report id as byte 0; WebHID strips it, so subtract 1):
 *      doc 1 timer, 2 battery, 3..5 buttons, 6..8 left stick, 9..11 right stick, 12 vibrator,
 *      13..48 = 3 IMU frames x 12 bytes: accel xyz, gyro xyz, int16 little-endian.
 *  - Units: accel +-8G => raw * 0.000244 G (1/4096), gyro +-2000 dps => raw * 0.06103 deg/s.
 *  - Report 0x3F = simple HID report (buttons only): what a pad sends when the IMU/0x30 mode never started.
 *
 * Device picker choice: first requestDevice with Nintendo vendor 0x057e and the known product ids
 * (Joy-Con L/R, Pro, charging grip). If that returns nothing, a second call with the generic
 * "gamepad" usage filter {usagePage:1, usage:5} lets clones with other ids be chosen. Because a
 * second picker may be refused by the browser (no fresh click), connect({ wide: true }) goes straight
 * to the wide picker and the test page offers a button for it.
 */
(function (root) {
  'use strict';

  var G = 9.80665;
  var CFG = {
    accelScale: 0.000244 * G,   // raw -> m/s^2
    gyroScale: 0.06103,         // raw -> deg/s
    retryMs: 1500,              // resend enable commands if no 0x30 within this time
    maxRetries: 6,
    cmdGapMs: 40,
    zeroFramesVerdict: 45,      // this many all-zero IMU frames => "no IMU data"
    buttonCooldownMs: 120
  };
  var NINTENDO_FILTERS = [
    { vendorId: 0x057e, productId: 0x2006 },
    { vendorId: 0x057e, productId: 0x2007 },
    { vendorId: 0x057e, productId: 0x2009 },
    { vendorId: 0x057e, productId: 0x200e }
  ];
  var WIDE_FILTERS = [{ usagePage: 0x01, usage: 0x05 }];
  var NEUTRAL_RUMBLE = [0x00, 0x01, 0x40, 0x40, 0x00, 0x01, 0x40, 0x40];

  // Axis mapping Joy-Con raw frame -> contract "phone" frame (x right edge, y top = stick end, z out of face).
  // ASSUMPTION (verify with the test page "gravity" line): raw +X runs along the long axis toward the
  // trigger (ZL/ZR) end, raw +Y toward the right-hand side when the face is toward you, raw +Z out of the face.
  // Left Joy-Con: stick end = trigger end => y = rx, x = -ry. Right Joy-Con: stick end is the opposite end
  // => y = -rx, x = ry. Both matrices have determinant +1 (rotation), so gyro signs stay consistent.
  var MAPS = {
    L: [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    R: [[0, 1, 0], [-1, 0, 0], [0, 0, 1]]
  };

  function now() {
    return (root.performance && root.performance.now) ? root.performance.now() : Date.now();
  }
  function apply(m, v) {
    return [
      m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
      m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
      m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]
    ];
  }

  // ---- pure helpers (exported for tests) ----
  function buildSubcommand(counter, subcmd, args) {
    var d = new Uint8Array(48);
    d[0] = counter & 0x0f;
    for (var i = 0; i < 8; i++) d[1 + i] = NEUTRAL_RUMBLE[i];
    d[9] = subcmd;
    for (var j = 0; j < (args || []).length; j++) d[10 + j] = args[j];
    return d;
  }
  function sideFromProduct(productId, name) {
    if (productId === 0x2006) return 'L';
    if (productId === 0x2007) return 'R';
    if (productId === 0x2009) return 'PRO';
    if (productId === 0x200e) return 'GRIP';
    var n = String(name || '');
    if (/\(L\)|left/i.test(n)) return 'L';
    return 'R';
  }
  function mapForSide(side) { return side === 'L' ? MAPS.L : MAPS.R; }
  function u8(data) {
    if (data instanceof Uint8Array) return data;
    if (data && data.buffer) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return new Uint8Array(data);
  }
  function s16(b, o) { var v = b[o] | (b[o + 1] << 8); return v & 0x8000 ? v - 0x10000 : v; }

  // data = report body WITHOUT the report id. Returns null if too short.
  function parseReport30(data) {
    var b = u8(data);
    if (b.length < 12) return null;
    var out = { timer: b[0], buttons: { right: b[2] || 0, shared: b[3] || 0, left: b[4] || 0 }, frames: [] };
    for (var f = 0; f < 3; f++) {
      var o = 12 + f * 12;
      if (o + 12 > b.length) break;
      out.frames.push({
        ax: s16(b, o), ay: s16(b, o + 2), az: s16(b, o + 4),
        gx: s16(b, o + 6), gy: s16(b, o + 8), gz: s16(b, o + 10)
      });
    }
    return out;
  }
  // Raw int16 frame -> contract units/frame.
  function convertFrame(raw, side) {
    var m = mapForSide(side);
    var a = apply(m, [raw.ax * CFG.accelScale, raw.ay * CFG.accelScale, raw.az * CFG.accelScale]);
    var g = apply(m, [raw.gx * CFG.gyroScale, raw.gy * CFG.gyroScale, raw.gz * CFG.gyroScale]);
    return { ax: a[0], ay: a[1], az: a[2], gx: g[0], gy: g[1], gz: g[2] };
  }
  function isZeroFrame(r) { return !(r.ax || r.ay || r.az || r.gx || r.gy || r.gz); }
  // Swing-worthy button bits: right byte (Y X B A SR SL R ZR) and left byte (dpad SR SL L ZL).
  function swingButtonBits(btn) { return (btn.right & 0xff) | ((btn.left & 0xff) << 8); }

  // ---- connection state ----
  var S = {
    device: null, side: 'R', name: '', counter: 0, det: null,
    timers: [], retries: 0, lastReport30: 0, lastBtnBits: 0, lastBtnT: 0,
    imuFrames: 0, zeroFrames: 0, goodFrames: 0, firstT: 0, lastT: 0, reports30: 0,
    reportIds: {}, buttonPresses: 0, gravity: null, onDisconnectBound: null, onReportBound: null
  };
  var API = {
    supported: !!(root.navigator && 'hid' in root.navigator),
    onStatus: null, onSample: null,
    verdict: 'tunggu',   // 'tunggu' | 'berjaya' | 'butang' | 'tiada'
    config: CFG,
    _internal: {
      buildSubcommand: buildSubcommand, parseReport30: parseReport30, convertFrame: convertFrame,
      sideFromProduct: sideFromProduct, swingButtonBits: swingButtonBits, MAPS: MAPS,
      NINTENDO_FILTERS: NINTENDO_FILTERS, WIDE_FILTERS: WIDE_FILTERS, NEUTRAL_RUMBLE: NEUTRAL_RUMBLE
    }
  };

  function status(t) {
    API.lastStatus = t;
    if (typeof API.onStatus === 'function') { try { API.onStatus(t); } catch (e) {} }
  }
  function setVerdict(v) { API.verdict = v; }
  function clearTimers() {
    S.timers.forEach(function (t) { clearTimeout(t); clearInterval(t); });
    S.timers = [];
  }
  function later(fn, ms) { var t = setTimeout(fn, ms); S.timers.push(t); return t; }

  function sendSub(subcmd, args) {
    var dev = S.device;
    if (!dev || !dev.opened) return Promise.resolve();
    var data = buildSubcommand(S.counter, subcmd, args);
    S.counter = (S.counter + 1) & 0x0f;
    API.packetsSent = (API.packetsSent || 0) + 1;
    return Promise.resolve().then(function () { return dev.sendReport(0x01, data); }).catch(function () {
      API.sendErrors = (API.sendErrors || 0) + 1;
    });
  }
  function sendEnableSequence() {
    var seq = [[0x40, [0x01]], [0x03, [0x30]], [0x48, [0x01]], [0x30, [0x01]]];
    seq.forEach(function (c, i) { later(function () { sendSub(c[0], c[1]); }, i * CFG.cmdGapMs); });
  }
  function watchdog() {
    if (!S.device) return;
    var sinceReport = now() - S.lastReport30;
    if (S.reports30 > 0 && sinceReport < CFG.retryMs) return;
    if (S.retries >= CFG.maxRetries) {
      if (!S.gaveUp) {
        S.gaveUp = true;
        if (S.reportIds[0x3f] || Object.keys(S.reportIds).length) {
          setVerdict('butang');
          status('Joy-Con ini hantar butang sahaja, tiada data gerakan. Tekan butang untuk mengayun.');
        } else {
          setVerdict('tiada');
          status('Tiada data diterima dari Joy-Con. Cuba pasang semula di Bluetooth Windows, kemudian sambung lagi.');
        }
      }
      return;
    }
    S.retries++;
    API.retries = S.retries;
    if (S.retries > 1 && Object.keys(S.reportIds).length === 0) {
      status('Menunggu data dari Joy-Con... (cuba ' + S.retries + ')');
    } else if (S.retries > 1) {
      status('Joy-Con belum hantar data gerakan, mencuba semula... (cuba ' + S.retries + ')');
    }
    sendEnableSequence();
  }

  function dispatchSwing(power, aim) {
    try {
      root.dispatchEvent(new root.CustomEvent('santai-swing',
        { detail: { power: power, aim: aim, source: 'joycon' } }));
    } catch (e) {}
  }

  function onReport(e) {
    var id = e.reportId;
    S.reportIds[id] = (S.reportIds[id] || 0) + 1;
    var t = now();
    if (id === 0x30) { handle30(e, t); return; }
    if (id === 0x3f) {
      var b = u8(e.data), bits = (b[0] || 0) | ((b[1] || 0) << 8);
      handleButtons(bits, t);
      if (S.reports30 === 0 && S.retries >= 1 && API.verdict === 'tunggu') {
        status('Joy-Con hantar laporan ringkas sahaja (butang). Mengaktifkan gerakan...');
      }
    }
  }
  function handleButtons(bits, t) {
    var rising = bits & ~S.lastBtnBits;
    S.lastBtnBits = bits;
    if (rising && t - S.lastBtnT > CFG.buttonCooldownMs) {
      S.lastBtnT = t;
      S.buttonPresses++;
      dispatchSwing(0.5, 0);
    }
  }
  function handle30(e, t) {
    var p = parseReport30(e.data);
    if (!p) return;
    S.reports30++;
    S.lastReport30 = t;
    if (!S.firstT) S.firstT = t;
    S.lastT = t;
    handleButtons(swingButtonBits(p.buttons), t);
    for (var i = 0; i < p.frames.length; i++) {
      var raw = p.frames[i];
      S.imuFrames++;
      if (isZeroFrame(raw)) { S.zeroFrames++; } else { S.goodFrames++; }
      var c = convertFrame(raw, S.side);
      c.t = t - (p.frames.length - 1 - i) * 5;   // frames are 5 ms apart
      S.gravity = S.gravity ? [S.gravity[0] * 0.98 + c.ax * 0.02, S.gravity[1] * 0.98 + c.ay * 0.02, S.gravity[2] * 0.98 + c.az * 0.02]
                            : [c.ax, c.ay, c.az];
      if (S.goodFrames > 0) {
        if (typeof API.onSample === 'function') { try { API.onSample(c); } catch (err) {} }
        if (S.det) { try { S.det.feed(c); } catch (err) {} }
      }
    }
    if (S.goodFrames > 3 && API.verdict !== 'berjaya') {
      setVerdict('berjaya');
      status('Joy-Con bersedia. Ayun seperti raket!');
    } else if (S.goodFrames === 0 && S.zeroFrames >= CFG.zeroFramesVerdict && API.verdict !== 'butang') {
      setVerdict('butang');
      status('Joy-Con ini hantar butang sahaja, tiada data gerakan (data gerakan semuanya sifar). Tekan butang untuk mengayun.');
    }
  }

  function onDisconnect(e) {
    if (e && e.device && S.device && e.device !== S.device) return;
    teardown();
    setVerdict('tiada');
    status('Joy-Con terputus. Tekan sambung semula.');
  }
  function teardown() {
    clearTimers();
    var dev = S.device;
    if (dev && S.onReportBound && dev.removeEventListener) dev.removeEventListener('inputreport', S.onReportBound);
    if (root.navigator && root.navigator.hid && S.onDisconnectBound && root.navigator.hid.removeEventListener) {
      root.navigator.hid.removeEventListener('disconnect', S.onDisconnectBound);
    }
    S.device = null; S.onReportBound = null; S.onDisconnectBound = null;
  }

  function resetStats() {
    S.counter = 0; S.retries = 0; S.gaveUp = false; S.lastReport30 = 0; S.lastBtnBits = 0; S.lastBtnT = -1e9;
    S.imuFrames = 0; S.zeroFrames = 0; S.goodFrames = 0; S.firstT = 0; S.lastT = 0; S.reports30 = 0;
    S.reportIds = {}; S.buttonPresses = 0; S.gravity = null;
    API.packetsSent = 0; API.sendErrors = 0; API.retries = 0;
    setVerdict('tunggu');
  }

  API.connect = function (opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      var hid = root.navigator && root.navigator.hid;
      if (!hid) {
        reject(new Error('Pelayar ini tidak menyokong WebHID. Guna Chrome atau Edge pada komputer (PC).'));
        return;
      }
      if (S.device) teardown();
      status('Pilih Joy-Con dalam kotak yang muncul...');
      var pick = opts.wide ? hid.requestDevice({ filters: WIDE_FILTERS })
        : hid.requestDevice({ filters: NINTENDO_FILTERS }).then(function (list) {
            if (list && list.length) return list;
            // Nothing matched the Nintendo ids: offer any gamepad (clones with other ids).
            return hid.requestDevice({ filters: WIDE_FILTERS });
          });
      pick.then(function (list) {
        if (!list || !list.length) throw new Error('Tiada peranti dipilih. Pastikan Joy-Con sudah dipasangkan di Bluetooth Windows, kemudian cuba lagi.');
        var dev = list[0];
        return (dev.opened ? Promise.resolve() : dev.open()).then(function () { return dev; });
      }).then(function (dev) {
        resetStats();
        S.device = dev;
        S.name = dev.productName || 'Joy-Con';
        S.side = sideFromProduct(dev.productId, S.name);
        S.det = null;
        if (root.SantaiSwing && root.SantaiSwing.createDetector) {
          S.det = root.SantaiSwing.createDetector({
            onSwing: function (sw) { dispatchSwing(sw.power, sw.aim); }
          });
        }
        S.onReportBound = onReport;
        S.onDisconnectBound = onDisconnect;
        dev.addEventListener('inputreport', S.onReportBound);
        hid.addEventListener('disconnect', S.onDisconnectBound);
        status('Disambung: ' + S.name + '. Mengaktifkan penderia gerakan...');
        sendEnableSequence();
        S.retries = 1; API.retries = 1;
        var iv = setInterval(watchdog, CFG.retryMs);
        S.timers.push(iv);
        resolve({ name: S.name, side: S.side, vendorId: dev.vendorId, productId: dev.productId });
      }).catch(function (err) {
        var msg;
        if (err && err.name === 'NotAllowedError') msg = 'Kebenaran ditolak atau kotak pilihan ditutup. Klik butang sambung sekali lagi.';
        else if (err && err.name === 'NotFoundError') msg = 'Tiada Joy-Con dipilih. Pasangkan dahulu di Bluetooth Windows, kemudian cuba lagi.';
        else if (err && err.name === 'SecurityError') msg = 'Sambungan HID disekat. Buka halaman ini melalui https dan guna Chrome atau Edge.';
        else if (err && /open|Failed/i.test(err.message || '') && !/^Tiada/.test(err.message)) msg = 'Gagal membuka Joy-Con. Tutup aplikasi lain yang guna Joy-Con (Steam, emulator) dan cuba lagi.';
        else msg = (err && err.message) || 'Gagal menyambung ke Joy-Con.';
        status(msg);
        reject(new Error(msg));
      });
    });
  };

  API.disconnect = function () {
    var dev = S.device;
    teardown();
    if (dev && dev.opened && dev.close) { try { dev.close(); } catch (e) {} }
    setVerdict('tunggu');
    status('Joy-Con diputuskan.');
  };

  // Diagnostics for the test page / "Salin laporan".
  API.getInfo = function () {
    var dev = S.device;
    var dur = (S.lastT - S.firstT) / 1000;
    return {
      connected: !!dev, name: S.name, side: S.side,
      vendorId: dev ? dev.vendorId : null, productId: dev ? dev.productId : null,
      reportIds: Object.assign({}, S.reportIds), reports30: S.reports30,
      imuFrames: S.imuFrames, zeroFrames: S.zeroFrames, goodFrames: S.goodFrames,
      reportRate: dur > 0.5 ? (S.reports30 - 1) / dur : 0,
      sampleRate: dur > 0.5 ? (S.imuFrames - 3) / dur : 0,
      buttonPresses: S.buttonPresses, gravity: S.gravity, retries: API.retries || 0,
      packetsSent: API.packetsSent || 0, verdict: API.verdict
    };
  };
  API.getReport = function () {
    var i = API.getInfo(), hex = function (n) { return n == null ? '-' : '0x' + ('0000' + n.toString(16)).slice(-4); };
    var ids = Object.keys(i.reportIds).map(function (k) { return '0x' + Number(k).toString(16) + 'x' + i.reportIds[k]; }).join(', ') || 'tiada';
    return [
      'Laporan Joy-Con Santai Sports',
      'Nama: ' + (i.name || '-') + ' (sisi ' + i.side + ')',
      'Vendor ID: ' + hex(i.vendorId) + '  Product ID: ' + hex(i.productId),
      'Report ID diterima: ' + ids,
      'Kadar laporan 0x30: ' + i.reportRate.toFixed(1) + ' /s, kadar sampel IMU: ' + i.sampleRate.toFixed(1) + ' Hz',
      'Bingkai IMU: ' + i.imuFrames + ' (sifar: ' + i.zeroFrames + ', ada nilai: ' + i.goodFrames + ')',
      'Gravity (m/s2, bingkai telefon): ' + (i.gravity ? i.gravity.map(function (v) { return v.toFixed(2); }).join(', ') : '-'),
      'Tekanan butang: ' + i.buttonPresses + '  Cubaan semula: ' + i.retries,
      'Keputusan: ' + i.verdict,
      'Status: ' + (API.lastStatus || '-')
    ].join('\n');
  };

  root.SantaiJoyCon = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
