// In-memory stand-ins for the Durable Object context, storage and hibernatable WebSockets
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

export class FakeStorage {
  constructor() { this.map = new Map(); this.alarm = null; this.failNextPut = false; this.putCount = 0; }
  async get(k) {
    if (Array.isArray(k)) {
      const out = new Map();
      for (const key of k) if (this.map.has(key)) out.set(key, clone(this.map.get(key)));
      return out;
    }
    return clone(this.map.get(k));
  }
  async put(obj) {
    if (this.failNextPut) { this.failNextPut = false; throw new Error('simulated storage failure'); }
    this.putCount++;
    for (const [k, v] of Object.entries(obj)) this.map.set(k, clone(v));
  }
  async list({ prefix = '' } = {}) {
    const out = new Map();
    for (const k of [...this.map.keys()].sort()) if (k.startsWith(prefix)) out.set(k, clone(this.map.get(k)));
    return out;
  }
  async delete(keys) { for (const k of [].concat(keys)) this.map.delete(k); }
  async deleteAll() { this.map.clear(); }
  async setAlarm(t) { this.alarm = t; }
}

export class FakeWS {
  constructor(ctx) { this.ctx = ctx; this.sent = []; this.att = null; this.closedCode = null; }
  send(s) { this.sent.push(JSON.parse(s)); }
  serializeAttachment(a) { this.att = clone(a); }
  deserializeAttachment() { return clone(this.att); }
  close(code) { this.closedCode = code ?? 1000; this.ctx.sockets = this.ctx.sockets.filter(x => x !== this); }
  last(type) { return [...this.sent].reverse().find(m => m.type === type); }
  clear() { this.sent = []; }
}

export function makeCtx() {
  const ctx = {
    storage: new FakeStorage(),
    sockets: [],
    getWebSockets() { return this.sockets.slice(); },
    acceptWebSocket(ws) { this.sockets.push(ws); }
  };
  return ctx;
}
