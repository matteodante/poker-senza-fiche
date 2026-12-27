import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, apply, legal, view, computePots, validState } from '../engine.js';

const run = (s, ...a) => a.reduce((x, y) => apply(x, typeof y === 'string' ? { type: y } : y), s);
const raise = to => ({ type: 'raise', to });
const stacks = s => s.players.map(p => p.stack);
const four = () => newGame(['A', 'B', 'C', 'D'], 'texana');

test('tutti passano: il grande buio vince', () => {
  const s = run(four(), 'start', 'fold', 'fold', 'fold');
  assert.equal(s.hand, null);
  assert.deepEqual(stacks(s), [1000, 975, 1025, 1000]);
  assert.ok(validState(s));
});

test('il grande buio ha la parola dopo i call, poi parla il piccolo buio', () => {
  let s = run(four(), 'start', 'call', 'call', 'call');
  assert.equal(s.hand.toAct, 3); assert.equal(s.hand.street, 0);
  s = run(s, 'call');
  assert.equal(s.hand.street, 1); assert.equal(s.hand.toAct, 2);
});

test('testa a testa: il mazziere è piccolo buio e parla primo solo preflop', () => {
  let s = run(newGame(['A', 'B'], 'texana'), 'start');
  assert.equal(s.hand.sbId, 1); assert.equal(s.hand.toAct, 1);
  s = run(s, 'call', 'call');
  assert.equal(s.hand.toAct, 2);
});

test('passaggio a testa a testa: nessuno paga il grande buio due volte di fila (TDA 34)', () => {
  let s = run(newGame(['A', 'B', 'C'], 'texana'), 'start', 'fold', 'fold');
  // Mano 1: A mazziere, B=SB, C=BB
  assert.equal(s.dealer, 1); assert.equal(s.lastBb, 3);
  // A va in pausa: in 2 restano B e C; C non deve pagare di nuovo il grande buio
  s = run(s, { type: 'sit', id: 1 });
  assert.equal(view(s).nextUp, 3);
  s = run(s, 'start');
  assert.equal(s.dealer, 3); assert.equal(s.hand.sbId, 3); assert.equal(s.hand.bbId, 2);
  // Mano 3: alterna normalmente (B=SB, C=BB)
  s = run(s, 'fold', 'start');
  assert.equal(s.dealer, 2); assert.equal(s.hand.bbId, 3);
  // Scelta esplicita del mazziere viene sempre rispettata
  s = run(s, 'fold', { type: 'dealer', id: 2 }, 'start');
  assert.equal(s.dealer, 2); assert.equal(s.hand.bbId, 3);
});

test('grande buio corto in testa a testa: toCall è la differenza reale e non logga falso all-in', () => {
  const g = newGame(['A', 'B'], 'texana', { sb: 25, bb: 100, buyin: 100 });
  g.players[1].stack = 50; g.players[1].spent = 50; // BB ha solo 0,50 €, SB ha 1,00 €
  let s = run(g, 'start');
  assert.equal(s.hand.toAct, 1);
  assert.equal(legal(s).toCall, 25); // non 75!
  assert.equal(legal(s).canRaise, false);
  s = run(s, 'call');
  assert.equal(s.hand.showdown, true);
  assert.equal(s.players[0].stack, 50);
  assert.ok(!s.log[0].includes('all-in'));
  assert.ok(validState(s));
});

test('invito rimborsato su stack corto non rende mai negative le puntate del giro', () => {
  const g = newGame(['A', 'B'], 'italiana', { ante: 75, buyin: 100 });
  g.players[1].stack = 50; g.players[1].spent = 50;
  const s = run(g, 'start');
  assert.equal(s.hand.showdown, true);
  assert.equal(s.players[0].stack, 50); // rimborsati 25c di invito non coperto
  assert.equal(s.hand.bets[1], 0);
  assert.equal(s.hand.bets[2], 0);
  assert.equal(s.hand.total[1], 50);
  assert.ok(validState(s));
});

