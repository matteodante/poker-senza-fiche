// Sincronizza un tavolo tra i telefoni senza un server nostro (schema v2).
// Ogni telefono tiene una copia completa; le mosse viaggiano cifrate (AES-GCM + gzip) su quattro relay MQTT pubblici.
// La chiave nasce dal codice nel link dopo il #, che non arriva mai ai server.
import { newGame, apply, view, validState, MAX_LOG } from './engine.js';
import { eur } from './money.js';

export const RELAYS = [ // basta che ne funzioni uno
  { url: 'wss://broker.hivemq.com:8884/mqtt' },
  { url: 'wss://public.cloud.shiftr.io', user: 'public', pass: 'public' },
  { url: 'wss://broker.emqx.io:8084/mqtt' },
  { url: 'wss://test.mosquitto.org:8081/mqtt' },
];

export const SCHEMA_V = 2;
export const UNDO = 60;
export const MAX_TRAIL = 256;
export const MAX_REV = 1e8;
export const STORE_PREFIX = 'psf2:';
const SETTLE = 1200, HEAL = 1800, HELLO = 15000, SILENT = 40000, ECHO = 6000, MAX_ECHO = 30000, GONE = 45000, DRAFT_TTL = 20000, UNACK_MS = 2500;
const MAX_PKT = 262144, MAX_UNZIP = 524288;

const enc = new TextEncoder(), dec = new TextDecoder();
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
export const validCode = c => typeof c === 'string' && /^[\w-]{22}$/.test(c);

