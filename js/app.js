// KAI Portal — logica comună pentru pagina clientului (index.html) și a designerului (admin.html)
(() => {
const MODE = document.body.dataset.mode; // 'client' | 'designer'
const C = window.KAI_CONFIG;
const sb = window.supabase.createClient(C.url, C.key, { auth: { persistSession: MODE === 'designer', autoRefreshToken: MODE === 'designer' } });

const ST = [
 {id:'s1',n:'01',t:'Planuri',short:'Planuri',inc:'Planul de recompartimentare și planul de amenajare cu mobilier.',room:'Planuri'},
 {id:'s2a',n:'02',t:'Randări, etapa 1',short:'Randări I',inc:'Prima variantă de randări pentru fiecare încăpere: geometria spațiului și conceptul general.'},
 {id:'s2b',n:'02',t:'Randări, etapa 2',short:'Randări II',inc:'Varianta finală a randărilor, cu modificările pe care le-ați cerut.'},
 {id:'s3',n:'03',t:'Proiect tehnic',short:'Proiect tehnic',inc:'Planurile de execuție: electric, iluminat, sanitare, pardoseli, tavane, desfășurate, specificații.',room:'Proiect tehnic'}
];
const MAX = 50 * 1024 * 1024;
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pd = s => { if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null; const [a,b,c] = s.slice(0,10).split('-').map(Number); return new Date(a,b-1,c) };
const fd = s => { const d = pd(s); return d ? d.toLocaleDateString('ro-RO',{day:'2-digit',month:'2-digit',year:'numeric'}) : '' };
const ft = ms => { const d = new Date(ms); return d.toLocaleDateString('ro-RO',{day:'2-digit',month:'2-digit'}) + ', ' + d.toLocaleTimeString('ro-RO',{hour:'2-digit',minute:'2-digit'}) };
const ds = ms => { const d = new Date(ms); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0') };
const today = () => { const d = new Date(); d.setHours(0,0,0,0); return d };
const pub = (bucket, path) => `${C.url}/storage/v1/object/public/${bucket}/${String(path).split('/').map(encodeURIComponent).join('/')}`;
const R = p => pub('renders', p), U = p => pub('uploads', p);
const isImg = it => (it.ct || '').startsWith('image/');
const plural = (n,a,b) => n === 1 ? a : b;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'x'+Date.now().toString(36)+Math.random().toString(36).slice(2));
const safeName = n => String(n||'fisier').normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/[^\w.\-]+/g,'_').slice(-80);
const size = b => b > 1048576 ? (b/1048576).toFixed(1)+' MB' : Math.max(1,Math.round(b/1024))+' KB';

let token = null, proj = {}, stages = {}, items = [], fb = [], loaded = false;
let pendingR = false, pendingV = false, confirmDel = '', tab = null, V = null, asClient = false;
let rec = null; // înregistrare vocală în curs
const designer = () => MODE === 'designer' && !asClient;

/* ---------- date ---------- */
function normItem(i){ return {id:i.id, stage:i.stage, room:i.room, title:i.title, path:i.path, ct:i.ct, ver:i.ver||1, grp:i.grp||i.id, sort:+i.sort||0} }
function normFb(f){ return {id:f.id, item:f.item_id, stage:f.stage, kind:f.kind, text:f.text||'', x:f.x, y:f.y, files:Array.isArray(f.files)?f.files:[], role:f.role, author:f.author||'', done:!!f.done, parent:f.parent||null, at:Date.parse(f.created_at)} }
/* răspunsuri noi de la KAI, pe care clientul nu le-a văzut încă */
const seenKey = () => 'kai_seen_'+token;
function seenMap(){ try { return JSON.parse(localStorage.getItem(seenKey())||'{}') } catch(e) { return {} } }
function markSeen(gid){ try { const m = seenMap(); m[gid] = Date.now(); localStorage.setItem(seenKey(), JSON.stringify(m)) } catch(e) {} }
function unread(g){ if (designer()) return 0; const t = seenMap()[g.gid]||0, ids = g.all.map(x => x.id); return fb.filter(x => x.role === 'designer' && ids.includes(x.item) && x.at > t).length }

async function load(){
  if (MODE === 'client') {
    const { data, error } = await sb.rpc('portal_get', { t: token });
    if (error) throw error;
    if (!data) { showInvalid(); return false; }
    proj = data.project; stages = {}; (data.stages||[]).forEach(s => stages[s.stage] = s);
    items = (data.items||[]).map(normItem); fb = (data.feedback||[]).map(normFb);
  } else {
    const id = proj.id;
    const [p, s, i, f] = await Promise.all([
      sb.from('projects').select('*').eq('id', id).single(),
      sb.from('stages').select('*').eq('project_id', id),
      sb.from('items').select('*').eq('project_id', id).order('sort'),
      sb.from('feedback').select('*').eq('project_id', id).order('created_at')
    ]);
    for (const r of [p,s,i,f]) if (r.error) throw r.error;
    proj = p.data; token = proj.token; stages = {}; s.data.forEach(x => stages[x.stage] = x);
    items = i.data.map(normItem); fb = f.data.map(normFb);
  }
  loaded = true; return true;
}
async function refresh(){ try { await load(); render(); renderV(); } catch(e){ note('Nu s-au putut încărca datele. Verificați conexiunea.') } }
function note(t){ const n = $('#note'); if (n) n.textContent = t || '' }
function showInvalid(){ $('#app').innerHTML = `<section class="wrap hero"><div class="pre">link</div><h1>invalid</h1><p class="meta">Linkul nu este corect sau proiectul a fost închis. Scrieți-ne pentru un link nou.</p></section>` }

/* ---------- logică etape ---------- */
function groups(sid){
  const g = {};
  for (const it of items.filter(i => i.stage === sid)) (g[it.grp] = g[it.grp] || []).push(it);
  return Object.entries(g).map(([gid,a]) => { a.sort((x,y) => x.ver - y.ver); return {gid, all:a, cur:a[a.length-1]} })
    .sort((a,b) => a.all[0].sort - b.all[0].sort);
}
function status(id){ const f = fb.filter(x => x.item === id && (x.kind === 'approve' || x.kind === 'changes')); return f.length ? f[f.length-1].kind : 'pending' }
function approvedOn(sid){ const s = stages[sid] || {}; if (s.approved_at) return s.approved_at; const f = fb.filter(x => x.kind === 'stage' && x.stage === sid); return f.length ? ds(f[f.length-1].at) : '' }
const curIdx = () => { let k = -1; ST.forEach((s,i) => { if (!approvedOn(s.id) && items.some(it => it.stage === s.id)) k = i }); if (k >= 0) return k; const i = ST.findIndex(s => !approvedOn(s.id)); return i < 0 ? ST.length : i };
function stageState(i){
  const s = ST[i]; if (approvedOn(s.id)) return ['ok','Aprobată'];
  const ci = curIdx(); if (i < ci && !items.some(it => it.stage === s.id)) return ['ok','Realizată'];
  if (i !== ci) return ['','Urmează'];
  const G = groups(s.id); if (!G.length) return ['now','În lucru'];
  const st = G.map(g => status(g.cur.id));
  if (st.includes('pending')) return ['now','Așteaptă aprobarea'];
  if (st.includes('changes')) return ['chg','Facem modificările'];
  return ['now','Toate aprobate'];
}
const waiting = () => ST.flatMap(s => groups(s.id).filter(g => status(g.cur.id) === 'pending').map(g => ({s,g})));
const toFix = () => ST.flatMap(s => groups(s.id).filter(g => status(g.cur.id) === 'changes').map(g => ({s,g})));
const SL = {pending:['now','Așteaptă aprobarea'], approve:['ok','Aprobată'], changes:['chg','Modificări cerute']};

/* ---------- pagina proiectului ---------- */
function busyIn(sel){ const a = document.activeElement; return a && /^(TEXTAREA|INPUT|SELECT)$/.test(a.tagName) && a.closest(sel) }
function render(){
  if (!$('#pname')) return;
  if (busyIn('#admin,#panel')) { pendingR = true; return }
  pendingR = false;
  const db = $('#dbar');
  if (db) { db.hidden = MODE !== 'designer';
    $('#dbarT').innerHTML = asClient ? '<b>Previzualizare</b> · așa vede clientul pagina' : '<b>Mod designer</b> · '+esc(proj.name||'');
    $('#asClient').textContent = asClient ? 'Înapoi la modul designer' : 'Vezi ca client'; }
  $('#pname').textContent = proj.name || (loaded ? 'Proiectul dumneavoastră' : 'se încarcă…');
  const m = []; if (proj.client) m.push('<span><span class="mute">Client</span> '+esc(proj.client)+'</span>'); if (proj.address) m.push('<span><span class="mute">Adresa</span> '+esc(proj.address)+'</span>');
  $('#pmeta').innerHTML = m.join('');

  const ci = curIdx();
  if (ci >= ST.length) $('#cur').innerHTML = `<div class="cap mute">Proiectul</div><h2>este finalizat</h2><p>Toate etapele sunt aprobate. Vă mulțumim!</p>`;
  else { const s = ST[ci], [c,l] = stageState(ci), st = stages[s.id] || {};
    $('#cur').innerHTML = `<div class="cap mute" style="display:flex;gap:10px;align-items:center"><span class="dot ${c}"></span>Acum lucrăm la · etapa ${s.n}</div><h2>${esc(s.t.toLowerCase())}</h2><p>${esc(s.inc)}</p><div class="row" style="margin-top:16px"><span class="pill ${c}">${esc(l)}</span>${st.end_date?`<span class="mute" style="font-size:15px">Termen estimat: ${esc(fd(st.end_date))}</span>`:''}</div>`; }

  const W = waiting(), F = toFix(), dz = designer(), list = dz ? F : W, td = $('#todo');
  if (!loaded) td.innerHTML = '<div class="cap">Se încarcă…</div>';
  else if (list.length) {
    td.className = 'todo';
    td.innerHTML = `<div class="cap">${dz?'De lucrat':'Așteaptă răspunsul dumneavoastră'}</div><div class="num" style="margin-top:10px">${list.length}</div><p>${dz?plural(list.length,'randare cu modificări cerute de client.','randări cu modificări cerute de client.'):plural(list.length,'randare așteaptă să o aprobați sau să cereți modificări.','randări așteaptă să le aprobați sau să cereți modificări.')}${dz&&W.length?` ${W.length} ${plural(W.length,'așteaptă','așteaptă')} răspunsul clientului.`:''}</p><button data-a="open" data-s="${list[0].s.id}" data-g="${esc(list[0].g.gid)}">${dz?'Vezi ce a cerut clientul':'Începeți cu prima randare'} →</button>`;
  } else {
    td.className = 'todo none';
    td.innerHTML = dz ? `<div class="cap mute">Clientul</div><div class="num" style="margin-top:10px">${W.length}</div><p>${W.length?plural(W.length,'randare așteaptă răspunsul clientului.','randări așteaptă răspunsul clientului.'):'Nu are nimic de aprobat acum.'}</p>`
      : `<div class="cap mute">De aprobat</div><div class="num" style="margin-top:10px">nimic acum</div><p>Lucrăm la etapa curentă. Când apar randări noi, le veți vedea aici.</p>`;
  }
  if (loaded && !dz) { const UR = ST.flatMap(s => groups(s.id).filter(g => unread(g)).map(g => ({s,g})));
    if (UR.length) td.innerHTML = `<div class="reply-new"><b>KAI v-a răspuns</b> la ${UR.length} ${plural(UR.length,'randare','randări')}. <button data-a="open" data-s="${UR[0].s.id}" data-g="${esc(UR[0].g.gid)}">Citiți răspunsul →</button></div>` + td.innerHTML; }
  $('#how').style.display = dz ? 'none' : '';

  if (!tab) { const h = new URLSearchParams(location.hash.slice(1)).get('etapa'); if (ST.some(s => s.id === h)) tab = h }
  const T = tab || ST[Math.min(ci, ST.length-1)].id;
  $('#tabs').innerHTML = ST.map((s,i) => { const [c] = stageState(i); const n = groups(s.id).filter(g => status(g.cur.id) === (dz?'changes':'pending')).length;
    return `<button class="tab" role="tab" aria-selected="${s.id===T}" data-a="tab" data-s="${s.id}"><span class="n"><span class="dot ${c}"></span>Etapa ${s.n}${n?`<span class="b">${n}</span>`:''}</span><span class="t">${esc(s.short)}</span></button>` }).join('');
  renderPanel(T);

  const nd = ST.filter(s => approvedOn(s.id)).length;
  $('#barI').style.width = Math.round(nd/ST.length*100)+'%';
  const dl = pd(proj.deadline); let left = '';
  if (dl && nd < ST.length) { const d = Math.round((dl - today())/864e5); left = d >= 0 ? `<div>${d}<span>${plural(d,'zi','zile')} până la final</span></div>` : `<div class="late">${-d}<span>zile peste termen</span></div>` }
  $('#big').innerHTML = `<div>${nd} / ${ST.length}<span>etape aprobate</span></div>` + (proj.start?`<div>${esc(fd(proj.start))}<span>început</span></div>`:'') + (proj.deadline?`<div>${esc(fd(proj.deadline))}<span>finalizare estimată</span></div>`:'') + left;
  $('#tbody').innerHTML = ST.map((s,i) => { const st = stages[s.id] || {}; const [c,l] = stageState(i); const ap = approvedOn(s.id); const late = !ap && pd(st.end_date) && pd(st.end_date) < today();
    return `<tr><td class="n" data-l="Nr.">${s.n}</td><td data-l="Etapa"><strong>${esc(s.t)}</strong></td><td data-l="Început">${esc(fd(st.start))}</td><td data-l="Termen" class="${late?'late':''}">${esc(fd(st.end_date))}</td><td data-l="Aprobat la">${esc(fd(ap))}</td><td data-l="Status"><span class="pill ${c}">${esc(l)}</span></td></tr>` }).join('');

  const ad = $('#admin'); if (ad) ad.innerHTML = designer() ? adminHTML(T) : '';
}

function renderPanel(T){
  const i = ST.findIndex(s => s.id === T), s = ST[i], G = groups(s.id), [c,l] = stageState(i), ap = approvedOn(s.id);
  let h = `<div class="phead"><div><div class="cap mute">Etapa ${s.n}</div><h2 style="margin-top:10px">${esc(s.t.toLowerCase())}</h2></div><span class="pill ${c}">${esc(l)}</span></div><p class="inc">${esc(s.inc)}</p>`;
  if (!G.length) {
    h += `<div class="lock">${!loaded?'Se încarcă…':c==='ok'?'Această etapă a fost realizată și discutată înainte de lansarea portalului.':i>curIdx()?'Această etapă începe după ce aprobați etapa anterioară.':designer()?'Încă nu ai încărcat nimic în această etapă. Folosește panoul designer de mai jos.':'Lucrăm la această etapă. Materialele vor apărea aici imediat ce sunt gata.'}</div>`;
  } else {
    const rooms = {}; for (const g of G) { const r = g.cur.room || 'Altele'; (rooms[r] = rooms[r] || []).push(g) }
    for (const r of Object.keys(rooms)) {
      const rg = rooms[r], na = rg.filter(g => status(g.cur.id) === 'approve').length;
      h += `<div class="room"><h3>${esc(r.toLowerCase())}<small>${na} din ${rg.length} ${plural(rg.length,'aprobată','aprobate')}</small></h3><div class="cards">${rg.map(g => { const it = g.cur, [sc,sl] = SL[status(it.id)]; const nc = fb.filter(x => x.item === it.id && x.kind === 'changes').length;
        return `<button class="card" data-a="open" data-s="${s.id}" data-g="${esc(g.gid)}" aria-label="Deschide ${esc(it.title)}"><div class="im">${isImg(it)?`<img src="${esc(R(it.path))}" alt="${esc(it.title)}" loading="lazy">`:'<div class="pdf">PDF</div>'}<div class="tag"><span class="pill ${sc}">${esc(sl)}</span></div><span class="open">Deschide</span></div><div class="ct"><b>${esc(it.title||'Fără titlu')}</b><span>V${esc(it.ver)}${nc?` · ${nc} ${plural(nc,'comentariu','comentarii')}`:''}${unread(g)?' · <em class="rnew">răspuns nou de la KAI</em>':''}</span></div></button>` }).join('')}</div></div>`;
    }
    if (!ap && !designer() && i === curIdx()) {
      const allOk = G.every(g => status(g.cur.id) === 'approve');
      h += `<div class="stapp"><p>${allOk?'Ați aprobat toate materialele acestei etape. Confirmați etapa ca să trecem la următoarea.':'Când toate randările vă plac, puteți aproba întreaga etapă dintr-un singur pas.'}</p><button class="${allOk?'gold':''}" data-a="approveStage" data-s="${s.id}">Aprob etapa ${s.n}</button><span class="msg" id="smsg"></span></div>`;
    } else if (ap) h += `<div class="stapp"><p>Etapa a fost aprobată pe ${esc(fd(ap))}.</p></div>`;
  }
  $('#panel').innerHTML = h;
}

function adminHTML(T){
  const link = `${C.site}/?p=${token}`;
  return `<div class="admin"><h3>panou designer</h3><p class="mute" style="margin:6px 0 0">Doar tu vezi această secțiune.</p>
  <div class="cap" style="margin-top:22px">Linkul clientului</div>
  <div class="row" style="margin-top:8px"><input id="clink" readonly value="${esc(link)}" style="flex:1;min-width:220px"><button data-a="copyLink">Copiază</button><span class="msg" id="lmsg"></span></div>
  <div class="cap" style="margin-top:22px">Datele proiectului</div>
  <div class="grid"><label>Numele proiectului<input id="p_name" value="${esc(proj.name)}"></label><label>Client<input id="p_client" value="${esc(proj.client)}"></label><label>Adresa<input id="p_address" value="${esc(proj.address)}"></label><label>Început<input type="date" id="p_start" value="${esc(proj.start||'')}"></label><label>Finalizare estimată<input type="date" id="p_deadline" value="${esc(proj.deadline||'')}"></label></div>
  <div class="cap" style="margin-top:26px">Termenele etapelor</div>
  <div class="sdates">${ST.map(s => { const st = stages[s.id] || {}; return `<b>${s.n} ${esc(s.short)}</b><label>Început<input type="date" id="${s.id}_start" value="${esc(st.start||'')}"></label><label>Termen<input type="date" id="${s.id}_end" value="${esc(st.end_date||'')}"></label><label>Aprobată la<input type="date" id="${s.id}_approvedAt" value="${esc(st.approved_at||'')}"></label>` }).join('')}</div>
  <div class="row"><button class="solid" data-a="save">Salvează datele</button><span class="msg" id="pmsg"></span></div>
  <div class="cap" style="margin-top:30px">Încarcă randări sau planuri</div>
  <div class="grid"><label>Etapa<select id="u_stage">${ST.map(s => `<option value="${s.id}" ${s.id===T?'selected':''}>${s.n} · ${esc(s.t)}</option>`).join('')}</select></label>
   <label>Încăpere<input id="u_room" list="roomsL" placeholder="ex. Living, Bucătărie, Dormitor"></label><datalist id="roomsL">${[...new Set(items.map(i => i.room).filter(Boolean))].map(r => `<option value="${esc(r)}">`).join('')}</datalist>
   <label>Titlu (opțional)<input id="u_title" placeholder="ex. Vedere spre fereastră"></label>
   <label>Fișiere (JPG, PNG, WEBP, PDF)<input type="file" id="u_files" multiple accept="image/jpeg,image/png,image/webp,application/pdf"></label></div>
  <div class="row"><button class="solid" data-a="upload">Încarcă</button><span class="msg" id="umsg">Fiecare fișier devine o randare care așteaptă aprobarea clientului. Imaginile se micșorează automat la 4K.</span></div></div>`;
}

/* ---------- vizualizarea unei randări ---------- */
function vData(){
  const G = groups(V.stage); const gi = G.findIndex(g => g.gid === V.gid); if (gi < 0) return null;
  const g = G[gi]; const it = g.all.find(x => x.id === V.ver) || g.cur; return {G, gi, g, it, latest: it.id === g.cur.id};
}
function openV(sid, gid){ V = {stage:sid, gid, ver:null, pin:null, files:[], reply:null}; document.body.style.overflow = 'hidden'; $('#vw').classList.add('on'); renderV(true); $('#vClose').focus() }
function closeV(){ stopRec(true); V = null; $('#vw').classList.remove('on'); document.body.style.overflow = ''; if (pendingR) render() }
function attHTML(files){
  if (!files || !files.length) return '';
  return `<div class="att">${files.map(f => { const u = U(f.path), t = f.type || '';
    if (t.startsWith('image/')) return `<img src="${esc(u)}" alt="${esc(f.name)}" data-a="zoomimg" data-u="${esc(u)}" loading="lazy">`;
    if (t.startsWith('audio/')) return `<audio controls preload="none" src="${esc(u)}"></audio>`;
    if (t.startsWith('video/')) return `<video controls preload="metadata" src="${esc(u)}"></video>`;
    return `<a href="${esc(u)}" target="_blank" rel="noopener">📎 ${esc(f.name)} (${esc(size(f.size||0))})</a>` }).join('')}</div>`;
}
function chipsHTML(){
  if (!V.files.length) return '';
  return `<div class="chips">${V.files.map((f,k) => `<div class="chip">${f.type.startsWith('audio/')?`<audio controls src="${esc(f.url)}"></audio>`:`<span>${f.type.startsWith('image/')?'🖼':f.type.startsWith('video/')?'🎬':'📎'} ${esc(f.name)} · ${esc(size(f.file.size))}</span>`}<button data-a="rmfile" data-k="${k}" aria-label="Elimină">✕</button></div>`).join('')}</div>`;
}
function renderV(force){
  if (!V) return;
  if (!force && busyIn('#vw')) { pendingV = true; return }
  pendingV = false;
  const d = vData(); if (!d) { closeV(); return }
  const {G, gi, g, it, latest} = d, s = ST.find(x => x.id === V.stage), st = status(it.id), [sc,sl] = SL[st], dz = designer();
  if (!dz) markSeen(g.gid);
  const F = fb.filter(x => x.item === it.id); let n = 0; const nums = {}; for (const x of F) if (x.kind === 'changes' && !x.parent) nums[x.id] = ++n;
  const RP = V.reply && F.find(x => x.id === V.reply);
  const quote = RP ? `<div class="quote"><span>Răspundeți la ${nums[RP.id]?'comentariul '+nums[RP.id]:'comentariul lui '+esc(RP.role==='designer'?'KAI':(RP.author||'client'))}:</span> «${esc((RP.text||(RP.files.length?'fișier atașat':'')).slice(0,140))}${(RP.text||'').length>140?'…':''}» <button class="line" data-a="unreply">Anulează</button></div>` : '';
  $('#vTitle').innerHTML = `<span class="mute">Etapa ${s.n} · ${esc(it.room||'')}</span><br><b>${esc(it.title||'Fără titlu')}</b>`;
  $('#vCount').textContent = `${gi+1} din ${G.length}`;
  const tap = latest && !dz && isImg(it);
  $('#vStage').innerHTML = (isImg(it) ? `<div class="pinw ${tap?'tap':''}" id="pinw"><img id="vImg" src="${esc(R(it.path))}" alt="${esc(it.title)}">${F.filter(x => x.x != null).map(x => `<button class="pin ${x.done?'done':''}" style="left:${(+x.x*100).toFixed(2)}%;top:${(+x.y*100).toFixed(2)}%" data-a="goC" data-c="${esc(x.id)}" aria-label="Comentariul ${nums[x.id]||''}">${nums[x.id]||'•'}</button>`).join('')}${V.pin?`<span class="pin new" style="left:${(V.pin.x*100).toFixed(2)}%;top:${(V.pin.y*100).toFixed(2)}%">${n+1}</span>`:''}</div>`
    : `<a href="${esc(R(it.path))}" target="_blank" rel="noopener" style="font-family:var(--h);font-size:48px">Deschide PDF ↗</a>`) +
    (G.length > 1 ? `<button class="nav p" data-a="vnav" data-d="-1" aria-label="Randarea anterioară">‹</button><button class="nav n" data-a="vnav" data-d="1" aria-label="Randarea următoare">›</button>` : '');

  let h = `<div class="row" style="margin:0;justify-content:space-between"><span class="pill ${sc}">${esc(sl)}</span>${isImg(it)?`<a href="${esc(R(it.path))}" target="_blank" rel="noopener" class="mute" style="font-size:14px">Rezoluție completă ↗</a>`:''}</div>`;
  if (g.all.length > 1) h += `<div><div class="cap mute" style="margin-bottom:6px">Versiuni</div><div class="vers">${g.all.map(x => `<button aria-pressed="${x.id===it.id}" data-a="ver" data-i="${esc(x.id)}">V${esc(x.ver)}${x.id===g.cur.id?' · actuală':''}</button>`).join('')}</div></div>`;
  const tools = `<div class="tools"><button data-a="rec" id="recBtn" class="${rec?'rec':''}">${rec?'■ Oprește înregistrarea':'🎤 Mesaj vocal'}</button><button data-a="attach">📎 Atașează fișiere</button><input type="file" id="vFiles" multiple hidden></div>${chipsHTML()}`;
  if (!latest) h += `<div class="hint">Vă uitați la o versiune mai veche. Pentru aprobare și comentarii deschideți <b>versiunea actuală</b>.</div>`;
  else if (dz) {
    h += `<div class="cmp" id="vCmp">${quote}<div class="lbl">${RP?'Răspunsul tău':'Mesaj pentru client'}</div><textarea id="vTxt" placeholder="${RP?'ex. Da, putem pune piatră și pe blat. Vă trimit varianta în V2.':'ex. Am schimbat culoarea, vedeți V2.'}"></textarea>${tools}<div class="row" style="margin-top:8px"><button class="solid" data-a="send" data-k="note">Trimite răspunsul</button><span class="msg" id="vMsg"></span></div></div>
    <div><div class="cap mute" style="margin-bottom:6px">Versiune nouă</div><input type="file" id="vFile" accept="image/jpeg,image/png,image/webp,application/pdf"><div class="row"><button data-a="newver">Încarcă V${g.cur.ver+1}</button><button class="line" data-a="del">${confirmDel===it.id?'Sigur? Apasă din nou':'Șterge'}</button><span class="msg" id="nvMsg"></span></div></div>`;
  } else {
    h += st === 'approve' ? `<div class="hint">Ați aprobat această randare. Dacă totuși vreți o modificare, atingeți imaginea și scrieți.</div>`
      : `<button class="gold" data-a="send" data-k="approve" style="min-height:52px;font-size:18px">✓ Aprob această randare</button>`;
    if (RP) h += `<div class="cmp" id="vCmp">${quote}<div class="lbl">Răspunsul dumneavoastră</div><textarea id="vTxt" placeholder="Scrieți aici…"></textarea>${tools}<div class="row" style="margin-top:8px"><button class="solid" data-a="send" data-k="note">Trimite răspunsul</button><span class="msg" id="vMsg"></span></div></div>`;
    else h += `<div class="cmp" id="vCmp">${isImg(it)?(V.pin?`<div class="hint" style="margin-bottom:10px">Ați marcat <b>punctul ${n+1}</b> pe imagine. Scrieți, înregistrați sau atașați ce modificăm acolo.</div>`:`<div class="hint" style="margin-bottom:10px"><b>Vreți o modificare?</b> Atingeți imaginea exact în locul respectiv, apoi scrieți, înregistrați un mesaj vocal sau atașați o poză.</div>`):''}
      <div class="lbl">${V.pin?'Ce modificăm în acest punct?':'Modificare sau observație'}</div><textarea id="vTxt" placeholder="ex. Canapeaua mai deschisă, fără covor, altă lampă…"></textarea>${tools}
      <div class="row" style="margin-top:8px"><button class="solid" data-a="send" data-k="changes">Trimite modificarea</button>${V.pin?'<button class="line" data-a="unpin">Anulează punctul</button>':''}<span class="msg" id="vMsg"></span></div></div>`;
  }
  const one = (x, sub) => { const cls = (sub?'rep ':'') + (x.kind==='changes' ? (x.done?'done':'') : x.kind==='approve' ? 'appr' : x.role==='designer' ? 'note kai' : 'note');
    const canR = !sub && x.kind !== 'approve' && latest && (dz ? x.role !== 'designer' : true);
    return `<div class="m ${cls}" id="c_${esc(x.id)}"><span class="no">${x.kind==='changes'&&!sub?nums[x.id]:x.kind==='approve'?'✓':x.role==='designer'?'K':'↩'}</span><div><small>${esc(x.role==='designer'?'KAI':(x.author||'Client'))} · ${esc(ft(x.at))}${x.done?' · rezolvat':''}</small>${x.kind==='approve'?'<b>A aprobat randarea</b>':''}<div class="${x.done?'done-t':''}">${esc(x.text)}</div>${attHTML(x.files)}<div class="acts">${canR?`<button data-a="reply" data-c="${esc(x.id)}">↩ Răspunde</button>`:''}${dz&&x.kind==='changes'&&!sub?`<button data-a="done" data-c="${esc(x.id)}">${x.done?'Redeschide':'Marchează rezolvat'}</button>`:''}</div></div></div>` };
  const top = F.filter(x => !x.parent || !F.some(y => y.id === x.parent));
  h += `<div class="list"><div class="cap mute" style="margin-bottom:4px">Comentarii (${F.length})</div>${top.length ? top.map(x => one(x,false) + F.filter(y => y.parent === x.id).map(y => one(y,true)).join('')).join('') : '<p class="mute" style="margin:8px 0 0;font-size:15px">Încă nu sunt comentarii.</p>'}</div>`;
  const keep = $('#vTxt')?.value || '';
  $('#vSide').innerHTML = h;
  if (keep && $('#vTxt')) $('#vTxt').value = keep;
}

/* ---------- mesaj vocal ---------- */
async function startRec(){
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { vmsg('Browserul nu permite înregistrarea. Puteți atașa un fișier audio.'); return }
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({audio:true}) } catch(e) { vmsg('Permiteți accesul la microfon ca să înregistrați.'); return }
  const type = ['audio/webm;codecs=opus','audio/mp4','audio/webm','audio/ogg'].find(t => MediaRecorder.isTypeSupported?.(t)) || '';
  const mr = new MediaRecorder(stream, type ? {mimeType:type} : undefined), chunks = [], t0 = Date.now();
  mr.ondataavailable = e => e.data.size && chunks.push(e.data);
  mr.onstop = () => {
    stream.getTracks().forEach(t => t.stop());
    if (rec?.discard || !chunks.length) { rec = null; renderV(true); return }
    const mt = (mr.mimeType || 'audio/webm').split(';')[0], ext = mt.includes('mp4') ? 'm4a' : mt.includes('ogg') ? 'ogg' : 'webm';
    const blob = new Blob(chunks, {type:mt}), name = `mesaj-vocal-${new Date().toLocaleTimeString('ro-RO').replace(/:/g,'-')}.${ext}`;
    const file = new File([blob], name, {type:mt});
    rec = null; if (V) V.files.push({file, name, type:mt, url:URL.createObjectURL(blob)}); renderV(true);
  };
  mr.start(); rec = {mr, t0, timer: setInterval(() => { const b = $('#recBtn'); if (b) b.textContent = `■ Oprește (${Math.floor((Date.now()-t0)/60000)}:${String(Math.floor((Date.now()-t0)/1000)%60).padStart(2,'0')})` }, 500)};
  renderV(true);
}
function stopRec(discard){ if (!rec) return; clearInterval(rec.timer); rec.discard = !!discard; try { rec.mr.stop() } catch(e) { rec = null } }
const vmsg = t => { const m = $('#vMsg'); if (m) m.textContent = t };