test('side pot, puntata non coperta e coerenza obbligatoria dei vincitori', () => {
  const g = four();
  [100, 300, 1000, 1000].forEach((v, i) => { g.players[i].stack = v; g.players[i].spent = v; });
  // D passa, A all-in 100, B all-in 300, C vede
  let s = run(g, 'start', 'fold', raise(100), raise(300), 'call');
  assert.equal(s.hand.showdown, true);
  assert.deepEqual(computePots(s.hand).map(p => [p.amount, p.eligible]), [[300, [2, 3, 1]], [400, [2, 3]]]);
  // Incoerente: B vince il piatto principale ma C quello laterale -> respinto
  assert.throws(() => run(s, { type: 'award', winners: [[2], [3]] }), /incoerenti/);
  // Coerente con auto-carry: B vince il principale e quindi automaticamente anche il laterale
  const auto = run(s, { type: 'award', winners: [[2]] });
  assert.deepEqual(stacks(auto), [0, 700, 700, 1000]);
  // Se A vince il principale, si può scegliere B per il laterale
  s = run(s, { type: 'award', winners: [[1], [2]] });
  assert.deepEqual(stacks(s), [300, 400, 700, 1000]);
});

test('all-in corto singolo non riapre il rilancio; due all-in corti cumulativi sì', () => {
  const g = four();
  g.players[0].stack = 125; g.players[0].spent = 125;
  let s = run(g, 'start', raise(100), raise(125), 'fold', 'fold');
  assert.equal(s.hand.toAct, 4); assert.equal(legal(s).canRaise, false);
  assert.throws(() => run(s, raise(500)));
  // Due all-in corti (+25 e +25 = +50 >= minRaise 50) riaprono quando resta almeno un altro avversario con fiche
  const g2 = four();
  g2.players[0].stack = 125; g2.players[0].spent = 125;
  g2.players[1].stack = 150; g2.players[1].spent = 150;
  let s2 = run(g2, 'start', raise(100), raise(125), raise(150), 'call');
  assert.equal(s2.hand.toAct, 4); assert.equal(legal(s2).canRaise, true);
});

test('piatto diviso con 25 centesimi dispari', () => {
  let s = run(four(), 'start', raise(125), 'fold', 'call', 'fold');
  while (!s.hand.showdown) s = run(s, 'call');
  s = run(s, { type: 'award', winners: [[2, 4]] });
  assert.deepEqual(stacks(s), [1000, 1025, 950, 1025]);
});

test('ricarica: taglie variabili, bloccata se in mano, reset mantiene gli ID', () => {
  let s = newGame(['A', 'B', 'C'], 'italiana', { buyin: 2000 });
  s = run(s, { type: 'rebuy', id: 1, amount: 500 }, { type: 'rebuy', id: 2, amount: 5000 }, { type: 'rebuy', id: 3, amount: 1550 });
  assert.deepEqual(stacks(s), [2500, 7000, 3550]);
  assert.deepEqual(view(s).players.map(p => p.spent), [2500, 7000, 3550]);
  assert.deepEqual(view(s).players.map(p => p.net), [0, 0, 0]);
  assert.throws(() => run(s, 'start', { type: 'rebuy', id: 1, amount: 1000 }));
  assert.throws(() => run(s, { type: 'rebuy', id: 1, amount: 25 }));
  assert.throws(() => run(s, { type: 'rebuy', id: 1, amount: 103 }));
  // Swap + reset conserva gli ID dei giocatori e nextId
  s = run(s, { type: 'swap', id: 1, other: 3 }, 'reset');
  assert.deepEqual(s.players.map(p => [p.id, p.name, p.stack, p.spent]), [[3, 'C', 2000, 2000], [2, 'B', 2000, 2000], [1, 'A', 2000, 2000]]);
  assert.equal(s.nextId, 4);
  assert.ok(validState(s));
});

