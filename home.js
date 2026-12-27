import {createRoom} from './sync.js';
const $=q=>document.querySelector(q),read=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))??d}catch{return d}};
const parseEur=v=>{const t=String(v??'').trim().replace(/\s*€$/,'').replace(',','.');return /^\d+(?:\.\d{1,2})?$/.test(t)?Math.round(Number(t)*100):NaN};
let mode='italiana',buyin=read('psf:buyin',1000);
const PRESETS=[500,1000,2000,5000];
if(!Number.isInteger(buyin)||buyin<50||buyin>100000||buyin%5)buyin=1000;
function field(v=''){
  const n=$('#names').children.length;if(n>=8)return;const i=document.createElement('input');
  i.value=v;i.maxLength=18;i.autocomplete='off';i.placeholder=i.ariaLabel='Giocatore '+(n+1);$('#names').append(i);$('#more').hidden=n>=7;return i}
const last=read('psf:nomi',[]);(last.length>1?last:['','','','']).forEach(v=>field(v));
$('#more').onclick=()=>field().focus();
const pick=m=>{mode=m;document.querySelectorAll('[data-m]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.m===m))};
$('#modes').onclick=e=>e.target.dataset.m&&pick(e.target.dataset.m);pick('italiana');
const custom=$('#customBuyin');
const pickBuyin=v=>{
  const isCustom=v==='custom'||!PRESETS.includes(+v);
  document.querySelectorAll('[data-b]').forEach(b=>b.setAttribute('aria-pressed',isCustom?b.dataset.b==='custom':b.dataset.b===String(v)));
  custom.hidden=!isCustom;
  if(!isCustom)buyin=+v;
  else if(v==='custom'){custom.focus()}
  else custom.value=(v/100).toLocaleString('it-IT',{minimumFractionDigits:v%100?2:0,maximumFractionDigits:2});
};
$('#buyins').onclick=e=>e.target.dataset.b&&pickBuyin(e.target.dataset.b);
pickBuyin(buyin);
$('#f').onsubmit=e=>{
  e.preventDefault();const names=[...$('#names').children].map(i=>i.value.trim()).filter(Boolean);
  if(names.length<2){$('#msg').textContent='Scrivi almeno due nomi.';return}
  const amt=custom.hidden?buyin:parseEur(custom.value);
  if(!Number.isInteger(amt)||amt<50||amt>100000||amt%5){$('#msg').textContent='Scrivi un’entrata valida (da 0,50 € a 1.000 €, a passi di 5 centesimi).';return}
  try{
    const code=createRoom(names,mode,localStorage,{buyin:amt});
    try{localStorage.setItem('psf:nomi',JSON.stringify(names));localStorage.setItem('psf:buyin',JSON.stringify(amt))}catch{}
    location.href='tavolo.html#'+code;
  }catch(x){$('#msg').textContent=x.message}};
const old=read('psf:tavoli',[]);
if(old.length){$('#old').hidden=false;for(const t of old){const a=document.createElement('a'),s=document.createElement('small');a.href='tavolo.html#'+encodeURIComponent(t.code);a.textContent=t.names.join(', ');s.textContent='Ultima volta: '+new Date(t.t).toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long'});a.append(s);$('#list').append(a)}}
