// Motore di gioco: poker all'italiana (5 carte, invito, apertura, cambio), Teresina (1 coperta e 4 scoperte) e Texas Hold'em, senza limite. Tutti gli importi sono in centesimi.
export const BUYIN = 1000; // 10 € di default
export const MAX_BUYIN = 100000; // 1.000 €
export const UNIT = 5; // con fiche da 10 e 25 centesimi tutto torna a passi di 5
const MINBET = 10; // la fiche più piccola
const MIN_BUYIN = 50; // 0,50 €
const ANTE = 25;
const validAmount = (a, min = UNIT, max = MAX_BUYIN) => Number.isInteger(a) && a >= min && a % UNIT === 0 && a <= max;
const eur = c => (c / 100).toLocaleString('it-IT', { minimumFractionDigits: c % 100 ? 2 : 0 }) + ' €';
const italian = h => h.mode === 'italiana'; // le mani salvate prima di questa scelta erano texane
const teresina = h => h.mode === 'teresina';
const texan = h => !italian(h) && !teresina(h);
const NAMES = { italiana: "all'italiana", teresina: 'a Teresina', texana: "a Texas Hold'em" };
const lastStreet = h => italian(h) ? 1 : h.vela ? 4 : 3; // la vela si gira dopo il quarto giro e se ne gioca un quinto
export const fixup = s => {
  s.mode ??= 'italiana'; s.ante ??= ANTE; s.vela ??= true; s.buyin ??= BUYIN;
  if (Array.isArray(s.players)) for (const p of s.players) p.spent ??= (p.buyins ?? 1) * BUYIN;
  return s;
};

const fail = m => { throw new Error(m); };
const sum = a => a.reduce((x, y) => x + y, 0);
const P = (s, id) => s.players.find(p => p.id === id) ?? fail('Giocatore non trovato');
const log = (s, t) => { s.log.unshift(t); s.log.length = Math.min(s.log.length, 80); };
const cleanName = n => {
  const name = String(n ?? '').trim().slice(0, 18);
  return name || fail('Scrivi un nome');
};
const seat = (id, name, amount = BUYIN) => ({ id, name, stack: amount, spent: amount, buyins: 1, wins: 0, out: false });

export function newGame(names, mode = 'italiana', { sb = 25, bb = 50, ante = ANTE, vela = true, buyin = BUYIN } = {}) {
  if (!validAmount(buyin, MIN_BUYIN)) fail('Entrata non valida');
  return { players: names.map((n, i) => seat(i + 1, n, buyin)), nextId: names.length + 1,
    dealer: 1, mode, vela, buyin, ante, sb, bb, handNo: 0, hand: null, last: null, log: [] };
}

const live = h => h.order.filter(id => !h.folded[id]);
const canBet = (s, h) => live(h).filter(id => P(s, id).stack > 0);

function needsAction(s, h, id) {
  if (h.folded[id] || P(s, id).stack === 0) return false;
  if (canBet(s, h).length === 1) // gli altri sono tutti all-in: resta solo da pareggiare
    return h.bets[id] < Math.max(...live(h).filter(x => x !== id).map(x => h.bets[x]));
  return h.acted[id] === undefined || h.bets[id] < h.current;
}

function put(s, h, id, amount) {
  const p = P(s, id), a = Math.min(amount, p.stack);
  p.stack -= a; h.bets[id] += a; h.total[id] += a;
}

export function computePots(h) {
  const alive = live(h), pots = [];
  let prev = 0;
  for (const lvl of [...new Set(alive.map(id => h.total[id]))].sort((a, b) => a - b)) {
    const amount = sum(h.order.map(id => Math.max(0, Math.min(h.total[id], lvl) - prev)));
    const eligible = alive.filter(id => h.total[id] >= lvl);
    if (amount) pots.push({ amount, eligible });
    prev = lvl;
  }
  const extra = sum(h.order.map(id => Math.max(0, h.total[id] - prev)));
  if (extra && pots.length) pots.at(-1).amount += extra;
  return pots;
}

// La parte di puntata che nessuno ha coperto torna a chi l'ha fatta.
function refundUncalled(s, h) {
  const [a, b] = [...h.order].sort((x, y) => h.total[y] - h.total[x]);
  const diff = h.total[a] - h.total[b];
  if (diff > 0 && !h.folded[a]) { h.total[a] -= diff; h.bets[a] -= diff; P(s, a).stack += diff; }
}