test('partite casuali (2–8 giocatori, taglie e bui variabili): stato sempre valido, conti a somma zero, call esatti', () => {
  let seed = 13;
  const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
  for (let g = 0; g < 160; g++) {
    const n = 2 + rnd(7); // 2..8 giocatori
    const buyin = [500, 1000, 2000, 5000][rnd(4)];
    const ante = [10, 25, 50, 100, 200][rnd(5)];
    const [sb, bb] = [[10, 20], [25, 50], [50, 100], [100, 200], [200, 500]][rnd(5)];
    let s = newGame(Array.from({ length: n }, (_, i) => 'P' + i), ['italiana', 'texana', 'teresina'][g % 3], { buyin, ante, sb, bb, vela: g % 2 === 0 });
    for (let step = 0; step < 300; step++) {
      const l = legal(s);
      let a;
      if (l) {
        const r = rnd(10);
        if (r < 2) a = { type: 'fold' };
        else if (r < 7 || !l.canRaise) a = { type: 'call' };
        else a = raise(r === 9 ? l.maxTo : l.minTo + 5 * rnd((l.maxTo - l.minTo) / 5 + 1));
      } else if (s.hand?.first) {
        const alive = s.hand.order.filter(id => !s.hand.folded[id]);
        a = { type: 'first', id: alive[rnd(alive.length)] };
      } else if (s.hand?.redeal) {
        a = { type: 'redeal' };
      } else if (s.hand) {
        const pots = computePots(s.hand), winners = [];
        for (let i = 0; i < pots.length; i++) {
          const carry = i > 0 ? winners[i - 1].filter(id => pots[i].eligible.includes(id)) : [];
          winners.push(carry.length ? carry : pots[i].eligible.filter((_, k) => k === 0 || rnd(3) === 0));
        }
        a = { type: 'award', winners };
      } else {
        const bust = s.players.find(p => !p.stack);
        a = bust ? { type: 'rebuy', id: bust.id, amount: [500, 1000, 2000][rnd(3)] } : { type: 'start' };
      }
      const beforeStack = l && a.type === 'call' ? s.players.find(p => p.id === l.id).stack : null;
      s = apply(s, a);
      // Verifica che call scalato corrisponda esattamente a toCall (salvo rimborso se la mano finisce allo showdown/vittoria)
      if (beforeStack !== null && s.hand && !s.hand.showdown) {
        assert.equal(beforeStack - s.players.find(p => p.id === l.id).stack, l.toCall);
      }
      assert.ok(validState(s), `stato invalido a partita ${g}, passo ${step}`);
      const v = view(s);
      assert.equal(v.players.reduce((t, p) => t + p.net, 0), 0);
      const bal = Object.fromEntries(v.players.map(p => [p.id, p.net]));
      for (const p of v.payments) { bal[p.from] += p.amount; bal[p.to] -= p.amount; }
      assert.ok(Object.values(bal).every(x => x === 0));
    }
  }
});

test('scambio posto, nomi duplicati respinti, validazione creazione e configurazione', () => {
  assert.deepEqual(run(four(), { type: 'swap', id: 1, other: 3 }).players.map(p => p.name), ['C', 'B', 'A', 'D']);
  assert.throws(() => run(four(), { type: 'swap', id: 1, other: 1 }));
  assert.throws(() => run(four(), 'start', { type: 'swap', id: 1, other: 2 }));
  assert.throws(() => run(four(), 'start', raise(112)));
  assert.throws(() => run(four(), { type: 'blinds', sb: 12, bb: 20 }));
  assert.throws(() => newGame(['Marco', 'marco']));
  assert.throws(() => newGame(['A', 'B'], 'sconosciuta'));
  assert.throws(() => newGame(['A', 'B'], 'texana', { sb: 100, bb: 50 }));
  assert.throws(() => run(four(), { type: 'add', name: 'a' }));
  assert.throws(() => run(four(), { type: 'rename', id: 2, name: 'A' }));
});

