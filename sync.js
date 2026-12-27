// Sincronizza un tavolo tra i telefoni senza un server nostro.
// Ogni telefono tiene una copia completa. Le copie viaggiano cifrate su alcuni relay MQTT pubblici, che conservano l'ultima.
// La chiave nasce dal codice nel link, che sta dopo il # e quindi non arriva mai a nessun server.
import { newGame, apply, view } from './engine.js';

export const RELAYS = [ // basta che ne funzioni uno
  { url: 'wss://broker.hivemq.com:8884/mqtt' },
  { url: 'wss://public.cloud.shiftr.io', user: 'public', pass: 'public' },
  { url: 'wss://broker.emqx.io:8084/mqtt' },
  { url: 'wss://test.mosquitto.org:8081/mqtt' },
];
const UNDO = 60, SETTLE = 1200, HEAL = 1800, HELLO = 15000, SILENT = 40000, ECHO = 6000, GONE = 45000, UNACK_MS = 2500;
const enc = new TextEncoder(), dec = new TextDecoder();
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');

/* ---------- MQTT 3.1.1, solo quello che serve ---------- */
const str = s => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
function packet(head, ...parts) {
  const size = parts.reduce((t, p) => t + p.length, 0);
  let n = size, at = 1;
  const len = []; do { const d = n % 128; n = Math.floor(n / 128); len.push(n ? d | 128 : d); } while (n);
  const out = new Uint8Array(1 + len.length + size);
  out[0] = head; for (const p of [len, ...parts]) { out.set(p, at); at += p.length; }
  return out;
}
function unpack(buf) { // primo pacchetto intero, o null se non è ancora arrivato tutto
  let len = 0, i = 1, shift = 0, b;
  do { if (i >= buf.length || i > 4) return null; b = buf[i++]; len += (b & 127) << shift; shift += 7; } while (b & 128);
  return buf.length < i + len ? null : { type: buf[0] >> 4, body: buf.subarray(i, i + len), end: i + len };
}

class Relay {
  constructor(cfg, topics, on, WS) { Object.assign(this, { cfg, topics, on, WS, wait: 1000 }); this.open(); }
  open() {
    this.close();
    const ws = this.ws = new this.WS(this.cfg.url, 'mqtt'), { user, pass } = this.cfg;
    let buf = new Uint8Array(0);
    ws.binaryType = 'arraybuffer';
    this.heard = Date.now();
    this.dial = setTimeout(() => { if (!this.up) this.retry(); }, 9000);
    ws.onopen = () => ws.send(packet(0x10, str('MQTT'), [4, user ? 194 : 2, 0, 120], str('psf' + uid()), user ? [...str(user), ...str(pass)] : []));
    ws.onclose = ws.onerror = () => { if (ws === this.ws) this.retry(); };
    ws.onmessage = e => {
      if (ws !== this.ws) return;
      this.heard = Date.now();
      const more = new Uint8Array(e.data), all = new Uint8Array(buf.length + more.length);
      all.set(buf); all.set(more, buf.length); buf = all;
      for (let p; (p = unpack(buf)); buf = buf.subarray(p.end)) {
        if (p.type === 2) p.body[1] ? this.retry() : ws.send(packet(0x82, [0, 1], ...this.topics.flatMap(t => [str(t), [0]])));
        else if (p.type === 9) { this.up = true; this.wait = 1000; this.settle = setTimeout(() => this.on.ready(this), SETTLE); }
        else if (p.type === 3) { const n = p.body[0] << 8 | p.body[1]; this.on.data(p.body.slice(2 + n), this); }
      }
    };
  }
  close() {
    clearTimeout(this.dial); clearTimeout(this.settle); clearTimeout(this.again);
    const ws = this.ws; this.ws = null; this.up = this.ready = false; this.top = null;
    try { ws?.close(); } catch {}
  }
  retry() { this.close(); this.on.down(); this.again = setTimeout(() => this.open(), this.wait); this.wait = Math.min(this.wait * 2, 15000); }
  send(topic, data, keep) { if (this.up && this.ws.readyState === 1) this.ws.send(packet(keep ? 0x31 : 0x30, str(topic), data)); }
}