// Hash compatto (FNV-1a 64-bit) per confronti di stato senza tenere copie JSON giganti in memoria.
function hashState(state) {
  const s = JSON.stringify(state);
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < s.length; i++) {
    h ^= BigInt(s.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

function opLabel(action, state) {
  if (action.type === 'rebuy') {
    const p = state.players.find(x => x.id === action.id);
    return `Ricarica ${eur(action.amount ?? state.buyin)}${p ? ' a ' + p.name : ''}`;
  }
  if (action.type === 'undo') return 'Annulla';
  if (action.type === 'reset') return 'Azzera partita';
  if (action.type === 'award') return 'Assegnazione piatto';
  return action.type;
}

/* ---------- MQTT 3.1.1 con macchina a stati stretta e buffer incrementale ---------- */
const str = s => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
function packet(head, ...parts) {
  const size = parts.reduce((t, p) => t + p.length, 0);
  let n = size, at = 1;
  const len = []; do { const d = n % 128; n = Math.floor(n / 128); len.push(n ? d | 128 : d); } while (n);
  const out = new Uint8Array(1 + len.length + size);
  out[0] = head; for (const p of [len, ...parts]) { out.set(p, at); at += p.length; }
  return out;
}
function unpack(buf, start, end) {
  if (end - start < 2) return null;
  let len = 0, i = start + 1, shift = 0, b;
  do {
    if (i - start > 4) return 'bad';
    if (i >= end) return null;
    b = buf[i++];
    len += (b & 127) << shift;
    shift += 7;
    if (len > MAX_PKT) return 'bad';
  } while (b & 128);
  return end < i + len ? null : { head: buf[start], type: buf[start] >> 4, body: buf.subarray(i, i + len), end: i + len };
}

class Relay {
  constructor(cfg, topics, on, WS) {
    Object.assign(this, { cfg, topics, on, WS, wait: 1000, gen: 0, closed: false, phase: 'down', up: false, ready: false, top: null, alive: 0 });
    this.open();
  }
  open() {
    if (this.closed) return;
    this.detach();
    const g = ++this.gen;
    let ws;
    try { ws = this.ws = new this.WS(this.cfg.url, 'mqtt'); } catch { return this.retry(g); }
    const { user, pass } = this.cfg;
    let buf = new Uint8Array(4096), head = 0, tail = 0;
    ws.binaryType = 'arraybuffer';
    this.phase = 'connect';
    this.alive = Date.now();
    this.dial = setTimeout(() => { if (!this.closed && g === this.gen && !this.up) this.retry(g); }, 9000);
    ws.onopen = () => {
      if (this.closed || g !== this.gen) return;
      try {
        ws.send(packet(0x10, str('MQTT'), [4, user ? 194 : 2, 0, 120], str('psf' + uid()), user ? [...str(user), ...str(pass)] : []));
      } catch { this.retry(g); }
    };
    ws.onclose = ws.onerror = () => { if (!this.closed && g === this.gen) this.retry(g); };
    ws.onmessage = e => {
      if (this.closed || g !== this.gen || !(e.data instanceof ArrayBuffer)) return;
      const more = new Uint8Array(e.data), used = tail - head;
      if (used + more.length > MAX_PKT + 64) return this.retry(g);
      if (tail + more.length > buf.length) {
        if (used + more.length <= buf.length) { buf.copyWithin(0, head, tail); tail = used; head = 0; }
        else {
          const next = new Uint8Array(Math.min(MAX_PKT + 64, Math.max(buf.length * 2, used + more.length)));
          next.set(buf.subarray(head, tail), 0);
          buf = next; tail = used; head = 0;
        }
      }
      buf.set(more, tail); tail += more.length;
      while (head < tail) {
        const p = unpack(buf, head, tail);
        if (p === 'bad') return this.retry(g);
        if (!p) break;
        head = p.end;
        if (p.type === 2) {
          if (this.phase !== 'connect' || p.head !== 0x20 || p.body.length !== 2 || (p.body[0] & 0xfe) !== 0 || p.body[1] !== 0)
            return this.retry(g);
          this.phase = 'sub';
          try { ws.send(packet(0x82, [0, 1], ...this.topics.flatMap(t => [str(t), [0]]))); } catch { return this.retry(g); }
        } else if (p.type === 9) {
          if (this.phase !== 'sub' || p.head !== 0x90 || p.body.length !== 2 + this.topics.length || p.body[0] !== 0 || p.body[1] !== 1 || p.body.subarray(2).some(rc => rc !== 0))
            return this.retry(g);
          this.phase = 'up'; this.up = true; this.wait = 1000; this.alive = Date.now();
          this.settle = setTimeout(() => { if (!this.closed && g === this.gen) this.on.ready(this, g); }, SETTLE);
        } else if (p.type === 3) {
          // MQTT 3.1.1 §3.8.4 consente la consegna di PUBLISH retained anche dopo SUBSCRIBE prima di SUBACK.
          if ((this.phase !== 'sub' && this.phase !== 'up') || p.body.length < 3) return this.retry(g);
          const n = p.body[0] << 8 | p.body[1], qos = (p.head >> 1) & 3;
          const off = 2 + n + (qos ? 2 : 0);
          if (n === 0 || qos === 3 || off > p.body.length) return this.retry(g);
          this.on.data(p.body.slice(off), this, g);
        } else if (p.type === 13) {
          if (p.head !== 0xd0 || p.body.length !== 0) return this.retry(g);
        } else {
          return this.retry(g);
        }
      }
      if (head === tail) head = tail = 0;
    };
  }
  detach() {
    clearTimeout(this.dial); clearTimeout(this.settle); clearTimeout(this.again);
    const ws = this.ws; this.ws = null; this.phase = 'down'; this.up = this.ready = false; this.top = null;
    try { ws?.close(); } catch {}
  }
  close() { this.closed = true; this.gen++; this.detach(); }
  retry(g = this.gen) {
    if (this.closed || g !== this.gen) return;
    this.gen++; this.detach(); this.on.down();
    const delay = this.wait;
    this.wait = Math.min(this.wait * 2, 15000);
    this.again = setTimeout(() => this.open(), delay);
  }
  send(topic, data, keep, expectedGen = this.gen) {
    if (!this.closed && this.ready && this.gen === expectedGen && this.ws?.readyState === 1) {
      try { this.ws.send(packet(keep ? 0x31 : 0x30, str(topic), data)); return true; } catch { this.retry(expectedGen); }
    }
    return false;
  }
}

/* ---------- cifratura e compressione limitata ---------- */
async function readBounded(stream, max) {
  const reader = stream.getReader(), chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) throw new Error('Payload troppo grande');
      chunks.push(value);
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}
const pipe = (data, stream, max) => readBounded(new Blob([data]).stream().pipeThrough(stream), max);
const digest = async t => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(t)));