const ita = () => newGame(['A', 'B', 'C', 'D', 'E']);
test('italiana di default: invito di tutti, parla chi sta a sinistra del mazziere', () => {
  const s = run(ita(), 'start');
  assert.equal(s.mode, 'italiana');
  assert.deepEqual(stacks(s), [975, 975, 975, 975, 975]);
  assert.equal(view(s).pot, 125); assert.equal(s.hand.toAct, 2);
  assert.deepEqual([legal(s).toCall, legal(s).minTo], [0, 10]);
});

test('italiana: chi ha detto parola può ancora vedere; dopo il cambio parla chi ha aperto', () => {
  let s = run(ita(), 'start', 'call', 'call', raise(100), 'call', 'fold');
  assert.equal(s.hand.toAct, 2); assert.equal(legal(s).canRaise, true);
  s = run(s, 'call', 'fold');
  assert.equal(s.hand.street, 1); assert.equal(s.hand.toAct, 4);
  s = run(s, 'call', 'call', 'call');
  assert.equal(s.hand.showdown, true);
  s = run(s, { type: 'award', winners: [[5]] });
  assert.deepEqual(stacks(s), [975, 875, 975, 875, 1300]);
});

test('italiana: se chi ha aperto ha lasciato, parla il successivo', () => {
  const s = run(ita(), 'start', raise(50), raise(100), 'call', 'fold', 'fold', 'fold');
  assert.equal(s.hand.street, 1); assert.equal(s.hand.toAct, 3);
});

test('italiana: nessuno apre, il piatto resta e si paga un altro invito', () => {
  let s = run(ita(), 'start', 'call', 'call', 'call', 'call', 'call');
  assert.equal(s.hand.redeal, true); assert.equal(legal(s), null);
  assert.throws(() => run(s, 'start'));
  s = run(s, 'redeal');
  assert.equal(view(s).pot, 250); assert.equal(s.dealer, 2); assert.equal(s.hand.toAct, 3); assert.equal(s.handNo, 1);
  s = run(s, raise(100), 'fold', 'fold', 'fold', 'fold');
  assert.deepEqual(stacks(s), [950, 950, 1200, 950, 950]);
});

const first = id => ({ type: 'first', id });
const ter = (vela = false) => newGame(['A', 'B', 'C', 'D', 'E'], 'teresina', { vela });
test('teresina: invito, quattro giri, a ogni giro si sceglie chi parla', () => {
  let s = run(ter(), 'start');
  assert.equal(view(s).pot, 125); assert.equal(legal(s), null); assert.equal(s.hand.first, true);
  assert.throws(() => run(s, 'call'));
  for (let street = 0; street < 4; street++) {
    assert.equal(s.hand.street, street); assert.equal(s.hand.first, true);
    s = run(s, first(4)); assert.equal(s.hand.toAct, 4);
    s = run(s, raise(50), 'call', 'call', 'call', 'call');
  }
  assert.equal(s.hand.showdown, true); assert.equal(view(s).pot, 1125);
  assert.deepEqual(stacks(run(s, { type: 'award', winners: [[2]] })), [775, 1900, 775, 775, 775]);
});

test('teresina: tutti parola si va avanti; chi ha lasciato non può parlare; all-in passa al successivo', () => {
  let s = run(ter(), 'start', first(1), 'call', 'call', 'call', 'call', 'call');
  assert.equal(s.hand.street, 1);
  s = run(s, first(2), raise(975), 'fold', 'call', 'fold', 'fold');
  assert.equal(s.hand.showdown, true);
  const g = ter(); g.players[1].stack = 100; g.players[1].spent = 100;
  s = run(g, 'start', first(2), raise(75), 'call', 'call', 'fold', 'call');
  assert.throws(() => run(s, first(5)));
  s = run(s, first(2)); assert.equal(s.hand.toAct, 3);
});

