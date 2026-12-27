const $=q=>document.querySelector(q);
const esc=t=>String(t).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const eur=x=>(x/100).toLocaleString('it-IT',{minimumFractionDigits:x%100?2:0,maximumFractionDigits:2})+'\u00a0€';
const signed=x=>(x>0?'+':x<0?'−':'')+eur(Math.abs(x));
const cls=x=>x>0?'up':x<0?'down':'';
const names=ids=>ids.map(id=>esc(P(id).name)).join(' e ');
const parseEur=v=>{const t=String(v??'').trim().replace(/\s*€$/,'').replace(',','.');return /^\d+(?:\.\d{1,2})?$/.test(t)?Math.round(Number(t)*100):NaN};
let S=null,add=0,step=0,wins=[],naming,resetArmed=false,tid,pos={},W=0,H=0,asking=null; // W e H: misure del tavolo
const code=location.hash.slice(1);
let room,changed=0;
const store={get(k,d){try{return JSON.parse(localStorage.getItem(k))??d}catch{return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch{}}};
let me=store.get('psf:io:'+code,0); // chi usa questo telefono, 0 = nessuno
let listed='';
function remember(){ // per ritrovare il tavolo dalla pagina iniziale
  const names=S.players.map(p=>p.name);if(listed===names.join())return;listed=names.join();
  store.set('psf:tavoli',[{code,names,t:Date.now()},...store.get('psf:tavoli',[]).filter(t=>t.code!==code)].slice(0,12))}
async function invite(){
  const url=location.href;
  if(navigator.share)try{await navigator.share({title:'Tavolo da poker',url});return}catch(e){if(e.name==='AbortError')return}
  try{await navigator.clipboard.writeText(url);toast('Link copiato: incollalo nel gruppo')}catch{toast(url)}}
const P=id=>S.players.find(p=>p.id===id);

function toast(t){
  const e=$('#toast');e.textContent=t;clearTimeout(tid);let pop=false;
  try{e.hidePopover()}catch{}
  try{e.showPopover();pop=true}catch{e.classList.add('show')}
  tid=setTimeout(()=>{if(pop)try{e.hidePopover()}catch{}else e.classList.remove('show')},2600)}
function newStep(){add=0;step=0;wins=S.pots.map(p=>p.eligible.length===1?[...p.eligible]:[]);skipSingles()}
function skipSingles(){while(step<S.pots.length&&S.pots[step].eligible.length===1)step++}
/* Le fiche toccate e i vincitori scelti si vedono subito su tutti i telefoni. */
function share(){render();room.share({add,step,wins})}
function useDraft(d){
  if(!d||(S.pots.length&&d.wins.length!==S.pots.length))return;
  if(S.legal)add=Math.min(d.add,S.legal.maxTo-S.hand.current);
  if(S.pots.length){step=Math.min(d.step,S.pots.length-1);wins=d.wins.map((w,i)=>w.filter(id=>S.pots[i].eligible.includes(id)))}}
function take(next){
  if(!next)return;
  if(S&&next.id===S.id){
    S.online=next.online;S.linked=next.linked;const k=JSON.stringify([add,step,wins]);
    if(next.draft&&next.draft!==S.draft){S.draft=next.draft;useDraft(next.draft)}
    if(k!==JSON.stringify([add,step,wins]))render();showOnline();return}
  const old=S;S=next;newStep();useDraft(next.draft);resetArmed=false;render();if(old&&next.rev===old.rev+1)animate(old)}
async function act(action){
  if(action.type!=='rename')await naming;
  const free=['rename','undo','award'].includes(action.type);
  if(!free&&Date.now()-changed<350)return false; // doppio tocco, o un altro telefono ha appena giocato
  try{room.act(action);if(!free)changed=Date.now();return true}catch(e){toast(e.message);return false}}

/* Tutto resta dritto: tavolo sopra e comandi sotto, oppure affiancati se il telefono è girato. */
function layout(){
  const c=getComputedStyle($('#probe')),i=k=>parseFloat(c['padding'+k])||0;
  const w=Math.min(innerWidth-i('Left')-i('Right'),1000),h=innerHeight-i('Top')-i('Bottom')*.6,land=w>h&&h<560;
  const st=$('#stage').style,hub=$('#hub').style,PW=land?310:Math.min(w,600),PH=land?h:236;
  const full=land?w:PW;
  st.width=full+'px';st.height=h+'px';st.top=i('Top')+'px';
  W=land?full-PW:full;H=land?h:h-PH;
  hub.width=PW+'px';hub.height=PH+'px';
  $('#table').style.width=W+'px';$('#table').style.height=H+'px';$('#pot').style.width=Math.max(110,W-224)+'px';
}
/* In senso orario partendo dal basso: basso, sinistra, alto, destra. */
function places(n){
  const side=n<3?0:n-2,L=n===3?1:Math.ceil(side/2),R=n===3?1:side-L,top=n!==3,w=106,tight=H<420;
  const out=[{x:W/2,y:H-36,w:136,low:true}];
  const col=(k,x,up)=>{const span=H-(tight?84:100),each=span/k;for(let i=0;i<k;i++){const t=(i+.5)*each;out.push({x,y:(tight?42:46)+(up?span-t:t),w})}};
  if(L)col(L,w/2+6,true);
  if(top)out.push({x:W/2,y:38,w:136});
  if(R)col(R,W-w/2-6,false);
  return out}

const coins=v=>{const o=[],put=d=>{o.push(d);v-=d};while(v>=1000&&o.length<200)put(1000);while(v>=500&&o.length<200)put(500);while(v>=100&&o.length<200)put(100);if(v>=50&&(v%10===0||v>=75))put(50);if(v>=25&&v%10)put(25);while(v>=10)put(10);return o};
function pile(v){
  const cols=[];for(const d of coins(v)){const l=cols.at(-1);l&&l.d===d&&l.k<6?l.k++:cols.push({d,k:1})}
  return `<div class="pile">${cols.slice(0,12).map(c=>`<div style="height:${26+(c.k-1)*5}px">${Array.from({length:c.k},(_,i)=>`<i class="chip v${c.d}" style="bottom:${i*5}px"></i>`).join('')}</div>`).join('')}</div>`}

function seat(p,q){
  const h=S.hand,inHand=h&&h.order.includes(p.id),folded=h?.folded[p.id],turn=h?.toAct===p.id;
  const pot=h?.showdown&&S.pots[step],can=pot&&pot.eligible.includes(p.id),ask=h?.first&&inHand&&!folded,won=can&&wins[step].includes(p.id)||!h&&S.last?.winners.some(w=>w.id===p.id);
  const gone=p.out||(h&&(!inHand||folded||(pot&&!can)));
  const bet=h&&!h.showdown&&h.bets[p.id]?`<b class="bet">${coins(h.bets[p.id]).slice(0,3).map(d=>`<i class="chip v${d}"></i>`).join('')}${eur(h.bets[p.id])}</b>`:'';
  const re=!h&&!p.out&&p.stack<(tex()?S.bb*4:S.ante*8)?`<button class="re" data-ask-rebuy="${p.id}" aria-label="Ricarica ${esc(p.name)}">Ricarica</button>`:'';
  const has=p.out?'in pausa':folded?'fuori':inHand&&!p.stack?'all-in':eur(p.stack);
  const tag=can||ask?'button':'div';
  return `<${tag} data-seat="${p.id}" class="seat ${q.low?'low':''} ${turn?'turn':''} ${gone?'gone':''} ${can||ask?'can':''} ${won?'won':''}" ${can?`data-win="${p.id}" aria-pressed="${!!won}"`:ask?`data-first="${p.id}"`:''} style="left:${q.x}px;top:${q.y}px;width:${q.w}px"><span class="name">${esc(p.name)}</span><span class="has">${has}</span><span class="net ${cls(p.net)}">${p.net&&!folded?signed(p.net):''}</span>${p.id===(h?S.dealer:S.nextUp)?'<b class="d" title="Mazziere">D</b>':''}${bet}${re}</${tag}>`}

function showOnline(){$('#online').textContent=!S.linked?'Mi collego…':S.online>1?S.online+' telefoni':''}
function render(){
  drag=null;if(!S)return;remember();layout();showOnline();
  const h=S.hand,mine=Math.max(0,S.players.findIndex(p=>p.id===me)),
    pl=places(S.players.length),ps=S.players.map((_,i)=>pl[(i-mine+pl.length)%pl.length]);
  pos=Object.fromEntries(S.players.map((p,i)=>[p.id,ps[i]]));
  $('#seats').innerHTML=S.players.map((p,i)=>seat(p,ps[i])).join('');
  $('#undo').disabled=!S.canUndo;
  $('#pot').innerHTML=potbox();
  $('#hub').innerHTML=`<div class="ctl">${h?(h.showdown?showdown():h.redeal?redeal():h.first?askFirst():betting()):between()}</div>`;
  if($('#conti').open)conti();
  if($('#tav').open&&!document.activeElement?.closest('#tav input'))tav();
  if($('#ask').open&&asking?.kind==='bet'&&(!S.legal||S.legal.id!==asking.turn)){$('#ask').close();asking=null}}

const STREET=['Carte coperte','Flop: 3 carte','Turn: quarta carta','River: ultima carta'];
const mode=()=>S.hand?S.hand.mode??'texana':S.mode,ita=()=>mode()==='italiana',ter=()=>mode()==='teresina',tex=()=>mode()==='texana';
const SCOP=['Prima scoperta','Seconda scoperta','Terza scoperta','Quarta scoperta','Vela scoperta'];
const LOW={3:'dall’8',4:'dal 7',5:'dal 6',6:'dal 5',7:'dal 4',8:'dal 3'};
const deck=()=>{const k=LOW[S.players.filter(p=>!p.out).length];return k?`Mazzo ${k} all’asso`:''};
function potbox(){
  const h=S.hand;
  if(!h)return `<div class="potbox">${pile(S.last?S.last.winners.reduce((t,w)=>t+w.amount,0):400)}</div>`;
  const on=h.showdown?5:ter()?Math.min(5,h.street+2):[0,3,4,5][h.street],multi=h.showdown&&S.pots.length>1,p=S.pots[step],v=p?p.amount:S.pot;
  return `<div class="potbox">${ita()?'':`<div class="cards">${[0,1,2,3,4].map(i=>`<i class="${i<on?'on':''} ${ter()&&!i?'back':''}"></i>`).join('')}${h.vela?`<i class="vela on ${h.street===4||h.showdown?'':'back'}"></i>`:''}</div>`}<div class="lbl">${h.showdown?(multi?`Piatto ${step+1} di ${S.pots.length}`:'Piatto'):h.redeal?'Piatto':ita()?(h.street?'Dopo il cambio':'Prima del cambio'):ter()?SCOP[h.street]:STREET[h.street]}</div><div class="sum">${eur(v)}</div>${pile(v)}</div>`}

function between(){
  const ready=S.players.filter(p=>!p.out&&p.stack>0).length>1;
  const msg=S.last?S.last.winners.map(w=>`${esc(P(w.id).name)} prende ${eur(w.amount)}`).join('<br>'):'Pronti?';
  return `${S.handNo?`<h2>${msg}</h2>`:'<button id="invite">Manda il link agli altri</button>'}<button class="hot" data-act="start" ${ready?'':'disabled'}>${S.handNo?'Prossima mano':'Inizia'}</button><p>${S.nextUp?`<b>Dà le carte ${esc(P(S.nextUp).name)}</b><br>`:''}${!tex()?`${ter()?`Teresina ${S.vela?'con':'senza'} vela, invito`:'Invito'} ${eur(S.ante)} a testa<br>${deck()}`:`Texas, bui ${eur(S.sb)} e ${eur(S.bb)}`}</p><p class="tip">Tocca un nome per farlo mazziere, trascinalo su un altro per cambiare posto.</p>`}
function askFirst(){
  const s=S.hand.street,v=S.hand.vela;
  if(s===4)return `<h2>Girate la vela</h2><p>Vale per tutti: ognuno fa il punto migliore con 5 carte su 6.</p><p>Poi toccate sul tavolo chi ha le scoperte più forti: comincia l’ultimo giro.</p>`;
  return `<h2>Chi parla per primo?</h2><p>${s?'Date a ognuno un’altra carta scoperta':(v?'Mettete la vela coperta al centro. ':'')+'Date a ognuno una carta coperta e una scoperta'}, poi toccate sul tavolo chi ha le ${s?'scoperte':'scoperta'} più ${s?'forti':'alta'}.</p><p>${s?'Contano poker, tris, coppie, poi la carta più alta. ':''}A pari carta vince il seme: cuori, quadri, fiori, picche.</p>`.replace('le scoperta','la scoperta')}
function redeal(){
  return `<h2>Nessuno apre</h2><button class="hot" data-act="redeal">Ridate le carte</button><p>Il piatto resta e ognuno mette un altro invito da ${eur(S.ante)}.</p>`}

function betting(){
  const l=S.legal,cur=S.hand.current,it=ita(),open=it&&!S.hand.street&&!cur,to=cur+add,ok=add>0&&to>=l.minTo;
  const verb=to>=l.maxTo?`All-in ${eur(l.maxTo)}`:cur?`Rilancia di ${eur(add)}`:`${open?'Apri di':'Punta'} ${eur(add)}`;
  return `<h2>Tocca a ${esc(P(l.id).name)}</h2>
  <div class="row">${l.toCall?'<button data-act="fold">Lascia</button>':''}<button class="cream" data-act="call" ${add?'disabled':''}>${l.toCall?'Vedi '+eur(l.toCall):tex()?'Check':'Parola'}</button></div>`+(l.canRaise?`
  <div class="tap"><button class="v10" data-add="10" aria-label="10 centesimi">10c</button><button class="v25" data-add="25" aria-label="25 centesimi">25c</button><button class="v50" data-add="50" aria-label="50 centesimi">50c</button><button class="v100" data-add="100" aria-label="1 euro">1€</button><button class="v500" data-add="500" aria-label="5 euro">5€</button><button class="all" data-add="all">All-in</button></div>
  ${add?`<div class="row"><button class="x" id="clear">Togli</button><button class="alt" id="customBet">Altro €</button><button class="hot" id="raise" ${ok?'':'disabled'}>${ok?verb:'Minimo '+eur(l.minTo-cur)}</button></div>`:`<div class="row betbar"><p class="hint">${open?'Per aprire: coppia di J o meglio':it&&S.hand.street&&!cur&&!Object.keys(S.hand.acted).length?'Prima cambiate le carte':`Tocca le fiche per ${cur?'rilanciare':'puntare'}`}</p><button class="alt" id="customBet">Altro €</button></div>`}`:'')}

function showdown(){
  const w=wins[step]??[];
  return `<h2>Chi vince?</h2><p>${ita()?(S.hand.street<1?'Cambiate le carte, poi toccate':'Toccate'):S.hand.street<(S.hand.vela?4:3)?ter()?(S.hand.vela?S.hand.street<3?'Date le carte che mancano, girate la vela e toccate':'Girate la vela, poi toccate':'Date le carte che mancano, poi toccate'):'Girate le carte che mancano, poi toccate':'Toccate'} il nome di chi vince.${!tex()?' Il colore batte il full.':' Se è pari, più nomi.'}</p>
  <button class="hot" id="award" ${w.length?'':'disabled'}>${w.length?(w.length>1?'Dividi tra ':'Vince ')+names(w):'Tocca un nome'}</button>`}

/* Scambio di posto: tieni premuto un nome (o trascinalo subito) e lascialo sopra un altro. */
let drag=null;
function lift(){
  if(!drag||drag.on)return;drag.on=true;
  document.querySelectorAll('.seat').forEach(e=>e.classList.add(e===drag.el?'drag':'drop'));moveDrag()}
function moveDrag(){
  const {el,dx,dy,id}=drag;el.style.transform=`translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) scale(1.06)`;
  const x=pos[id].x+dx,y=pos[id].y+dy;
  const near=S.players.filter(p=>p.id!==id).map(p=>({id:p.id,d:Math.hypot(pos[p.id].x-x,pos[p.id].y-y)})).sort((a,b)=>a.d-b.d)[0];
  drag.to=near&&near.d<75?near.id:null;
  document.querySelectorAll('.seat.drop').forEach(e=>{const k=+e.dataset.seat,on=k===drag.to;e.classList.toggle('over',on); // l'altro mostra già dove andrà
    e.style.transform=on?`translate(calc(-50% + ${pos[id].x-pos[k].x}px),calc(-50% + ${pos[id].y-pos[k].y}px))`:'translate(-50%,-50%)'})}
document.addEventListener('pointerdown',e=>{
  const el=e.target.closest('.seat');if(!el||e.target.closest('.re')||!e.isPrimary)return;
  const me=drag={el,id:+el.dataset.seat,p:e.pointerId,x:e.clientX,y:e.clientY,dx:0,dy:0,on:false,to:null,t:Date.now()};
  if(!S.hand)setTimeout(()=>{if(drag===me)lift()},300)});
document.addEventListener('pointermove',e=>{
  if(!drag||e.pointerId!==drag.p)return;
  drag.dx=e.clientX-drag.x;drag.dy=e.clientY-drag.y;const far=Math.hypot(drag.dx,drag.dy);
  if(S.hand){if(far>30){drag=null;toast('Finite la mano, poi potete cambiare posto')}return}
  if(!drag.on&&far>10)lift();if(drag.on)moveDrag()});
for(const t of['pointerup','pointercancel'])document.addEventListener(t,async e=>{
  if(!drag||e.pointerId!==drag.p)return;const {on,to,id,dx,dy,t:t0}=drag;drag=null;
  if(t==='pointerup'&&!S.hand&&!on&&Math.hypot(dx,dy)<10&&Date.now()-t0<600){render();if(id!==S.nextUp)act({type:'dealer',id});return} // tocco breve: mazziere
  if(!on)return;
  if(t==='pointerup'&&to&&await act({type:'swap',id,other:to}))toast(`${P(id).name} e ${P(to).name}: posto scambiato`);else render()});
document.addEventListener('contextmenu',e=>{if(e.target.closest('.seat'))e.preventDefault()});

/* fiche che volano tra posto e piatto */
function animate(old){
  if(matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  const mid={x:W/2,y:H/2},a=old.hand,b=S.hand;
  if(b&&(a||S.handNo>old.handNo))for(const id of b.order){const d=b.total[id]-(a?.total[id]??0);if(d>0)fly(pos[id],mid,d)}
  if(a&&!b&&S.last?.no===S.handNo&&S.handNo===old.handNo)for(const w of S.last.winners)fly(mid,pos[w.id],w.amount)}
function fly(f,t,v){
  coins(v).slice(0,10).forEach((d,i)=>{const e=document.createElement('i');e.className='chip fly v'+d;$('#table').append(e);
    const at=(p,j)=>`translate(${p.x-15+j}px,${p.y-15+j/2}px)`,j=(i%4)*7-10;
    e.animate([{transform:at(f,0)},{transform:at(t,j),opacity:1,offset:.85},{transform:at(t,j),opacity:0}],{duration:520,delay:i*35,easing:'cubic-bezier(.2,.7,.2,1)',fill:'both'}).finished.finally(()=>e.remove())})}

function conti(){
  $('#conti').innerHTML=`<div class="sheet"><header><h2>Conti</h2><button class="quiet" data-close>Chiudi</button></header>
  <table><tr><th>Giocatore</th><th>Messi</th><th>Fiche</th><th>Guadagno</th></tr>${[...S.players].sort((a,b)=>b.net-a.net).map(p=>`<tr><td>${esc(p.name)}</td><td>${eur(p.spent)}</td><td>${eur(p.net+p.spent)}</td><td class="${cls(p.net)}"><b>${signed(p.net)}</b></td></tr>`).join('')}</table>
  ${S.hand?'<p class="note">Le puntate della mano in corso contano ancora per chi le ha fatte.</p>':''}
  <h3>Per chiudere la serata</h3>${S.payments.length?`<table>${S.payments.map(p=>`<tr><td>${esc(P(p.from).name)} dà a ${esc(P(p.to).name)}</td><td><b>${eur(p.amount)}</b></td></tr>`).join('')}</table>`:'<p class="note">Siete tutti pari.</p>'}
  <h3>Ultime giocate</h3><ul class="log">${S.log.slice(0,40).map(t=>`<li>${esc(t)}</li>`).join('')||'<li>Ancora nessuna.</li>'}</ul></div>`}

function tav(){
  const d=S.hand?'disabled':'',B=[500,1000,2000,5000],A=[10,25,50,100,200,500],BL=[[10,20],[25,50],[50,100],[100,200],[200,500]];
  $('#tav').innerHTML=`<div class="sheet"><header><h2>Tavolo</h2><button class="quiet" data-close>Chiudi</button></header>
  ${S.hand?'<p class="note">Per cambiare gioco, posti e puntate minime finite prima la mano.</p>':''}
  <div class="row"><button id="invite">Manda il link</button><button id="home">Altri tavoli</button></div>
  <h3>Tipo di poker</h3><div class="row"><button data-mode="italiana" aria-pressed="${S.mode==='italiana'}" ${d}>All’italiana</button><button data-mode="teresina" aria-pressed="${S.mode==='teresina'}" ${d}>Teresina</button><button data-mode="texana" aria-pressed="${S.mode==='texana'}" ${d}>Texas Hold’em</button></div>
  ${S.mode==='teresina'?`<h3>Vela</h3><div class="row"><button data-vela="1" aria-pressed="${S.vela}" ${d}>Con la vela</button><button data-vela="0" aria-pressed="${!S.vela}" ${d}>Senza vela</button></div>`:''}
  <h3>Chi sei? Il tuo posto va in basso</h3><div class="row who4"><button data-me="0" aria-pressed="${!S.players.some(p=>p.id===me)}">Nessuno in particolare</button>${S.players.map(p=>`<button data-me="${p.id}" aria-pressed="${p.id===me}">${esc(p.name)}</button>`).join('')}</div>
  ${S.players.map(p=>{const inH=S.hand?.order.includes(p.id)&&!S.hand.folded[p.id];return `<h3><label for="n${p.id}">Giocatore, ${eur(p.spent)} messi</label></h3><input id="n${p.id}" data-name="${p.id}" value="${esc(p.name)}" maxlength="18" autocomplete="off">
  <div class="row"><button data-ask-rebuy="${p.id}" ${inH?'disabled':''}>Ricarica</button><button data-act="dealer" data-id="${p.id}" aria-pressed="${(S.hand?S.dealer:S.nextUp)===p.id}" ${d}>Mazziere</button><button data-act="sit" data-id="${p.id}" ${d}>${p.out?'Torna a giocare':'Metti in pausa'}</button>${p.stack===p.spent&&!S.hand?`<button data-act="remove" data-id="${p.id}">Togli</button>`:''}</div>`}).join('')}
  <h3>Aggiungi giocatore</h3><form class="row" id="add"><input name="name" placeholder="Nome" aria-label="Nome" maxlength="18" autocomplete="off" ${d}><button ${d}>Aggiungi, ${eur(S.buyin)}</button></form>
  <h3>Entrata predefinita</h3><div class="row wrap">${B.map(v=>`<button data-buyin="${v}" aria-pressed="${S.buyin===v}" ${d}>${eur(v)}</button>`).join('')}<button id="customBuyinBtn" aria-pressed="${!B.includes(S.buyin)}" ${d}>${B.includes(S.buyin)?'Altro':eur(S.buyin)}</button></div>
  ${S.mode!=='texana'?`<h3>Invito a testa</h3><div class="row wrap">${A.map(a=>`<button data-ante="${a}" aria-pressed="${S.ante===a}" ${d}>${eur(a)}</button>`).join('')}<button id="customAnteBtn" aria-pressed="${!A.includes(S.ante)}" ${d}>${A.includes(S.ante)?'Altro':eur(S.ante)}</button></div>`:`<h3>Bui</h3><div class="row wrap">${BL.map(([a,b])=>`<button data-sb="${a}" data-bb="${b}" aria-pressed="${S.sb===a&&S.bb===b}" ${d}>${(a/100).toLocaleString('it-IT')} / ${eur(b)}</button>`).join('')}<button id="customBlindsBtn" aria-pressed="${!BL.some(([a,b])=>a===S.sb&&b===S.bb)}" ${d}>${BL.some(([a,b])=>a===S.sb&&b===S.bb)?'Altro':(S.sb/100).toLocaleString('it-IT')+' / '+eur(S.bb)}</button></div>`}
  <h3>Nuova partita</h3><div class="row"><button id="reset">${resetArmed?'Tocca ancora per azzerare tutto':'Azzera e ricomincia'}</button></div></div>`}

function ask(kind,id){
  const dlg=$('#ask');
  if(kind==='rebuy'){
    const p=P(id);if(!p)return;
    asking={kind,id};
    const presets=[...new Set([500,1000,2000,5000,S.buyin])].sort((a,b)=>a-b);
    dlg.innerHTML=`<div class="sheet"><header><h2>Ricarica ${esc(p.name)}</h2><button class="quiet" data-close>Chiudi</button></header>
    <p class="note">Scegli l’importo da aggiungere alle sue fiche (${eur(p.stack)} adesso).</p>
    <div class="row wrap">${presets.map(v=>`<button class="${v===S.buyin?'hot':''}" data-pick="${v}">+${eur(v)}</button>`).join('')}</div>
    <h3>Altro importo</h3>
    <form class="row" id="askForm"><input name="amount" type="text" inputmode="decimal" placeholder="Importo in € (es. 15)" aria-label="Importo in euro" autocomplete="off"><button class="hot">Ricarica</button></form></div>`;
  }else if(kind==='bet'){
    const l=S.legal;if(!l||!l.canRaise)return;
    const cur=S.hand.current,minAdd=l.minTo-cur,maxAdd=l.maxTo-cur;
    const round5=x=>Math.round(x/5)*5;
    const half=round5(S.pot/2),full=round5(S.pot);
    asking={kind,turn:l.id};
    const verb=cur?'Rilancia':'Punta',title=cur?`Di quanto rilanci?`:ita()&&!S.hand.street?'Di quanto apri?':'Quanto punti?';
    const sizes=[200,500,1000,2000];
    dlg.innerHTML=`<div class="sheet"><header><h2>${title}</h2><button class="quiet" data-close>Chiudi</button></header>
    <p class="note">${cur?`Puntata attuale ${eur(cur)} · `:''}Minimo ${eur(minAdd)} · Massimo ${eur(maxAdd)}</p>
    <div class="row wrap">${sizes.map(v=>`<button data-pick="${v}" ${v<minAdd||v>maxAdd?'disabled':''}>${eur(v)}</button>`).join('')}</div>
    <div class="row wrap">${half>=minAdd&&half<=maxAdd?`<button data-pick="${half}">½ piatto (${eur(half)})</button>`:''}${full>=minAdd&&full<=maxAdd&&full!==half?`<button data-pick="${full}">Piatto (${eur(full)})</button>`:''}<button class="hot" data-pick="${maxAdd}">All-in (${eur(l.maxTo)})</button></div>
    <h3>Altro importo</h3>
    <form class="row" id="askForm"><input name="amount" type="text" inputmode="decimal" value="${add?(add/100).toLocaleString('it-IT',{minimumFractionDigits:add%100?2:0,maximumFractionDigits:2}):''}" placeholder="Importo in € (es. 7,50)" aria-label="Importo in euro" autocomplete="off"><button class="hot">${verb}</button></form></div>`;
  }else if(kind==='buyin'||kind==='ante'){
    asking={kind};
    const isB=kind==='buyin',curVal=isB?S.buyin:S.ante;
    dlg.innerHTML=`<div class="sheet"><header><h2>${isB?'Entrata predefinita':'Invito a testa'}</h2><button class="quiet" data-close>Chiudi</button></header>
    <p class="note">Importo in euro (passi di 5 centesimi${isB?', minimo 0,50 €':''}).</p>
    <form class="row" id="askForm"><input name="amount" type="text" inputmode="decimal" value="${(curVal/100).toLocaleString('it-IT',{minimumFractionDigits:curVal%100?2:0,maximumFractionDigits:2})}" placeholder="es. 15" aria-label="Importo in euro" autocomplete="off"><button class="hot">Salva</button></form></div>`;
  }else if(kind==='blinds'){
    asking={kind};
    dlg.innerHTML=`<div class="sheet"><header><h2>Bui</h2><button class="quiet" data-close>Chiudi</button></header>
    <p class="note">Piccolo buio e grande buio in euro (passi di 5 centesimi).</p>
    <form id="askForm"><div class="row"><input name="sb" type="text" inputmode="decimal" value="${(S.sb/100).toLocaleString('it-IT',{minimumFractionDigits:S.sb%100?2:0,maximumFractionDigits:2})}" placeholder="Piccolo €" aria-label="Piccolo buio in euro" autocomplete="off"><input name="bb" type="text" inputmode="decimal" value="${(S.bb/100).toLocaleString('it-IT',{minimumFractionDigits:S.bb%100?2:0,maximumFractionDigits:2})}" placeholder="Grande €" aria-label="Grande buio in euro" autocomplete="off"></div>
    <div class="row"><button class="hot">Salva</button></div></form></div>`;
  }else return;
  if(!dlg.open)dlg.showModal();
}

async function submitAsk(val,sbVal){
  if(!asking)return;
  const {kind,id}=asking;
  let ok=false;
  if(kind==='rebuy')ok=await act({type:'rebuy',id,amount:val});
  else if(kind==='bet'){if(!S.legal)return;ok=await act({type:'raise',to:S.hand.current+val})}
  else if(kind==='buyin')ok=await act({type:'buyin',buyin:val});
  else if(kind==='ante')ok=await act({type:'ante',ante:val});
  else if(kind==='blinds')ok=await act({type:'blinds',sb:sbVal,bb:val});
  if(ok){$('#ask').close();asking=null;if($('#tav').open)tav()}
}
$('#ask').addEventListener('close',()=>{asking=null});

document.addEventListener('click',async e=>{
  const b=e.target.closest('button');
  if(!b){if(e.target.matches('dialog')){e.target.close();if(e.target.id==='ask')asking=null}return}
  if(!S&&b.id!=='home')return; // il tavolo non è ancora arrivato
  const d=b.dataset;
  if(d.act){const a={type:d.act};if(d.id)a.id=+d.id;await act(a)}
  else if(d.askRebuy)ask('rebuy',+d.askRebuy);
  else if(b.id==='customBet')ask('bet');
  else if(b.id==='customBuyinBtn')ask('buyin');
  else if(b.id==='customAnteBtn')ask('ante');
  else if(b.id==='customBlindsBtn')ask('blinds');
  else if(d.pick)await submitAsk(+d.pick);
  else if(d.add){const max=S.legal.maxTo-S.hand.current;add=d.add==='all'?max:Math.min(max,add+ +d.add);share()}
  else if(b.id==='clear'){add=0;share()}
  else if(b.id==='raise')act({type:'raise',to:S.hand.current+add});
  else if(d.first)act({type:'first',id:+d.first});
  else if(d.win){const w=wins[step],id=+d.win,i=w.indexOf(id);i<0?w.push(id):w.splice(i,1);share()}
  else if(b.id==='award'){step++;skipSingles();if(step<S.pots.length)share();else if(!await act({type:'award',winners:wins})){newStep();render()}}
  else if(b.id==='undo'){if(S.hand?.showdown&&wins.some((w,i)=>w.length&&S.pots[i].eligible.length>1)){newStep();share()}else act({type:'undo'})}
  else if(d.mode)act({type:'mode',mode:d.mode});
  else if(d.vela)act({type:'vela',on:d.vela==='1'});
  else if(d.buyin)act({type:'buyin',buyin:+d.buyin});
  else if(d.ante)act({type:'ante',ante:+d.ante});
  else if(d.sb)act({type:'blinds',sb:+d.sb,bb:+d.bb});
  else if(d.me){me=+d.me;store.set('psf:io:'+code,me);render()}
  else if(b.id==='invite')invite();
  else if(b.id==='home')location.href='./';
  else if(b.id==='openConti'){conti();$('#conti').showModal()}
  else if(b.id==='openTav'){resetArmed=false;tav();$('#tav').showModal()}
  else if('close'in d){const dlg=b.closest('dialog');dlg.close();if(dlg.id==='ask')asking=null}
  else if(b.id==='reset'){if(!resetArmed){resetArmed=true;b.textContent='Tocca ancora per azzerare tutto'}else if(await act({type:'reset'}))$('#tav').close()}
});
document.addEventListener('change',e=>{if(e.target.dataset.name)naming=act({type:'rename',id:+e.target.dataset.name,name:e.target.value})});
document.addEventListener('submit',async e=>{
  e.preventDefault();const f=new FormData(e.target);
  if(e.target.id==='askForm'){
    if(asking?.kind==='blinds'){
      const sb=parseEur(f.get('sb')),bb=parseEur(f.get('bb'));
      if(!Number.isInteger(sb)||!Number.isInteger(bb))return toast('Scrivi due importi validi in euro');
      return submitAsk(bb,sb);
    }
    const v=parseEur(f.get('amount'));
    if(!Number.isInteger(v)||v<=0)return toast('Scrivi un importo valido in euro');
    return submitAsk(v);
  }
  if(await act({type:'add',name:f.get('name')})){document.activeElement?.blur();tav()}});
addEventListener('resize',render);addEventListener('orientationchange',()=>setTimeout(render,250));

let lock;async function awake(){try{if(!lock||lock.released)lock=await navigator.wakeLock.request('screen')}catch{}}
let hid=0;
document.addEventListener('visibilitychange',()=>{if(document.hidden){hid=Date.now();return}if(Date.now()-hid>1500)room?.wake();awake()});
addEventListener('online',()=>room?.wake());
addEventListener('hashchange',()=>location.reload());
document.addEventListener('pointerdown',awake);
awake();
const notice=t=>{layout();$('#hub').innerHTML=`<div class="ctl"><h2>${t}</h2><button id="home">Torna all’inizio</button></div>`};
import('./sync.js').then(({Room,validCode,uid})=>{
  if(!validCode(code))return notice('Link incompleto: fattelo rimandare');
  notice('Cerco il tavolo…');
  setTimeout(()=>{if(!S)notice('Non trovo il tavolo. Chi l’ha creato deve riaprirlo un momento.')},9000);
  let by,last='';try{sessionStorage.by??=uid();by=sessionStorage.by}catch{} // ricaricando la pagina resto lo stesso telefono
  room=new Room(code,{by,lost:()=>toast('Avete giocato insieme: vale la mossa dell’altro'),
    change:v=>{if(v&&last&&v.id!==last&&v.id!==room.mine)changed=Date.now();last=v?.id??'';take(v)}});
  room.emit();
}).catch(()=>notice('Questo browser è troppo vecchio: aggiornalo'));
