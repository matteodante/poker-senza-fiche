import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { eur, signed, editEur, parseEur, validAmount } from '../money.js';
import { coins, potShortcuts, places, deckLabel, resolveAutoPots, mountTable } from '../tavolo.js';
import { newGame, apply, view, computePots } from '../engine.js';

/* ---------- helper puri ---------- */
test('money.js: parsing, formattazione e round-trip senza punti delle migliaia', () => {
  assert.equal(parseEur('10'), 1000);
  assert.equal(parseEur('12,50 €'), 1250);
  assert.equal(parseEur('0.25'), 25);
  assert.ok(Number.isNaN(parseEur('15.000')));
  assert.ok(Number.isNaN(parseEur('-5')));
  assert.equal(editEur(1500000), '15000');
  assert.equal(parseEur(editEur(1500000)), 1500000);
  assert.equal(editEur(1250), '12,50');
  assert.equal(parseEur(editEur(1250)), 1250);
  assert.equal(eur(1250), '12,50 €');
  assert.equal(signed(-500), '−5\u00a0€');
  assert.equal(validAmount(500, 50), true);
  assert.equal(validAmount(503, 50), false);
});

test('coins(): limitato a 72 fiche anche per piatti enormi e preciso sui 5 centesimi', () => {
  const huge = coins(800000);
  assert.equal(huge.length, 72);
  assert.ok(huge.every(d => d === 1000));
  assert.deepEqual(coins(5), [5]);
  assert.deepEqual(coins(15), [10, 5]);
  assert.deepEqual(coins(55), [25, 25, 5]);
  assert.deepEqual(coins(105), [100, 5]);
  assert.equal(coins(155).reduce((a, b) => a + b, 0), 155);
});

test('potShortcuts(): ½ piatto e Piatto includono toCall come da regola pot-limit', () => {
  const s = potShortcuts(75, 50, 50, 950);
  assert.deepEqual(s.map(x => x.amount), [65, 125]);
  assert.deepEqual(potShortcuts(1000, 500, 500, 600), []);
});

test('places(): layout compatto su schermi bassi e 8 giocatori senza sovrapposizioni verticali', () => {
  const land = places(8, 258, 320);
  assert.equal(land.compact, true);
  assert.equal(land.list.length, 8);
  assert.ok(land.list.every(p => p.x - p.w / 2 >= 0 && p.x + p.w / 2 <= 258));

  const port = places(8, 375, 341);
  assert.equal(port.compact, true);
  const leftSeats = port.list.slice(1, 4).sort((a, b) => a.y - b.y);
  for (let i = 1; i < leftSeats.length; i++) {
    assert.ok(leftSeats[i].y - leftSeats[i - 1].y >= 65);
  }
});

test('deckLabel() conta solo chi può giocare e copre da 2 a 8', () => {
  const g = newGame(['A', 'B', 'C', 'D']);
  assert.equal(deckLabel(g.players), 'Mazzo dal 7 all’asso');
  g.players[0].stack = 0; g.players[1].out = true;
  assert.equal(deckLabel(g.players), 'Mazzo dal 9 all’asso');
});

test('resolveAutoPots(): propaga automaticamente i vincitori coerenti sui piatti laterali', () => {
  const g = newGame(['A', 'B', 'C', 'D'], 'texana');
  [100, 300, 1000, 1000].forEach((v, i) => { g.players[i].stack = v; g.players[i].spent = v; });
  const s = ['start', 'fold', { type: 'raise', to: 100 }, { type: 'raise', to: 300 }, 'call'].reduce((x, y) => apply(x, typeof y === 'string' ? { type: y } : y), g);
  const pots = computePots(s.hand);
  const w1 = [[2], []];
  assert.equal(resolveAutoPots(pots, w1, 1), 2);
  assert.deepEqual(w1, [[2], [2]]);
  const w2 = [[1], []];
  assert.equal(resolveAutoPots(pots, w2, 1), 1);
});