async function secrets(code) {
  if (!globalThis.crypto?.subtle || typeof CompressionStream !== 'function' || typeof DecompressionStream !== 'function')
    throw new Error('Browser non supportato o connessione non sicura (HTTPS)');
  const key = await crypto.subtle.importKey('raw', await digest('psf2 chiave ' + code), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const topic = 'psf2/' + Array.from((await digest('psf2 canale ' + code)).slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return { key, topic };
}
async function seal(key, msg) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const zip = await pipe(enc.encode(JSON.stringify(msg)), new CompressionStream('gzip'), MAX_PKT);
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, zip));
  const out = new Uint8Array(12 + box.length);
  out.set(iv); out.set(box, 12);
  return out;
}
async function unseal(key, data) {
  if (!(data instanceof Uint8Array) || data.byteLength < 28 || data.byteLength > MAX_PKT) throw new Error('Dati non validi');
  const zip = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12));
  return JSON.parse(dec.decode(await pipe(zip, new DecompressionStream('gzip'), MAX_UNZIP)));
}

/* ---------- validazione schema v2 e cronologia compatta senza perdita di righe ---------- */
const nat = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
const hex16 = s => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const exactKeys = (o, keys) => isPlain(o) && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));

const DOC_KEYS = ['v', 'rev', 'id', 'trail', 'state', 'history'];
const DRAFT_KEYS = ['add', 'step', 'wins'];
const validLogArr = (a, max = MAX_LOG) => Array.isArray(a) && a.length <= max && a.every(t => typeof t === 'string' && t.length <= 500);

function validHistoryEntry(e) {
  if (!isPlain(e) || !Object.hasOwn(e, 's') || !Object.hasOwn(e, 'l') || !validState(e.s, false)) return false;
  const keys = Object.keys(e);
  if (keys.length === 2) {
    if (Number.isSafeInteger(e.l)) return e.l >= 0 && e.l <= 5;
    return validLogArr(e.l);
  }
  return keys.length === 3 && Object.hasOwn(e, 't') && nat(e.l, 0, 5) && validLogArr(e.t, 5);
}

export function validDoc(d) {
  if (!exactKeys(d, DOC_KEYS)) return false;
  if (d.v !== SCHEMA_V || !nat(d.rev, 1, MAX_REV) || !hex16(d.id)) return false;
  if (!Array.isArray(d.trail) || !d.trail.length || d.trail.length > Math.min(d.rev, MAX_TRAIL) || d.trail.at(-1) !== d.id) return false;
  if (new Set(d.trail).size !== d.trail.length || !d.trail.every(hex16)) return false;
  if (!validState(d.state, true)) return false;
  return Array.isArray(d.history) && d.history.length <= Math.min(d.rev - 1, UNDO) && d.history.every(validHistoryEntry);
}

const validDraft = d => exactKeys(d, DRAFT_KEYS) && nat(d.add, 0, 1e8) && nat(d.step, 0, 9) &&
  Array.isArray(d.wins) && d.wins.length < 10 &&
  d.wins.every(w => Array.isArray(w) && w.length < 10 && w.every(id => nat(id, 1, 1e6)));

function packHistory(prev, next) {
  const s = { ...prev, log: null };
  for (let k = 0; k <= 5; k++) {
    if (next.log.length < k) break;
    const rem = next.log.length - k;
    if (rem <= prev.log.length && (rem > 0 || prev.log.length === 0)) {
      let ok = true;
      for (let i = 0; i < rem; i++) if (next.log[k + i] !== prev.log[i]) { ok = false; break; }
      if (ok) {
        const evicted = prev.log.slice(rem);
        return evicted.length ? { s, l: k, t: evicted } : { s, l: k };
      }
    }
  }
  return { s, l: prev.log };
}

function unpackHistory(entry, curLog) {
  const log = Array.isArray(entry.l) ? entry.l : curLog.slice(entry.l).concat(entry.t ?? []);
  return { ...entry.s, log: log.slice(0, MAX_LOG) };
}

/* ---------- persistenza locale sicura ---------- */
export const newer = (a, b) => !b || a.rev > b.rev || (a.rev === b.rev && a.id > b.id);
const roomKey = code => STORE_PREFIX + 'tavolo:' + code;
const opsKey = code => STORE_PREFIX + 'ops:' + code;
const listKey = STORE_PREFIX + 'tavoli';

function isQuotaError(e) {
  const name = e?.name;
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
  if (name && name !== 'Error') return false;
  return e?.code === 22 || e?.code === 1014 || /quota/i.test(String(e?.message ?? ''));
}