/* ---------- încărcări ---------- */
async function shrink(f, max = 3840){
  if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return f;
  try { const bm = await createImageBitmap(f); const sc = Math.min(1, max/Math.max(bm.width, bm.height));
    if (sc === 1 && f.size < 6e6) { bm.close?.(); return f }
    const c = document.createElement('canvas'); c.width = Math.round(bm.width*sc); c.height = Math.round(bm.height*sc);
    c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height); bm.close?.();
    const b = await new Promise(r => c.toBlob(r, 'image/jpeg', .9)); return b && b.size < f.size ? new File([b], f.name.replace(/\.\w+$/,'.jpg'), {type:'image/jpeg'}) : f }
  catch(e) { return f }
}
async function uploadAttachments(list, onp){
  const out = [];
  for (let k = 0; k < list.length; k++) {
    const f = list[k]; if (f.file.size > MAX) throw new Error(`„${f.name}” are peste 50 MB. Trimiteți un fișier mai mic sau un link.`);
    onp?.(`Se încarcă ${k+1} din ${list.length}…`);
    const path = `${token}/${uid()}-${safeName(f.name)}`;
    const { error } = await sb.storage.from('uploads').upload(path, f.file, {contentType: f.type || 'application/octet-stream', upsert:false});
    if (error) throw error;
    out.push({path, name:f.name, type:f.type || 'application/octet-stream', size:f.file.size});
  }
  return out;
}

