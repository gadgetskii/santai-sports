'use strict';
// Minimal in-memory stand-in for PeerJS (no network). Mimics the parts SantaiLink uses.
const registry = new Map();
let autoId = 0;
const stats = { created: [], forceTaken: new Set(), offlineMode: false };

class Emitter {
  constructor() { this._h = {}; }
  on(e, f) { (this._h[e] = this._h[e] || []).push(f); return this; }
  emit(e, ...a) { (this._h[e] || []).slice().forEach((f) => f(...a)); }
}

class FakeConn extends Emitter {
  constructor(peer, remoteId) { super(); this.peer = remoteId; this._owner = peer; this.open = false; this.other = null; this.sent = []; }
  send(msg) {
    if (!this.open) throw new Error('not open');
    const copy = JSON.parse(JSON.stringify(msg));
    this.sent.push(copy);
    setTimeout(() => { if (this.other && this.other.open) this.other.emit('data', copy); }, 1);
  }
  close() {
    if (!this.open) return;
    this.open = false;
    const o = this.other;
    setTimeout(() => { this.emit('close'); if (o && o.open) { o.open = false; o.emit('close'); } }, 1);
  }
}

class Peer extends Emitter {
  constructor(id) {
    super();
    this.destroyed = false; this.disconnected = false; this.open = false; this.conns = [];
    stats.created.push(id);
    setTimeout(() => {
      if (this.destroyed) return;
      if (stats.offlineMode) { this.emit('error', { type: 'network' }); return; }
      if (id !== undefined) {
        if (registry.has(id) || stats.forceTaken.has(id)) { stats.forceTaken.delete(id); this.emit('error', { type: 'unavailable-id' }); return; }
        this.id = id;
      } else this.id = 'rnd' + (++autoId);
      registry.set(this.id, this); this.open = true;
      this.emit('open', this.id);
    }, 1);
  }
  connect(remoteId) {
    const c = new FakeConn(this, remoteId);
    this.conns.push(c);
    setTimeout(() => {
      const target = registry.get(remoteId);
      if (this.destroyed) return;
      if (!target || target.destroyed) { this.emit('error', { type: 'peer-unavailable', message: 'Could not connect to peer ' + remoteId }); return; }
      const rc = new FakeConn(target, this.id); c.other = rc; rc.other = c;
      target.conns.push(rc);
      target.emit('connection', rc);
      setTimeout(() => { c.open = true; rc.open = true; c.emit('open'); rc.emit('open'); }, 1);
    }, 1);
    return c;
  }
  reconnect() { this.disconnected = false; }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true; this.open = false;
    registry.delete(this.id);
    this.conns.forEach((c) => c.close());
    setTimeout(() => this.emit('close'), 1);
  }
  // test helper: kill every connection without destroying the peer (simulate dropped network)
  _dropAll() { this.conns.forEach((c) => { if (c.open) { c.open = false; const o = c.other; c.emit('close'); if (o) { o.open = false; o.emit('close'); } } }); }
}

module.exports = { Peer, registry, stats };