export function readRoomList(store) {
  try {
    const raw = JSON.parse(store?.getItem?.(listKey));
    if (!Array.isArray(raw)) return [];
    return raw.filter(t => isPlain(t) && validCode(t.code) && Array.isArray(t.names) && t.names.every(n => typeof n === 'string') && nat(t.t, 0, 1e15)).slice(0, 12);
  } catch { return []; }
}

function readOps(store, code) {
  try {
    const raw = JSON.parse(store?.getItem?.(opsKey(code)));
    if (!Array.isArray(raw)) return [];
    return raw.filter(o => isPlain(o) && hex16(o.id) && nat(o.rev, 1, MAX_REV) && hex16(o.hash) && typeof o.label === 'string').slice(-MAX_TRAIL);
  } catch { return []; }
}

function mergeOps(a, b) {
  const map = new Map();
  for (const o of [...a, ...b]) map.set(o.id, o);
  return [...map.values()].sort((x, y) => x.rev - y.rev).slice(-MAX_TRAIL);
}

function saveOps(store, code, ops) {
  if (!store?.setItem) return false;
  const list = ops.slice(-MAX_TRAIL);
  if (!list.length) { try { store.removeItem?.(opsKey(code)); return true; } catch { return false; } }
  const raw = JSON.stringify(list);
  const tryWrite = () => { try { store.setItem(opsKey(code), raw); return 'ok'; } catch (e) { return isQuotaError(e) ? 'quota' : 'err'; } };
  let r = tryWrite();
  if (r === 'ok') return true;
  if (r === 'err') return false;
  for (const allowListed of [false, true]) {
    for (let step = 0; step < 12; step++) {
      if (!evictOne(store, code, allowListed)) break;
      r = tryWrite();
      if (r === 'ok') return true;
      if (r === 'err') return false;
    }
  }
  return false;
}

function removeRoomKeys(store, c) {
  try { store.removeItem(roomKey(c)); } catch {}
  try { store.removeItem(opsKey(c)); } catch {}
  try { store.removeItem(STORE_PREFIX + 'io:' + c); } catch {}
}

function evictOne(store, keepCode, allowListed) {
  if (typeof store?.key !== 'function' || typeof store?.removeItem !== 'function') return false;
  const listed = readRoomList(store);
  const listedSet = new Set(listed.map(t => t.code));
  try {
    for (let i = store.length - 1; i >= 0; i--) {
      const k = store.key(i);
      const m = k?.match(/^psf2:(?:tavolo|io|ops):([\w-]{22})$/);
      if (m && m[1] !== keepCode && !listedSet.has(m[1])) { removeRoomKeys(store, m[1]); return true; }
    }
  } catch { return false; }
  if (!allowListed) return false;
  for (let i = listed.length - 1; i >= 0; i--) {
    const c = listed[i].code;
    if (c !== keepCode) {
      removeRoomKeys(store, c);
      listed.splice(i, 1);
      try { store.setItem(listKey, JSON.stringify(listed)); } catch {}
      return true;
    }
  }
  return false;
}

function readStoredDoc(store, code) {
  try {
    const d = JSON.parse(store.getItem(roomKey(code)));
    return validDoc(d) ? d : null;
  } catch { return null; }
}

function tryWriteDoc(store, code, doc) {
  try { store.setItem(roomKey(code), JSON.stringify(doc)); return 'ok'; }
  catch (e) { return isQuotaError(e) ? 'quota' : 'err'; }
}

function tryWriteAny(store, code, doc) {
  const r = tryWriteDoc(store, code, doc);
  if (r !== 'quota') return { status: r, trimmed: false };
  for (const keep of [15, 5, 0]) {
    if (doc.history.length > keep) {
      const t = tryWriteDoc(store, code, { ...doc, history: keep === 0 ? [] : doc.history.slice(-keep) });
      if (t !== 'quota') return { status: t, trimmed: true };
    }
  }
  return { status: 'quota', trimmed: false };
}

function save(store, code, doc) {
  const existing = readStoredDoc(store, code);
  if (existing && newer(existing, doc)) return { ok: true, newerDoc: existing };
  let res = tryWriteAny(store, code, doc);
  if (res.status === 'ok') return { ok: true, trimmed: res.trimmed };
  if (res.status === 'err') return { ok: false };
  for (const allowListed of [false, true]) {
    for (let step = 0; step < 24; step++) {
      if (!evictOne(store, code, allowListed)) break;
      res = tryWriteAny(store, code, doc);
      if (res.status === 'ok') return { ok: true, trimmed: res.trimmed };
      if (res.status === 'err') return { ok: false };
    }
  }
  return { ok: false };
}