function finish(s, h, winnersByPot) {
  const won = {};
  computePots(h).forEach((pot, i) => {
    const w = h.order.filter(id => winnersByPot[i].includes(id));
    const share = Math.floor(pot.amount / w.length / UNIT) * UNIT;
    let odd = pot.amount - share * w.length; // fiche dispari a chi è più vicino alla sinistra del mazziere
    for (const id of w) { const extra = Math.min(odd, UNIT); odd -= extra; won[id] = (won[id] ?? 0) + share + extra; }
  });
  const list = Object.entries(won).map(([id, amount]) => ({ id: +id, amount }));
  for (const w of list) { const p = P(s, w.id); p.stack += w.amount; p.wins++; }
  s.last = { no: s.handNo, winners: list };
  s.hand = null;
  log(s, `Mano ${s.handNo}: ${list.map(w => `${P(s, w.id).name} vince ${eur(w.amount)}`).join(', ')}`);
}

// A Teresina, a ogni giro, comincia chi ha le scoperte più alte: lo dicono i giocatori.
function openStreet(s, h) {
  if (teresina(h) && canBet(s, h).length > 1) { h.toAct = null; h.first = true; return; }
  // all'italiana dopo il cambio parla per primo chi ha aperto
  const o = italian(h) ? h.order.indexOf(h.opener) : 0;
  progress(s, h, o > 0 ? h.order[o - 1] : null);
}

function progress(s, h, from) { // from: chi ha appena parlato; null = dal primo a sinistra del mazziere
  if (live(h).length === 1) {
    refundUncalled(s, h);
    return finish(s, h, computePots(h).map(() => live(h)));
  }
  const i = from == null ? -1 : h.order.indexOf(from), n = h.order.length;
  for (let k = 1; k <= n; k++) {
    const id = h.order[(i + k) % n];
    if (needsAction(s, h, id)) { h.toAct = id; return; }
  }
  if (italian(h) && h.street === 0 && !h.current && canBet(s, h).length > 1) { // nessuno ha aperto
    h.toAct = null; h.redeal = true;
    return;
  }
  if (h.street === lastStreet(h) || canBet(s, h).length <= 1) {
    refundUncalled(s, h);
    h.toAct = null; h.showdown = true;
    return;
  }
  h.street++; h.current = 0; h.minRaise = h.unit ?? s.bb; h.acted = {};
  for (const id of h.order) h.bets[id] = 0;
  openStreet(s, h);
}

export function legal(s) {
  const h = s.hand;
  if (!h?.toAct) return null;
  const id = h.toAct, p = P(s, id), bet = h.bets[id], maxTo = bet + p.stack;
  const reopened = h.acted[id] === undefined || h.current - h.acted[id] >= h.minRaise;
  const canRaise = reopened && maxTo > h.current && canBet(s, h).length > 1;
  return { id, toCall: Math.min(Math.max(0, h.current - bet), p.stack), canRaise,
    minTo: Math.min(h.current + h.minRaise, maxTo), maxTo };
}

function bettingAction(s, { type, to }) {
  const h = s.hand, l = legal(s) ?? fail('Nessuno deve parlare adesso');
  const id = l.id, p = P(s, id);
  if (type === 'fold') { h.folded[id] = true; log(s, `${p.name} passa`); }
  else if (type === 'call') {
    put(s, h, id, l.toCall);
    log(s, l.toCall ? `${p.name} vede ${eur(l.toCall)}${p.stack ? '' : ' (all-in)'}` : `${p.name} ${texan(h) ? 'fa check' : 'dice parola'}`);
  } else {
    if (!l.canRaise) fail('Non puoi rilanciare: vedi o passa');
    if (!Number.isInteger(to) || to < l.minTo || to > l.maxTo) fail(`Puntata valida: da ${eur(l.minTo)} a ${eur(l.maxTo)}`);
    if (to % UNIT && to !== l.maxTo) fail('Si punta a passi di 5 centesimi');
    const opens = italian(h) && h.street === 0 && !h.current;
    if (opens) h.opener = id;
    const verb = h.current ? 'rilancia a' : opens ? 'apre di' : 'punta';
    put(s, h, id, to - h.bets[id]);
    if (to > h.current) h.minRaise = Math.max(h.minRaise, to - h.current);
    h.current = Math.max(h.current, to);
    log(s, `${p.name} ${verb} ${eur(to)}${p.stack ? '' : ' (all-in)'}`);
  }
  h.acted[id] = h.current;
  progress(s, h, id);
}

function payAnte(s, h) {
  for (const id of h.order) { put(s, h, id, s.ante); h.bets[id] = 0; } // l'invito va dritto nel piatto
}

