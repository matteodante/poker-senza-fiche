// Motore di gioco: poker all'italiana (5 carte, invito, apertura, cambio), Teresina (1 coperta e 4 scoperte, con o senza vela) e Texas Hold'em, senza limite. Tutti gli importi sono in centesimi.
import { UNIT, MINBET, ANTE, BUYIN, MIN_BUYIN, MAX_BUYIN, validAmount, eur } from './money.js';

export const MAX_LOG = 120;
const NAMES = { italiana: "all'italiana", teresina: 'a Teresina', texana: "a Texas Hold'em" };
const italian = h => h.mode === 'italiana';
const teresina = h => h.mode === 'teresina';
const texan = h => h.mode === 'texana';
const lastStreet = h => italian(h) ? 1 : h.vela ? 4 : 3;

const fail = m => { throw new Error(m); };
const sum = a => a.reduce((x, y) => x + y, 0);
const sid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
const hex16 = s => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);
const P = (s, id) => s.players.find(p => p.id === id) ?? fail('Giocatore non trovato');
const log = (s, t) => { s.log.unshift(t); if (s.log.length > MAX_LOG) s.log.length = MAX_LOG; };
const norm = n => n.toLocaleLowerCase('it-IT');
const cleanName = (n, existing = [], skipId = null) => {
  const name = String(n ?? '').trim().slice(0, 18);
  if (!name) fail('Scrivi un nome');
  const k = norm(name);
  if (existing.some(p => p.id !== skipId && norm(p.name) === k)) fail(`C’è già qualcuno chiamato ${name}`);
  return name;
};
const seat = (id, name, amount) => ({ id, name, stack: amount, spent: amount, out: false });

export function validateConfig({ mode, vela, buyin, ante, sb, bb }) {
  if (typeof mode !== 'string' || !Object.hasOwn(NAMES, mode)) fail('Tipo di poker sconosciuto');
  if (typeof vela !== 'boolean') fail('Impostazione vela non valida');
  if (!validAmount(buyin, MIN_BUYIN)) fail('Entrata non valida');
  if (!validAmount(ante, UNIT, MAX_BUYIN)) fail('Invito non valido');
  if (!validAmount(sb, UNIT, MAX_BUYIN) || !validAmount(bb, sb, MAX_BUYIN)) fail('Bui non validi');
}

export function newGame(names, mode = 'italiana', { sb = 25, bb = 50, ante = ANTE, vela = true, buyin = BUYIN } = {}) {
  if (!Array.isArray(names) || names.length < 2 || names.length > 8) fail('Servono da 2 a 8 giocatori');
  validateConfig({ mode, vela, buyin, ante, sb, bb });
  const players = [];
  for (let i = 0; i < names.length; i++) {
    const name = cleanName(names[i], players);
    players.push(seat(i + 1, name, buyin));
  }
  return {
    session: sid(),
    players, nextId: players.length + 1, dealer: 1, nextDealer: null, lastBb: null,
    mode, vela, buyin, ante, sb, bb, handNo: 0, hand: null, last: null, log: [],
  };
}

export const canPlay = p => !p.out && p.stack > 0;
const live = h => h.order.filter(id => !h.folded[id]);
const canBet = (s, h) => live(h).filter(id => P(s, id).stack > 0);
const maxOppBet = (h, id) => Math.max(0, ...live(h).filter(x => x !== id).map(x => h.bets[x]));

function needsAction(s, h, id) {
  if (h.folded[id] || P(s, id).stack === 0) return false;
  if (canBet(s, h).length === 1) return h.bets[id] < maxOppBet(h, id);
  return h.acted[id] === undefined || h.bets[id] < h.current;
}

