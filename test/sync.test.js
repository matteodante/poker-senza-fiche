import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, createRoom, validCode, validDoc, readRoomList, MAX_REV, STORE_PREFIX } from '../sync.js';
import { MAX_LOG } from '../engine.js';

/* Relay MQTT 3.1.1 finto con controllo completo di pacchetti, errori, ritardi e perdite selettive. */
const dec = new TextDecoder();
class Broker {
  clients = new Set(); kept = new Map(); traffic = []; down = false;
  subackCodes = null; retainDelay = 0; dropNext = new Set(); rawPacket = null;
  connackHead = 0x20; subackHead = 0x90; skipConnack = false; emptyTopicPublish = false;
  connectDelay = 1;
  get WS() {
    const broker = this;
    return class {
      readyState = 0;
      constructor() {
        setTimeout(() => {
          if (broker.down) return this.onclose?.();
          this.readyState = 1;
          broker.clients.add(this);
          this.onopen?.();
        }, broker.connectDelay);
      }
      close() { this.readyState = 3; broker.clients.delete(this); }
      give(bytes, delay = 1) {
        const cut = bytes.length >> 1;
        setTimeout(() => {
          if (this.readyState !== 1) return;
          for (const p of cut ? [bytes.slice(0, cut), bytes.slice(cut)] : [bytes]) this.onmessage?.({ data: p.buffer });
        }, delay);
      }
      send(b) {
        if (broker.down) return;
        let i = 1, len = 0, s = 0, x;
        do { x = b[i++]; len += (x & 127) << s; s += 7; } while (x & 128);
        const type = b[0] >> 4, body = b.subarray(i);
        const readStr = at => [dec.decode(body.subarray(at + 2, at + 2 + (body[at] << 8 | body[at + 1]))), at + 2 + (body[at] << 8 | body[at + 1])];
        if (type === 1) {
          if (broker.rawPacket) { this.give(broker.rawPacket); return; }
          if (broker.skipConnack) { this.give(Uint8Array.of(0x90, 4, 0, 1, 0, 0)); return; }
          this.give(Uint8Array.of(broker.connackHead, 2, 0, 0));
        }
        if (type === 8) {
          this.topics = [];
          for (let at = 2; at < body.length;) { const [t, e] = readStr(at); this.topics.push(t); at = e + 1; }
          const codes = broker.subackCodes ?? this.topics.map(() => 0);
          this.give(Uint8Array.of(broker.subackHead, 2 + codes.length, body[0], body[1], ...codes));
          if (broker.emptyTopicPublish) this.give(Uint8Array.of(0x30, 3, 0, 0, 65), 20);
          for (const t of this.topics) if (broker.kept.has(t)) this.give(broker.kept.get(t), 1 + broker.retainDelay);
        }
        if (type === 3) {
          const [t] = readStr(0), copy = Uint8Array.from(b); copy[0] = 0x30;
          if (broker.dropNext.has(t)) { broker.dropNext.delete(t); return; }
          broker.traffic.push(copy);
          if (b[0] & 1) broker.kept.set(t, copy);
          for (const c of broker.clients) if (c.topics?.includes(t)) c.give(copy);
        }
      }
    };
  }
}

const memory = () => {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(k) ?? null,
    setItem: (k, v) => m.set(k, v),
    removeItem: k => m.delete(k),
  };
};

const until = async (what, f, ms = 4500) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (f()) return; await new Promise(r => setTimeout(r, 10)); }
  assert.fail('mai successo: ' + what);
};