const canPlay = p => !p.out && p.stack > 0;
// Chi darà le carte: quello scelto a mano, altrimenti il successivo in senso orario.
function upcoming(s) {
  const chosen = s.players.find(p => p.id === s.nextDealer);
  if (chosen && canPlay(chosen)) return chosen.id;
  const n = s.players.length, d = Math.max(0, s.players.findIndex(p => p.id === s.dealer));
  for (let k = s.handNo ? 1 : 0; k <= n; k++) { const p = s.players[(d + k) % n]; if (canPlay(p)) return p.id; }
  return null;
}

const noHand = s => { if (s.hand) fail('Prima finite la mano in corso'); };

const actions = {
  start(s) {
    noHand(s);
    if (s.players.filter(canPlay).length < 2) fail('Servono almeno due giocatori con fiche');
    s.dealer = upcoming(s); delete s.nextDealer;
    const i = s.players.findIndex(p => p.id === s.dealer);
    const order = [...s.players.slice(i + 1), ...s.players.slice(0, i + 1)].filter(canPlay).map(p => p.id);
    const zero = () => Object.fromEntries(order.map(id => [id, 0]));
    const h = s.hand = { order, street: 0, bets: zero(), total: zero(), folded: {}, acted: {},
      mode: s.mode, vela: s.mode === 'teresina' && s.vela, unit: s.mode === 'texana' ? s.bb : MINBET,
      current: 0, minRaise: 0, toAct: null, showdown: false };
    h.minRaise = h.unit;
    s.handNo++;
    if (!texan(h)) {
      log(s, `Mano ${s.handNo}: mazziere ${P(s, s.dealer).name}, invito ${eur(s.ante)}`);
      payAnte(s, h);
      return openStreet(s, h);
    }
    h.current = s.bb;
    [h.sbId, h.bbId] = order.length === 2 ? [order[1], order[0]] : order;
    put(s, h, h.sbId, s.sb); put(s, h, h.bbId, s.bb);
    log(s, `Mano ${s.handNo}: mazziere ${P(s, s.dealer).name}, bui ${eur(s.sb)} e ${eur(s.bb)}`);
    progress(s, h, h.bbId);
  },
  first(s, { id }) {
    const h = s.hand;
    if (!h?.first) fail('Non è il momento di scegliere chi parla');
    if (!live(h).includes(id)) fail('Non è in mano');
    h.first = false;
    const n = h.order.length; // se chi ha le più alte è all-in, parla il successivo
    progress(s, h, h.order[(h.order.indexOf(id) + n - 1) % n]);
    log(s, `Parla per primo ${P(s, h.toAct).name}`);
  },
  redeal(s) { // nessuno ha aperto: il piatto resta, altro invito, il mazzo passa
    const h = s.hand;
    if (!h?.redeal) fail('Non è il momento di ridare le carte');
    s.dealer = h.order[0];
    h.order = [...h.order.slice(1), h.order[0]];
    h.redeal = false; h.acted = {};
    log(s, `Nessuno apre: altro invito, dà le carte ${P(s, s.dealer).name}`);
    payAnte(s, h);
    progress(s, h, null);
  },
  fold: bettingAction, call: bettingAction, raise: bettingAction,
  award(s, { winners }) {
    const h = s.hand;
    if (!h?.showdown) fail('Non è il momento di assegnare il piatto');
    const chosen = computePots(h).map((pot, i) => {
      if (pot.eligible.length === 1) return pot.eligible;
      const w = [...new Set(winners?.[i] ?? [])];
      if (!w.length || w.some(id => !pot.eligible.includes(id))) fail('Scegli chi vince ogni piatto');
      return w;
    });
    finish(s, h, chosen);
  },
  rebuy(s, { id, amount }) {
    const p = P(s, id), amt = amount ?? s.buyin;
    if (s.hand && s.hand.order.includes(id) && !s.hand.folded[id]) fail(`${p.name} è in mano: ricarica a fine mano`);
    if (!validAmount(amt, MIN_BUYIN)) fail('Importo ricarica non valido');
    p.stack += amt; p.spent += amt; p.buyins++; p.out = false;
    log(s, `${p.name} ricarica ${eur(amt)}`);
  },
  add(s, { name, amount }) {
    noHand(s);
    if (s.players.length >= 8) fail('Massimo 8 giocatori');
    const amt = amount ?? s.buyin;
    if (!validAmount(amt, MIN_BUYIN)) fail('Entrata non valida');
    const p = seat(s.nextId++, cleanName(name), amt);
    s.players.push(p); log(s, `${p.name} entra con ${eur(amt)}`);
  },
  rename(s, { id, name }) { P(s, id).name = cleanName(name); },
  sit(s, { id }) { noHand(s); const p = P(s, id); p.out = !p.out; log(s, `${p.name} ${p.out ? 'è in pausa' : 'torna a giocare'}`); },
  remove(s, { id }) {
    noHand(s);
    const p = P(s, id);
    if (p.stack !== p.spent) fail(`${p.name} ha vinto o perso fiche: può solo andare in pausa`);
    if (s.players.length <= 2) fail('Servono almeno due giocatori');
    const i = s.players.indexOf(p);
    if (s.dealer === id) s.dealer = s.players[(i + (s.handNo ? s.players.length - 1 : 1)) % s.players.length].id;
    if (s.nextDealer === id) delete s.nextDealer;
    s.players.splice(i, 1);
    if (s.last?.winners.some(w => w.id === id)) s.last = null;
    log(s, `${p.name} tolto dal tavolo`);
  },
  swap(s, { id, other }) { // due giocatori si scambiano il posto
    noHand(s);
    const a = s.players, i = a.indexOf(P(s, id)), j = a.indexOf(P(s, other));
    if (i === j) fail('Scegli un altro posto');
    [a[i], a[j]] = [a[j], a[i]];
    log(s, `${a[j].name} e ${a[i].name} si scambiano il posto`);
  },
  dealer(s, { id }) {
    noHand(s);
    const p = P(s, id);
    if (!canPlay(p)) fail(`${p.name} ${p.out ? 'è in pausa' : 'non ha fiche'}: non può dare le carte`);
    s.nextDealer = id; log(s, `Dà le carte ${p.name}`);
  },
  mode(s, { mode }) {
    noHand(s);
    if (!Object.hasOwn(NAMES, mode)) fail('Tipo di poker sconosciuto');
    s.mode = mode; log(s, `Si gioca ${NAMES[mode]}`);
  },
  vela(s, { on }) { noHand(s); s.vela = on === true; log(s, `Teresina ${s.vela ? 'con' : 'senza'} vela`); },
  buyin(s, { buyin }) {
    noHand(s);
    if (!validAmount(buyin, MIN_BUYIN)) fail('Entrata non valida');
    s.buyin = buyin; log(s, `Entrata predefinita ${eur(buyin)}`);
  },
  ante(s, { ante }) {
    noHand(s);
    if (!validAmount(ante, UNIT, MAX_BUYIN)) fail('Invito non valido');
    s.ante = ante; log(s, `Invito ${eur(ante)}`);
  },
  blinds(s, { sb, bb }) {
    noHand(s);
    if (!validAmount(sb, UNIT, MAX_BUYIN) || !validAmount(bb, sb, MAX_BUYIN)) fail('Bui non validi');
    s.sb = sb; s.bb = bb; log(s, `Bui ${eur(sb)} e ${eur(bb)}`);
  },
  reset(s) {
    const fresh = newGame(s.players.map(p => p.name), s.mode, s);
    for (const k of Object.keys(s)) delete s[k];
    Object.assign(s, fresh);
  },
};