/* ---------- test di integrazione controller + dialoghi + bozze ---------- */
function makeFakeDom() {
  const listeners = new Map();
  const makeEl = (id, tag = 'div') => {
    const cls = new Set(), elListeners = new Map();
    return {
      id, tagName: tag.toUpperCase(), open: false, disabled: false, innerHTML: '', textContent: '',
      style: {}, dataset: {},
      classList: {
        add: c => cls.add(c), remove: c => cls.delete(c),
        toggle: (c, on) => on ? cls.add(c) : cls.delete(c), contains: c => cls.has(c),
      },
      showModal() { this.open = true; },
      close() { if (this.open) { this.open = false; (elListeners.get('close') ?? []).forEach(fn => fn()); } },
      showPopover() {}, hidePopover() {},
      addEventListener(t, fn) { if (!elListeners.has(t)) elListeners.set(t, []); elListeners.get(t).push(fn); },
      querySelectorAll: () => [],
      closest: () => null,
      append: () => {},
    };
  };
  const els = {
    probe: makeEl('probe'), stage: makeEl('stage'), table: makeEl('table'),
    pot: makeEl('pot'), seats: makeEl('seats'), hub: makeEl('hub'),
    online: makeEl('online'), undo: makeEl('undo', 'button'),
    conti: makeEl('conti', 'dialog'), tav: makeEl('tav', 'dialog'), ask: makeEl('ask', 'dialog'),
    toast: makeEl('toast'),
  };
  const errEl = makeEl('err', 'p');
  const addBtn = makeEl('addBtn', 'button');
  addBtn.dataset.amount = '1000';
  const doc = {
    hidden: false, activeElement: null,
    querySelector: q => {
      if (q === '#ask .err' || q === '#tav .err') return errEl;
      if (q === '#addBtn') return addBtn;
      return els[q.slice(1)] ?? null;
    },
    querySelectorAll: () => [],
    addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
    dispatch(t, e) { return Promise.all((listeners.get(t) ?? []).map(fn => fn(e))); },
  };
  return { doc, els, errEl, addBtn };
}

function makeHarness(initialState) {
  const { doc, els, errEl, addBtn } = makeFakeDom();
  let clock = 10000;
  let state = initialState;
  let rev = 1, id = '0000000000000001';
  let draft = null, changeCb, acts = [];
  const mem = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
  const makeView = () => ({ ...view(state), rev, id, draft, online: 2, linked: true, pending: false, canUndo: rev > 1 });
  const fakeRoom = {
    start: Promise.resolve(),
    emit: () => changeCb(makeView()),
    share: d => { draft = d; return 1; },
    act: a => {
      acts.push(a);
      state = apply(state, a);
      rev++; id = rev.toString(16).padStart(16, '0');
      draft = null;
      changeCb(makeView());
    },
    wake: () => {},
  };
  const code = 'AAAAAAAAAAAAAAAAAAAAAA';
  const ctrl = mountTable({
    document: doc,
    window: { innerWidth: 390, innerHeight: 844, addEventListener: () => {}, matchMedia: () => ({ matches: true }) },
    location: { hash: '#' + code, href: 'https://example.test/tavolo.html#' + code, reload: () => {} },
    localStorage: mem(), sessionStorage: mem(), navigator: {},
    now: () => clock,
    createRoomClient: (_c, opts) => { changeCb = opts.change; return fakeRoom; },
  });
  const pushRemote = (nextState, nextDraft = null) => {
    if (nextState) { state = nextState; rev++; id = rev.toString(16).padStart(16, '0'); }
    draft = nextDraft;
    changeCb(makeView());
  };
  const clickBtn = (btn) => doc.dispatch('click', { target: { closest: sel => sel === 'button' ? btn : null, matches: () => false } });
  return { ctrl, doc, els, errEl, addBtn, acts, pushRemote, clickBtn, advance: ms => { clock += ms; }, getState: () => state, getId: () => id };
}