test('fiche da 10 centesimi e vela di default a Teresina', () => {
  let s = run(ita(), 'start', raise(10), 'call', 'call', 'fold', 'fold');
  assert.equal(view(s).pot, 155);
  s = run(s, 'call', 'call', 'call', { type: 'award', winners: [[2, 3]] });
  assert.deepEqual(stacks(s), [975, 1045, 1040, 965, 975]);

  assert.equal(newGame(['A', 'B'], 'teresina').vela, true);
  let t = run(ter(true), 'start');
  for (let i = 0; i < 4; i++) t = run(t, first(3), 'call', 'call', 'call', 'call', 'call');
  assert.equal(t.hand.street, 4); assert.equal(t.hand.first, true);
  t = run(t, first(3), raise(100), 'call', 'fold', 'fold', 'fold');
  assert.equal(t.hand.showdown, true); assert.equal(view(t).pot, 325);
  assert.equal(run(newGame(['A', 'B'], 'teresina'), { type: 'vela', on: false }, 'start').hand.vela, false);
  assert.equal(run(newGame(['A', 'B'], 'texana'), 'start').hand.vela, false);
});

test('mazziere della prossima mano e rimozione del mazziere uscente senza saltare il turno', () => {
  const end = s => run(s, 'fold', 'fold', 'fold');
  let s = end(run(four(), 'start'));
  assert.equal(s.dealer, 1); assert.equal(view(s).nextUp, 2);
  s = run(s, { type: 'dealer', id: 4 });
  assert.equal(view(s).nextUp, 4);
  s = run(s, 'start'); assert.equal(s.dealer, 4); assert.equal(s.hand.sbId, 1);
  assert.throws(() => run(s, { type: 'dealer', id: 2 }));
  s = end(s); assert.equal(view(s).nextUp, 1);
  // Rimozione del mazziere dopo mano 1 (4 -> 3 giocatori): il mazzo passa a B (non salta a C)
  let r = run(four(), 'start', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', { type: 'award', winners: [[1, 2, 3, 4]] });
  assert.equal(r.dealer, 1); assert.equal(view(r).nextUp, 2);
  r = run(r, { type: 'remove', id: 1 });
  assert.equal(view(r).nextUp, 2);
  assert.equal(run(r, 'start').dealer, 2);
  // Rimozione in 3 -> 2 texano: attiva TDA 34 (C aveva il BB, quindi C diventa mazziere/SB e B paga BB)
  let hu = run(newGame(['A', 'B', 'C'], 'texana'), 'start', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', { type: 'award', winners: [[1, 2, 3]] });
  hu = run(hu, { type: 'remove', id: 1 });
  assert.equal(view(hu).nextUp, 3);
  assert.equal(run(hu, 'start').hand.bbId, 2);
});

test('validState respinge stati truccati o incoerenti', () => {
  const base = newGame(['A', 'B', 'C'], 'texana');
  assert.ok(validState(base));
  const bad = fn => { const c = structuredClone(base); fn(c); return validState(c); };
  assert.equal(bad(s => { s.players[1].id = 1; }), false); // ID duplicato
  assert.equal(bad(s => { s.players[0].id = 0; }), false); // ID zero
  assert.equal(bad(s => { s.players[0].stack = 998; }), false); // fuori passo 5c
  assert.equal(bad(s => { s.players[0].spent = 2000; }), false); // netto non a somma zero
  assert.equal(bad(s => { s.linked = false; }), false); // chiave extra
  assert.equal(bad(s => { s.mode = ['texana']; }), false); // modalità array
  assert.equal(bad(s => { s.handNo = 1; s.last = { no: 1, winners: [{ id: 99, amount: 100 }] }; }), false); // vincitore inesistente

  const inH = run(base, 'start');
  assert.ok(validState(inH));
  assert.equal(validState({ ...inH, handNo: 0 }), false); // hand attiva con handNo=0
  assert.equal(validState({ ...inH, hand: { ...inH.hand, toAct: null } }), false); // nessuna fase attiva
  assert.equal(validState({ ...inH, hand: { ...inH.hand, showdown: true } }), false); // due fasi attive
  assert.equal(validState({ ...inH, hand: { ...inH.hand, toAct: null, showdown: true } }), false); // showdown prematuro dopo i bui
  assert.equal(validState({ ...inH, hand: { ...inH.hand, mode: 'italiana' } }), false); // modalità mano != tavolo
  assert.equal(validState({ ...inH, hand: { ...inH.hand, minRaise: 10 } }), false); // minRaise < unit
  assert.equal(validState({ ...inH, players: inH.players.map(p => p.id === inH.hand.toAct ? { ...p, out: true } : p) }), false); // giocatore di turno in pausa
  // Mano texana senza contributi al piatto respinta
  const zeroPot = structuredClone(inH);
  zeroPot.players[1].stack += zeroPot.hand.total[2]; zeroPot.hand.bets[2] = 0; zeroPot.hand.total[2] = 0;
  zeroPot.players[2].stack += zeroPot.hand.total[3]; zeroPot.hand.bets[3] = 0; zeroPot.hand.total[3] = 0;
  assert.equal(validState(zeroPot), false);
  // P1: current inventato (900 con bui 25/50), bui sottopagati con fiche rimaste, apertura italiana senza opener
  assert.equal(validState({ ...inH, hand: { ...inH.hand, current: 900 } }), false);
  const underBb = structuredClone(inH);
  underBb.players[2].stack += 25; underBb.hand.bets[3] -= 25; underBb.hand.total[3] -= 25;
  assert.equal(validState(underBb), false);
  const itOpen = run(newGame(['A', 'B', 'C'], 'italiana'), 'start', raise(50));
  assert.ok(validState(itOpen));
  assert.equal(validState({ ...itOpen, hand: { ...itOpen.hand, opener: null } }), false);
  const underAnte = run(newGame(['A', 'B'], 'italiana'), 'start');
  underAnte.players[0].stack += 10; underAnte.hand.total[1] -= 10;
  assert.equal(validState(underAnte), false);
  // P1: puntata corrente non può nascondere invito/preflop mancante (total - bets deve coprire la fase precedente)
  const missingAnte = run(newGame(['A', 'B'], 'italiana'), 'start', raise(100));
  missingAnte.players[1].stack += 25; missingAnte.hand.total[2] -= 25; // B non ha pagato l'invito ma ha bets=0
  assert.equal(validState(missingAnte), false);
  const maskedAnte = run(newGame(['A', 'B'], 'italiana'), 'start', raise(100));
  maskedAnte.players[0].stack += 25; maskedAnte.hand.total[1] -= 25; // A ha bets=100, total=100 -> prior=0 (manca invito!)
  assert.equal(validState(maskedAnte), false);
  const flopTex = run(newGame(['A', 'B'], 'texana'), 'start', 'call', 'call', raise(100));
  assert.ok(validState(flopTex));
  const maskedPreflop = structuredClone(flopTex);
  maskedPreflop.players[1].stack += 50; maskedPreflop.hand.total[2] -= 50; // BB ha bets=100, total=100 al flop -> prior=0 (manca preflop!)
  assert.equal(validState(maskedPreflop), false);
});

test('cambio gioco Texas -> italiana -> Texas azzera lastBb e riprende rotazione normale', () => {
  let s = run(newGame(['A', 'B'], 'texana'), 'start', 'fold');
  assert.equal(s.lastBb, 2);
  s = run(s, { type: 'mode', mode: 'italiana' }, 'start', { type: 'raise', to: 50 }, 'fold');
  assert.equal(s.lastBb, null);
  s = run(s, { type: 'mode', mode: 'texana' }, 'start');
  assert.equal(s.dealer, 1); // ruotato normalmente da 2 a 1 senza ripetere lo stesso mazziere
});
