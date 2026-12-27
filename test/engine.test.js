import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, apply, legal, view, computePots, BUYIN } from '../engine.js';
const run = (s, ...a) => a.reduce((x, y) => apply(x, typeof y === 'string' ? { type: y } : y), s);
const raise = to => ({ type: 'raise', to });
const stacks = s => s.players.map(p => p.stack);
const four = () => newGame(['A', 'B', 'C', 'D'], 'texana');

test('tutti passano: il grande buio vince', () => {
  const s = run(four(), 'start', 'fold', 'fold', 'fold');
  assert.equal(s.hand, null);
  assert.deepEqual(stacks(s), [1000, 975, 1025, 1000]);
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
test('side pot e puntata non coperta restituita', () => {
  const g = four(); [100, 300, 1000, 1000].forEach((v, i) => g.players[i].stack = v);
  // D passa, A all-in 100, B all-in 300, C può solo vedere
  let s = run(g, 'start', 'fold', raise(100), raise(300), 'call');
  assert.equal(s.hand.showdown, true);
  assert.deepEqual(computePots(s.hand).map(p => [p.amount, p.eligible]), [[300, [2, 3, 1]], [400, [2, 3]]]);
  s = run(s, { type: 'award', winners: [[1], [2]] });
  assert.deepEqual(stacks(s), [300, 400, 700, 1000]);
});
test('all-in corto non riapre il rilancio', () => {
  const g = four(); g.players[0].stack = 125;
  let s = run(g, 'start', raise(100), raise(125), 'fold', 'fold');
  assert.equal(s.hand.toAct, 4); assert.equal(legal(s).canRaise, false);
  assert.throws(() => run(s, raise(500)));
});
test('piatto diviso con 25 centesimi dispari', () => {
  let s = run(four(), 'start', raise(125), 'fold', 'call', 'fold');
  while (!s.hand.showdown) s = run(s, 'call');
  s = run(s, { type: 'award', winners: [[2, 4]] });
  assert.deepEqual(stacks(s), [1000, 1025, 950, 1025]);
});
test('ricarica: +1000 fiche, il netto non cambia; bloccata se in mano', () => {
  const s = run(four(), { type: 'rebuy', id: 1 });
  assert.equal(s.players[0].stack, 2000); assert.equal(view(s).players[0].net, 0);
  assert.throws(() => run(s, 'start', { type: 'rebuy', id: 1 }));
});
test('partite casuali: le fiche si conservano e i pagamenti tornano', () => {
  let seed = 7; const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
  for (let g = 0; g < 150; g++) {
    let s = newGame(Array.from({ length: 2 + rnd(6) }, (_, i) => 'P' + i), ['italiana', 'texana', 'teresina'][g % 3], { vela: g % 2 === 0 });
    for (let step = 0; step < 400; step++) {
      const l = legal(s);
      let a;
      if (l) { const r = rnd(10);
        a = r < 2 ? { type: 'fold' } : r < 7 || !l.canRaise ? { type: 'call' } : raise(r === 9 ? l.maxTo : l.minTo + 5 * rnd((l.maxTo - l.minTo) / 5 + 1));
      } else if (s.hand?.first) { const l = s.hand.order.filter(id => !s.hand.folded[id]); a = { type: 'first', id: l[rnd(l.length)] };
      } else if (s.hand?.redeal) { a = { type: 'redeal' };
      } else if (s.hand) { assert.ok(s.hand.showdown);
        a = { type: 'award', winners: computePots(s.hand).map(p => p.eligible.filter((_, i) => i === 0 || rnd(3) === 0)) };
      } else { const bust = s.players.find(p => !p.stack);
        a = bust ? { type: 'rebuy', id: bust.id } : { type: 'start' }; }
      s = apply(s, a);
      const v = view(s);
      assert.ok(s.players.every(p => p.stack >= 0 && p.stack % 5 === 0));
      assert.equal(v.players.reduce((t, p) => t + p.net, 0), 0);
      const bal = Object.fromEntries(v.players.map(p => [p.id, p.net]));
      for (const p of v.payments) { bal[p.from] += p.amount; bal[p.to] -= p.amount; }
      assert.ok(Object.values(bal).every(x => x === 0));
    }
  }
});
test('scambio posto, passi da 5 centesimi, bui validi', () => {
  assert.deepEqual(run(four(), { type: 'swap', id: 1, other: 3 }).players.map(p => p.name), ['C', 'B', 'A', 'D']);
  assert.throws(() => run(four(), { type: 'swap', id: 1, other: 1 }));
  assert.throws(() => run(four(), 'start', { type: 'swap', id: 1, other: 2 }));
  assert.throws(() => run(four(), 'start', raise(112)));
  assert.throws(() => run(four(), { type: 'blinds', sb: 12, bb: 20 }));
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
  let s = run(ita(), 'start', 'call', 'call', raise(100), 'call', 'fold'); // D apre, E vede, A lascia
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
test('una mano texana già iniziata prima della scelta finisce da texana', () => {
  const s = run(four(), 'start'); delete s.mode; delete s.ante; delete s.hand.mode; delete s.hand.unit;
  let t = run(s, 'call', 'call', 'call', 'call');
  assert.equal(t.hand.street, 1); assert.equal(t.hand.minRaise, 50);
  while (!t.hand.showdown) t = run(t, 'call');
  t = run(t, { type: 'award', winners: [[1]] });
  assert.equal(t.mode, 'italiana'); assert.equal(run(t, 'start').hand.mode, 'italiana');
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
  const g = ter(); g.players[1].stack = 100;
  s = run(g, 'start', first(2), raise(75), 'call', 'call', 'fold', 'call');
  assert.throws(() => run(s, first(5)));
  s = run(s, first(2)); assert.equal(s.hand.toAct, 3);
});

test('fiche da 10 centesimi: si apre di 0,10 e 1,55 € in due si divide 0,80 e 0,75', () => {
  let s = run(ita(), 'start', raise(10), 'call', 'call', 'fold', 'fold'); // piatto 1,55
  assert.equal(view(s).pot, 155);
  s = run(s, 'call', 'call', 'call', { type: 'award', winners: [[2, 3]] });
  assert.deepEqual(stacks(s), [975, 1045, 1040, 965, 975]);
});

test('teresina con la vela: è il default e aggiunge un quinto giro', () => {
  assert.equal(newGame(['A', 'B'], 'teresina').vela, true);
  let s = run(ter(true), 'start');
  for (let i = 0; i < 4; i++) s = run(s, first(3), 'call', 'call', 'call', 'call', 'call');
  assert.equal(s.hand.street, 4); assert.equal(s.hand.first, true); assert.equal(s.hand.showdown, false);
  s = run(s, first(3), raise(100), 'call', 'fold', 'fold', 'fold');
  assert.equal(s.hand.showdown, true); assert.equal(view(s).pot, 325);
});
test('vela: si cambia solo a mano finita; una mano iniziata senza finisce senza; negli altri giochi non conta', () => {
  let s = run(ter(false), 'start');
  assert.throws(() => run(s, { type: 'vela', on: true }));
  delete s.vela; delete s.hand.vela; // mano salvata prima di questa scelta
  for (let i = 0; i < 4; i++) s = run(s, first(3), 'call', 'call', 'call', 'call', 'call');
  assert.equal(s.hand.showdown, true);
  s = run(s, { type: 'award', winners: [[1]] });
  assert.equal(run(s, 'start').hand.vela, true);
  assert.equal(run(s, { type: 'vela', on: false }, 'start').hand.vela, false);
  assert.equal(run(s, { type: 'mode', mode: 'texana' }, 'start').hand.vela, false);
});

test('mazziere della prossima mano: di norma gira, ma si può scegliere e poi riparte da lì', () => {
  const end = s => run(s, 'fold', 'fold', 'fold');
  let s = end(run(four(), 'start'));
  assert.equal(s.dealer, 1); assert.equal(view(s).nextUp, 2);
  s = run(s, { type: 'dealer', id: 4 });
  assert.equal(view(s).nextUp, 4);
  s = run(s, 'start'); assert.equal(s.dealer, 4); assert.equal(s.hand.sbId, 1);
  assert.throws(() => run(s, { type: 'dealer', id: 2 }));
  s = end(s); assert.equal(view(s).nextUp, 1); assert.equal(run(s, 'start').dealer, 1);
  s = run(s, { type: 'dealer', id: 3 }, { type: 'sit', id: 3 }); // scelto ma poi in pausa: gira normalmente
  assert.equal(view(s).nextUp, 1); assert.throws(() => run(s, { type: 'dealer', id: 3 }));
  assert.equal(view(run(four(), { type: 'dealer', id: 2 })).nextUp, 2);
});

test('entrata, ricariche e puntate con taglie variabili (5/10/20/50 € e libero)', () => {
  let s = newGame(['A', 'B', 'C'], 'italiana', { buyin: 2000 });
  assert.deepEqual(stacks(s), [2000, 2000, 2000]);
  assert.equal(view(s).players[0].spent, 2000);
  assert.equal(view(s).players[0].net, 0);
  s = run(s, { type: 'rebuy', id: 1, amount: 500 }, { type: 'rebuy', id: 2, amount: 5000 }, { type: 'rebuy', id: 3, amount: 1550 });
  assert.deepEqual(stacks(s), [2500, 7000, 3550]);
  assert.deepEqual(view(s).players.map(p => p.spent), [2500, 7000, 3550]);
  assert.deepEqual(view(s).players.map(p => p.net), [0, 0, 0]);
  s = run(s, { type: 'buyin', buyin: 5000 }, { type: 'add', name: 'D' }, { type: 'ante', ante: 200 });
  assert.equal(s.players[3].stack, 5000); assert.equal(s.players[3].spent, 5000); assert.equal(s.ante, 200);
  s = run(s, 'start', raise(1500), 'call', 'fold', 'fold', 'call', 'call', { type: 'award', winners: [[2]] });
  assert.equal(view(s).players.reduce((t, p) => t + p.net, 0), 0);
  assert.throws(() => run(s, { type: 'rebuy', id: 1, amount: 12 }));
  assert.throws(() => run(s, { type: 'rebuy', id: 1, amount: 25 }));
  assert.throws(() => newGame(['A', 'B'], 'italiana', { buyin: 12 }));
  // Blinds alti supportati
  const t = run(newGame(['A', 'B'], 'texana', { buyin: 5000 }), { type: 'blinds', sb: 200, bb: 500 });
  assert.deepEqual([t.sb, t.bb], [200, 500]);
});

test('retrocompatibilità stati vecchi senza spent/buyin e rimozione mazziere senza saltare il turno', () => {
  // Stato vecchio (solo buyins, senza spent né buyin)
  const old = { players: [{ id: 1, name: 'A', stack: 1500, buyins: 2, wins: 0, out: false }, { id: 2, name: 'B', stack: 2500, buyins: 2, wins: 1, out: false }],
    nextId: 3, dealer: 1, mode: 'italiana', ante: 25, sb: 25, bb: 50, handNo: 1, hand: null, last: null, log: [] };
  const v = view(old);
  assert.equal(old.players[0].spent, undefined); // view non muta l'input
  assert.deepEqual(v.players.map(p => [p.spent, p.net]), [[2000, -500], [2000, 500]]);
  const afterRebuy = apply(old, { type: 'rebuy', id: 1, amount: 2000 });
  assert.equal(afterRebuy.players[0].spent, 4000); assert.equal(afterRebuy.players[0].stack, 3500);
  // Rimozione del mazziere uscente dopo mano 1: il mazzo va a B (non salta a C)
  let s = run(newGame(['A', 'B', 'C'], 'texana'), 'start', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', 'call', { type: 'award', winners: [[1, 2, 3]] });
  // Tutti pari (1000) dopo mano 1, dealer era A(1), prossimo dovrebbe essere B(2)
  assert.equal(s.dealer, 1); assert.equal(view(s).nextUp, 2);
  s = run(s, { type: 'remove', id: 1 });
  assert.equal(view(s).nextUp, 2);
  assert.equal(run(s, 'start').dealer, 2);
  // Dealer mancante non manda in crash view/upcoming
  const broken = { ...s, dealer: 999 };
  assert.equal(view(broken).nextUp, 3);
});