export function apply(state, action) {
  if (!Object.hasOwn(actions, action?.type)) fail('Azione sconosciuta');
  const s = fixup(structuredClone(state));
  actions[action.type](s, action);
  return s;
}

export function settle(nets) { // [{id, net}] -> pagamenti
  const owe = nets.filter(x => x.net < 0).map(x => ({ ...x, net: -x.net })).sort((a, b) => b.net - a.net);
  const get = nets.filter(x => x.net > 0).map(x => ({ ...x })).sort((a, b) => b.net - a.net);
  const out = [];
  while (owe.length && get.length) {
    const amount = Math.min(owe[0].net, get[0].net);
    out.push({ from: owe[0].id, to: get[0].id, amount });
    if (!(owe[0].net -= amount)) owe.shift();
    if (!(get[0].net -= amount)) get.shift();
  }
  return out;
}

export function view(s) {
  const mode = s.mode ?? 'italiana', ante = s.ante ?? ANTE, vela = s.vela ?? true, buyin = s.buyin ?? BUYIN;
  const h = s.hand;
  // le fiche nel piatto contano ancora come proprie finché la mano non è chiusa
  const players = s.players.map(p => {
    const spent = p.spent ?? (p.buyins ?? 1) * BUYIN;
    return { ...p, spent, net: p.stack + (h?.total[p.id] ?? 0) - spent };
  });
  const out = { ...s, mode, ante, vela, buyin, players };
  return { ...out, nextUp: h ? null : upcoming(out), legal: legal(out),
    pot: h ? sum(Object.values(h.total)) : 0, pots: h?.showdown ? computePots(h) : [], payments: settle(players) };
}