export function createRoom(names, mode, store = localStorage, opts = {}) {
  const state = newGame(names, mode, opts);
  const code = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').slice(0, 22);
  const id = uid();
  const doc = { v: SCHEMA_V, rev: 1, id, trail: [id], state, history: [] };
  if (!validDoc(doc)) throw new Error('Stato iniziale non valido');
  const res = save(store, code, doc);
  if (!res.ok) throw new Error('Memoria del browser piena: libera spazio e riprova');
  return code;
}

/* ---------- stanza sincronizzata ---------- */
const draftNewer = (a, b) => !b || a.t > b.t || (a.t === b.t && (a.by > b.by || (a.by === b.by && a.n > b.n)));

export class Room {
  constructor(code, { change, lost = () => {}, storageError = () => {}, by = uid(), seq = Date.now(), store = localStorage, relays = RELAYS, WS = globalThis.WebSocket, BC = globalThis.BroadcastChannel }) {
    Object.assign(this, {
      code, change, lost, storageError, store, by, n: nat(seq, 0, 1e15) ? seq : Date.now(),
      doc: null, docHash: null, draft: null, pending: 0, unacked: 0, echoWait: ECHO,
      localOps: readOps(store, code), relays: [], closed: false, bc: null,
    });
    this.seen = new Map(); this.counts = new Map();
    this.inbox = this.outbox = Promise.resolve();
    this.doc = readStoredDoc(store, code);
    this.docHash = this.doc ? hashState(this.doc.state) : null;
    if (typeof BC === 'function') {
      try {
        this.bc = new BC(STORE_PREFIX + code);
        this.bc.onmessage = e => { if (!this.closed && e?.data?.type === 'tavolo') this.receive(e.data, null); };
      } catch {}
    }
    this.start = secrets(code).then(({ key, topic }) => {
      if (this.closed) return;
      this.key = key; this.topic = topic;
      const on = {
        ready: (r, g) => this.ready(r, g),
        down: () => this.emit(),
        data: (data, r, g) => {
          this.inbox = this.inbox.then(() => {
            if (this.closed || g !== r.gen) return;
            return unseal(key, data).then(m => { if (!this.closed && g === r.gen) this.receive(m, r); });
          }).catch(() => {});
        },
      };
      this.relays = relays.map(r => new Relay(r, [topic + '/t', topic + '/m'], on, WS));
      this.timer = setInterval(() => this.tick(), HELLO);
    });
  }
  get linked() { return this.relays.some(r => r.ready); }

  emit() {
    if (this.closed) return;
    if (!this.doc) return this.change(null, this);
    const { rev, id, state, history } = this.doc;
    this.change({
      ...view(state),
      rev, id, draft: this.draft?.draft ?? null,
      online: 1 + this.seen.size, linked: this.linked, pending: this.pending > 0,
      canUndo: history.length > 0,
    }, this);
  }

  scheduleHeal(delay = 250 + Math.random() * 500) {
    clearTimeout(this.heal);
    this.heal = setTimeout(() => {
      if (this.closed || !this.doc) return;
      for (const r of this.relays) if (r.ready && (!r.top || newer(this.doc, r.top))) this.publish(r);
    }, delay);
  }

  ready(relay, g) {
    this.inbox = this.inbox.then(() => {
      if (this.closed || g !== relay.gen || !relay.up) return;
      relay.ready = true;
      if (this.doc && (!relay.top || newer(this.doc, relay.top))) {
        if (this.relays.some(r => !r.ready && r.ws) && !this.pending) this.scheduleHeal(HEAL);
        else { this.publish(relay); if (this.pending) this.armEcho(); }
      }
      this.hello(); this.emit();
    });
  }

  post(kind, msg, keep, only) {
    if (this.closed || !this.key) return;
    const targets = only ? [[only, only.gen]] : this.relays.filter(r => r.ready).map(r => [r, r.gen]);
    if (!targets.length) return;
    const expectedDocId = kind === '/t' ? msg.doc?.id : null;
    this.outbox = this.outbox.then(() => {
      if (this.closed) return;
      if (expectedDocId && this.doc?.id !== expectedDocId) return;
      return seal(this.key, msg).then(data => {
        if (this.closed) return;
        if (expectedDocId && this.doc?.id !== expectedDocId) return;
        for (const [r, g] of targets) r.send(this.topic + kind, data, keep, g);
      });
    }).catch(() => {});
  }

