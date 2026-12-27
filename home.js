import {createRoom} from './sync.js';
const $=q=>document.querySelector(q),read=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))??d}catch{return d}};
let mode='italiana';
function field(v=''){
  const n=$('#names').children.length;if(n>=8)return;const i=document.createElement('input');
  i.value=v;i.maxLength=18;i.autocomplete='off';i.placeholder=i.ariaLabel='Giocatore '+(n+1);$('#names').append(i);$('#more').hidden=n>=7;return i}
const last=read('psf:nomi',[]);(last.length>1?last:['','','','']).forEach(v=>field(v));
$('#more').onclick=()=>field().focus();
const pick=m=>{mode=m;document.querySelectorAll('[data-m]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.m===m))};
$('#modes').onclick=e=>e.target.dataset.m&&pick(e.target.dataset.m);pick('italiana');
$('#f').onsubmit=e=>{
  e.preventDefault();const names=[...$('#names').children].map(i=>i.value.trim()).filter(Boolean),b=$('.hot');
  if(names.length<2){$('#msg').textContent='Scrivi almeno due nomi.';return}
  try{const code=createRoom(names,mode);localStorage.setItem('psf:nomi',JSON.stringify(names));location.href='tavolo.html#'+code}
  catch(x){$('#msg').textContent=x.message}};
const old=read('psf:tavoli',[]);
if(old.length){$('#old').hidden=false;for(const t of old){const a=document.createElement('a'),s=document.createElement('small');a.href='tavolo.html#'+encodeURIComponent(t.code);a.textContent=t.names.join(', ');s.textContent='Ultima volta: '+new Date(t.t).toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long'});a.append(s);$('#list').append(a)}}
