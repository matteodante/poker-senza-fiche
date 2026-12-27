import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, createRoom, validCode } from '../sync.js';

/* Relay finto: parla gli stessi byte MQTT di quelli veri. */
const enc = new TextEncoder(), dec = new TextDecoder();
class Broker {
  clients = new Set(); kept = new Map(); traffic = []; down = false;
  get WS() {
    const broker = this;
    return class {
      readyState = 0;
      constructor() { setTimeout(() => { if (broker.down) return this.onclose?.(); this.readyState = 1; broker.clients.add(this); this.onopen?.(); }, 1); }
      close() { this.readyState = 3; broker.clients.delete(this); }
      give(bytes) { // spezzato in due: i pacchetti possono arrivare a pezzi
        const cut = bytes.length >> 1;
        setTimeout(() => { for (const p of [bytes.slice(0, cut), bytes.slice(cut)]) this.onmessage?.({ data: p.buffer }); }, 1);
      }
      send(b) {
        if (broker.down) return;
        let i = 1, len = 0, s = 0, x; do { x = b[i++]; len += (x & 127) << s; s += 7; } while (x & 128);
        const type = b[0] >> 4, body = b.subarray(i), str = at => [dec.decode(body.subarray(at + 2, at + 2 + (body[at] << 8 | body[at + 1]))), at + 2 + (body[at] << 8 | body[at + 1])];
        if (type === 1) this.give(Uint8Array.of(0x20, 2, 0, 0));
        if (type === 8) {
          this.topics = []; for (let at = 2; at < body.length;) { const [t, e] = str(at); this.topics.push(t); at = e + 1; }
          this.give(Uint8Array.of(0x90, 3, 0, 1, 0));
          for (const t of this.topics) if (broker.kept.has(t)) this.give(broker.kept.get(t));
        }
        if (type === 3) {
          const [t] = str(0), copy = Uint8Array.from(b); copy[0] = 0x30;
          broker.traffic.push(copy);
          if (b[0] & 1) broker.kept.set(t, copy);
          for (const c of broker.clients) if (c.topics?.includes(t)) c.give(copy);
        }
      }
    };
  }
}
const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const until = async (what, f) => { for (let i = 0; i < 400; i++) { if (f()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail('mai successo: ' + what); };
const open = [];
function phone(broker, code, store = memory()) {
  const p = { store, view: null, lost: 0 };
  p.room = new Room(code, { store, relays: [{ url: 'x' }], WS: broker.WS, change: v => { p.view = v; }, lost: () => p.lost++ });
  open.push(p.room);
  return p;
}
test.afterEach(() => { for (const r of open.splice(0)) r.close(); });
async function table(n = 2, broker = new Broker()) {
  const store = memory(), code = createRoom(['Anna', 'Bruno', 'Carla'], 'italiana', store);
  const all = [phone(broker, code, store)];
  await until('primo collegato', () => all[0].room.linked);
  while (all.length < n) all.push(phone(broker, code));
  await until('tutti collegati', () => all.every(p => p.room.linked && p.view));
  return { broker, code, all };
}

test('chi apre il link vede il tavolo e ogni mossa', async () => {
  const { all: [a, b, c] } = await table(3);
  a.room.act({ type: 'start' });
  await until('mano vista', () => b.view.handNo === 1 && c.view.handNo === 1);
  b.room.act({ type: 'raise', to: 50 });
  await until('puntata vista', () => a.view.pot === 125 && c.view.pot === 125);
  c.room.act({ type: 'undo' });
  await until('annullata', () => a.view.pot === 75 && b.view.pot === 75);
  await until('presenze', () => [a, b, c].every(p => p.view.online === 3));
});

test('il tavolo si ritrova anche se nessun altro è collegato, e dal solo telefono se il relay ha perso tutto', async () => {
  const { broker, code, all: [a] } = await table(1);
  a.room.act({ type: 'start' });
  await until('conservato', () => broker.traffic.length > 2); await new Promise(r => setTimeout(r, 50));
  a.room.close();
  const b = phone(broker, code);
  await until('ritrovato', () => b.view?.handNo === 1);
  b.room.close(); broker.kept.clear();
  phone(broker, code, a.store);
  const c = phone(broker, code);
  await until('ripubblicato', () => c.view?.handNo === 1);
});

test('due mosse nello stesso istante: tutti finiscono con la stessa e chi perde lo sa', async () => {
  const { all: [a, b, c] } = await table(3);
  a.room.act({ type: 'start' });
  await until('mano vista', () => b.view.hand && c.view.hand);
  a.room.act({ type: 'raise', to: 50 }); b.room.act({ type: 'raise', to: 100 });
  await until('stessa copia', () => a.view.id === b.view.id && b.view.id === c.view.id);
  assert.equal(a.lost + b.lost, 1);
  assert.equal(a.view.rev, 3);
});

test('due tocchi uguali valgono una volta', async () => {
  const { all: [a, b] } = await table(2);
  a.room.act({ type: 'start' }); await until('mano vista', () => b.view.hand);
  a.room.act({ type: 'call' }); b.room.act({ type: 'call' });
  await until('stessa copia', () => a.view.id === b.view.id);
  assert.equal(a.lost + b.lost, 0);
  assert.equal(Object.keys(a.view.hand.acted).length, 1);
});

test('fiche toccate viste dagli altri, sparite alla mossa dopo', async () => {
  const { all: [a, b] } = await table(2);
  a.room.act({ type: 'start' }); await until('mano vista', () => b.view.hand);
  a.room.share({ add: 75, step: 0, wins: [] });
  await until('bozza vista', () => b.view.draft?.add === 75);
  a.room.act({ type: 'raise', to: 75 });
  await until('bozza via', () => b.view.pot === 150 && !b.view.draft);
});

test('senza collegamento non si gioca; al ritorno si riallinea', async () => {
  const { broker, all: [a, b] } = await table(2);
  broker.down = true; for (const r of b.room.relays) r.retry();
  assert.throws(() => b.room.act({ type: 'start' }), /Collegamento/);
  broker.down = false;
  a.room.act({ type: 'start' });
  await until('riallineato', () => b.room.linked && b.view.handNo === 1);
});

test('nei messaggi non si legge niente e i dati truccati sono scartati', async () => {
  const { broker, code, all: [a, b] } = await table(2);
  a.room.act({ type: 'start' }); await until('mano vista', () => b.view.hand);
  const wire = broker.traffic.map(x => Buffer.from(x).toString('latin1')).join('');
  assert.ok(!wire.includes('Anna') && !wire.includes(code));
  const bad = structuredClone(a.room.doc); bad.rev = 99; bad.id = 'f'.repeat(16); bad.state.players[0].id = '"><img src=x>';
  a.room.post('/t', { type: 'tavolo', doc: bad }, true);
  const good = structuredClone(a.room.doc);
  a.room.act({ type: 'call' });
  await until('mossa vista', () => b.view.rev === good.rev + 1);
  assert.equal(typeof b.view.players[0].id, 'number');
});

test('codici: casuali, lunghi, validi', () => {
  const codes = Array.from({ length: 200 }, () => createRoom(['A', 'B'], 'texana', memory()));
  assert.equal(new Set(codes).size, 200);
  assert.ok(codes.every(validCode));
  assert.throws(() => createRoom(['A', ' '], 'italiana', memory()), /2 a 8/);
});