  publish(only) { if (this.doc) this.post('/t', { type: 'tavolo', doc: this.doc }, true, only); }
  hello() { this.post('/m', { type: 'ciao', by: this.by, rev: this.doc?.rev ?? 0, id: this.doc?.id ?? '' }); }

  tick() {
    if (this.closed) return;
    const now = Date.now();
    for (const [by, t] of this.seen) if (now - t > GONE) { this.seen.delete(by); this.counts.delete(by); }
    if (this.draft && now - this.draft.seenAt > DRAFT_TTL) this.draft = null;
    for (const r of this.relays) {
      if (r.ready && now - r.alive > SILENT) r.retry();
      else if (r.ready && this.doc && (!r.top || newer(this.doc, r.top))) this.publish(r);
    }
    this.hello(); this.emit();
  }

  wake(onlyReady = false) {
    if (this.closed) return;
    for (const r of this.relays) {
      if (onlyReady && !r.ready && r.ws) continue; // non interrompere un relay già in connessione o assestamento
      r.wait = 1000;
      r.open();
    }
    this.emit();
  }

  armEcho() {
    clearTimeout(this.echo);
    const delay = this.echoWait;
    this.echo = setTimeout(() => {
      if (this.closed || !this.pending) return;
      this.echoWait = Math.min(this.echoWait * 2, MAX_ECHO);
      if (this.relays.some(r => r.ready)) this.wake(true);
      this.armEcho();
    }, delay);
  }

  close() {
    this.closed = true;
    clearInterval(this.timer); clearTimeout(this.echo); clearTimeout(this.answer); clearTimeout(this.heal);
    try { this.bc?.close(); } catch {}
    for (const r of this.relays) r.close();
  }

  receive(m, relay) {
    if (this.closed || !isPlain(m)) return;
    if (relay) relay.alive = Date.now();
    if (m.type === 'tavolo') {
      if (!validDoc(m.doc)) return;
      const incomingHash = hashState(m.doc.state);
      // Respinge il riuso incoerente dello stesso ID con revisione o stato diversi.
      if (this.doc && m.doc.id === this.doc.id && (m.doc.rev !== this.doc.rev || incomingHash !== this.docHash)) return;
      if (relay) relay.top = { rev: m.doc.rev, id: m.doc.id };
      if (this.doc && m.doc.id === this.doc.id) {
        clearTimeout(this.echo);
        this.echoWait = ECHO;
        if (this.pending) { this.pending = 0; this.unacked = 0; this.emit(); }
        return;
      }
      if (!newer(m.doc, this.doc)) {
        if (this.doc && relay?.ready && newer(this.doc, m.doc)) this.scheduleHeal();
        return;
      }
      clearTimeout(this.echo); clearTimeout(this.answer);
      this.echoWait = ECHO;
      // Prima di potare il diario verifica se un'altra scheda ha già scritto nello storage una revisione superiore.
      let target = m.doc, targetHash = incomingHash;
      const stored = readStoredDoc(this.store, this.code);
      if (stored && newer(stored, target)) { target = stored; targetHash = hashState(stored.state); }
      const prev = this.doc;
      const trailMinRev = target.rev - target.trail.length + 1;
      const descendant = !prev || (prev.rev >= trailMinRev && target.trail.includes(prev.id));
      const combined = mergeOps(readOps(this.store, this.code), this.localOps);
      const kept = [], dropped = [];
      for (const op of combined) {
        if (op.rev > target.rev || (op.rev >= trailMinRev && target.trail.includes(op.id))) {
          kept.push(op);
        } else if (op.rev === target.rev && op.hash === targetHash) {
          kept.push({ ...op, id: target.id });
        } else if (op.rev >= trailMinRev || !descendant) {
          dropped.push(op.label);
        }
      }
      this.localOps = kept;
      if (combined.length && !saveOps(this.store, this.code, this.localOps)) this.storageError();
      this.pending = 0; this.unacked = 0;
      this.adopt(target, targetHash, relay !== null && target === m.doc);
      if (this.relays.some(r => r !== relay && r.ready && (!r.top || newer(this.doc, r.top)))) this.scheduleHeal();
      if (dropped.length) this.lost(dropped);
      return;
    }
    if (!hex16(m.by) || m.by === this.by) return;
    if (!this.seen.has(m.by) && this.seen.size >= 50) return; // ignora completamente nuovi mittenti oltre il limite
    const fresh = !this.seen.has(m.by);
    this.seen.set(m.by, Date.now());
    if (m.type === 'ciao') {
      if (!nat(m.rev, 0, MAX_REV) || (m.id !== '' && !hex16(m.id))) return;
      if (this.doc && newer(this.doc, { rev: m.rev, id: m.id })) {
        clearTimeout(this.answer);
        this.answer = setTimeout(() => this.publish(), 200 + Math.random() * 500);
      }
      if (fresh) { this.hello(); this.emit(); }
    } else if (m.type === 'bozza' && m.id === this.doc?.id && nat(m.n, 1, 1e15) && nat(m.t, 1, 1e15) && validDraft(m.draft)) {
      if (m.n <= (this.counts.get(m.by) ?? 0)) return;
      this.counts.set(m.by, m.n);
      const cand = { t: m.t, by: m.by, n: m.n, seenAt: Date.now(), draft: m.draft };
      if (draftNewer(cand, this.draft)) { this.draft = cand; this.emit(); }
    }
  }