/* ---------- acțiuni ---------- */
const val = id => { const e = document.getElementById(id); return e ? e.value.trim() : '' };
const errText = e => (e && e.message) ? e.message : 'Nu s-a putut salva. Încercați din nou.';
async function act(b){
  const a = b.dataset.a;
  if (a === 'tab') { tab = b.dataset.s; render(); $('#etape').scrollIntoView({behavior:'smooth'}); return }
  if (a === 'open') { tab = b.dataset.s; render(); openV(b.dataset.s, b.dataset.g); return }
  if (a === 'vnav') { const d = vData(); if (!d) return; stopRec(true); const ng = d.G[(d.gi + (+b.dataset.d) + d.G.length) % d.G.length]; V = {stage:V.stage, gid:ng.gid, ver:null, pin:null, files:[], reply:null}; confirmDel = ''; renderV(true); return }
  if (a === 'ver') { V.ver = b.dataset.i; V.pin = null; renderV(true); return }
  if (a === 'unpin') { V.pin = null; renderV(true); return }
  if (a === 'reply') { V.reply = b.dataset.c; V.pin = null; renderV(true); const c = $('#vCmp'); c?.scrollIntoView({behavior:'smooth', block:'center'}); setTimeout(() => $('#vTxt')?.focus({preventScroll:true}), 300); return }
  if (a === 'unreply') { V.reply = null; renderV(true); return }
  if (a === 'goC') { document.getElementById('c_'+b.dataset.c)?.scrollIntoView({behavior:'smooth', block:'center'}); return }
  if (a === 'zoomimg') { window.open(b.dataset.u, '_blank', 'noopener'); return }
  if (a === 'rec') { rec ? stopRec(false) : startRec(); return }
  if (a === 'attach') { $('#vFiles').click(); return }
  if (a === 'rmfile') { const f = V.files.splice(+b.dataset.k, 1)[0]; if (f?.url) URL.revokeObjectURL(f.url); renderV(true); return }
  if (a === 'copyLink') { try { await navigator.clipboard.writeText(val('clink')); $('#lmsg').textContent = 'Copiat' } catch(e) { $('#clink').select() } return }
  const msg = b.parentElement.querySelector('.msg');
  try {
    if (a === 'send') {
      if (rec) { vmsg('Opriți întâi înregistrarea.'); return }
      const d = vData(), k = b.dataset.k, t = val('vTxt');
      if (k !== 'approve' && !t && !V.files.length) { vmsg(k === 'note' ? 'Scrieți răspunsul sau atașați un fișier.' : 'Scrieți, înregistrați sau atașați ce ați dori să modificăm.'); $('#vTxt')?.focus(); return }
      b.disabled = true;
      const files = await uploadAttachments(V.files, vmsg);
      if (designer()) {
        const { error } = await sb.from('feedback').insert({project_id:proj.id, item_id:d.it.id, stage:d.it.stage, kind:'note', text:t, files, role:'designer', author:'KAI', parent:V.reply||null}); if (error) throw error;
      } else {
        const args = {t:token, p_item:d.it.id, p_stage:null, p_kind:k, p_text:t, p_x:null, p_y:null, p_files:files, p_author:proj.client||''};
        if (V.reply) { args.p_kind = 'note'; args.p_parent = V.reply }
        if (k === 'changes' && V.pin) { args.p_x = +V.pin.x.toFixed(4); args.p_y = +V.pin.y.toFixed(4) }
        const { error } = await sb.rpc('portal_feedback', args); if (error) throw error;
      }
      V.files.forEach(f => f.url && URL.revokeObjectURL(f.url)); V.files = []; V.pin = null; V.reply = null;
      if ($('#vTxt')) $('#vTxt').value = '';
      await load(); render();
      if (k === 'approve') { const ng = groups(V.stage).find(g => status(g.cur.id) === 'pending'); if (ng) V = {stage:V.stage, gid:ng.gid, ver:null, pin:null, files:[], reply:null} }
      renderV(true); if (k !== 'approve') vmsg(designer() ? 'Trimis. Clientul vede răspunsul pe pagina lui.' : 'Trimis. Mulțumim!');
      return;
    }
    if (a === 'approveStage') { b.disabled = true; const { error } = await sb.rpc('portal_feedback', {t:token, p_item:null, p_stage:b.dataset.s, p_kind:'stage', p_text:'', p_x:null, p_y:null, p_files:[], p_author:proj.client||''}); if (error) throw error; await refresh(); return }
    if (!designer()) return;
    if (a === 'save') { b.disabled = true;
      const { error } = await sb.from('projects').update({name:val('p_name')||'Proiect nou', client:val('p_client'), address:val('p_address'), start:val('p_start')||null, deadline:val('p_deadline')||null}).eq('id', proj.id); if (error) throw error;
      const rows = ST.map(s => ({project_id:proj.id, stage:s.id, start:val(s.id+'_start')||null, end_date:val(s.id+'_end')||null, approved_at:val(s.id+'_approvedAt')||null}));
      const r2 = await sb.from('stages').upsert(rows); if (r2.error) throw r2.error;
      b.disabled = false; document.activeElement?.blur(); await refresh(); $('#pmsg').textContent = 'Salvat'; return }
    if (a === 'upload') {
      const inp = $('#u_files'), files = [...(inp.files||[])], s = val('u_stage'); if (!files.length) { msg.textContent = 'Alege cel puțin un fișier.'; return }
      const room = val('u_room') || ST.find(x => x.id === s).room || 'Altele', title = val('u_title'); b.disabled = true;
      files.sort((x,y) => x.name.localeCompare(y.name, undefined, {numeric:true}));
      const base = groups(s).filter(g => g.cur.room === room).length;
      for (let k = 0; k < files.length; k++) { msg.textContent = `Se pregătește și se încarcă ${k+1} din ${files.length}…`;
        const f = await shrink(files[k]), id = uid(), path = `${proj.id}/${id}.${(f.name.split('.').pop()||'jpg').toLowerCase()}`;
        const up = await sb.storage.from('renders').upload(path, f, {contentType:f.type, upsert:false}); if (up.error) throw up.error;
        const { error } = await sb.from('items').insert({id, project_id:proj.id, stage:s, room, title: title ? (files.length > 1 ? title+' '+(k+1) : title) : 'Vedere '+(base+k+1), path, ct:f.type, ver:1, grp:id, sort: Date.now()/1000 + k/1000}); if (error) throw error }
      inp.value = ''; b.disabled = false; tab = s; document.activeElement?.blur(); await refresh(); $('#umsg').textContent = 'Încărcat. Clientul vede acum randările ca „Așteaptă aprobarea”.'; return }
    if (a === 'newver') {
      const d = vData(), f0 = $('#vFile')?.files?.[0]; if (!f0) { $('#nvMsg').textContent = 'Alege fișierul.'; return } b.disabled = true; $('#nvMsg').textContent = 'Se încarcă…';
      const f = await shrink(f0), id = uid(), path = `${proj.id}/${id}.${(f.name.split('.').pop()||'jpg').toLowerCase()}`;
      const up = await sb.storage.from('renders').upload(path, f, {contentType:f.type}); if (up.error) throw up.error;
      const { error } = await sb.from('items').insert({id, project_id:proj.id, stage:d.it.stage, room:d.it.room, title:d.it.title, path, ct:f.type, ver:d.g.cur.ver+1, grp:d.g.gid, sort:d.g.all[0].sort}); if (error) throw error;
      V.ver = null; await refresh(); return }
    if (a === 'del') { const d = vData(); if (confirmDel !== d.it.id) { confirmDel = d.it.id; renderV(true); return } confirmDel = '';
      const { error } = await sb.from('items').delete().eq('id', d.it.id); if (error) throw error; await sb.storage.from('renders').remove([d.it.path]); await refresh(); return }
    if (a === 'done') { const x = fb.find(f => f.id === b.dataset.c); b.disabled = true; const { error } = await sb.from('feedback').update({done:!x.done}).eq('id', x.id); if (error) throw error; await refresh(); return }
  } catch(e) { b.disabled = false; if (msg) msg.textContent = errText(e); else vmsg(errText(e)) }
}