const open = [];
function phone(broker, code, store = memory(), extra = {}) {
  const p = { store, view: null, lost: [], storageErrors: 0 };
  p.room = new Room(code, {
    store, relays: [{ url: 'x' }], WS: broker.WS, BC: null,
    change: v => { p.view = v; },
    lost: dropped => p.lost.push(dropped),
    storageError: () => p.storageErrors++,
    ...extra,
  });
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

test('chi apre il link vede il tavolo, ogni mossa e annulla compatto conserva tutte le 120 righe di log', async () => {
  const { all: [a, b, c] } = await table(3);
  a.room.act({ type: 'start' });
  await until('mano vista', () => b.view.handNo === 1 && c.view.handNo === 1);
  b.room.act({ type: 'raise', to: 50 });
  await until('puntata vista', () => a.view.pot === 125 && c.view.pot === 125);
  assert.equal(a.room.doc.history.at(-1).s.log, null);
  assert.equal(a.room.doc.history.at(-1).l, 1);
  c.room.act({ type: 'undo' });
  await until('annullata', () => a.view.pot === 75 && b.view.pot === 75 && a.view.log.length === 1);
  await until('presenze', () => [a, b, c].every(p => p.view.online === 3));

  // Verifica lossless anche a registro pieno (MAX_LOG = 120): 20 mosse + 20 undo conservano tutte le 120 righe
  const s = memory(), code = createRoom(['A', 'B'], 'italiana', s);
  const p = phone(new Broker(), code, s);
  await until('p pronto', () => p.room.linked);
  const baseLog = Array.from({ length: MAX_LOG }, (_, i) => `riga-${i}`);
  p.room.doc.state.log = [...baseLog];
  for (let i = 0; i < 10; i++) {
    p.room.act({ type: 'ante', ante: i % 2 ? 25 : 50 });
    await until('eco ' + i, () => !p.view.pending);
  }
  assert.equal(p.view.log.length, MAX_LOG);
  for (let i = 0; i < 10; i++) {
    p.room.act({ type: 'undo' });
    await until('undo ' + i, () => !p.view.pending);
  }
  assert.equal(p.view.log.length, MAX_LOG);
  assert.deepEqual(p.view.log, baseLog);
});

test('il tavolo si ritrova da solo e dal telefono se il relay ha perso tutto', async () => {
  const { broker, code, all: [a] } = await table(1);
  a.room.act({ type: 'start' });
  await until('conservato', () => !a.view.pending && broker.kept.size === 1);
  a.room.close();
  const b = phone(broker, code);
  await until('ritrovato', () => b.view?.handNo === 1);
  b.room.close(); broker.kept.clear();
  phone(broker, code, a.store);
  const c = phone(broker, code);
  await until('ripubblicato', () => c.view?.handNo === 1);
});

test('P0-1 & P0-2: ricarica persa su biforcazione viene sempre segnalata anche dopo reload, mai accreditata a terzi né resuscitata', async () => {
  // 1. A fa ricarica 5 € su Anna, riceve eco, RICARICA LA PAGINA, poi arriva ramo concorrente B -> lost() DEVE scattare!
  const bA = new Broker(), bB = new Broker();
  const sA = memory(), code = createRoom(['Anna', 'Bruno'], 'italiana', sA);
  const sB = memory(); sB.setItem(STORE_PREFIX + 'tavolo:' + code, sA.getItem(STORE_PREFIX + 'tavolo:' + code));
  const a1 = phone(bA, code, sA), b = phone(bB, code, sB);
  await until('pronti', () => a1.room.linked && b.room.linked);
  a1.room.act({ type: 'add', name: 'Carla' }); await until('a1 add', () => !a1.view.pending);
  a1.room.act({ type: 'rebuy', id: 3, amount: 500 }); await until('a1 rebuy', () => !a1.view.pending);
  a1.room.close();
  // Reload di A dallo stesso storage
  const aReloaded = phone(bA, code, sA);
  await until('aReloaded pronto', () => aReloaded.room.linked);
  // B aggiunge Davide (id 3!) sul proprio ramo e avanza a rev 4
  b.room.act({ type: 'add', name: 'Davide' }); await until('b1', () => !b.view.pending);
  b.room.act({ type: 'ante', ante: 50 }); await until('b2', () => !b.view.pending);
  b.room.act({ type: 'ante', ante: 25 }); await until('b3', () => !b.view.pending);
  aReloaded.room.receive({ type: 'tavolo', doc: b.room.doc }, null);
  // Davide NON riceve i 5 € di Carla e A viene esplicitamente avvisato della perdita!
  assert.equal(aReloaded.view.players[2].name, 'Davide');
  assert.equal(aReloaded.view.players[2].spent, 1000);
  assert.equal(aReloaded.lost.length, 1);
  assert.ok(aReloaded.lost[0].some(l => l.includes('Ricarica') && l.includes('Carla')));

  // 2. Due schede sullo stesso storage: A avanza a rev 3, B ancora a rev 1 tenta ricarica -> rifiutata con errore esplicito
  const shared = memory(), c2 = createRoom(['A', 'B'], 'italiana', shared);
  const tabA = phone(new Broker(), c2, shared), tabB = phone(new Broker(), c2, shared);
  await until('tabs pronte', () => tabA.room.linked && tabB.room.linked);
  tabA.room.act({ type: 'ante', ante: 50 }); await until('tA1', () => !tabA.view.pending);
  tabA.room.act({ type: 'ante', ante: 25 }); await until('tA2', () => !tabA.view.pending);
  assert.throws(() => tabB.room.act({ type: 'rebuy', id: 1, amount: 500 }), /altra scheda/);
  assert.equal(tabB.view.rev, 3);

  // 3. P0-1: A fa ricarica 5 € (rev 2), B estende il ramo di A (rev 3), poi C arriva con ramo concorrente rev 4 -> A riceve lost()!
  const bAB = new Broker(), bC = new Broker();
  const sA2 = memory(), c3 = createRoom(['Anna', 'Bruno'], 'italiana', sA2);
  const sC = memory(); sC.setItem(STORE_PREFIX + 'tavolo:' + c3, sA2.getItem(STORE_PREFIX + 'tavolo:' + c3));
  const pA = phone(bAB, c3, sA2), pB = phone(bAB, c3, memory()), pC = phone(bC, c3, sC);
  await until('pA/pB/pC pronti', () => pA.room.linked && pB.room.linked && pC.room.linked);
  pA.room.act({ type: 'rebuy', id: 1, amount: 500 }); // rev 2
  await until('pB vede rev 2', () => pB.view?.rev === 2);
  pB.room.act({ type: 'ante', ante: 50 }); // rev 3 (discendente del ramo di A!)
  await until('pA vede rev 3', () => pA.view.rev === 3);
  pC.room.act({ type: 'ante', ante: 100 }); await until('c1', () => !pC.view.pending);
  pC.room.act({ type: 'ante', ante: 50 }); await until('c2', () => !pC.view.pending);
  pC.room.act({ type: 'ante', ante: 25 }); await until('c3', () => !pC.view.pending); // rev 4 concorrente
  pA.room.receive({ type: 'tavolo', doc: pC.room.doc }, null);
  assert.equal(pA.view.players[0].spent, 1000);
  assert.equal(pA.lost.length, 1);
  assert.ok(pA.lost[0].some(l => l.includes('Ricarica')));

  // 4. P0-2: scheda passiva che processa rev 2 mentre la scheda attiva è già a rev 3 NON cancella rev 3 dal diario ops!
  const sharedBC = memory(), cBC = createRoom(['Anna', 'Bruno'], 'italiana', sharedBC);
  const tab1 = phone(new Broker(), cBC, sharedBC, { BC: globalThis.BroadcastChannel });
  const tab2 = phone(new Broker(), cBC, sharedBC, { BC: globalThis.BroadcastChannel });
  await until('tab1/tab2 pronti', () => tab1.room.linked && tab2.room.linked);
  tab1.room.act({ type: 'ante', ante: 50 }); // rev 2
  const rev2Doc = structuredClone(tab1.room.doc);
  tab1.room.act({ type: 'rebuy', id: 1, amount: 500 }); // rev 3 prima che tab2 elabori rev 2
  tab2.room.receive({ type: 'tavolo', doc: rev2Doc }, null);
  await until('tab2 allineata a rev 3', () => tab2.view.rev === 3);
  const opsAfter = JSON.parse(sharedBC.getItem(STORE_PREFIX + 'ops:' + cBC));
  assert.ok(opsAfter.some(o => o.rev === 3 && o.label.includes('Ricarica')));
  tab1.room.close(); tab2.room.close();

  // 4b. P0-2: due ricariche identiche concorrenti (ID diversi) si riagganciano all'ID vincente; un terzo ramo successivo attiva lost()!
  const brId = new Broker(), brThird = new Broker();
  const sT1 = memory(), cId = createRoom(['Anna', 'Bruno'], 'italiana', sT1);
  const sThird = memory(); sThird.setItem(STORE_PREFIX + 'tavolo:' + cId, sT1.getItem(STORE_PREFIX + 'tavolo:' + cId));
  const ph1 = phone(brId, cId, sT1), ph2 = phone(brId, cId, memory()), ph3 = phone(brThird, cId, sThird);
  await until('ph1/ph2/ph3 pronti', () => ph1.room.linked && ph2.room.linked && ph3.room.linked && ph2.view);
  ph1.room.act({ type: 'rebuy', id: 1, amount: 500 });
  ph2.room.act({ type: 'rebuy', id: 1, amount: 500 });
  await until('ph1 e ph2 convergono', () => ph1.view.id === ph2.view.id && ph1.view.rev === 2);
  assert.equal(ph1.lost.length + ph2.lost.length, 0);
  // Ora ph3 crea un ramo concorrente a rev 3 senza la ricarica: ENTRAMBI ph1 e ph2 devono ricevere lost()!
  ph3.room.act({ type: 'ante', ante: 50 }); await until('ph3 rev2', () => !ph3.view.pending);
  ph3.room.act({ type: 'ante', ante: 25 }); await until('ph3 rev3', () => !ph3.view.pending);
  ph1.room.receive({ type: 'tavolo', doc: ph3.room.doc }, null);
  ph2.room.receive({ type: 'tavolo', doc: ph3.room.doc }, null);
  assert.equal(ph1.lost.length, 1);
  assert.equal(ph2.lost.length, 1);

  // 4c. P0 finale: scheda passiva a rev 1, scheda attiva scrive ricarica rev 2 e chiude, scheda passiva riceve rev 2 identica (ID maggiore) -> riaggancia e un rev 3 concorrente attiva lost()!
  const shP = memory(), cP = createRoom(['Anna', 'Bruno'], 'italiana', shP);
  const sRemote = memory(); sRemote.setItem(STORE_PREFIX + 'tavolo:' + cP, shP.getItem(STORE_PREFIX + 'tavolo:' + cP));
  const sFork = memory(); sFork.setItem(STORE_PREFIX + 'tavolo:' + cP, shP.getItem(STORE_PREFIX + 'tavolo:' + cP));
  const passive = phone(new Broker(), cP, shP);
  const active = phone(new Broker(), cP, shP);
  const remote = phone(new Broker(), cP, sRemote);
  const fork = phone(new Broker(), cP, sFork);
  await until('4c pronti', () => passive.room.linked && active.room.linked && remote.room.linked && fork.room.linked);
  active.room.act({ type: 'rebuy', id: 1, amount: 500 }); // rev 2 su shP
  active.room.close();
  // Forza un rev 2 identico su remote con ID più alto di quello in shP
  remote.room.act({ type: 'rebuy', id: 1, amount: 500 });
  const hiDoc = structuredClone(remote.room.doc);
  hiDoc.id = 'ffffffffffffffff'; hiDoc.trail = [hiDoc.trail[0], hiDoc.id];
  passive.room.receive({ type: 'tavolo', doc: hiDoc }, null);
  assert.equal(passive.lost.length, 0);
  // Ora un terzo ramo (fork) vince a rev 3 senza ricarica -> passive DEVE ricevere lost()!
  fork.room.act({ type: 'ante', ante: 50 }); await until('fk1', () => !fork.view.pending);
  fork.room.act({ type: 'ante', ante: 25 }); await until('fk2', () => !fork.view.pending);
  passive.room.receive({ type: 'tavolo', doc: fork.room.doc }, null);
  assert.equal(passive.lost.length, 1);
  assert.ok(passive.lost[0].some(l => l.includes('Ricarica')));

  // 5. Vero discendente avanti esattamente 200 revisioni -> ZERO falso lost() (MAX_TRAIL = 256)
  const br = new Broker();
  const { all: [x, y] } = await table(2, br);
  x.room.act({ type: 'rebuy', id: 1, amount: 500 });
  await until('y vede rebuy', () => y.view.rev === 2);
  const brSolo = new Broker();
  const ySolo = phone(brSolo, y.room.code, memory());
  await until('ySolo pronto', () => ySolo.room.linked);
  ySolo.room.adopt(y.room.doc, undefined, false);
  for (let i = 0; i < 200; i++) {
    ySolo.room.act({ type: 'ante', ante: i % 2 ? 25 : 50 });
    await until('ySolo ' + i, () => !ySolo.view.pending);
  }
  x.room.receive({ type: 'tavolo', doc: ySolo.room.doc }, null);
  assert.equal(x.view.rev, 202);
  assert.equal(x.lost.length, 0);
  assert.equal(x.view.players[0].spent, 1500);
});

test('due mosse diverse nello stesso istante: convergono e chi perde riceve lost(); tocchi uguali zero lost()', async () => {
  const { all: [a, b, c] } = await table(3);
  a.room.act({ type: 'start' });
  await until('mano vista', () => b.view.hand && c.view.hand);
  a.room.act({ type: 'raise', to: 50 }); b.room.act({ type: 'raise', to: 100 });
  await until('stessa copia', () => a.view.id === b.view.id && b.view.id === c.view.id);
  assert.equal(a.lost.length + b.lost.length, 1);
  assert.equal(a.view.rev, 3);

  const { all: [x, y] } = await table(2);
  x.room.act({ type: 'start' }); await until('mano', () => y.view.hand);
  x.room.act({ type: 'call' }); y.room.act({ type: 'call' });
  await until('stessa copia xy', () => x.view.id === y.view.id);
  assert.equal(x.lost.length + y.lost.length, 0);
});

test('bozze simultanee (anche con orologi diversi) convergono e limite 50 mittenti non fa leak di counts', async () => {
  const { all: [a, b] } = await table(2);
  a.room.act({ type: 'start' }); await until('mano vista', () => b.view.hand);
  // Simula orologio di B avanti di 5 secondi
  a.room.share({ add: 75, step: 0, wins: [] });
  b.room.receive({ type: 'bozza', by: '1'.repeat(16), n: 1, t: Date.now() + 5000, id: b.room.doc.id, draft: { add: 100, step: 0, wins: [] } }, null);
  b.room.share({ add: 50, step: 0, wins: [] });
  await until('bozza convergente', () => a.view.draft && b.view.draft && a.view.draft.add === b.view.draft.add);

  // 55 mittenti: oltre 50 vengono ignorati del tutto (nessun leak in counts)
  for (let i = 0; i < 55; i++) {
    const id = i.toString(16).padStart(16, 'a');
    a.room.receive({ type: 'bozza', by: id, n: 1, t: Date.now() + i, id: a.room.doc.id, draft: { add: 25, step: 0, wins: [] } }, null);
  }
  assert.ok(a.room.seen.size <= 50);
  assert.ok(a.room.counts.size <= 50);
});

test('P0-4: respinge riuso incoerente dello stesso ID con rev superiore e documenti non validi', async () => {
  const { all: [a, b] } = await table(2);
  a.room.act({ type: 'start' }); await until('mano vista', () => b.view.hand);
  const forgedSameId = structuredClone(b.room.doc);
  forgedSameId.rev = b.room.doc.rev + 1;
  forgedSameId.state.hand.toAct = forgedSameId.state.hand.order[1];
  b.room.receive({ type: 'tavolo', doc: forgedSameId }, null);
  assert.equal(b.view.rev, a.view.rev);
  assert.equal(b.view.hand.toAct, a.view.hand.toAct);

  // rev > MAX_REV e history più lunga di rev-1 respinti
  const badRev = structuredClone(a.room.doc); badRev.rev = MAX_REV + 1;
  assert.equal(validDoc(badRev), false);
});

test('P1-5, P1-6, P1-7: MQTT rigido (flag, ordine, codici riservati, topic vuoto), outbox con generazione, relay lento non interrotto', async () => {
  const code = createRoom(['A', 'B'], 'italiana', memory());
  const badCases = [
    b => { b.subackCodes = [0, 0x80]; },
    b => { b.subackCodes = [127, 99]; },
    b => { b.skipConnack = true; },
    b => { b.connackHead = 0x2f; },
    b => { b.subackHead = 0x9f; },
    b => { b.rawPacket = Uint8Array.of(0x30, 0x80, 0x80, 0x80, 0x80, 0x80); },
  ];
  for (const cfg of badCases) {
    const br = new Broker(); cfg(br);
    const p = phone(br, code);
    await new Promise(r => setTimeout(r, 1400));
    assert.equal(p.room.linked, false);
    p.room.close();
  }
  // Topic vuoto su PUBLISH chiude il relay
  const emptyT = new Broker(); emptyT.emptyTopicPublish = true;
  const pe = phone(emptyT, code);
  await new Promise(r => setTimeout(r, 1400));
  assert.equal(pe.room.linked, false);

  // P1-4: PUBLISH retained arrivato dopo SUBSCRIBE ma PRIMA di SUBACK è lecito (MQTT 3.1.1 §3.8.4)
  const earlyBr = new Broker();
  const sEarly = memory(), cEarly = createRoom(['Anna', 'Bruno'], 'italiana', sEarly);
  const pSeed = phone(earlyBr, cEarly, sEarly);
  await until('pSeed pronto', () => pSeed.room.linked);
  pSeed.room.act({ type: 'start' });
  await until('pSeed conservato', () => !pSeed.view.pending && earlyBr.kept.size === 1);
  pSeed.room.close();
  // Broker personalizzato che consegna il retained prima di SUBACK
  const EarlyWS = class extends earlyBr.WS {
    send(b) {
      if ((b[0] >> 4) === 8) {
        let i = 1, len = 0, s = 0, x; do { x = b[i++]; len += (x & 127) << s; s += 7; } while (x & 128);
        const body = b.subarray(i), readStr = at => [dec.decode(body.subarray(at + 2, at + 2 + (body[at] << 8 | body[at + 1]))), at + 2 + (body[at] << 8 | body[at + 1])];
        this.topics = []; for (let at = 2; at < body.length;) { const [t, e] = readStr(at); this.topics.push(t); at = e + 1; }
        for (const t of this.topics) if (earlyBr.kept.has(t)) this.give(earlyBr.kept.get(t), 1);
        this.give(Uint8Array.of(0x90, 2 + this.topics.length, body[0], body[1], ...this.topics.map(() => 0)), 15);
        return;
      }
      super.send(b);
    }
  };
  const pEarly = { store: memory(), view: null };
  pEarly.room = new Room(cEarly, { store: pEarly.store, relays: [{ url: 'x' }], WS: EarlyWS, BC: null, change: v => { pEarly.view = v; } });
  open.push(pEarly.room);
  await until('pEarly riceve retained prima di SUBACK e resta collegato', () => pEarly.room.linked && pEarly.view?.handNo === 1);

  // P2: seq epoch ms (> 1e12) accettato e conservato
  assert.ok(pEarly.room.n > 1e12);

  // Outbox accodata su vecchia generazione NON invia sul nuovo socket prima che sia ready
  const br2 = new Broker();
  const s = memory(), c2 = createRoom(['A', 'B'], 'italiana', s);
  const p2 = phone(br2, c2, s);
  await until('p2 pronto', () => p2.room.linked);
  let release;
  p2.room.outbox = new Promise(r => { release = r; });
  p2.room.publish(p2.room.relays[0]); // accodata sulla vecchia generazione
  p2.room.wake(); // nuovo socket, ready=false!
  const beforeTraffic = br2.traffic.length;
  release();
  await p2.room.outbox;
  assert.equal(br2.traffic.length, beforeTraffic); // non ha pubblicato sul nuovo socket non-ready!

  // wake(true) non interrompe un relay che si sta già collegando / assestando (P1-6)
  const slow = new Broker(); slow.connectDelay = 300;
  const pSlow = phone(slow, c2, s);
  await pSlow.room.start;
  const genBefore = pSlow.room.relays[0].gen;
  pSlow.room.wake(true);
  assert.equal(pSlow.room.relays[0].gen, genBefore);
  await until('relay lento completa la connessione', () => pSlow.room.linked);
});

test('P0-3: keep===0 svuota davvero la cronologia senza cancellare altri tavoli; SecurityError non cancella nulla', async () => {
  // 1. Storage che contiene il doc con history=[] ma non con history piena: NON deve cancellare gli altri tavoli!
  const m = new Map();
  let limit = Infinity;
  const s = {
    get length() { return m.size; },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(k) ?? null,
    removeItem: k => m.delete(k),
    setItem: (k, v) => {
      if (k.startsWith(STORE_PREFIX + 'tavolo:') && v.length > limit) {
        const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e;
      }
      m.set(k, v);
    },
  };
  const other = createRoom(['X', 'Y'], 'italiana', s);
  const active = createRoom(['A', 'B'], 'italiana', s);
  const p = phone(new Broker(), active, s);
  await until('p pronto', () => p.room.linked);
  const baseSize = s.getItem(STORE_PREFIX + 'tavolo:' + active).length;
  // Limite stretto: sta il doc con history=[], non con 1 elemento in history
  limit = baseSize + 120;
  p.room.act({ type: 'ante', ante: 50 });
  assert.equal(p.storageErrors, 0);
  assert.ok(s.getItem(STORE_PREFIX + 'tavolo:' + other)); // altro tavolo INTATTO!
  assert.equal(JSON.parse(s.getItem(STORE_PREFIX + 'tavolo:' + active)).history.length, 0);

  // 2. SecurityError (anche con la parola "quota" nel messaggio!) NON deve cancellare altri tavoli
  const sSec = memory();
  const o2 = createRoom(['X', 'Y'], 'italiana', sSec);
  const a2 = createRoom(['A', 'B'], 'italiana', sSec);
  const pSec = phone(new Broker(), a2, sSec);
  await until('pSec pronto', () => pSec.room.linked);
  sSec.setItem = () => { const e = new Error('Storage quota denied by policy'); e.name = 'SecurityError'; throw e; };
  pSec.room.act({ type: 'ante', ante: 50 });
  assert.ok(pSec.storageErrors >= 1);
  assert.ok(sSec.getItem(STORE_PREFIX + 'tavolo:' + o2)); // NON cancellato!
});

test('relay indietro si riallinea su socket sano che perde una pubblicazione', async () => {
  const b1 = new Broker(), b2 = new Broker();
  const sA = memory(), code = createRoom(['Anna', 'Bruno', 'Carla'], 'italiana', sA);
  const router = class { constructor(url) { return new (url === '1' ? b1 : b2).WS(); } };
  const p1 = { store: sA, view: null };
  p1.room = new Room(code, { store: sA, relays: [{ url: '1' }, { url: '2' }], WS: router, BC: null, change: v => { p1.view = v; } });
  open.push(p1.room);
  await until('entrambi pronti', () => p1.room.relays.length === 2 && p1.room.relays.every(r => r.ready));
  p1.room.act({ type: 'start' });
  await until('mano 1 su b1 e b2', () => b1.kept.size === 1 && b2.kept.size === 1);
  const topicT = [...b1.kept.keys()][0];
  b1.dropNext.add(topicT);
  p1.room.act({ type: 'raise', to: 50 });
  await until('b2 ha rev 3', () => b2.traffic.length >= 2);
  p1.room.tick();
  await until('b1 curato a rev 3', () => p1.room.relays[0].top?.rev === 3);
  const onlyB1 = phone(b1, code);
  await until('nuovo telefono su b1 vede rev 3', () => onlyB1.view?.rev === 3);
});

test('codici casuali, lunghi, validi e buy-in personalizzato', () => {
  const codes = Array.from({ length: 200 }, () => createRoom(['A', 'B'], 'texana', memory()));
  assert.equal(new Set(codes).size, 200);
  assert.ok(codes.every(validCode));
  assert.throws(() => createRoom(['A', ' '], 'italiana', memory()), /Scrivi un nome/);
  assert.deepEqual(readRoomList({ getItem: () => '"{' }), []);
  const s = memory();
  const c20 = createRoom(['A', 'B'], 'italiana', s, { buyin: 2000 });
  assert.equal(JSON.parse(s.getItem(STORE_PREFIX + 'tavolo:' + c20)).state.buyin, 2000);
});