test('DOM controller P0-3, P1-2, P1-3 & P2: add-player charge coerente, reset chiude ricarica anche a valori uguali, doppio tocco tra street bloccato', async () => {
  const h = makeHarness(newGame(['Anna', 'Bruno'], 'texana'));

  // 1. P1-3: Dialogo "Ricarica Anna" aperto -> remoto fa reset (nome/stack/spent restano identici!) -> session cambia -> dialogo chiuso!
  h.ctrl.ask('rebuy', 1);
  assert.equal(h.els.ask.open, true);
  h.pushRemote(apply(h.getState(), { type: 'reset' }));
  assert.equal(h.els.ask.open, false);
  await h.ctrl.submitAsk(1000);
  assert.equal(h.acts.length, 0);

  // 2. P0-3: mentre l'input di aggiungi giocatore ha il focus, altro telefono cambia buyin 10 € -> 50 € -> bottone aggiornato e importo esplicito coerente
  h.els.tav.open = true;
  h.doc.activeElement = { closest: sel => sel === '#tav input' ? {} : null };
  h.addBtn.dataset.amount = '1000';
  h.pushRemote(apply(h.getState(), { type: 'buyin', buyin: 5000 }));
  assert.equal(h.addBtn.dataset.amount, '5000');
  assert.equal(h.addBtn.textContent, 'Aggiungi, 50\u00a0€');
  // Se il bottone mostrasse ancora 1000, il submit addebita esattamente 1000 (mai di nascosto 5000!)
  h.addBtn.dataset.amount = '1000';
  const origFD = globalThis.FormData;
  globalThis.FormData = class { get(k) { return k === 'name' ? 'Carla' : null; } };
  try {
    await h.doc.dispatch('submit', { preventDefault: () => {}, target: { id: 'add' } });
  } finally { globalThis.FormData = origFD; }
  assert.equal(h.acts.at(-1).type, 'add');
  assert.equal(h.acts.at(-1).amount, 1000);
  h.doc.activeElement = null; h.els.tav.open = false;

  // 3. P1-2: doppio tocco su Vedi/Check a cavallo del flop (testa a testa texano: BB parla sia preflop sia primo al flop) -> secondo tocco bloccato!
  const hu = makeHarness(newGame(['Anna', 'Bruno'], 'texana'));
  hu.advance(500);
  await hu.clickBtn({ id: '', dataset: { act: 'start', doc: hu.getId() } });
  hu.advance(500);
  // Dealer (1) rilancia a 100
  await hu.clickBtn({ id: '', dataset: { act: 'call', doc: hu.getId(), actor: '1' } });
  hu.advance(500);
  // BB (2) fa check preflop -> si passa al flop (street=1) e tocca ancora a BB (2)!
  assert.equal(hu.ctrl.getState().legal.id, 2);
  await hu.clickBtn({ id: '', dataset: { act: 'call', doc: hu.getId(), actor: '2' } });
  assert.equal(hu.ctrl.getState().hand.street, 1);
  assert.equal(hu.ctrl.getState().legal.id, 2);
  // Secondo tocco dopo 50ms sul flop: bloccato dal cooldown cambio street!
  hu.advance(50);
  const beforeFlopCheck = hu.acts.length;
  await hu.clickBtn({ id: '', dataset: { act: 'call', doc: hu.getId(), actor: '2' } });
  assert.equal(hu.acts.length, beforeFlopCheck);

  // 4. Scadenza bozza (draft -> null) azzera add e riabilita "Check/Vedi"
  hu.advance(500);
  hu.pushRemote(null, { add: 100, step: 0, wins: [] });
  assert.equal(hu.ctrl.getAdd(), 100);
  hu.pushRemote(null, null);
  assert.equal(hu.ctrl.getAdd(), 0);
  assert.ok(!hu.els.hub.innerHTML.includes(`data-act="call" data-doc="${hu.getId()}" data-actor="2" disabled`));
});

test('DOM controller P2: dopo award fallito, cambiare vincitore del piatto 0 pulisce il piatto laterale', async () => {
  const g = newGame(['A', 'B', 'C', 'D'], 'texana');
  [100, 300, 1000, 1000].forEach((v, i) => { g.players[i].stack = v; g.players[i].spent = v; });
  const sd = ['start', 'fold', { type: 'raise', to: 100 }, { type: 'raise', to: 300 }, 'call'].reduce((x, y) => apply(x, typeof y === 'string' ? { type: y } : y), g);
  const h = makeHarness(sd);
  // Seleziona B (2) sul piatto 0 e fallisce award (offline simulato)
  await h.clickBtn({ id: '', dataset: { win: '2' } });
  const origAct = h.ctrl.room.act;
  h.ctrl.room.act = () => { throw new Error('offline'); };
  await h.clickBtn({ id: 'award', dataset: {} });
  assert.deepEqual(h.ctrl.getWins(), [[2], [2]]); // auto-carry ha popolato piatto 1
  // Ora cambia idea: toglie B e mette A (1) sul piatto 0 -> piatto 1 DEVE tornare vuoto []
  await h.clickBtn({ id: '', dataset: { win: '2' } });
  await h.clickBtn({ id: '', dataset: { win: '1' } });
  assert.deepEqual(h.ctrl.getWins(), [[1], []]);
  h.ctrl.room.act = origAct;
});

test('dev.mjs: risponde solo sui file pubblici in allowlist e blocca dati/ e .git/', async () => {
  const port = 18000 + Math.floor(Math.random() * 1000);
  const srv = spawn(process.execPath, ['dev.mjs'], { cwd: new URL('..', import.meta.url), env: { ...process.env, PORT: String(port) } });
  try {
    await new Promise((res, rej) => {
      srv.stdout.once('data', res);
      srv.once('error', rej);
      setTimeout(() => rej(new Error('timeout dev server')), 3000);
    });
    const ok = await fetch(`http://127.0.0.1:${port}/index.html`);
    assert.equal(ok.status, 200);
    for (const p of ['/dati/esempio.json', '/package.json', '/.git/HEAD', '/dev.mjs']) {
      const r = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(r.status, 404, `doveva bloccare ${p}`);
    }
  } finally {
    srv.kill();
  }
});