function bindProject(){
  document.addEventListener('click', e => {
    if (V) { const img = e.target.closest('#vImg'); const w = $('#pinw');
      if (img && w && w.classList.contains('tap')) { const r = img.getBoundingClientRect();
        V.pin = {x:Math.min(1,Math.max(0,(e.clientX-r.left)/r.width)), y:Math.min(1,Math.max(0,(e.clientY-r.top)/r.height))};
        renderV(true); const ta = $('#vTxt'); if (ta) { ta.focus({preventScroll: innerWidth > 860}); if (innerWidth <= 860) ta.scrollIntoView({block:'center'}) } return } }
    const b = e.target.closest('[data-a]'); if (b) { e.preventDefault(); act(b) }
  });
  document.addEventListener('change', e => { if (e.target.id === 'vFiles' && V) { for (const f of e.target.files) V.files.push({file:f, name:f.name, type:f.type || 'application/octet-stream', url: f.type.startsWith('audio/') ? URL.createObjectURL(f) : ''}); renderV(true) } });
  document.addEventListener('focusout', () => setTimeout(() => { if (pendingR && !busyIn('#admin,#panel')) render(); if (pendingV && !busyIn('#vw')) renderV() }, 0));
  $('#vClose').addEventListener('click', closeV);
  $('#asClient')?.addEventListener('click', () => { asClient = !asClient; render(); renderV(true) });
  document.addEventListener('keydown', e => { if (!V) return; if (e.key === 'Escape') { if (V.pin) { V.pin = null; renderV(true) } else closeV(); return }
    if (/^(TEXTAREA|INPUT)$/.test(document.activeElement?.tagName)) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const b = document.createElement('b'); b.dataset.a = 'vnav'; b.dataset.d = e.key === 'ArrowRight' ? 1 : -1; act(b) } });
  setInterval(() => { if (document.visibilityState === 'visible' && !V?.files?.length && !rec) refresh() }, 30000);
}

