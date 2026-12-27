import { UNIT, BUYIN_PRESETS, ANTE_PRESETS, BLIND_PRESETS, BET_PRESETS, eur as fmtEur, signed, editEur, parseEur } from './money.js';
import { forcedWinners, canPlay } from './engine.js';
import { Room, validCode, uid, readRoomList, STORE_PREFIX } from './sync.js';

const eur = c => fmtEur(c, true);
const esc = t => String(t).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

/* ---------- helper puri (esportati anche per i test) ---------- */
const CHIP_DENOMS = [1000, 500, 100, 50, 25, 10, 5];

export function coins(v, limit = 72) {
  const out = [];
  let rem = Math.max(0, Math.floor(v));
  for (const d of CHIP_DENOMS) {
    if (out.length >= limit || rem < d) continue;
    if (d === 50 && rem < 75 && rem % 10 === 5) continue;
    const n = Math.min(Math.floor(rem / d), limit - out.length);
    for (let i = 0; i < n; i++) out.push(d);
    rem -= n * d;
  }
  return out;
}

export function potShortcuts(pot, toCall, minAdd, maxAdd) {
  const base = pot + toCall;
  const round5 = x => Math.round(x / UNIT) * UNIT;
  const half = round5(base / 2), full = round5(base);
  const out = [];
  if (half >= minAdd && half <= maxAdd) out.push({ label: `½ piatto (${eur(half)})`, amount: half });
  if (full >= minAdd && full <= maxAdd && full !== half) out.push({ label: `Piatto (${eur(full)})`, amount: full });
  return out;
}

export function places(n, W, H) {
  const side = n < 3 ? 0 : n - 2;
  const L = n === 3 ? 1 : Math.ceil(side / 2), R = n === 3 ? 1 : side - L;
  const top = n !== 3;
  const compact = H < 380 || (n >= 7 && H < 500);
  const w = Math.min(106, Math.max(76, Math.floor(W * 0.28)));
  const centerW = Math.min(136, Math.max(92, W - 140));
  const topY = compact ? 30 : 38, botY = H - (compact ? 30 : 36);
  const out = [{ x: W / 2, y: botY, w: centerW, low: true }];
  const col = (k, x, up) => {
    const pad = compact ? 54 : 68;
    const span = Math.max(40, H - pad * 2);
    const each = span / k;
    for (let i = 0; i < k; i++) {
      const t = (i + 0.5) * each;
      out.push({ x, y: pad + (up ? span - t : t), w });
    }
  };
  if (L) col(L, w / 2 + 6, true);
  if (top) out.push({ x: W / 2, y: topY, w: centerW });
  if (R) col(R, W - w / 2 - 6, false);
  return { list: out, compact };
}

const LOW_CARD = { 2: 'dal 9', 3: 'dall’8', 4: 'dal 7', 5: 'dal 6', 6: 'dal 5', 7: 'dal 4', 8: 'dal 3' };
export function deckLabel(players) {
  const k = LOW_CARD[players.filter(canPlay).length];
  return k ? `Mazzo ${k} all’asso` : '';
}

export function resolveAutoPots(pots, wins, fromStep = 0) {
  let step = fromStep;
  while (step < pots.length) {
    const forced = forcedWinners(pots, wins, step);
    if (!forced) break;
    wins[step] = [...forced];
    step++;
  }
  return step;
}

