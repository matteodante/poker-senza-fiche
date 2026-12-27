import http from 'node:http';
import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomInt } from 'node:crypto';
import { newGame, apply, view } from './engine.js';

const here = p => fileURLToPath(new URL(p, import.meta.url));
const DATA = process.env.DATA_DIR ?? here('./dati');
const HOST = process.env.HOST ?? '127.0.0.1', PORT = +(process.env.PORT ?? 4178);
const MAX_ROOMS = 500, UNDO = 150;
mkdirSync(DATA, { recursive: true });

const page = f => readFileSync(here('./public/' + f));
const version = createHash('md5').update(page('tavolo.html')).digest('hex').slice(0, 8); // se cambia, i telefoni si ricaricano

// Una stanza = un file. Il codice nel link è anche la chiave: non esiste un elenco pubblico.
const codes = new Set(readdirSync(DATA).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)));
const rooms = new Map();
const newCode = () => Array.from({ length: 10 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[randomInt(31)]).join('');

class Room {
  constructor(code, db) {
    this.file = join(DATA, code + '.json');
    this.db = db; // { rev, state, history }
    this.draft = null; // fiche toccate ma non confermate: le vedono tutti, non si salvano
    this.seq = Date.now();
    this.waiters = new Set();
    this.seen = new Map();
  }
  static get(code) {
    if (!codes.has(code)) return null;
    if (!rooms.has(code)) rooms.set(code, new Room(code, JSON.parse(readFileSync(join(DATA, code + '.json'), 'utf8'))));
    return rooms.get(code);
  }
  static create(names, mode) {
    if (codes.size >= MAX_ROOMS) throw new Error('Troppi tavoli su questo server');
    let state = newGame(names);
    if (mode) state = apply(state, { type: 'mode', mode });
    state.log = [];
    const code = newCode(), room = new Room(code, null);
    room.save({ rev: 1, state, history: [] });
    codes.add(code); rooms.set(code, room);
    return code;
  }
  payload() {
    const { rev, history, state } = this.db;
    return JSON.stringify({ version, draft: this.draft, online: this.seen.size, seq: this.seq, rev, canUndo: history.length > 0, ...view(state) });
  }
  save(next) {
    writeFileSync(this.file + '.tmp', JSON.stringify(next));
    renameSync(this.file + '.tmp', this.file);
    this.db = next; this.draft = null;
    this.broadcast();
  }
  act(action) {
    const { rev, state, history } = this.db;
    if (action?.type !== 'undo') return this.save({ rev: rev + 1, state: apply(state, action), history: [...history, state].slice(-UNDO) });
    if (!history.length) throw new Error('Niente da annullare');
    this.save({ rev: rev + 1, state: history.at(-1), history: history.slice(0, -1) });
  }
  broadcast() { this.seq++; for (const done of [...this.waiters]) done(); }
  // Risponde appena il tavolo cambia, al massimo dopo 20 secondi.
  wait(by, seq, res, send) {
    const fresh = !this.seen.has(by);
    this.seen.set(by, Date.now());
    if (fresh) this.broadcast();
    if (seq !== this.seq) return send(200, this.payload());
    const done = () => { clearTimeout(timer); this.waiters.delete(done); if (!res.destroyed) send(200, this.payload()); };
    const timer = setTimeout(done, 20000);
    this.waiters.add(done);
    res.on('close', () => { clearTimeout(timer); this.waiters.delete(done); });
  }
  sweep() { // chi non si fa sentire da 30 secondi non è più collegato
    let gone = false;
    for (const [id, t] of this.seen) if (Date.now() - t > 30000) { this.seen.delete(id); gone = true; }
    if (gone) this.broadcast();
  }
}
setInterval(() => { for (const r of rooms.values()) r.sweep(); }, 5000).unref();

async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Serve JSON');
  let raw = '';
  for await (const c of req) { raw += c; if (raw.length > 1e4) throw new Error('Richiesta troppo grande'); }
  return JSON.parse(raw);
}
const nat = (x, max) => Number.isInteger(x) && x >= 0 && x <= max;
const validDraft = d => d && nat(d.add, 1e6) && nat(d.step, 9) && typeof d.by === 'string' && d.by.length < 40 &&
  Array.isArray(d.wins) && d.wins.length < 10 && d.wins.every(w => Array.isArray(w) && w.length < 10 && w.every(id => nat(id, 1e4)));
const cleanNames = list => {
  const names = (Array.isArray(list) ? list : []).map(n => String(n ?? '').trim().slice(0, 18)).filter(Boolean);
  if (names.length < 2 || names.length > 8) throw new Error('Servono da 2 a 8 giocatori');
  return names;
};

export const server = http.createServer(async (req, res) => {
  const send = (code, data, type = 'application/json') =>
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }).end(data);
  const html = (code, f) => send(code, page(f), 'text/html; charset=utf-8');
  try {
    const { pathname, searchParams } = new URL(req.url, 'http://x'), [, a, b, c, extra] = pathname.split('/');
    if (req.method === 'GET') {
      if (pathname === '/') {
        const old = searchParams.get('k'); // primi link, senza stanze
        return codes.has(old) ? void res.writeHead(302, { location: '/t/' + old }).end() : html(200, 'home.html');
      }
      if (pathname === '/icon.png') return send(200, page('icon.png'), 'image/png');
      if (a === 't' && b && !c) return codes.has(b) ? html(200, 'tavolo.html') : html(404, 'home.html');
    }
    if (a === 'api' && b === 'tavoli' && !c && req.method === 'POST') {
      const { names, mode } = await body(req);
      return send(200, JSON.stringify({ code: Room.create(cleanNames(names), mode) }));
    }
    const room = a === 'api' && !extra && Room.get(b);
    if (!room) return send(404, JSON.stringify({ error: 'Tavolo non trovato' }));
    if (req.method === 'GET' && c === 'stato') return send(200, room.payload());
    if (req.method === 'GET' && c === 'attendi') return room.wait(String(searchParams.get('by')).slice(0, 40), +searchParams.get('seq'), res, send);
    if (req.method === 'POST' && c === 'bozza') {
      const { rev, draft: d } = await body(req);
      if (rev !== room.db.rev) return send(409, '{}');
      if (!validDraft(d)) return send(400, '{}');
      room.draft = { add: d.add, step: d.step, wins: d.wins, by: d.by };
      room.broadcast();
      return send(200, '{}');
    }
    if (req.method === 'POST' && c === 'mossa') {
      const { rev, action } = await body(req);
      if (rev !== room.db.rev) return send(409, room.payload()); // doppio tocco, o un altro telefono è stato più veloce
      room.act(action);
      return send(200, room.payload());
    }
    send(404, '{}');
  } catch (e) { if (!res.headersSent) send(400, JSON.stringify({ error: e.message })); }
}).listen(PORT, HOST, () => console.log(`Poker su http://${HOST}:${server.address().port}`));