/* ---------- pornire ---------- */
const PROJECT_HTML = $('#projectTpl')?.innerHTML || '';
async function startProject(){
  $('#app').innerHTML = PROJECT_HTML; render();
  try { if (await load()) { render(); const i = new URLSearchParams(location.hash.slice(1)).get('i'); if (i) { const it = items.find(x => x.id === i); if (it) openV(it.stage, it.grp) } } }
  catch(e) { note('Nu s-au putut încărca datele. Verificați conexiunea.') }
}

if (MODE === 'client') {
  token = new URLSearchParams(location.search).get('p') || new URLSearchParams(location.hash.slice(1)).get('p');
  bindProject();
  if (!token) showInvalid(); else startProject();
  return;
}

/* ---------- designer: autentificare și lista proiectelor ---------- */
async function stats(){
  const [i, f] = await Promise.all([sb.from('items').select('id,project_id,grp,ver'), sb.from('feedback').select('item_id,kind,created_at')]);
  const latest = {}; for (const it of i.data||[]) { const k = it.grp; if (!latest[k] || latest[k].ver < it.ver) latest[k] = it }
  const last = {}; for (const x of (f.data||[]).filter(x => x.kind === 'approve' || x.kind === 'changes').sort((a,b) => a.created_at < b.created_at ? -1 : 1)) last[x.item_id] = x.kind;
  const out = {}; for (const it of Object.values(latest)) { const o = out[it.project_id] = out[it.project_id] || {w:0,c:0,a:0,n:0}; o.n++; const s = last[it.id]; if (!s) o.w++; else if (s === 'changes') o.c++; else o.a++ }
  return out;
}
async function showList(){
  V = null; $('#vw').classList.remove('on'); document.body.style.overflow = '';
  $('#dbar').hidden = true;
  $('#app').innerHTML = `<header class="wrap top"><img class="logo" src="logo.png" alt="KAI Interior Design"><div class="cap" style="text-align:right">Designer</div></header><section class="wrap hero"><div class="cap mute">Designer</div><h1>proiectele mele</h1><div class="plist" id="plist"><p class="mute">Se încarcă…</p></div>
    <div class="admin"><h3>proiect nou</h3><div class="grid"><label>Numele proiectului<input id="n_name" placeholder="ex. Casă în 2 nivele"></label><label>Client<input id="n_client"></label><label>Adresa<input id="n_address" placeholder="ex. Suceava"></label></div><div class="row"><button class="solid" id="n_go">Creează proiectul</button><span class="msg" id="n_msg"></span></div></div>
    <div class="row"><button class="line" id="logout">Ieși din cont</button></div></section>`;
  $('#logout').onclick = async () => { await sb.auth.signOut(); location.hash = ''; boot() };
  $('#n_go').onclick = async () => { const name = val('n_name'); if (!name) { $('#n_msg').textContent = 'Scrie numele proiectului.'; return }
    const { data, error } = await sb.from('projects').insert({name, client:val('n_client'), address:val('n_address')}).select().single();
    if (error) { $('#n_msg').textContent = error.message; return } location.hash = 'p=' + data.id };
  const [{ data, error }, st] = await Promise.all([sb.from('projects').select('*').eq('archived', false).order('created_at'), stats()]);
  if (error) { $('#plist').innerHTML = `<p class="msg">${esc(error.message)}</p>`; return }
  $('#plist').innerHTML = data.length ? data.map((p,i) => { const s = st[p.id] || {w:0,c:0,a:0,n:0};
    return `<button class="pj" data-p="${esc(p.id)}"><span class="n">Proiect ${String(i+1).padStart(2,'0')}</span><b>${esc(p.name)}</b><span class="a">${esc([p.client,p.address].filter(Boolean).join(' · '))}</span><span class="st">${s.c?`<span class="pill chg">${s.c} de modificat</span>`:''}${s.w?`<span class="pill now">${s.w} așteaptă clientul</span>`:''}${s.a?`<span class="pill ok">${s.a} aprobate</span>`:''}${!s.n?'<span class="pill">fără randări</span>':''}</span></button>` }).join('')
    : '<p class="mute">Încă nu ai proiecte. Creează primul mai jos.</p>';
  $('#plist').onclick = e => { const b = e.target.closest('.pj'); if (b) location.hash = 'p=' + b.dataset.p };
}
function showLogin(err){
  $('#dbar').hidden = true;
  $('#app').innerHTML = `<div class="login"><img class="logo" src="logo.png" alt="KAI Interior Design"><h1>intrare designer</h1>
    <form id="lf"><label>Email<input type="email" id="l_email" autocomplete="username" required></label><label style="margin-top:12px">Parolă<input type="password" id="l_pass" autocomplete="current-password" required></label><div class="row"><button class="solid" type="submit">Intră</button><span class="msg" id="l_msg">${esc(err||'')}</span></div></form></div>`;
  $('#lf').onsubmit = async e => { e.preventDefault(); $('#l_msg').textContent = 'Se verifică…';
    const { error } = await sb.auth.signInWithPassword({email:val('l_email'), password:$('#l_pass').value});
    if (error) $('#l_msg').textContent = 'Email sau parolă greșită.'; else boot() };
}
async function route(){
  const id = new URLSearchParams(location.hash.slice(1)).get('p');
  if (id) { proj = {id}; tab = null; asClient = false; loaded = false; items = []; fb = []; stages = {}; await startProject() }
  else showList();
}
async function boot(){
  const { data } = await sb.auth.getSession();
  if (!data.session) { showLogin(); return }
  const chk = await sb.rpc('kai_is_admin'); if (!chk.data) { await sb.auth.signOut(); showLogin('Acest cont nu are acces de designer.'); return }
  route();
}
bindProject();
$('#backList').addEventListener('click', () => { location.hash = '' });
window.addEventListener('hashchange', () => { if (sb) boot() });
boot();
})();