/* ---------- cifratura e formato ---------- */
const pipe = async (data, stream) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());
const digest = async t => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(t)));
async function secrets(code) {
  const key = await crypto.subtle.importKey('raw', await digest('psf1 chiave ' + code), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const topic = 'psf1/' + Array.from((await digest('psf1 canale ' + code)).slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return { key, topic };
}
async function seal(key, msg) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), zip = await pipe(enc.encode(JSON.stringify(msg)), new CompressionStream('gzip'));
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, zip)), out = new Uint8Array(12 + box.length);
  out.set(iv); out.set(box, 12);
  return out;
}
async function unseal(key, data) {
  const zip = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12) }, key, data.slice(12));
  return JSON.parse(dec.decode(await pipe(zip, new DecompressionStream('gzip'))));
}

/* ---------- controlli su ciò che arriva: un link può mandarlo chiunque ---------- */
const nat = (x, max) => Number.isInteger(x) && x >= 0 && x <= max;
function clean(v, key = '', depth = 0) { // testo libero solo nei nomi e nel registro, che la pagina mostra come testo
  if (v === null || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isSafeInteger(v);
  if (typeof v === 'string') return key === 'name' ? v.length <= 18 : key === 'log' ? v.length <= 500 : key === 'mode' && /^[a-z]{1,12}$/.test(v);
  if (typeof v !== 'object' || depth > 6) return false;
  if (Array.isArray(v)) return v.length <= 100 && v.every(x => clean(x, key, depth + 1));
  return Object.entries(v).every(([k, x]) => /^\w{1,20}$/.test(k) && clean(x, k, depth + 1));
}
const validState = s => {
  try {
    return Array.isArray(s?.players) && s.players.length >= 2 && s.players.length <= 8
      && s.players.every(p => nat(p?.id, 1e6) && nat(p?.stack, 1e9))
      && Array.isArray(s.log) && clean(s) && !!view(s);
  } catch { return false; }
};
const validDoc = d => d && nat(d.rev, 1e9) && /^[0-9a-f]{16}$/.test(d.id) && Array.isArray(d.history) && d.history.length <= UNDO && validState(d.state) && d.history.every(validState);
const validDraft = d => d && nat(d.add, 1e7) && nat(d.step, 9) && Array.isArray(d.wins) && d.wins.length < 10 &&
  d.wins.every(w => Array.isArray(w) && w.length < 10 && w.every(id => nat(id, 1e6)));

/* ---------- tavolo ---------- */
// Se due telefoni giocano nello stesso istante vale per tutti la stessa copia: numero più alto, poi id più alto.
const newer = (a, b) => !b || a.rev > b.rev || (a.rev === b.rev && a.id > b.id);
function pruneStorage(store, keepCode, force = false) {
  if (typeof store?.key !== 'function' || typeof store?.removeItem !== 'function') return false;
  let listed = [];
  try { listed = JSON.parse(store.getItem('psf:tavoli')) ?? []; } catch {}
  const keep = new Set(listed.map(t => t?.code).filter(Boolean));
  if (keepCode) keep.add(keepCode);
  let freed = false;
  for (let i = store.length - 1; i >= 0; i--) {
    const k = store.key(i);
    if (!k) continue;
    const m = k.match(/^psf:(?:tavolo|io):(.+)$/);
    if (m && !keep.has(m[1])) { store.removeItem(k); freed = true; }
  }
  if (!freed && force) {
    for (let i = listed.length - 1; i >= 0; i--) {
      const c = listed[i]?.code;
      if (c && c !== keepCode) {
        store.removeItem('psf:tavolo:' + c); store.removeItem('psf:io:' + c);
        listed.splice(i, 1);
        try { store.setItem('psf:tavoli', JSON.stringify(listed)); } catch {}
        return true;
      }
    }
  }
  return freed;
}
function save(store, code, doc) {
  const raw = JSON.stringify(doc);
  for (let tries = 0; tries < 14; tries++) {
    try { store.setItem('psf:tavolo:' + code, raw); return true; }
    catch { if (!pruneStorage(store, code, tries > 0)) return false; }
  }
  return false;
}
export const validCode = c => /^[\w-]{22}$/.test(c);

export function createRoom(names, mode, store = localStorage, opts = {}) {
  const list = names.map(n => String(n ?? '').trim().slice(0, 18)).filter(Boolean);
  if (list.length < 2 || list.length > 8) throw new Error('Servono da 2 a 8 giocatori');
  const code = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').slice(0, 22);
  pruneStorage(store, code, false);
  if (!save(store, code, { rev: 1, id: uid(), state: newGame(list, mode, opts), history: [] }))
    throw new Error('Memoria del browser piena: libera spazio e riprova');
  return code;
}

export class Room {
  // change(vista): il tavolo da mostrare. lost(): due hanno giocato insieme e la mossa di questo telefono non vale.
  constructor(code, { change, lost = () => {}, by = uid(), store = localStorage, relays = RELAYS, WS = globalThis.WebSocket }) {
    Object.assign(this, { code, change, lost, store, by, n: Date.now(), doc: null, draft: null, mine: null, pending: 0, unacked: 0, relays: [] });
    this.seen = new Map(); this.counts = new Map();
    this.inbox = this.outbox = Promise.resolve();
    try { const d = JSON.parse(store.getItem('psf:tavolo:' + code)); if (validDoc(d)) this.doc = d; } catch {}
    this.start = secrets(code).then(({ key, topic }) => {
      this.key = key; this.topic = topic;
      const on = { ready: r => this.ready(r), down: () => this.emit(),
        data: (data, r) => { this.inbox = this.inbox.then(() => unseal(key, data)).then(m => this.receive(m, r)).catch(() => {}); } };
      this.relays = relays.map(r => new Relay(r, [topic + '/t', topic + '/m'], on, WS));
      this.timer = setInterval(() => this.tick(), HELLO);
    });
  }
  get linked() { return this.relays.some(r => r.ready); }
  emit() {
    if (!this.doc) return this.change(null, this);
    const { rev, id, state, history } = this.doc;
    this.change({ rev, id, draft: this.draft, online: 1 + this.seen.size, linked: this.linked, canUndo: history.length > 0, ...view(state) }, this);
  }
  scheduleHeal(delay = 250 + Math.random() * 500) {
    clearTimeout(this.heal);
    this.heal = setTimeout(() => {
      if (!this.doc) return;
      for (const r of this.relays) if (r.ready && (!r.top || newer(this.doc, r.top))) this.publish(r);
    }, delay);
  }
  ready(relay) { // a questo punto la copia conservata dal relay, se c'era, è già arrivata
    this.inbox = this.inbox.then(() => {
      relay.ready = true;
      if (this.doc && (!relay.top || newer(this.doc, relay.top))) {
        // Se altri relay stanno ancora arrivando, aspetta un attimo prima di scrivere il retained con una copia magari vecchia
        if (this.relays.some(r => !r.ready && r.ws)) this.scheduleHeal(HEAL);
        else this.publish(relay);
      }
      this.hello(); this.emit();
    });
  }
  post(kind, msg, keep, only) {
    this.outbox = this.outbox.then(() => seal(this.key, msg)).then(data => { for (const r of only ? [only] : this.relays) r.send(this.topic + kind, data, keep); }).catch(() => {});
  }
  publish(only) { this.post('/t', { type: 'tavolo', doc: this.doc }, true, only); }
  hello() { this.post('/m', { type: 'ciao', by: this.by, rev: this.doc?.rev ?? 0, id: this.doc?.id ?? '' }); }
  tick() {
    for (const [by, t] of this.seen) if (Date.now() - t > GONE) this.seen.delete(by);
    for (const r of this.relays) if (r.up && Date.now() - r.heard > SILENT) r.retry(); // il nostro saluto torna indietro: se tace, è caduto
    this.hello(); this.emit();
  }
  wake() { for (const r of this.relays) { r.wait = 1000; r.open(); } this.emit(); } // dopo una pausa le connessioni sembrano vive ma non lo sono
  close() { clearInterval(this.timer); clearTimeout(this.echo); clearTimeout(this.answer); clearTimeout(this.heal); for (const r of this.relays) r.close(); }

  receive(m, relay) {
    if (m?.type === 'tavolo') {
      if (!m.doc || !validDoc(m.doc)) return;
      if (relay) relay.top = { rev: m.doc.rev, id: m.doc.id };
      if (this.doc && m.doc.id === this.doc.id) { clearTimeout(this.echo); this.pending = 0; this.unacked = 0; }
      if (!newer(m.doc, this.doc)) {
        if (this.doc && relay?.ready && newer(this.doc, m.doc)) this.scheduleHeal();
        return;
      }
      const clash = this.mine === this.doc?.id && (m.doc.rev === this.doc?.rev || !!this.pending) && JSON.stringify(m.doc.state) !== JSON.stringify(this.doc.state);
      clearTimeout(this.echo); clearTimeout(this.answer);
      this.pending = 0; this.unacked = 0;
      this.adopt(m.doc);
      if (this.relays.some(r => r !== relay && r.ready && (!r.top || newer(this.doc, r.top)))) this.scheduleHeal();
      if (clash) this.lost();
      return;
    }
    if (typeof m?.by !== 'string' || !/^[0-9a-f]{16}$/.test(m.by) || m.by === this.by) return;
    const fresh = !this.seen.has(m.by);
    if (this.seen.size < 50) this.seen.set(m.by, Date.now());
    if (m.type === 'ciao') {
      if (this.doc && newer(this.doc, m)) { clearTimeout(this.answer); this.answer = setTimeout(() => this.publish(), 200 + Math.random() * 500); }
      if (fresh) { this.hello(); this.emit(); }
    } else if (m.type === 'bozza' && m.id === this.doc?.id && m.n > (this.counts.get(m.by) ?? 0) && validDraft(m.draft)) {
      this.counts.set(m.by, m.n);
      this.draft = { by: m.by, add: m.draft.add, step: m.draft.step, wins: m.draft.wins };
      this.emit();
    }
  }
  adopt(doc) { this.doc = doc; this.draft = null; save(this.store, this.code, doc); this.emit(); }

  // Fiche toccate o vincitori scelti ma non ancora confermati: li vedono tutti, non si salvano.
  share(draft) { this.post('/m', { type: 'bozza', by: this.by, n: ++this.n, id: this.doc.id, draft }); }
  act(action) {
    if (!this.doc || !this.linked) throw new Error('Collegamento perso: riprova tra un attimo');
    if (this.pending && (Date.now() - this.pending > UNACK_MS || this.unacked >= 2)) {
      if (Date.now() - this.pending > 4000) this.wake();
      throw new Error('Collegamento lento o perso: attendo conferma');
    }
    const { rev, state, history } = this.doc;
    if (action.type === 'undo' && !history.length) throw new Error('Niente da annullare');
    const next = action.type === 'undo' ? { state: history.at(-1), history: history.slice(0, -1) }
      : { state: apply(state, action), history: [...history, state].slice(-UNDO) };
    this.mine = uid();
    if (!this.pending) this.pending = Date.now();
    this.unacked++;
    this.adopt({ rev: rev + 1, id: this.mine, ...next });
    this.publish();
    clearTimeout(this.echo);
    this.echo = setTimeout(() => this.wake(), ECHO); // nessuno l'ha rimandata: ricollegati e riprova
  }
}