function put(s, h, id, amount) {
  const p = P(s, id), a = Math.min(amount, p.stack);
  p.stack -= a; h.bets[id] += a; h.total[id] += a;
  return a;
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

function refundUncalled(s, h) {
  const [a, b] = [...h.order].sort((x, y) => h.total[y] - h.total[x]);
  const diff = h.total[a] - h.total[b];
  if (diff > 0 && !h.folded[a]) {
    h.total[a] -= diff;
    h.bets[a] = Math.max(0, h.bets[a] - diff);
    P(s, a).stack += diff;
  }
}

export function forcedWinners(pots, resolved, i) {
  if (i > 0) {
    const carry = resolved[i - 1].filter(id => pots[i].eligible.includes(id));
    if (carry.length) return carry;
  }
  return pots[i].eligible.length === 1 ? pots[i].eligible : null;
}

function finish(s, h, winnersByPot) {
  const won = {};
  computePots(h).forEach((pot, i) => {
    const w = h.order.filter(id => winnersByPot[i].includes(id));
    const share = Math.floor(pot.amount / w.length / UNIT) * UNIT;
    let odd = pot.amount - share * w.length;
    for (const id of w) { const extra = Math.min(odd, UNIT); odd -= extra; won[id] = (won[id] ?? 0) + share + extra; }
  });
  const list = Object.entries(won).map(([id, amount]) => ({ id: +id, amount }));
  for (const w of list) P(s, w.id).stack += w.amount;
  s.last = { no: s.handNo, winners: list };
  s.hand = null;
  log(s, `Mano ${s.handNo}: ${list.map(w => `${P(s, w.id).name} vince ${eur(w.amount)}`).join(', ')}`);
}

function openStreet(s, h) {
  if (teresina(h) && canBet(s, h).length > 1) { h.toAct = null; h.first = true; return; }
  const o = italian(h) ? h.order.indexOf(h.opener) : 0;
  progress(s, h, o > 0 ? h.order[o - 1] : null);
}

function progress(s, h, from) {
  if (live(h).length === 1) {
    refundUncalled(s, h);
    return finish(s, h, computePots(h).map(() => live(h)));
  }
  const i = from == null ? -1 : h.order.indexOf(from), n = h.order.length;
  for (let k = 1; k <= n; k++) {
    const id = h.order[(i + k) % n];
    if (needsAction(s, h, id)) { h.toAct = id; return; }
  }
  if (italian(h) && h.street === 0 && !h.current && canBet(s, h).length > 1) {
    h.toAct = null; h.redeal = true;
    return;
  }
  if (h.street === lastStreet(h) || canBet(s, h).length <= 1) {
    refundUncalled(s, h);
    h.toAct = null; h.showdown = true;
    return;
  }
  h.street++; h.current = 0; h.minRaise = h.unit; h.acted = {};
  for (const id of h.order) h.bets[id] = 0;
  openStreet(s, h);
}

export function legal(s) {
  const h = s.hand;
  if (!h?.toAct) return null;
  const id = h.toAct, p = P(s, id), bet = h.bets[id], maxTo = bet + p.stack;
  const solo = canBet(s, h).length === 1;
  const target = solo ? maxOppBet(h, id) : h.current;
  const reopened = h.acted[id] === undefined || h.current - h.acted[id] >= h.minRaise;
  const canRaise = !solo && reopened && maxTo > h.current;
  return {
    id, toCall: Math.min(Math.max(0, target - bet), p.stack), canRaise,
    minTo: Math.min(h.current + h.minRaise, maxTo), maxTo,
  };
}

function bettingAction(s, { type, to }) {
  const h = s.hand, l = legal(s) ?? fail('Nessuno deve parlare adesso');
  const id = l.id, p = P(s, id);
  if (type === 'fold') {
    h.folded[id] = true;
    log(s, `${p.name} passa`);
  } else if (type === 'call') {
    const paid = put(s, h, id, l.toCall);
    log(s, paid ? `${p.name} vede ${eur(paid)}${p.stack ? '' : ' (all-in)'}` : `${p.name} ${texan(h) ? 'fa check' : 'dice parola'}`);
  } else {
    if (!l.canRaise) fail('Non puoi rilanciare: vedi o passa');
    if (!Number.isSafeInteger(to) || to < l.minTo || to > l.maxTo) fail(`Puntata valida: da ${eur(l.minTo)} a ${eur(l.maxTo)}`);
    if (to % UNIT) fail('Si punta a passi di 5 centesimi');
    const opens = italian(h) && h.street === 0 && !h.current;
    if (opens) h.opener = id;
    const verb = h.current ? 'rilancia a' : opens ? 'apre di' : 'punta';
    put(s, h, id, to - h.bets[id]);
    h.minRaise = Math.max(h.minRaise, to - h.current);
    h.current = to;
    log(s, `${p.name} ${verb} ${eur(to)}${p.stack ? '' : ' (all-in)'}`);
  }
  h.acted[id] = h.current;
  progress(s, h, id);
}

function payAnte(s, h) {
  for (const id of h.order) { put(s, h, id, s.ante); h.bets[id] = 0; }
}

function upcoming(s) {
  if (s.nextDealer != null) {
    const chosen = s.players.find(p => p.id === s.nextDealer);
    if (chosen && canPlay(chosen)) return chosen.id;
  }
  const active = s.players.filter(canPlay);
  if (!active.length) return null;
  const n = s.players.length, d = s.players.findIndex(p => p.id === s.dealer);
  let cand = null;
  for (let k = s.handNo ? 1 : 0; k <= n; k++) {
    const p = s.players[(d + k) % n];
    if (canPlay(p)) { cand = p.id; break; }
  }
  if (s.mode === 'texana' && s.handNo > 0 && active.length === 2 && s.lastBb != null && active.some(p => p.id === s.lastBb) && cand !== s.lastBb)
    return s.lastBb;
  return cand;
}

const noHand = s => { if (s.hand) fail('Prima finite la mano in corso'); };

const actions = {
  start(s) {
    noHand(s);
    if (s.players.filter(canPlay).length < 2) fail('Servono almeno due giocatori con fiche');
    s.dealer = upcoming(s); s.nextDealer = null;
    const i = s.players.findIndex(p => p.id === s.dealer);
    const order = [...s.players.slice(i + 1), ...s.players.slice(0, i + 1)].filter(canPlay).map(p => p.id);
    const zero = () => Object.fromEntries(order.map(id => [id, 0]));
    const unit = s.mode === 'texana' ? s.bb : MINBET;
    const h = s.hand = {
      order, street: 0, bets: zero(), total: zero(), folded: {}, acted: {},
      mode: s.mode, vela: s.mode === 'teresina' && s.vela, unit,
      current: 0, minRaise: unit, toAct: null, first: false, redeal: false, showdown: false,
      opener: null, sbId: null, bbId: null,
    };
    s.handNo++;
    if (!texan(h)) {
      s.lastBb = null;
      log(s, `Mano ${s.handNo}: mazziere ${P(s, s.dealer).name}, invito ${eur(s.ante)}`);
      payAnte(s, h);
      return openStreet(s, h);
    }
    h.current = s.bb;
    [h.sbId, h.bbId] = order.length === 2 ? [order[1], order[0]] : order;
    s.lastBb = h.bbId;
    put(s, h, h.sbId, s.sb); put(s, h, h.bbId, s.bb);
    log(s, `Mano ${s.handNo}: mazziere ${P(s, s.dealer).name}, bui ${eur(s.sb)} e ${eur(s.bb)}`);
    progress(s, h, h.bbId);
  },
  first(s, { id }) {
    const h = s.hand;
    if (!h?.first) fail('Non è il momento di scegliere chi parla');
    if (!live(h).includes(id)) fail('Non è in mano');
    h.first = false;
    const n = h.order.length;
    progress(s, h, h.order[(h.order.indexOf(id) + n - 1) % n]);
    log(s, `Parla per primo ${P(s, h.toAct).name}`);
  },
  redeal(s) {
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
    const pots = computePots(h), resolved = [];
    for (let i = 0; i < pots.length; i++) {
      const pot = pots[i], forced = forcedWinners(pots, resolved, i);
      const raw = winners?.[i];
      if (forced) {
        if (raw?.length) {
          const w = [...new Set(raw)];
          if (w.length !== forced.length || w.some(id => !forced.includes(id)))
            fail('Vincitori incoerenti tra piatto principale e piatti laterali');
        }
        resolved.push(forced);
      } else {
        const w = [...new Set(raw ?? [])];
        if (!w.length || w.some(id => !pot.eligible.includes(id))) fail('Scegli chi vince ogni piatto');
        resolved.push(w);
      }
    }
    finish(s, h, resolved);
  },
  rebuy(s, { id, amount }) {
    const p = P(s, id), amt = amount ?? s.buyin;
    if (s.hand && s.hand.order.includes(id) && !s.hand.folded[id]) fail(`${p.name} è in mano: ricarica a fine mano`);
    if (!validAmount(amt, MIN_BUYIN)) fail('Importo ricarica non valido');
    p.stack += amt; p.spent += amt; p.out = false;
    log(s, `${p.name} ricarica ${eur(amt)}`);
  },
  add(s, { name, amount }) {
    noHand(s);
    if (s.players.length >= 8) fail('Massimo 8 giocatori');
    const amt = amount ?? s.buyin;
    if (!validAmount(amt, MIN_BUYIN)) fail('Entrata non valida');
    const p = seat(s.nextId++, cleanName(name, s.players), amt);
    s.players.push(p); log(s, `${p.name} entra con ${eur(amt)}`);
  },
  rename(s, { id, name }) {
    const p = P(s, id);
    p.name = cleanName(name, s.players, id);
  },
  sit(s, { id }) { noHand(s); const p = P(s, id); p.out = !p.out; log(s, `${p.name} ${p.out ? 'è in pausa' : 'torna a giocare'}`); },
  remove(s, { id }) {
    noHand(s);
    const p = P(s, id);
    if (p.stack !== p.spent) fail(`${p.name} ha vinto o perso fiche: può solo andare in pausa`);
    if (s.players.length <= 2) fail('Servono almeno due giocatori');
    const i = s.players.indexOf(p);
    if (s.dealer === id) s.dealer = s.players[(i + (s.handNo ? s.players.length - 1 : 1)) % s.players.length].id;
    if (s.nextDealer === id) s.nextDealer = null;
    if (s.lastBb === id) s.lastBb = null;
    s.players.splice(i, 1);
    if (s.last?.winners.some(w => w.id === id)) s.last = null;
    log(s, `${p.name} tolto dal tavolo`);
  },
  swap(s, { id, other }) {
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
    if (typeof mode !== 'string' || !Object.hasOwn(NAMES, mode)) fail('Tipo di poker sconosciuto');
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
    s.session = sid();
    s.players = s.players.map(p => seat(p.id, p.name, s.buyin));
    s.dealer = s.players[0].id;
    s.nextDealer = null; s.lastBb = null; s.handNo = 0; s.hand = null; s.last = null; s.log = [];
  },
};

export function apply(state, action) {
  if (typeof action?.type !== 'string' || !Object.hasOwn(actions, action.type)) fail('Azione sconosciuta');
  const s = structuredClone(state);
  actions[action.type](s, action);
  return s;
}

/* ---------- validazione rigorosa dello stato (schema v2) ---------- */
const nat = (x, min, max) => Number.isSafeInteger(x) && x >= min && x <= max;
const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const exactKeys = (o, keys) => isPlain(o) && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));

