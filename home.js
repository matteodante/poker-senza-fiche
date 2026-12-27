import { createRoom, readRoomList, STORE_PREFIX } from './sync.js';
import { BUYIN, MIN_BUYIN, BUYIN_PRESETS, validAmount, editEur, parseEur } from './money.js';

const $ = q => document.querySelector(q);
const lStore = (() => { try { return localStorage; } catch { return null; } })();
const readJson = (k, fallback) => { try { return JSON.parse(lStore?.getItem(k)) ?? fallback; } catch { return fallback; } };

let mode = 'italiana';
const savedBuyin = readJson(STORE_PREFIX + 'buyin', BUYIN);
let buyin = validAmount(savedBuyin, MIN_BUYIN) ? savedBuyin : BUYIN;

function field(v = '') {
  const n = $('#names').children.length;
  if (n >= 8) return;
  const i = document.createElement('input');
  i.value = v; i.maxLength = 18; i.autocomplete = 'off';
  i.placeholder = i.ariaLabel = 'Giocatore ' + (n + 1);
  $('#names').append(i);
  $('#more').hidden = n >= 7;
  return i;
}

const rawNames = readJson(STORE_PREFIX + 'nomi', []);
const lastNames = Array.isArray(rawNames) ? rawNames.filter(n => typeof n === 'string').slice(0, 8) : [];
(lastNames.length > 1 ? lastNames : ['', '', '', '']).forEach(v => field(v));
$('#more').onclick = () => field()?.focus();

const pickMode = m => {
  mode = m;
  document.querySelectorAll('[data-m]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.m === m)));
};
$('#modes').onclick = e => e.target.dataset.m && pickMode(e.target.dataset.m);
pickMode('italiana');

const custom = $('#customBuyin');
const pickBuyin = v => {
  const isCustom = v === 'custom' || !BUYIN_PRESETS.includes(+v);
  document.querySelectorAll('[data-b]').forEach(b =>
    b.setAttribute('aria-pressed', String(isCustom ? b.dataset.b === 'custom' : b.dataset.b === String(v))));
  custom.hidden = !isCustom;
  if (!isCustom) buyin = +v;
  else if (v === 'custom') custom.focus();
  else custom.value = editEur(+v);
};
$('#buyins').onclick = e => e.target.dataset.b && pickBuyin(e.target.dataset.b);
pickBuyin(buyin);

$('#f').onsubmit = e => {
  e.preventDefault();
  $('#msg').textContent = '';
  const names = [...$('#names').children].map(i => i.value.trim()).filter(Boolean);
  if (names.length < 2) { $('#msg').textContent = 'Scrivi almeno due nomi.'; return; }
  const amt = custom.hidden ? buyin : parseEur(custom.value);
  if (!validAmount(amt, MIN_BUYIN)) {
    $('#msg').textContent = 'Scrivi un’entrata valida (da 0,50 € a 1.000 €, a passi di 5 centesimi).';
    return;
  }
  try {
    const code = createRoom(names, mode, lStore, { buyin: amt });
    try {
      lStore?.setItem(STORE_PREFIX + 'nomi', JSON.stringify(names));
      lStore?.setItem(STORE_PREFIX + 'buyin', JSON.stringify(amt));
    } catch {}
    location.href = 'tavolo.html#' + code;
  } catch (x) {
    $('#msg').textContent = x.message;
  }
};

const old = readRoomList(lStore);
if (old.length) {
  $('#old').hidden = false;
  for (const t of old) {
    const a = document.createElement('a'), s = document.createElement('small');
    a.href = 'tavolo.html#' + encodeURIComponent(t.code);
    a.textContent = t.names.join(', ');
    s.textContent = 'Ultima volta: ' + new Date(t.t).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
    a.append(s);
    $('#list').append(a);
  }
}