  adopt(doc, hash = hashState(doc.state), broadcast = true) {
    this.doc = doc;
    this.docHash = hash;
    this.draft = null;
    const res = save(this.store, this.code, doc);
    if (res.newerDoc) {
      // Un'altra scheda ha già scritto una versione più recente: riconcilia invece di sovrascrivere silenziosamente.
      this.receive({ type: 'tavolo', doc: res.newerDoc }, null);
      return;
    }
    if (!res.ok) this.storageError();
    if (broadcast && this.bc) try { this.bc.postMessage({ type: 'tavolo', doc: this.doc }); } catch {}
    this.emit();
  }

  share(draft) {
    if (!this.doc || !validDraft(draft)) return;
    const now = Date.now();
    const t = Math.max(now, (this.draft?.t ?? 0) + 1);
    const n = ++this.n;
    const cand = { t, by: this.by, n, seenAt: now, draft };
    if (draftNewer(cand, this.draft)) {
      this.draft = cand;
      this.emit();
    }
    this.post('/m', { type: 'bozza', by: this.by, n, t, id: this.doc.id, draft });
    return n;
  }

  act(action) {
    if (!this.doc || !this.linked) throw new Error('Collegamento perso: riprova tra un attimo');
    // Prima del commit controlla se un'altra scheda ha già avanzato lo storage.
    const stored = readStoredDoc(this.store, this.code);
    if (stored && newer(stored, this.doc)) {
      this.receive({ type: 'tavolo', doc: stored }, null);
      throw new Error('Tavolo aggiornato in un’altra scheda: controlla e riprova');
    }
    if (this.pending && (Date.now() - this.pending > UNACK_MS || this.unacked >= 2)) {
      throw new Error('Collegamento lento o perso: attendo conferma');
    }
    const { rev, trail, state, history } = this.doc;
    if (rev >= MAX_REV) throw new Error('Limite mosse raggiunto: crea un nuovo tavolo');
    if (action.type === 'undo' && !history.length) throw new Error('Niente da annullare');
    const nextState = action.type === 'undo' ? unpackHistory(history.at(-1), state.log) : apply(state, action);
    const nextHistory = action.type === 'undo' ? history.slice(0, -1) : [...history, packHistory(state, nextState)].slice(-UNDO);
    const id = uid();
    const doc = { v: SCHEMA_V, rev: rev + 1, id, trail: [...trail, id].slice(-MAX_TRAIL), state: nextState, history: nextHistory };
    if (!validDoc(doc)) throw new Error('Stato non valido');
    const hash = hashState(nextState);
    this.localOps = mergeOps(readOps(this.store, this.code), [...this.localOps, { id, rev: doc.rev, hash, label: opLabel(action, state) }]);
    if (!saveOps(this.store, this.code, this.localOps)) this.storageError();
    if (!this.pending) this.pending = Date.now();
    this.unacked++;
    this.adopt(doc, hash, true);
    this.publish();
    this.armEcho();
  }
}
