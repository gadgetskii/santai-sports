/* Santai Sports - swing detector (global SantaiSwing).
 * Feed DeviceMotion-style samples (see docs/CONTRACT.md section 1), get onSwing({power, aim, peak}).
 *
 * Method: angular speed magnitude -> short, rate-independent low-pass -> peak detection.
 *  - A swing candidate starts when the filtered speed crosses the threshold (250 deg/s / sensitivity)
 *    AND the speed rose out of the "quiet" zone quickly (<= 300 ms). Slow lifts, turns and
 *    put-downs ramp up slowly (or stay below threshold) and are therefore ignored.
 *  - The swing fires at the peak (confirmed 30-40 ms after it), then a 350 ms refractory period applies.
 *  - power = peak / 1500 (300 -> 0.2, 900 -> 0.6, 1500+ -> 1.0), lightly scaled by sensitivity.
 *  - aim comes from the signed rotation about the phone's long axis (gy) and flat-turn (gz)
 *    plus the lateral (x) acceleration, integrated around the peak.
 */
(function (root) {
  'use strict';

  var C = {
    BASE_THRESH: 250,      // deg/s minimum peak at sensitivity 1
    LOW_FRAC: 0.45,        // "quiet" zone = below this fraction of threshold
    RISE_MAX_MS: 300,      // max time from quiet zone to threshold crossing
    FILTER_TAU_MS: 12,     // low-pass time constant
    AX_BASE_TAU_MS: 250,   // slow baseline for removing gravity from lateral accel
    CONFIRM_MS: 30,        // peak confirmation delay (fires <= 40 ms after peak)
    FORCE_MS: 40,
    REFRACTORY_MS: 350,
    GAP_MS: 250,           // longer gaps in samples reset the filter
    POWER_FULL: 1500,
    AIM_PRE_MS: 100,
    AIM_POST_MS: 35,
    AIM_DEAD: 0.12
  };

  function num(v) { v = +v; return isFinite(v) ? v : 0; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function createDetector(opts) {
    opts = opts || {};
    var onSwing = typeof opts.onSwing === 'function' ? opts.onSwing : function () {};
    var sens = 1;
    var st;

    function reset() {
      st = {
        lastT: null, f: 0, init: false,
        riseStartT: -Infinity,   // last time the speed was in the quiet zone
        state: 0,                // 0 idle, 1 tracking a peak
        peak: 0, peakT: 0,
        refractoryUntil: -Infinity,
        axBase: 0, axInit: false,
        buf: []
      };
    }

    function softReset() {       // after a gap in samples: keep the refractory period only
      st.init = false; st.axInit = false; st.state = 0; st.buf = []; st.riseStartT = -Infinity;
    }

    function setSensitivity(s) {
      s = +s;
      if (!isFinite(s)) s = 1;
      sens = clamp(s, 0.5, 2);
    }

    function computeAim(peakT) {
      var lo = peakT - C.AIM_PRE_MS, hi = peakT + C.AIM_POST_MS;
      var Iw = 0, Iy = 0, Iz = 0, Ia = 0, T = 0;
      for (var i = 0; i < st.buf.length; i++) {
        var b = st.buf[i];
        if (b.t < lo || b.t > hi) continue;
        Iw += b.w * b.dt; Iy += b.gy * b.dt; Iz += b.gz * b.dt; Ia += b.hax * b.dt; T += b.dt;
      }
      if (Iw <= 0 || T <= 0) return 0;
      // Positive gy turns the screen toward the player's right; positive gz moves the top to the left.
      var rot = (Iy - Iz) / Iw;
      var lat = clamp((Ia / T) / 12, -1, 1);
      var aim = clamp(1.8 * rot + 0.6 * lat, -1, 1);
      if (Math.abs(aim) < C.AIM_DEAD) aim = 0;
      return Math.round(aim * 1000) / 1000;
    }

    function fire(now) {
      var peak = st.peak, peakT = st.peakT;
      var power = clamp(peak * Math.sqrt(sens) / C.POWER_FULL, 0.05, 1);
      var aim = computeAim(peakT);
      st.state = 0;
      st.refractoryUntil = peakT + C.REFRACTORY_MS;
      st.riseStartT = -Infinity;           // must visit the quiet zone again
      var sw = { power: Math.round(power * 1000) / 1000, aim: aim, peak: Math.round(peak) };
      try { onSwing(sw); } catch (e) { /* never let a listener break sensor processing */ }
      return sw;
    }

    function feed(s) {
      if (!s) return null;
      var t = +s.t;
      if (!isFinite(t)) return null;
      var dt = 0;
      if (st.lastT !== null) {
        dt = t - st.lastT;
        if (dt <= 0) return null;                  // duplicate / out-of-order timestamp
        if (dt > C.GAP_MS) { softReset(); dt = 0; }
      }
      st.lastT = t;

      var gx = num(s.gx), gy = num(s.gy), gz = num(s.gz), ax = num(s.ax);
      var w = Math.sqrt(gx * gx + gy * gy + gz * gz);

      if (!st.init) { st.f = w; st.init = true; }
      else st.f += (1 - Math.exp(-dt / C.FILTER_TAU_MS)) * (w - st.f);
      var f = st.f;

      if (!st.axInit) { st.axBase = ax; st.axInit = true; }
      else st.axBase += (1 - Math.exp(-dt / C.AX_BASE_TAU_MS)) * (ax - st.axBase);

      st.buf.push({ t: t, w: f, gy: gy, gz: gz, hax: ax - st.axBase, dt: dt || 5 });
      while (st.buf.length && st.buf[0].t < t - 300) st.buf.shift();

      var thr = C.BASE_THRESH / sens;
      var low = C.LOW_FRAC * thr;
      if (f < low) st.riseStartT = t;

      if (st.state === 0) {
        if (t >= st.refractoryUntil && f >= thr && (t - st.riseStartT) <= C.RISE_MAX_MS) {
          st.state = 1; st.peak = f; st.peakT = t;
        }
        return null;
      }
      // state 1: tracking the peak
      if (f > st.peak) { st.peak = f; st.peakT = t; return null; }
      var el = t - st.peakT;
      if ((el >= C.CONFIRM_MS && f < 0.97 * st.peak) || el >= C.FORCE_MS) return fire(t);
      return null;
    }

    reset();
    return { feed: feed, reset: reset, setSensitivity: setSensitivity,
             getSensitivity: function () { return sens; } };
  }

  var api = { createDetector: createDetector, constants: C, version: 1 };
  root.SantaiSwing = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
