# Santai Sports — motion input contract

All agents code against this contract. Do not change it; if something is impossible, say so in your report.

Hosting: static files on GitHub Pages at `https://gadgetskii.github.io/santai-sports/` (HTTPS). All paths relative.
No build step, no npm. Plain browser JavaScript (ES2018, no modules for the `js/` files: each file defines one global).
External libraries only from CDN:
- PeerJS: `https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js` (global `Peer`), using the free PeerJS cloud signalling server (default `new Peer()` options).
- QR codes: `https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js` (global `qrcode`).
- three.js stays as it is in index.html (import map, three@0.160.0).
The sandbox you work in has NO internet: you cannot load these CDNs while testing. Test logic with Node and stubs.
UI text the player sees is in Bahasa Melayu (Malaysia). Code comments in English.

## Files and owners

| File | Owner |
|---|---|
| `js/swing.js` — swing detector (global `SantaiSwing`) | Agent A |
| `js/link.js` — PeerJS wrapper (global `SantaiLink`) | Agent A |
| `controller.html` — phone racket page | Agent A |
| `js/joycon.js` — Joy-Con over WebHID (global `SantaiJoyCon`) | Agent B |
| `joycon-test.html` — standalone Joy-Con test page | Agent B |
| `index.html` — the game; integration of all of the above | Agent C |

Never edit a file you do not own.

## 1. Sensor sample convention (feeds `SantaiSwing`)

Device frame = W3C DeviceMotion frame of a phone held upright in portrait like a racket handle:
- `x` → right edge of the screen, `y` → top of the phone (the "racket head"), `z` → out of the screen toward the player's face.
- `ax, ay, az`: acceleration in m/s², gravity INCLUDED (`accelerationIncludingGravity`).
- `gx, gy, gz`: rotation rate in degrees/second around x, y, z (DeviceMotion `rotationRate.beta` = x, `.gamma` = y, `.alpha` = z).
- `t`: timestamp in milliseconds (`performance.now()`).

The Joy-Con module must convert its own axes/units into this frame before feeding the detector (treat the Joy-Con held like the phone: stick end = "top").

## 2. `js/swing.js` → global `SantaiSwing`

```js
const det = SantaiSwing.createDetector({ onSwing(sw) { /* ... */ } });
det.feed({ t, ax, ay, az, gx, gy, gz });   // call for every sensor sample (30–200 Hz)
det.reset();
det.setSensitivity(s);                     // s in 0.5..2, default 1 (higher = gentler swings count)
```
`onSwing` receives `{ power, aim, peak }`:
- `power`: 0..1. ~0.25 = gentle flick, ~0.6 = normal swing, ≥ 0.85 = full hard swing.
- `aim`: -1..1. Negative = shuttle should go to the player's left, positive = right (from wrist roll / sideways component of the swing). 0 when unclear.
- `peak`: peak angular speed in deg/s (debug).
Rules: fire once per swing, at (or within 40 ms after) peak angular speed; ignore swings with peak < ~250 deg/s × sensitivity factor; refractory period 350 ms; must not fire when the device is just lifted, turned or put down slowly.

## 3. `js/link.js` → global `SantaiLink`

```js
// Game screen
const host = await SantaiLink.host({
  onConnect(info) {},          // info = { peerId, device }  (device from the hello message)
  onDisconnect(info) {},
  onMessage(msg, info) {}
});
host.id                        // short id to show / put in the QR
host.joinUrl                   // absolute URL of controller.html with the id: `<base>/controller.html#<id>`
host.send(msg)                 // send to all connected controllers (e.g. { type: 'buzz', ms: 60 })
host.close()

// Phone
const conn = await SantaiLink.join(id, { onClose() {}, onMessage(msg) {} });
conn.send(msg); conn.close();
```
- Ids: request a readable id `santai-` + 5 random characters from `[a-z2-9]` minus confusing ones; retry with a new id if taken. Show the 5 characters to the user as the "kod".
- Reconnect: if the phone loses the connection it retries automatically for 30 s.
- `SantaiLink.host`/`join` reject with an Error whose `message` is a Malay sentence fit to show the player.

Messages (JSON objects):
- phone → game: `{ type: 'hello', device: 'phone', name? }` (sent once on open), `{ type: 'swing', power, aim, peak }`, `{ type: 'tap' }` (screen tapped, used as a swing with power 0.5 when motion is unavailable).
- game → phone: `{ type: 'buzz', ms }` (vibrate on hit; Android only), `{ type: 'state', text }` (short Malay status line to show on the phone).

## 4. Game-side input event (all sources)

Whatever the source (phone via link, Joy-Con, keyboard test), the game receives one DOM event:
```js
window.dispatchEvent(new CustomEvent('santai-swing', { detail: { power, aim, source } }));
// source: 'phone' | 'joycon'
```
`js/joycon.js` dispatches this event itself. For the phone, `index.html` dispatches it when a `swing`/`tap` message arrives.

## 5. `js/joycon.js` → global `SantaiJoyCon`

```js
SantaiJoyCon.supported          // boolean: 'hid' in navigator (Chrome/Edge desktop)
await SantaiJoyCon.connect()    // must be called from a click; shows the browser device picker; resolves { name, side } or rejects with Malay Error
SantaiJoyCon.onStatus = (text) => {}   // Malay status text for the UI
SantaiJoyCon.onSample = (sample) => {} // optional raw converted samples (for the test page)
SantaiJoyCon.disconnect()
```
After connecting it enables the IMU, feeds samples into its own `SantaiSwing` detector, and dispatches `santai-swing` events with `source: 'joycon'`. Button presses: any face button / trigger also dispatches a swing with power 0.5 (fallback when the IMU gives no data).

## 6. Game behaviour with motion input (index.html)

- New control option in the menu: "Gerakan (phone / Joy-Con)". In this mode the player moves automatically (same as current "Mudah" mode) and only swings come from motion.
- Swing power affects the shot: hard swing (≥ 0.85) at a high shuttle → smash (power smash/jump when the existing jump rules allow); gentle (≤ 0.3) → drop; otherwise current rules. `aim` replaces the tap-left/right aim.
