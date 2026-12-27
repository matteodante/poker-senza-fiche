// Valori monetari in centesimi, formattazione e validazione condivise.
export const UNIT = 5; // passi da 5 centesimi
export const MINBET = 10; // fiche minima in italiana/Teresina
export const ANTE = 25;
export const BUYIN = 1000; // 10 € di default
export const MIN_BUYIN = 50; // 0,50 €
export const MAX_BUYIN = 100000; // 1.000 €
export const BUYIN_PRESETS = [500, 1000, 2000, 5000];
export const ANTE_PRESETS = [10, 25, 50, 100, 200, 500];
export const BLIND_PRESETS = [[10, 20], [25, 50], [50, 100], [100, 200], [200, 500]];
export const BET_PRESETS = [200, 500, 1000, 2000];

const fmtInt = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const fmtDec = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtEditInt = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 0, maximumFractionDigits: 0, useGrouping: false });
const fmtEditDec = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });

export const validAmount = (a, min = UNIT, max = MAX_BUYIN) =>
  Number.isSafeInteger(a) && a >= min && a <= max && a % UNIT === 0;

export const eur = (c, nbsp = false) =>
  (c % 100 ? fmtDec : fmtInt).format(c / 100) + (nbsp ? '\u00a0€' : ' €');

export const signed = (c, nbsp = true) =>
  (c > 0 ? '+' : c < 0 ? '−' : '') + eur(Math.abs(c), nbsp);

export const editEur = c => (c % 100 ? fmtEditDec : fmtEditInt).format(c / 100);

export function parseEur(v) {
  const t = String(v ?? '').trim().replace(/\s*€$/, '').replace(',', '.');
  if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(t)) return NaN;
  const [i, d = ''] = t.split('.');
  const cents = Number(i) * 100 + Number(d.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : NaN;
}