/* ---------- controller pagina tavolo ---------- */
export function mountTable(env = {}) {
  const doc = env.document ?? globalThis.document;
  const win = env.window ?? globalThis;
  const loc = env.location ?? win.location;
  const safeGet = fn => { try { return fn(); } catch { return null; } };
  const lStore = env.localStorage !== undefined ? env.localStorage : safeGet(() => win.localStorage);
  const sStore = env.sessionStorage !== undefined ? env.sessionStorage : safeGet(() => win.sessionStorage);
  const nav = env.navigator !== undefined ? env.navigator : safeGet(() => win.navigator);
  const now = env.now ?? (() => Date.now());
  const createRoomClient = env.createRoomClient ?? ((c, opts) => new Room(c, opts));

  const $ = q => doc.querySelector(q);
  const cls = x => x > 0 ? 'up' : x < 0 ? 'down' : '';
  const code = loc.hash.slice(1);
  const store = {
    get(k, d) { try { return JSON.parse(lStore?.getItem(k)) ?? d; } catch { return d; } },
    set(k, v) { try { lStore?.setItem(k, JSON.stringify(v)); } catch {} },
  };

  let S = null, add = 0, step = 0, wins = [], resetArmed = false, tid, searchTimer, pos = {}, W = 0, H = 0;
  let room, asking = null, busy = false, suppressClick = false, turnChangedAt = 0, naming = Promise.resolve();
  const savedMe = store.get(STORE_PREFIX + 'io:' + code, 0);
  let me = Number.isSafeInteger(savedMe) ? savedMe : 0;
  let listed = '';

  const P = id => S.players.find(p => p.id === id);
  const names = ids => ids.map(id => esc(P(id).name)).join(' e ');
  const mode = () => S.hand ? S.hand.mode : S.mode;
  const ita = () => mode() === 'italiana';
  const ter = () => mode() === 'teresina';
  const tex = () => mode() === 'texana';

  function remember() {
    const list = S.players.map(p => p.name);
    if (listed === list.join()) return;
    listed = list.join();
    const cur = readRoomList(lStore);
    store.set(STORE_PREFIX + 'tavoli', [{ code, names: list, t: now() }, ...cur.filter(t => t.code !== code)].slice(0, 12));
  }

  function showErr(msg) {
    const active = $('#ask').open ? $('#ask .err') : $('#tav').open ? $('#tav .err') : null;
    if (active) { active.textContent = msg; return; }
    toast(msg);
  }

  function toast(t) {
    const e = $('#toast');
    e.textContent = t;
    clearTimeout(tid);
    let pop = false;
    try { e.hidePopover(); } catch {}
    try { e.showPopover(); pop = true; } catch { e.classList.add('show'); }
    tid = setTimeout(() => { if (pop) try { e.hidePopover(); } catch {} else e.classList.remove('show'); }, 2600);
  }

  function openLinkFallback(url) {
    asking = { kind: 'link' };
    const dlg = $('#ask');
    dlg.innerHTML = `<div class="sheet"><header><h2>Link del tavolo</h2><button class="quiet" data-close>Chiudi</button></header>
    <p class="note">Copia questo link e mandalo nel gruppo.</p>
    <div class="row"><input id="shareUrl" readonly value="${esc(url)}" aria-label="Link del tavolo"></div>
    <div class="row"><button class="hot" data-close>Fatto</button></div></div>`;
    if (!dlg.open) dlg.showModal();
    const inp = $('#shareUrl');
    inp?.focus?.(); inp?.select?.();
  }

  async function invite() {
    const url = loc.href;
    if (nav?.share) try { await nav.share({ title: 'Tavolo da poker', url }); return; } catch (e) { if (e.name === 'AbortError') return; }
    try { await nav.clipboard.writeText(url); toast('Link copiato: incollalo nel gruppo'); }
    catch { openLinkFallback(url); }
  }

  function newStep() {
    add = 0;
    wins = S.pots.map(() => []);
    step = resolveAutoPots(S.pots, wins, 0);
  }

  function share() {
    renderHub();
    if (S.hand?.showdown) { renderPot(); renderSeats(); }
    const seq = room.share({ add, step, wins });
    if (seq) try { sStore.setItem(STORE_PREFIX + 'seq', String(seq)); } catch {}
  }

  function useDraft(d) {
    if (!d || (S.pots.length && d.wins.length !== S.pots.length)) return;
    if (S.legal) add = S.legal.canRaise ? Math.max(0, Math.min(d.add, S.legal.maxTo - S.hand.current)) : 0;
    if (S.pots.length) {
      wins = d.wins.map((w, i) => w.filter(id => S.pots[i].eligible.includes(id)));
      const desired = Math.min(d.step, S.pots.length - 1);
      step = resolveAutoPots(S.pots, wins, 0);
      if (desired > step && wins.slice(0, desired).every(w => w.length)) step = resolveAutoPots(S.pots, wins, desired);
    }
  }

  function take(next) {
    if (!next) return;
    clearTimeout(searchTimer);
    if (S && next.id === S.id) {
      S.online = next.online; S.linked = next.linked; S.pending = next.pending;
      const k = JSON.stringify([add, step, wins]);
      if (next.draft !== S.draft) {
        S.draft = next.draft;
        if (next.draft) useDraft(next.draft);
        else if (S.legal) add = 0;
      }
      if (k !== JSON.stringify([add, step, wins])) {
        renderHub();
        if (S.hand?.showdown) { renderPot(); renderSeats(); }
      }
      renderOnline();
      return;
    }
    const old = S;
    if (!old || old.hand?.toAct !== next.hand?.toAct || old.hand?.street !== next.hand?.street
      || !!old.hand !== !!next.hand || old.hand?.showdown !== next.hand?.showdown
      || old.hand?.first !== next.hand?.first || old.hand?.redeal !== next.hand?.redeal) turnChangedAt = now();
    S = next;
    newStep();
    useDraft(next.draft);
    resetArmed = false;
    renderAll();
    if (old && next.rev === old.rev + 1) animate(old);
  }

  async function act(action, expectedId = S?.id, expectedActor = null) {
    if (action.type !== 'rename') await naming;
    if (!S || (expectedId && S.id !== expectedId)) return false;
    if (expectedActor !== null && S.legal?.id !== expectedActor) return false;
    if (['fold', 'call', 'raise'].includes(action.type) && now() - turnChangedAt < 350) return false;
    if (busy && action.type !== 'rename') return false;
    busy = true;
    try { room.act(action); return true; }
    catch (e) { showErr(e.message); return false; }
    finally { busy = false; }
  }

  function layout() {
    const c = win.getComputedStyle?.($('#probe'));
    const i = k => parseFloat(c?.['padding' + k]) || 0;
    const w = Math.min((win.innerWidth || 390) - i('Left') - i('Right'), 1000);
    const h = (win.innerHeight || 844) - i('Top') - i('Bottom') * 0.6;
    const land = w > h && h < 560;
    const st = $('#stage').style, hub = $('#hub').style;
    const PW = land ? Math.min(310, Math.floor(w * 0.48)) : Math.min(w, 600);
    const PH = land ? h : Math.min(236, Math.max(196, Math.floor(h * 0.38)));
    const full = land ? w : PW;
    st.width = full + 'px'; st.height = h + 'px'; st.top = i('Top') + 'px';
    W = land ? full - PW : full;
    H = land ? h : h - PH;
    hub.width = PW + 'px'; hub.height = PH + 'px';
    $('#table').style.width = W + 'px'; $('#table').style.height = H + 'px';
    $('#pot').style.width = Math.max(96, W - 216) + 'px';
  }

  function pile(v) {
    const cols = [];
    for (const d of coins(v, 72)) {
      const l = cols.at(-1);
      l && l.d === d && l.k < 6 ? l.k++ : cols.push({ d, k: 1 });
    }
    return `<div class="pile">${cols.slice(0, 12).map(c => `<div style="height:${24 + (c.k - 1) * 5}px">${Array.from({ length: c.k }, (_, i) => `<i class="chip v${c.d}" style="bottom:${i * 5}px"></i>`).join('')}</div>`).join('')}</div>`;
  }

  function seatHtml(p, q) {
    const h = S.hand, inHand = h && h.order.includes(p.id), folded = h?.folded[p.id], turn = h?.toAct === p.id;
    const pot = h?.showdown && S.pots[step];
    const can = pot && pot.eligible.includes(p.id), askFirst = h?.first && inHand && !folded;
    const won = (can && wins[step].includes(p.id)) || (!h && S.last?.winners.some(w => w.id === p.id));
    const gone = p.out || (h && (!inHand || folded || (pot && !can)));
    const bet = h && !h.showdown && h.bets[p.id] ? `<b class="bet">${coins(h.bets[p.id], 3).map(d => `<i class="chip v${d}"></i>`).join('')}${eur(h.bets[p.id])}</b>` : '';
    const re = !h && !p.out && p.stack < (tex() ? S.bb * 4 : S.ante * 8) ? `<button class="re" data-ask-rebuy="${p.id}" aria-label="Ricarica ${esc(p.name)}">Ricarica</button>` : '';
    const has = p.out ? 'in pausa' : folded ? 'fuori' : inHand && !p.stack ? 'all-in' : eur(p.stack);
    const tag = can || askFirst ? 'button' : 'div';
    return `<${tag} data-seat="${p.id}" class="seat ${q.low ? 'low' : ''} ${turn ? 'turn' : ''} ${gone ? 'gone' : ''} ${can || askFirst ? 'can' : ''} ${won ? 'won' : ''}" ${can ? `data-win="${p.id}" aria-pressed="${!!won}"` : askFirst ? `data-first="${p.id}"` : ''} style="left:${q.x}px;top:${q.y}px;width:${q.w}px"><span class="name">${esc(p.name)}</span><span class="has">${has}</span><span class="net ${cls(p.net)}">${p.net && !folded ? signed(p.net) : ''}</span>${p.id === (h ? S.dealer : S.nextUp) ? '<b class="d" title="Mazziere">D</b>' : ''}${bet}${re}</${tag}>`;
  }

  function renderOnline() {
    if (!S) return;
    $('#online').textContent = !S.linked ? 'Mi collego…' : S.pending ? 'Sincronizzo…' : S.online > 1 ? S.online + ' telefoni' : '';
  }

  function renderSeats() {
    const mine = Math.max(0, S.players.findIndex(p => p.id === me));
    const { list: pl, compact } = places(S.players.length, W, H);
    $('#stage').classList.toggle('compact', compact);
    const ps = S.players.map((_, i) => pl[(i - mine + pl.length) % pl.length]);
    pos = Object.fromEntries(S.players.map((p, i) => [p.id, ps[i]]));
    $('#seats').innerHTML = S.players.map((p, i) => seatHtml(p, ps[i])).join('');
  }

  const STREET = ['Carte coperte', 'Flop: 3 carte', 'Turn: quarta carta', 'River: ultima carta'];
  const SCOP = ['Prima scoperta', 'Seconda scoperta', 'Terza scoperta', 'Quarta scoperta', 'Vela scoperta'];

  function renderPot() {
    const h = S.hand;
    if (!h) {
      $('#pot').innerHTML = `<div class="potbox">${pile(S.last ? S.last.winners.reduce((t, w) => t + w.amount, 0) : 400)}</div>`;
      return;
    }
    const on = h.showdown ? 5 : ter() ? Math.min(5, h.street + 2) : [0, 3, 4, 5][h.street];
    const multi = h.showdown && S.pots.length > 1, p = S.pots[step], v = p ? p.amount : S.pot;
    const lbl = h.showdown ? (multi ? `Piatto ${step + 1} di ${S.pots.length}` : 'Piatto')
      : h.redeal ? 'Piatto' : ita() ? (h.street ? 'Dopo il cambio' : 'Prima del cambio') : ter() ? SCOP[h.street] : STREET[h.street];
    $('#pot').innerHTML = `<div class="potbox">${ita() ? '' : `<div class="cards">${[0, 1, 2, 3, 4].map(i => `<i class="${i < on ? 'on' : ''} ${ter() && !i ? 'back' : ''}"></i>`).join('')}${h.vela ? `<i class="vela on ${h.street === 4 || h.showdown ? '' : 'back'}"></i>` : ''}</div>`}<div class="lbl">${lbl}</div><div class="sum">${eur(v)}</div>${pile(v)}</div>`;
  }

  function between() {
    const ready = S.players.filter(canPlay).length > 1;
    const msg = S.last ? S.last.winners.map(w => `${esc(P(w.id).name)} prende ${eur(w.amount)}`).join('<br>') : 'Pronti?';
    return `${S.handNo ? `<h2>${msg}</h2>` : '<button data-invite>Manda il link agli altri</button>'}<button class="hot" data-act="start" data-doc="${S.id}" ${ready ? '' : 'disabled'}>${S.handNo ? 'Prossima mano' : 'Inizia'}</button><p>${S.nextUp ? `<b>Dà le carte ${esc(P(S.nextUp).name)}</b><br>` : ''}${!tex() ? `${ter() ? `Teresina ${S.vela ? 'con' : 'senza'} vela, invito` : 'Invito'} ${eur(S.ante)} a testa<br>${deckLabel(S.players)}` : `Texas, bui ${eur(S.sb)} e ${eur(S.bb)}`}</p><p class="tip">Tocca un nome per farlo mazziere, trascinalo su un altro per cambiare posto.</p>`;
  }

  function askFirstHtml() {
    const s = S.hand.street, v = S.hand.vela;
    if (s === 4) return `<h2>Girate la vela</h2><p>Vale per tutti: ognuno fa il punto migliore con 5 carte su 6.</p><p>Poi toccate sul tavolo chi ha le scoperte più forti: comincia l’ultimo giro.</p>`;
    return `<h2>Chi parla per primo?</h2><p>${s ? 'Date a ognuno un’altra carta scoperta' : (v ? 'Mettete la vela coperta al centro. ' : '') + 'Date a ognuno una carta coperta e una scoperta'}, poi toccate sul tavolo chi ha ${s ? 'le scoperte più forti' : 'la scoperta più alta'}.</p><p>${s ? 'Contano poker, tris, doppia coppia, coppia, poi la carta più alta. ' : ''}A pari carta vince il seme: cuori, quadri, fiori, picche.</p>`;
  }

  function redealHtml() {
    return `<h2>Nessuno apre</h2><button class="hot" data-act="redeal" data-doc="${S.id}">Ridate le carte</button><p>Il piatto resta e ognuno mette un altro invito da ${eur(S.ante)}.</p>`;
  }

  function bettingHtml() {
    const l = S.legal, cur = S.hand.current, it = ita(), open = it && !S.hand.street && !cur;
    const to = cur + add, ok = add > 0 && to >= l.minTo;
    const verb = to >= l.maxTo ? `All-in ${eur(l.maxTo)}` : cur ? `Rilancia di ${eur(add)}` : `${open ? 'Apri di' : 'Punta'} ${eur(add)}`;
    const ctx = `data-doc="${S.id}" data-actor="${l.id}"`;
    return `<h2>Tocca a ${esc(P(l.id).name)}</h2>
    <div class="row">${l.toCall ? `<button data-act="fold" ${ctx}>Lascia</button>` : ''}<button class="cream" data-act="call" ${ctx} ${add ? 'disabled' : ''}>${l.toCall ? 'Vedi ' + eur(l.toCall) : tex() ? 'Check' : 'Parola'}</button></div>` + (l.canRaise ? `
    <div class="tap"><button class="v10" data-add="10" aria-label="10 centesimi">10c</button><button class="v25" data-add="25" aria-label="25 centesimi">25c</button><button class="v50" data-add="50" aria-label="50 centesimi">50c</button><button class="v100" data-add="100" aria-label="1 euro">1€</button><button class="v500" data-add="500" aria-label="5 euro">5€</button><button class="all" data-add="all">All-in</button></div>
    ${add ? `<div class="row"><button class="x" id="clear">Togli</button><button class="alt" id="customBet">Altro €</button><button class="hot" id="raise" ${ctx} ${ok ? '' : 'disabled'}>${ok ? verb : 'Minimo ' + eur(l.minTo - cur)}</button></div>` : `<div class="row betbar"><p class="hint">${open ? 'Per aprire: coppia di J o meglio' : it && S.hand.street && !cur && !Object.keys(S.hand.acted).length ? 'Prima cambiate le carte' : `Tocca le fiche per ${cur ? 'rilanciare' : 'puntare'}`}</p><button class="alt" id="customBet">Altro €</button></div>`}` : '');
  }

  function showdownHtml() {
    const w = wins[step] ?? [];
    const prompt = ita() ? (S.hand.street < 1 ? 'Cambiate le carte, poi toccate' : 'Toccate')
      : S.hand.street < (S.hand.vela ? 4 : 3) ? (ter() ? (S.hand.vela ? (S.hand.street < 3 ? 'Date le carte che mancano, girate la vela e toccate' : 'Girate la vela, poi toccate') : 'Date le carte che mancano, poi toccate') : 'Girate le carte che mancano, poi toccate') : 'Toccate';
    return `<h2>Chi vince?</h2><p>${prompt} il nome di chi vince.${!tex() ? ' Il colore batte il full.' : ' Se è pari, più nomi.'}</p>
    <button class="hot" id="award" ${w.length ? '' : 'disabled'}>${w.length ? (w.length > 1 ? 'Dividi tra ' : 'Vince ') + names(w) : 'Tocca un nome'}</button>`;
  }

  function renderHub() {
    const h = S.hand;
    $('#undo').disabled = !S.canUndo;
    $('#hub').innerHTML = `<div class="ctl">${h ? (h.showdown ? showdownHtml() : h.redeal ? redealHtml() : h.first ? askFirstHtml() : bettingHtml()) : between()}</div>`;
  }

  function askContextValid() {
    if (!asking || !S) return false;
    if (asking.kind === 'link') return true;
    if (asking.session !== S.session) return false;
    if (asking.kind === 'bet') return asking.docId === S.id && !!S.legal?.canRaise;
    if (asking.kind === 'rebuy') {
      const p = P(asking.id);
      if (!p || p.name !== asking.name || p.stack !== asking.stack || p.spent !== asking.spent) return false;
      return !(S.hand?.order.includes(asking.id) && !S.hand.folded[asking.id]);
    }
    if (S.hand) return false;
    if (asking.kind === 'buyin') return S.buyin === asking.val;
    if (asking.kind === 'ante') return S.ante === asking.val;
    if (asking.kind === 'blinds') return `${S.sb}/${S.bb}` === asking.val;
    return false;
  }

  function renderDialogs() {
    if ($('#conti').open) conti();
    if ($('#tav').open) {
      if (doc.activeElement?.closest?.('#tav input')) syncTavDisabled();
      else tav();
    }
    if ($('#ask').open && asking && !askContextValid()) {
      $('#ask').close();
      asking = null;
    }
  }

  function renderAll() {
    cancelDrag();
    if (!S) return;
    remember(); layout(); renderOnline(); renderSeats(); renderPot(); renderHub(); renderDialogs();
  }

  /* ---------- scambio posti con pointer capture ---------- */
  let drag = null;
  function cancelDrag() {
    if (!drag) return;
    const { el, p } = drag;
    drag = null;
    try { el.releasePointerCapture?.(p); } catch {}
  }
  function lift() {
    if (!drag || drag.on) return;
    drag.on = true;
    try { drag.el.setPointerCapture?.(drag.p); } catch {}
    doc.querySelectorAll('.seat').forEach(e => e.classList.add(e === drag.el ? 'drag' : 'drop'));
    moveDrag();
  }
  function moveDrag() {
    const { el, dx, dy, id } = drag;
    el.style.transform = `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) scale(1.06)`;
    const x = pos[id].x + dx, y = pos[id].y + dy;
    const near = S.players.filter(p => p.id !== id).map(p => ({ id: p.id, d: Math.hypot(pos[p.id].x - x, pos[p.id].y - y) })).sort((a, b) => a.d - b.d)[0];
    drag.to = near && near.d < 75 ? near.id : null;
    doc.querySelectorAll('.seat.drop').forEach(e => {
      const k = +e.dataset.seat, on = k === drag.to;
      e.classList.toggle('over', on);
      e.style.transform = on ? `translate(calc(-50% + ${pos[id].x - pos[k].x}px),calc(-50% + ${pos[id].y - pos[k].y}px))` : 'translate(-50%,-50%)';
    });
  }
  doc.addEventListener('pointerdown', e => {
    const el = e.target.closest?.('.seat');
    if (!el || e.target.closest?.('.re') || !e.isPrimary || !S) return;
    const cur = drag = { el, id: +el.dataset.seat, p: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0, on: false, to: null, t: now() };
    if (!S.hand) setTimeout(() => { if (drag === cur) lift(); }, 300);
  });
  doc.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.p) return;
    drag.dx = e.clientX - drag.x; drag.dy = e.clientY - drag.y;
    const far = Math.hypot(drag.dx, drag.dy);
    if (S.hand) { if (far > 30) { cancelDrag(); suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); toast('Finite la mano, poi potete cambiare posto'); } return; }
    if (!drag.on && far > 10) lift();
    if (drag.on) moveDrag();
  });
  async function endDrag(e, commit) {
    if (!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.p)) return;
    const { on, to, id, dx, dy, t: t0 } = drag;
    cancelDrag();
    if (on || !commit) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 0); }
    if (commit && !S.hand && !on && Math.hypot(dx, dy) < 10 && now() - t0 < 600) {
      renderSeats();
      if (id !== S.nextUp) act({ type: 'dealer', id });
      return;
    }
    if (!on) return;
    if (commit && to && await act({ type: 'swap', id, other: to })) toast(`${P(id).name} e ${P(to).name}: posto scambiato`);
    else renderSeats();
  }
  doc.addEventListener('pointerup', e => endDrag(e, true));
  doc.addEventListener('pointercancel', e => endDrag(e, false));
  doc.addEventListener('lostpointercapture', e => endDrag(e, false));
  win.addEventListener?.('blur', () => endDrag(null, false));
  doc.addEventListener('contextmenu', e => { if (e.target.closest?.('.seat')) e.preventDefault(); });

  /* ---------- animazione fiche ---------- */
  function animate(old) {
    if (win.matchMedia?.('(prefers-reduced-motion:reduce)').matches) return;
    const mid = { x: W / 2, y: H / 2 }, a = old.hand, b = S.hand;
    if (b && (a || S.handNo > old.handNo)) for (const id of b.order) { const d = b.total[id] - (a?.total[id] ?? 0); if (d > 0 && pos[id]) fly(pos[id], mid, d); }
    if (a && !b && S.last?.no === S.handNo && S.handNo === old.handNo) for (const w of S.last.winners) if (pos[w.id]) fly(mid, pos[w.id], w.amount);
  }
  function fly(f, t, v) {
    if (!doc.createElement) return;
    coins(v, 10).forEach((d, i) => {
      const e = doc.createElement('i'); e.className = 'chip fly v' + d; $('#table').append(e);
      const at = (p, j) => `translate(${p.x - 14 + j}px,${p.y - 14 + j / 2}px)`, j = (i % 4) * 7 - 10;
      e.animate?.([{ transform: at(f, 0) }, { transform: at(t, j), opacity: 1, offset: 0.85 }, { transform: at(t, j), opacity: 0 }],
        { duration: 520, delay: i * 35, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'both' })?.finished?.finally(() => e.remove());
    });
  }

  /* ---------- fogli Conti, Tavolo e Scegli importo ---------- */
  function conti() {
    $('#conti').innerHTML = `<div class="sheet"><header><h2>Conti</h2><button class="quiet" data-close>Chiudi</button></header>
    <table><tr><th>Giocatore</th><th>Messi</th><th>Fiche</th><th>Guadagno</th></tr>${[...S.players].sort((a, b) => b.net - a.net).map(p => `<tr><td>${esc(p.name)}</td><td>${eur(p.spent)}</td><td>${eur(p.net + p.spent)}</td><td class="${cls(p.net)}"><b>${signed(p.net)}</b></td></tr>`).join('')}</table>
    ${S.hand ? '<p class="note">Le puntate della mano in corso contano ancora per chi le ha fatte.</p>' : ''}
    <h3>Per chiudere la serata</h3>${S.payments.length ? `<table>${S.payments.map(p => `<tr><td>${esc(P(p.from).name)} dà a ${esc(P(p.to).name)}</td><td><b>${eur(p.amount)}</b></td></tr>`).join('')}</table>` : '<p class="note">Siete tutti pari.</p>'}
    <h3>Ultime giocate</h3><ul class="log">${S.log.slice(0, 40).map(t => `<li>${esc(t)}</li>`).join('') || '<li>Ancora nessuna.</li>'}</ul></div>`;
  }

  function syncTavDisabled() {
    $('#tav').querySelectorAll?.('[data-nohand]')?.forEach(el => { el.disabled = !!S.hand; });
    const addBtn = $('#addBtn');
    if (addBtn) {
      addBtn.dataset.amount = String(S.buyin);
      addBtn.textContent = `Aggiungi, ${eur(S.buyin)}`;
    }
  }

  function tav() {
    const d = S.hand ? 'disabled' : '';
    const customB = !BUYIN_PRESETS.includes(S.buyin);
    const customA = !ANTE_PRESETS.includes(S.ante);
    const customBl = !BLIND_PRESETS.some(([a, b]) => a === S.sb && b === S.bb);
    $('#tav').innerHTML = `<div class="sheet"><header><h2>Tavolo</h2><button class="quiet" data-close>Chiudi</button></header>
    <p class="err" role="alert"></p>
    ${S.hand ? '<p class="note">Per cambiare gioco, posti e puntate minime finite prima la mano.</p>' : ''}
    <div class="row"><button data-invite>Manda il link</button><button data-home>Altri tavoli</button></div>
    <h3>Tipo di poker</h3><div class="row"><button data-nohand data-mode="italiana" aria-pressed="${S.mode === 'italiana'}" ${d}>All’italiana</button><button data-nohand data-mode="teresina" aria-pressed="${S.mode === 'teresina'}" ${d}>Teresina</button><button data-nohand data-mode="texana" aria-pressed="${S.mode === 'texana'}" ${d}>Texas Hold’em</button></div>
    ${S.mode === 'teresina' ? `<h3>Vela</h3><div class="row"><button data-nohand data-vela="1" aria-pressed="${S.vela}" ${d}>Con la vela</button><button data-nohand data-vela="0" aria-pressed="${!S.vela}" ${d}>Senza vela</button></div>` : ''}
    <h3>Chi sei? Il tuo posto va in basso</h3><div class="row who4"><button data-me="0" aria-pressed="${!S.players.some(p => p.id === me)}">Nessuno in particolare</button>${S.players.map(p => `<button data-me="${p.id}" aria-pressed="${p.id === me}">${esc(p.name)}</button>`).join('')}</div>
    ${S.players.map(p => {
      const inH = S.hand?.order.includes(p.id) && !S.hand.folded[p.id];
      return `<h3><label for="n${p.id}">Giocatore, ${eur(p.spent)} messi</label></h3><input id="n${p.id}" data-name="${p.id}" value="${esc(p.name)}" maxlength="18" autocomplete="off">
      <div class="row"><button data-ask-rebuy="${p.id}" ${inH ? 'disabled' : ''}>Ricarica</button><button data-nohand data-act="dealer" data-id="${p.id}" aria-pressed="${(S.hand ? S.dealer : S.nextUp) === p.id}" ${d}>Mazziere</button><button data-nohand data-act="sit" data-id="${p.id}" ${d}>${p.out ? 'Torna a giocare' : 'Metti in pausa'}</button>${p.stack === p.spent && !S.hand ? `<button data-nohand data-act="remove" data-id="${p.id}">Togli</button>` : ''}</div>`;
    }).join('')}
    <h3>Aggiungi giocatore</h3><form class="row" id="add"><input data-nohand name="name" placeholder="Nome" aria-label="Nome" maxlength="18" autocomplete="off" ${d}><button id="addBtn" data-nohand data-amount="${S.buyin}" ${d}>Aggiungi, ${eur(S.buyin)}</button></form>
    <h3>Entrata predefinita</h3><div class="row wrap">${BUYIN_PRESETS.map(v => `<button data-nohand data-buyin="${v}" aria-pressed="${S.buyin === v}" ${d}>${eur(v)}</button>`).join('')}<button data-nohand id="customBuyinBtn" aria-pressed="${customB}" ${d}>${customB ? eur(S.buyin) : 'Altro'}</button></div>
    ${S.mode !== 'texana' ? `<h3>Invito a testa</h3><div class="row wrap">${ANTE_PRESETS.map(a => `<button data-nohand data-ante="${a}" aria-pressed="${S.ante === a}" ${d}>${eur(a)}</button>`).join('')}<button data-nohand id="customAnteBtn" aria-pressed="${customA}" ${d}>${customA ? eur(S.ante) : 'Altro'}</button></div>`
      : `<h3>Bui</h3><div class="row wrap">${BLIND_PRESETS.map(([a, b]) => `<button data-nohand data-sb="${a}" data-bb="${b}" aria-pressed="${S.sb === a && S.bb === b}" ${d}>${editEur(a)} / ${eur(b)}</button>`).join('')}<button data-nohand id="customBlindsBtn" aria-pressed="${customBl}" ${d}>${customBl ? `${editEur(S.sb)} / ${eur(S.bb)}` : 'Altro'}</button></div>`}
    <h3>Nuova partita</h3><div class="row"><button id="reset">${resetArmed ? 'Tocca ancora per azzerare tutto' : 'Azzera e ricomincia'}</button></div></div>`;
  }

  function openAmountSheet({ title, note, extra = '', value = '', placeholder = 'Importo in € (es. 15)', submitLabel = 'Conferma', blinds = null }) {
    const form = blinds
      ? `<form id="askForm"><div class="row"><input name="sb" type="text" inputmode="decimal" value="${esc(blinds.sb)}" placeholder="Piccolo €" aria-label="Piccolo buio in euro" autocomplete="off"><input name="bb" type="text" inputmode="decimal" value="${esc(blinds.bb)}" placeholder="Grande €" aria-label="Grande buio in euro" autocomplete="off"></div><div class="row"><button class="hot">${submitLabel}</button></div></form>`
      : `<form class="row" id="askForm"><input name="amount" type="text" inputmode="decimal" value="${esc(value)}" placeholder="${placeholder}" aria-label="Importo in euro" autocomplete="off"><button class="hot">${submitLabel}</button></form>`;
    const dlg = $('#ask');
    dlg.innerHTML = `<div class="sheet"><header><h2>${title}</h2><button class="quiet" data-close>Chiudi</button></header>
    <p class="note">${note}</p>${extra}${extra ? '<h3>Altro importo</h3>' : ''}${form}<p class="err" role="alert"></p></div>`;
    if (!dlg.open) dlg.showModal();
  }

  function ask(kind, id) {
    if (kind === 'rebuy') {
      const p = P(id); if (!p) return;
      asking = { kind, id, session: S.session, docId: S.id, name: p.name, stack: p.stack, spent: p.spent };
      const presets = [...new Set([...BUYIN_PRESETS, S.buyin])].sort((a, b) => a - b);
      openAmountSheet({
        title: `Ricarica ${esc(p.name)}`,
        note: `Scegli l’importo da aggiungere alle sue fiche (${eur(p.stack)} adesso).`,
        extra: `<div class="row wrap">${presets.map(v => `<button class="${v === S.buyin ? 'hot' : ''}" data-pick="${v}">+${eur(v)}</button>`).join('')}</div>`,
        submitLabel: 'Ricarica',
      });
    } else if (kind === 'bet') {
      const l = S.legal; if (!l?.canRaise) return;
      const cur = S.hand.current, minAdd = l.minTo - cur, maxAdd = l.maxTo - cur;
      asking = { kind, session: S.session, docId: S.id, actor: l.id };
      const shorts = potShortcuts(S.pot, l.toCall, minAdd, maxAdd);
      openAmountSheet({
        title: cur ? 'Di quanto rilanci?' : ita() && !S.hand.street ? 'Di quanto apri?' : 'Quanto punti?',
        note: `${cur ? `Puntata attuale ${eur(cur)} · ` : ''}Minimo ${eur(minAdd)} · Massimo ${eur(maxAdd)}`,
        extra: `<div class="row wrap">${BET_PRESETS.map(v => `<button data-pick="${v}" ${v < minAdd || v > maxAdd ? 'disabled' : ''}>${eur(v)}</button>`).join('')}</div>
        <div class="row wrap">${shorts.map(s => `<button data-pick="${s.amount}">${s.label}</button>`).join('')}<button class="hot" data-pick="${maxAdd}">All-in (${eur(l.maxTo)})</button></div>`,
        value: add ? editEur(add) : '',
        placeholder: 'Importo in € (es. 7,50)',
        submitLabel: cur ? 'Rilancia' : 'Punta',
      });
    } else if (kind === 'buyin' || kind === 'ante') {
      const isB = kind === 'buyin';
      asking = { kind, session: S.session, docId: S.id, val: isB ? S.buyin : S.ante };
      openAmountSheet({
        title: isB ? 'Entrata predefinita' : 'Invito a testa',
        note: `Importo in euro (passi di 5 centesimi${isB ? ', minimo 0,50 €' : ''}).`,
        value: editEur(asking.val),
        submitLabel: 'Salva',
      });
    } else if (kind === 'blinds') {
      asking = { kind, session: S.session, docId: S.id, val: `${S.sb}/${S.bb}` };
      openAmountSheet({
        title: 'Bui',
        note: 'Piccolo buio e grande buio in euro (passi di 5 centesimi).',
        blinds: { sb: editEur(S.sb), bb: editEur(S.bb) },
        submitLabel: 'Salva',
      });
    }
  }

  async function submitAsk(val, sbVal) {
    if (!asking) return;
    if (!askContextValid()) { $('#ask').close(); asking = null; toast('Il tavolo è cambiato: riprova'); return; }
    const { kind, id, docId, actor } = asking;
    let ok = false;
    if (kind === 'rebuy') ok = await act({ type: 'rebuy', id, amount: val }, S.id);
    else if (kind === 'bet') ok = await act({ type: 'raise', to: S.hand.current + val }, docId, actor);
    else if (kind === 'buyin') ok = await act({ type: 'buyin', buyin: val }, S.id);
    else if (kind === 'ante') ok = await act({ type: 'ante', ante: val }, S.id);
    else if (kind === 'blinds') ok = await act({ type: 'blinds', sb: sbVal, bb: val }, S.id);
    if (ok) { $('#ask').close(); asking = null; if ($('#tav').open) tav(); }
  }

  $('#ask').addEventListener('close', () => { asking = null; });

  doc.addEventListener('click', async e => {
    if (suppressClick) return;
    const b = e.target.closest?.('button');
    if (!b) { if (e.target.matches?.('dialog')) e.target.close(); return; }
    if (!S && !('home' in b.dataset)) return;
    doc.querySelectorAll('dialog .err').forEach(el => { el.textContent = ''; });
    const d = b.dataset;
    if ('invite' in d) invite();
    else if ('home' in d) loc.href = './';
    else if (d.act) {
      const a = { type: d.act };
      if (d.id) a.id = +d.id;
      await act(a, d.doc || S.id, d.actor ? +d.actor : null);
    } else if (d.askRebuy) ask('rebuy', +d.askRebuy);
    else if (b.id === 'customBet') ask('bet');
    else if (b.id === 'customBuyinBtn') ask('buyin');
    else if (b.id === 'customAnteBtn') ask('ante');
    else if (b.id === 'customBlindsBtn') ask('blinds');
    else if (d.pick) await submitAsk(+d.pick);
    else if (d.add) { const max = S.legal.maxTo - S.hand.current; add = d.add === 'all' ? max : Math.min(max, add + +d.add); share(); }
    else if (b.id === 'clear') { add = 0; share(); }
    else if (b.id === 'raise') act({ type: 'raise', to: S.hand.current + add }, d.doc || S.id, d.actor ? +d.actor : null);
    else if (d.first) act({ type: 'first', id: +d.first });
    else if (d.win) {
      const w = wins[step], id = +d.win, i = w.indexOf(id);
      i < 0 ? w.push(id) : w.splice(i, 1);
      for (let j = step + 1; j < wins.length; j++) wins[j] = [];
      share();
    } else if (b.id === 'award') {
      const prevStep = step;
      const next = resolveAutoPots(S.pots, wins, step + 1);
      if (next < S.pots.length) { step = next; share(); }
      else if (!await act({ type: 'award', winners: wins })) { step = prevStep; renderHub(); }
    } else if (b.id === 'undo') {
      const hasPicked = S.hand?.showdown && wins.some((w, i) => w.length && !forcedWinners(S.pots, wins, i));
      if (hasPicked) { newStep(); share(); } else act({ type: 'undo' });
    } else if (d.mode) act({ type: 'mode', mode: d.mode });
    else if (d.vela) act({ type: 'vela', on: d.vela === '1' });
    else if (d.buyin) act({ type: 'buyin', buyin: +d.buyin });
    else if (d.ante) act({ type: 'ante', ante: +d.ante });
    else if (d.sb) act({ type: 'blinds', sb: +d.sb, bb: +d.bb });
    else if (d.me) { me = +d.me; store.set(STORE_PREFIX + 'io:' + code, me); renderSeats(); if ($('#tav').open) tav(); }
    else if (b.id === 'openConti') { conti(); $('#conti').showModal(); }
    else if (b.id === 'openTav') { resetArmed = false; tav(); $('#tav').showModal(); }
    else if ('close' in d) b.closest('dialog').close();
    else if (b.id === 'reset') {
      if (!resetArmed) { resetArmed = true; b.textContent = 'Tocca ancora per azzerare tutto'; }
      else if (await act({ type: 'reset' })) $('#tav').close();
    }
  });

  doc.addEventListener('change', e => {
    if (e.target.dataset?.name) naming = act({ type: 'rename', id: +e.target.dataset.name, name: e.target.value });
  });
  doc.addEventListener('submit', async e => {
    e.preventDefault();
    doc.querySelectorAll('dialog .err').forEach(el => { el.textContent = ''; });
    const f = new FormData(e.target);
    if (e.target.id === 'askForm') {
      if (asking?.kind === 'blinds') {
        const sb = parseEur(f.get('sb')), bb = parseEur(f.get('bb'));
        if (!Number.isSafeInteger(sb) || !Number.isSafeInteger(bb)) return showErr('Scrivi due importi validi in euro');
        return submitAsk(bb, sb);
      }
      const v = parseEur(f.get('amount'));
      if (!Number.isSafeInteger(v) || v <= 0) return showErr('Scrivi un importo valido in euro');
      return submitAsk(v);
    }
    const addBtn = $('#addBtn');
    const amount = addBtn?.dataset?.amount ? +addBtn.dataset.amount : S.buyin;
    if (await act({ type: 'add', name: f.get('name'), amount })) { doc.activeElement?.blur?.(); tav(); }
  });

  win.addEventListener?.('resize', () => { if (!S) return; layout(); renderSeats(); });
  win.addEventListener?.('orientationchange', () => setTimeout(() => { if (!S) return; layout(); renderSeats(); }, 250));

  let lock;
  async function awake() { try { if (!lock || lock.released) lock = await nav?.wakeLock?.request('screen'); } catch {} }
  let hid = 0;
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) { hid = now(); return; }
    if (now() - hid > 1500) room?.wake();
    awake();
  });
  win.addEventListener?.('online', () => room?.wake());
  win.addEventListener?.('hashchange', () => loc.reload?.());
  doc.addEventListener('pointerdown', awake);
  awake();

  const notice = t => { layout(); $('#hub').innerHTML = `<div class="ctl"><h2>${esc(t)}</h2><button data-home>Torna all’inizio</button></div>`; };
  if (!validCode(code)) { notice('Link incompleto: fattelo rimandare'); return null; }
  notice('Cerco il tavolo…');
  searchTimer = setTimeout(() => { if (!S) notice('Non trovo il tavolo. Chi l’ha creato deve riaprirlo un momento.'); }, 9000);

  let by, seq;
  try {
    sStore.by ??= uid();
    by = sStore.by;
    seq = Math.max(now(), (Number(sStore.getItem(STORE_PREFIX + 'seq')) || 0) + 1);
  } catch {}

  room = createRoomClient(code, {
    by, seq, store: lStore,
    lost: dropped => toast(dropped?.length
      ? `Mossa annullata da un altro telefono (${dropped.join(', ')}): controlla il tavolo`
      : 'Avete giocato insieme: vale la mossa dell’altro, controlla il tavolo'),
    storageError: () => toast('Memoria del browser piena: impossibile salvare in locale'),
    change: take,
  });
  room.start?.catch?.(err => notice(err?.message || 'Questo browser è troppo vecchio: aggiornalo'));
  room.emit();
  return { room, ask, submitAsk, getState: () => S, getAdd: () => add, getWins: () => wins, getStep: () => step, getAsking: () => asking };
}

if (typeof document !== 'undefined') mountTable();