const STATE_KEYS = ['session', 'players', 'nextId', 'dealer', 'nextDealer', 'lastBb', 'mode', 'vela', 'buyin', 'ante', 'sb', 'bb', 'handNo', 'hand', 'last', 'log'];
const PLAYER_KEYS = ['id', 'name', 'stack', 'spent', 'out'];
const HAND_KEYS = ['order', 'street', 'bets', 'total', 'folded', 'acted', 'mode', 'vela', 'unit', 'current', 'minRaise', 'toAct', 'first', 'redeal', 'showdown', 'opener', 'sbId', 'bbId'];

export function validState(s, requireLog = true) {
  try {
    if (!exactKeys(s, STATE_KEYS) || !hex16(s.session)) return false;
    validateConfig(s);
    if (!Array.isArray(s.players) || s.players.length < 2 || s.players.length > 8) return false;
    const byId = new Map(), names = new Set();
    let maxId = 0;
    for (const p of s.players) {
      if (!exactKeys(p, PLAYER_KEYS)) return false;
      if (!nat(p.id, 1, 1e6) || byId.has(p.id)) return false;
      if (typeof p.name !== 'string' || !p.name.trim() || p.name.length > 18 || p.name !== p.name.trim()) return false;
      const nk = norm(p.name);
      if (names.has(nk)) return false;
      if (!nat(p.stack, 0, 1e9) || p.stack % UNIT !== 0) return false;
      if (!nat(p.spent, MIN_BUYIN, 1e9) || p.spent % UNIT !== 0) return false;
      if (typeof p.out !== 'boolean') return false;
      byId.set(p.id, p); names.add(nk); maxId = Math.max(maxId, p.id);
    }
    if (!nat(s.nextId, maxId + 1, 1e6 + 100)) return false;
    if (!byId.has(s.dealer)) return false;
    if (s.nextDealer !== null && !byId.has(s.nextDealer)) return false;
    if (s.lastBb !== null && !byId.has(s.lastBb)) return false;
    if (!nat(s.handNo, 0, 1e7)) return false;
    if (requireLog) {
      if (!Array.isArray(s.log) || s.log.length > MAX_LOG || !s.log.every(t => typeof t === 'string' && t.length <= 500)) return false;
    } else if (s.log !== null) return false;
    if (s.last !== null) {
      if (!exactKeys(s.last, ['no', 'winners']) || !nat(s.last.no, 1, s.handNo)) return false;
      if (!Array.isArray(s.last.winners) || !s.last.winners.length || s.last.winners.length > 8) return false;
      const seenW = new Set();
      for (const w of s.last.winners) {
        if (!exactKeys(w, ['id', 'amount']) || !byId.has(w.id) || seenW.has(w.id)) return false;
        if (!nat(w.amount, UNIT, 1e9) || w.amount % UNIT !== 0) return false;
        seenW.add(w.id);
      }
    }
    let potTotal = 0;
    if (s.hand !== null) {
      const h = s.hand;
      if (s.handNo < 1 || !exactKeys(h, HAND_KEYS)) return false;
      if (h.mode !== s.mode || h.vela !== (s.mode === 'teresina' && s.vela)) return false;
      if (h.unit !== (s.mode === 'texana' ? s.bb : MINBET)) return false;
      if (!nat(h.street, 0, lastStreet(h))) return false;
      if (!Array.isArray(h.order) || h.order.length < 2 || h.order.length > s.players.length) return false;
      const ord = new Set();
      for (const id of h.order) {
        const p = byId.get(id);
        if (!p || p.out || ord.has(id)) return false;
        ord.add(id);
      }
      if (!isPlain(h.bets) || !isPlain(h.total) || !isPlain(h.folded) || !isPlain(h.acted)) return false;
      if (Object.keys(h.bets).length !== ord.size || Object.keys(h.total).length !== ord.size) return false;
      if (!nat(h.current, 0, 1e9) || h.current % UNIT !== 0) return false;
      if (!nat(h.minRaise, h.unit, 1e9) || h.minRaise % UNIT !== 0) return false;
      let maxBet = 0;
      for (const id of h.order) {
        const b = h.bets[id], t = h.total[id];
        if (!nat(b, 0, 1e9) || b % UNIT !== 0 || !nat(t, 0, 1e9) || t % UNIT !== 0 || b > t || b > h.current) return false;
        if (b > maxBet) maxBet = b;
        potTotal += t;
      }
      if (potTotal <= 0) return false;
      for (const [k, v] of Object.entries(h.folded)) if (!ord.has(+k) || String(+k) !== k || typeof v !== 'boolean') return false;
      for (const [k, v] of Object.entries(h.acted)) if (!ord.has(+k) || String(+k) !== k || !nat(v, 0, h.current) || v % UNIT !== 0) return false;
      if (typeof h.first !== 'boolean' || typeof h.redeal !== 'boolean' || typeof h.showdown !== 'boolean') return false;
      if (h.opener !== null && (!italian(h) || !ord.has(h.opener))) return false;
      if (!h.showdown) {
        const expectedCurrent = texan(h) && h.street === 0 ? Math.max(s.bb, maxBet) : maxBet;
        if (h.current !== expectedCurrent) return false;
      }
      if (texan(h)) {
        if (!ord.has(h.sbId) || !ord.has(h.bbId) || h.sbId === h.bbId) return false;
        if (h.total[h.sbId] <= 0 || h.total[h.bbId] <= 0) return false;
        if (h.street === 0) {
          if (h.order.some(id => h.total[id] !== h.bets[id])) return false;
          if (!h.showdown) {
            if (byId.get(h.sbId).stack > 0 && h.bets[h.sbId] < s.sb) return false;
            if (byId.get(h.bbId).stack > 0 && h.bets[h.bbId] < s.bb) return false;
          }
        } else {
          const prior = id => h.total[id] - h.bets[id];
          if (prior(h.sbId) <= 0 || prior(h.bbId) <= 0) return false;
          if (!h.showdown) {
            if (byId.get(h.sbId).stack > 0 && prior(h.sbId) < s.sb) return false;
            if (byId.get(h.bbId).stack > 0 && prior(h.bbId) < s.bb) return false;
            for (const id of live(h)) {
              if (prior(id) <= 0) return false;
              if (byId.get(id).stack > 0 && prior(id) < s.bb) return false;
            }
          }
        }
      } else {
        if (h.sbId !== null || h.bbId !== null) return false;
        for (const id of h.order) {
          const prior = h.total[id] - h.bets[id];
          if (prior <= 0) return false;
          if (!h.showdown && byId.get(id).stack > 0 && prior < s.ante) return false;
        }
        if (italian(h) && (h.street > 0 || h.current > 0) && h.opener === null) return false;
      }
      const phases = (h.toAct !== null ? 1 : 0) + (h.first ? 1 : 0) + (h.redeal ? 1 : 0) + (h.showdown ? 1 : 0);
      if (phases !== 1 || live(h).length < 2) return false;
      if (h.toAct !== null) {
        if (!ord.has(h.toAct) || !needsAction(s, h, h.toAct)) return false;
      } else if (h.first) {
        if (!teresina(h) || canBet(s, h).length < 2 || h.current !== 0 || Object.keys(h.acted).length > 0 || h.order.some(id => h.bets[id] !== 0))
          return false;
      } else if (h.redeal) {
        if (!italian(h) || h.street !== 0 || h.current !== 0 || canBet(s, h).length < 2 || h.order.some(id => needsAction(s, h, id)))
          return false;
      } else if (h.showdown) {
        if (h.order.some(id => needsAction(s, h, id))) return false;
        if (h.street < lastStreet(h) && canBet(s, h).length > 1) return false;
        if (!computePots(h).length) return false;
      }
    }
    const totalStack = sum(s.players.map(p => p.stack));
    const totalSpent = sum(s.players.map(p => p.spent));
    if (totalStack + potTotal !== totalSpent) return false;
    return true;
  } catch {
    return false;
  }
}

export function settle(nets) {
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
  const h = s.hand;
  const players = s.players.map(p => ({ id: p.id, name: p.name, stack: p.stack, spent: p.spent, out: p.out, net: p.stack + (h?.total[p.id] ?? 0) - p.spent }));
  return {
    session: s.session,
    players, nextId: s.nextId, dealer: s.dealer, nextDealer: s.nextDealer, lastBb: s.lastBb,
    mode: s.mode, vela: s.vela, buyin: s.buyin, ante: s.ante, sb: s.sb, bb: s.bb,
    handNo: s.handNo, hand: h, last: s.last, log: s.log,
    nextUp: h ? null : upcoming(s), legal: legal(s),
    pot: h ? sum(Object.values(h.total)) : 0,
    pots: h?.showdown ? computePots(h) : [],
    payments: settle(players),
  };
}
