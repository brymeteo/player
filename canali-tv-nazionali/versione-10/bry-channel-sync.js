/* ============================================================
   bry-channel-sync.js
   Modulo da includere nei player dei canali (web e decoder).
   Riceve in tempo reale da Firebase (Firestore) palinsesto, logo,
   sovraimpressioni e stato acceso/spento decisi da "Regia TV".

   Richiede firebase-app-compat.js e firebase-firestore-compat.js (v10.12.2, gstatic) caricati prima.
   ============================================================ */
(function () {
  const FX = {
    fade: [{opacity: 0}, {opacity: 1}],
    'slide-left': [{transform: 'translateX(-70px)', opacity: 0}, {transform: 'none', opacity: 1}],
    'slide-right': [{transform: 'translateX(70px)', opacity: 0}, {transform: 'none', opacity: 1}],
    'slide-up': [{transform: 'translateY(50px)', opacity: 0}, {transform: 'none', opacity: 1}],
    'slide-down': [{transform: 'translateY(-50px)', opacity: 0}, {transform: 'none', opacity: 1}],
    zoom: [{transform: 'scale(.5)', opacity: 0}, {transform: 'none', opacity: 1}],
    blur: [{filter: 'blur(14px)', opacity: 0}, {filter: 'none', opacity: 1}]
  };
  function playFx(el, name, dur, out) {
    if (!el) return Promise.resolve();
    if (el._fx) { try { el._fx.cancel(); } catch (e) {} el._fx = null; }
    if (!name || name === 'none' || !FX[name] || !el.animate) return Promise.resolve();
    const fr = out ? FX[name].slice().reverse() : FX[name];
    const a = el.animate(fr, {duration: dur || 600, easing: 'ease-in-out', fill: 'both'}); el._fx = a;
    // l'animazione di comparsa termina con opacity:1 e coprirebbe l'opacità impostata: la rimuoviamo a fine corsa
    return a.finished.then(function () { if (!out && el._fx === a) { try { a.cancel(); } catch (e) {} el._fx = null; } }).catch(function () {});
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const shiftYears = (ms, n) => { const d = new Date(ms); d.setFullYear(d.getFullYear() + n); return d.getTime(); };
  function inWindow(e, now) {
    if (!e.yearly) return now >= e.from && (!e.to || now < e.to);
    const y0 = new Date(e.from).getFullYear(), yn = new Date(now).getFullYear();
    for (let y = yn - 1; y <= yn; y++) {
      const sh = y - y0; if (sh < 0) continue;
      const f = shiftYears(e.from, sh), t = e.to ? shiftYears(e.to, sh) : Infinity;
      if (now >= f && now < t) return true;
    }
    return false;
  }
  function resolveLogo(ch, now) {
    const a = (ch.logoPlan || []).filter(e => inWindow(e, now)).sort((x, y) => y.from - x.from)[0];
    const pick = a ? {id: a.logoId, url: a.url} : (ch.logo && ch.logo.url ? {id: ch.logo.id, url: ch.logo.url} : null);
    if (!pick) return null;
    const l = (ch.logos || []).filter(function (x) { return x.id === pick.id; })[0] || (ch.logos || []).filter(function (x) { return x.url === pick.url; })[0];
    return {url: pick.url, style: l ? styleActive(l.style) : null};
  }
  // misure del logo: se "standard" non tocchiamo nulla (valgono i CSS originali della pagina)
  function opOf(st) { return st ? (st.op != null ? +st.op : (st.mode === 'custom' && st.opacity != null ? +st.opacity : null)) : null; }
  function styleActive(st) { return st && (st.mode === 'custom' || (opOf(st) != null && opOf(st) < 1)) ? st : null; }
  function applyLogoStyle(el, st) {
    ['top', 'right', 'bottom', 'left', 'width', 'maxWidth', 'maxHeight', 'opacity'].forEach(function (k) { el.style[k] = ''; });
    if (!st) return;
    const op = opOf(st); if (op != null && op < 1) el.style.opacity = op;
    if (st.mode !== 'custom') return;
    const c = st.corner || 'tr', my = (st.my == null ? 6 : st.my) + '%', mx = (st.mx == null ? 7 : st.mx) + '%';
    el.style.top = c[0] === 't' ? my : 'auto'; el.style.bottom = c[0] === 'b' ? my : 'auto';
    el.style.right = c[1] === 'r' ? mx : 'auto'; el.style.left = c[1] === 'l' ? mx : 'auto';
    el.style.width = (st.w || 23) + 'vw'; el.style.maxWidth = 'none'; el.style.height = 'auto';
  }
  function resolvePower(ch, now) {
    const ev = [];
    if (ch.power) ev.push({t: ch.power.ts || 0, on: ch.power.on !== false, screenUrl: ch.power.screenUrl});
    (ch.powerPlan || []).forEach(p => { if (p.at <= now) ev.push({t: p.at, on: p.on, screenUrl: p.screenUrl}); });
    ev.sort((a, b) => b.t - a.t);
    return ev[0] || {on: true};
  }
  function resolveOverlay(ch, now) {
    const a = (ch.overlayPlan || []).filter(e => now >= e.from && (!e.to || now < e.to)).sort((x, y) => y.from - x.from)[0];
    if (a && a.layout) return a.layout.elements || [];
    if (ch.overlay && ch.overlay.enabled && ch.overlay.layout) return ch.overlay.layout.elements || [];
    return [];
  }
  /* titoli legati a un film (ch.filmTitles): compaiono all'inizio / durante / verso la fine del film, solo fuori dagli stacchi */
  function titleEls(ch, item, sg, now) {
    const out = []; if (!item || !ch || sg.ad >= 0) return out;
    const content = ['promo', 'ident', 'ad'].indexOf(item.type) < 0, brk = item.brk && item.brk.length;
    const fd = brk ? (item.fdur || Math.max(1, item.dur - item.brk.reduce(function (a, b) { return a + (b.dur || 0); }, 0))) : item.dur, f = sg.film;
    (item.titles || []).forEach(function (t) { if (t.kind !== 'ticker' && t.els && t.els.length && f >= t.at && f < t.at + t.dur) t.els.forEach(function (e) { out.push(e); }); });
    (ch.filmTitles || []).forEach(function (r) {
      if (r.enabled === false || !r.els || !r.els.length) return;
      if ((r.from && now < r.from) || (r.to && now >= r.to)) return;
      if (!(r.all ? content : (r.films || []).some(function (x) { return (x.url && x.url === item.url) || (x.title && x.title === item.title); }))) return;
      const dur = +r.dur || 8, t0 = r.when === 'during' ? Math.max(0, (+r.at || 0) * 60) : r.when === 'end' ? Math.max(0, fd - (+r.at || 0) * 60 - dur) : 0, ev = (+r.every || 0) * 60;
      let on = false;
      if (f >= t0) { if (ev > 0) { const k = Math.floor((f - t0) / ev); on = f < t0 + k * ev + dur && t0 + k * ev < fd; } else on = f < t0 + dur; }
      if (on) r.els.forEach(function (e) { out.push(e); });
    });
    return out;
  }
/* ===== Promi e avvisi: grafica "lower third" (codice condiviso admin/player) ===== */
const LT_CSS = `.bry-lt{position:absolute;display:flex;align-items:stretch;gap:calc(var(--u,1px)*1.4);padding:calc(var(--u,1px)*1.5) calc(var(--u,1px)*2.8) calc(var(--u,1px)*1.5) calc(var(--u,1px)*1.5);border-radius:calc(var(--u,1px)*1.2);font-family:'Segoe UI',system-ui,-apple-system,Roboto,Arial,sans-serif;color:#fff;max-width:58%;pointer-events:none;z-index:60;--k:1;box-sizing:border-box}
.lt-s-s{--k:.8}.lt-s-l{--k:1.25}
.lt-p-bl{left:4%;bottom:8%}.lt-p-br{right:4%;bottom:8%}.lt-p-tl{left:4%;top:8%}.lt-p-tr{right:4%;top:8%}
.bry-lt .lt-bar{width:calc(var(--u,1px)*.6);border-radius:99px;background:var(--ac,#e9b949);flex:none}
.bry-lt .lt-poster{height:calc(var(--u,1px)*14*var(--k));aspect-ratio:2/3;object-fit:cover;border-radius:calc(var(--u,1px)*.7);box-shadow:0 4px 14px rgba(0,0,0,.5);flex:none}
.bry-lt .lt-body{display:flex;flex-direction:column;justify-content:center;gap:calc(var(--u,1px)*.5);min-width:0}
.bry-lt .lt-kick{font-size:calc(var(--u,1px)*1.7*var(--k));letter-spacing:.22em;text-transform:uppercase;font-weight:700;color:var(--ac,#e9b949)}
.bry-lt .lt-title{font-size:calc(var(--u,1px)*4.2*var(--k));font-weight:800;line-height:1.08;text-shadow:0 2px 8px rgba(0,0,0,.55)}
.bry-lt .lt-sub{font-size:calc(var(--u,1px)*2.4*var(--k));opacity:.88;font-weight:500}
.lt-elegante{background:linear-gradient(90deg,rgba(8,10,18,.92),rgba(8,10,18,.58));backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:0 10px 30px rgba(0,0,0,.45)}
.lt-vetro{background:rgba(255,255,255,.16);backdrop-filter:blur(14px) saturate(1.4);-webkit-backdrop-filter:blur(14px) saturate(1.4);border:1px solid rgba(255,255,255,.3);box-shadow:0 8px 24px rgba(0,0,0,.3)}
.lt-oro{background:linear-gradient(90deg,rgba(22,15,4,.94),rgba(22,15,4,.6));border:1px solid rgba(233,185,73,.55);box-shadow:0 10px 30px rgba(0,0,0,.5)}.lt-oro .lt-title{font-family:Georgia,'Times New Roman',serif;font-weight:700}
.lt-minimal{background:none;padding-left:0}.lt-minimal .lt-title,.lt-minimal .lt-sub,.lt-minimal .lt-kick{text-shadow:0 2px 10px rgba(0,0,0,.9)}`;
function ltWhen(ts, now) {
  const dMin = Math.round((ts - now) / 60000), a = new Date(ts), n = new Date(now), p = x => (x < 10 ? '0' : '') + x, hm = p(a.getHours()) + ':' + p(a.getMinutes());
  if (ts - now <= 5000) return 'ora'; if (dMin < 60) return dMin <= 1 ? 'tra pochissimo' : 'tra ' + dMin + ' minuti';
  const day0 = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(), dd = Math.round((day0(a) - day0(n)) / 864e5);
  if (dd === 0) return (a.getHours() >= 18 ? 'stasera' : 'oggi') + ' alle ' + hm; if (dd === 1) return 'domani alle ' + hm;
  const G = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'], M = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  return dd < 7 ? G[a.getDay()] + ' alle ' + hm : G[a.getDay()] + ' ' + a.getDate() + ' ' + M[a.getMonth()] + ' alle ' + hm;
}
const ltFill = (t, v) => String(t || '').replace(/\{(\w+)\}/g, (m, k) => v[k] != null ? v[k] : '');
function ltPickSlot(items, now, hm, tol) {
  const hp = String(hm || '21:00').split(':'), h = +hp[0] || 0, mi = +hp[1] || 0, tl = (+tol || 45) * 60000;
  for (let off = 0; off < 2; off++) {
    const d = new Date(now); d.setDate(d.getDate() + off); d.setHours(h, mi, 0, 0); const T = d.getTime();
    const c = items.filter(x => ['promo', 'ident', 'ad'].indexOf(x.type) < 0 && x.start > now && Math.abs(x.start - T) <= tl).sort((a, b) => Math.abs(a.start - T) - Math.abs(b.start - T));
    if (c[0]) return c[0];
  }
  return null;
}
function ltBuild(r, d) {
  const el = document.createElement('div'), cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  el.className = 'bry-lt lt-' + (r.style || 'elegante') + ' lt-p-' + (r.pos || 'bl') + ' lt-s-' + (r.size || 'm'); el.style.setProperty('--ac', r.accent || '#e9b949');
  const bar = document.createElement('div'); bar.className = 'lt-bar'; el.appendChild(bar);
  if (d.poster && r.poster !== false) { const im = document.createElement('img'); im.className = 'lt-poster'; im.onerror = () => im.remove(); im.src = d.poster; el.appendChild(im); }
  const b = document.createElement('div'); b.className = 'lt-body';
  [['lt-kick', d.kicker], ['lt-title', d.title], ['lt-sub', cap(d.sub)]].forEach(([c, t]) => { if (!t) return; const x = document.createElement('div'); x.className = c; x.textContent = t; b.appendChild(x); });
  el.appendChild(b); return el;
}
function ltAnim(el, anim, out) {
  const K = {slide:[{transform:'translateX(-70px)', opacity:0}, {transform:'none', opacity:1}], rise:[{transform:'translateY(46px)', opacity:0}, {transform:'none', opacity:1}], fade:[{opacity:0}, {opacity:1}], wipe:[{clipPath:'inset(0 100% 0 0)', opacity:0}, {clipPath:'inset(0 0 0 0)', opacity:1}]}[anim || 'slide'] || [{opacity:0}, {opacity:1}];
  try { const a = el.animate(out ? K.slice().reverse() : K, {duration:out ? 500 : 750, easing:out ? 'ease-in' : 'cubic-bezier(.2,.8,.2,1)', fill:'both'}); return a.finished.catch(() => {}); } catch (e) { return Promise.resolve(); }
}
  function ltContent(x) { return ['promo', 'ident', 'ad'].indexOf(x.type) < 0; }
  function ltResolve(r, item, items, now) {
    const own = item.start + item.dur * 1000; let t = null;
    if (r.kind === 'next') t = items.filter(function (x) { return ltContent(x) && x.start >= own - 1000 && x.id !== item.id; })[0];
    else if (r.kind === 'film') { const g = r.target || {}; t = items.filter(function (x) { return ltContent(x) && x.start > now && ((g.url && x.url === g.url) || (g.title && x.title === g.title)); })[0]; }
    else if (r.kind === 'tonight') t = ltPickSlot(items, now, r.slot, r.tol);
    const nx = items.filter(function (x) { return ltContent(x) && x.start >= own - 1000 && x.id !== item.id; })[0], ts = t ? t.start : now, p = function (x) { return (x < 10 ? '0' : '') + x; };
    if (r.kind !== 'custom' && !t) return null;
    const v = {titolo: t ? t.title : '', quando: ltWhen(ts, now), ora: p(new Date(ts).getHours()) + ':' + p(new Date(ts).getMinutes()), corrente: item.title, prossimo: nx ? nx.title : ''};
    return {kicker: ltFill(r.kicker, v), title: ltFill(r.title, v), sub: ltFill(r.sub, v), poster: (t && t.poster) || (r.kind === 'film' && r.target && r.target.poster) || ''};
  }
  function ltSample(r, item) {
    const v = {titolo: (r.target && r.target.title) || (item && item.title) || 'Titolo del film', quando: 'stasera alle 21:15', ora: '21:15', corrente: item ? item.title : 'Film in onda', prossimo: 'Prossimo film'};
    return {kicker: ltFill(r.kicker, v), title: ltFill(r.title, v), sub: ltFill(r.sub, v), poster: (r.target && r.target.poster) || (item && item.poster) || ''};
  }
  function ltSelect(ch, item, sg, items, now) {
    const tt = ch && ch[TESTMODE ? 'ltTestT' : 'ltTest'];
    if (tt && tt.rule && now >= tt.ts - 4000 && now < tt.ts + (tt.dur || 12) * 1000) return {r: tt.rule, d: (item && ltResolve(tt.rule, item, items, now)) || ltSample(tt.rule, item), sig: 'T' + tt.ts};
    if (!ch || !ch.avvisi || !item || !sg || sg.ad >= 0 || !ltContent(item)) return null;
    const brk = item.brk && item.brk.length, fd = brk ? (item.fdur || Math.max(1, item.dur - item.brk.reduce(function (a, b) { return a + (b.dur || 0); }, 0))) : item.dur, f = sg.film;
    for (let i = 0; i < ch.avvisi.length; i++) {
      const r = ch.avvisi[i]; if (r.enabled === false) continue;
      if (!r.all && !(r.films || []).some(function (x) { return (x.url && x.url === item.url) || (x.title && x.title === item.title); })) continue;
      const dur = +r.dur || 12, t0 = r.when === 'during' ? Math.max(0, (+r.at || 0) * 60) : r.when === 'end' ? Math.max(0, fd - (+r.at || 0) * 60 - dur) : 0, ev = (+r.every || 0) * 60;
      let on = false; if (f >= t0) { if (ev > 0) { const k = Math.floor((f - t0) / ev); on = f < t0 + k * ev + dur && t0 + k * ev < fd; } else on = f < t0 + dur; }
      if (!on) continue;
      const d = ltResolve(r, item, items, now); if (d) return {r: r, d: d, sig: r.id + '|' + d.kicker + '|' + d.title + '|' + d.poster};
    }
    return null;
  }
  function mkEl(e) {
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;left:' + e.x + '%;top:' + e.y + '%;width:' + e.w + '%;height:' + e.h + '%;opacity:' + e.opacity + ';z-index:' + e.z + ';pointer-events:none';
    if (e.type === 'text') {
      const t = document.createElement('div'); t.textContent = e.text;
      t.style.cssText = 'width:100%;height:100%;display:flex;align-items:center;white-space:pre-wrap;line-height:1.1;overflow:hidden;padding:0 .4em;text-shadow:0 1px 4px #000a;font-size:calc(var(--u,1px)*' + e.fs + ');color:' + e.color + ';font-weight:' + (e.bold ? 700 : 400) + ';background:' + (e.bg || 'transparent');
      d.appendChild(t);
    } else if (e.url) {
      const i = document.createElement('img'); i.src = e.url; i.style.cssText = 'width:100%;height:100%;object-fit:contain'; d.appendChild(i);
    }
    return d;
  }

  /**
   * opzioni:
   *  firebaseConfig  (obbligatorio)  stessa config del pannello
   *  channelId       (obbligatorio)  ID canale creato in Regia TV
   *  player          (obbligatorio)  istanza video.js
   *  logoEl          <img> del logo (es. #main-logo)
   *  overlayRoot     <div> a tutto schermo sopra al video (verrà creato se assente)
   *  playItem(item, offsetSec)  facoltativa: tua funzione per avviare un video
   *  onProgram(item, offsetSec) facoltativa: notifica cambio programma
   *  onNoProgram()              facoltativa: nessun programma in onda
   */
  let TESTMODE = false;
  function start(o) {
    TESTMODE = !!o.testMode;
    firebase.initializeApp(o.firebaseConfig);
    const db = firebase.firestore();
    const st = {ch: null, base: null, events: [], src: null, items: null, cur: null, curUrl: null, power: true, offUrl: null, logo: undefined, ovSig: null, ovEls: []};
    const player = o.player;

    // contenitori
    let ovRoot = o.overlayRoot;
    if (!ovRoot) {
      ovRoot = document.createElement('div');
      ovRoot.style.cssText = 'position:fixed;inset:0;z-index:998;pointer-events:none';
      document.body.appendChild(ovRoot);
    }
    // La schermata di spegnimento copre video, logo e sovraimpressioni, ma NON la barra informazioni,
    // il menu e i messaggi del decoder, che restano sempre utilizzabili.
    const keep = document.createElement('style');
    keep.textContent = '#channel-info-bar,#menu-popup,#overlay-card,#restart-message,#exit-menu-overlay{z-index:2147483500 !important}';
    document.head.appendChild(keep);
    const offRoot = document.createElement('div');
    offRoot.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#000 center/cover no-repeat;display:none;pointer-events:none';
    document.body.appendChild(offRoot);

    const say = m => { if (o.onStatus) { try { o.onStatus(m); } catch (e) {} } };
    db.collection('channels').doc(o.channelId).onSnapshot(s => { st.ch = s.exists ? s.data() : null; tick(); }, e => { st.err = 'ERRORE Firestore (canale): ' + e.code; say(st.err); });
    // palinsesto ordinario + eventi tematici (sostituzione temporanea con ripristino automatico)
    function pickSource() {
      if (st.base === null) return;
      const now = Date.now();
      const ev = (st.events || []).filter(function (e) { return now >= e.from && now < e.to; }).sort(function (a, b) { return b.from - a.from; })[0];
      const src = ev ? 'ev:' + ev.id + ':' + (ev.rev || 0) : 'base:' + (st.baseRev || 0);
      if (src === st.src && st.items !== null) return;
      st.src = src;
      st.items = (ev ? ev.items : st.base).slice().sort(function (a, b) { return a.start - b.start; });
      if (o.onSchedule) o.onSchedule(st.items);
    }
    /* palinsesto diviso in blocchi: il documento principale contiene il primo blocco e l'elenco degli altri (d.chunks);
       il player scarica solo i blocchi che riguardano le prossime ore, cosi' si possono programmare molti giorni senza limiti */
    let mainD = null; const chunkData = {}, chunkUnsub = {};
    function rebuildBase() {
      if (mainD === null) return;
      const seen = {}, arr = [];
      (mainD.items || []).concat.apply(mainD.items || [], Object.keys(chunkData).map(function (k) { return chunkData[k].items; })).forEach(function (x) { if (!seen[x.id]) { seen[x.id] = 1; arr.push(x); } });
      const rv = (mainD.rev || 0) + ':' + Object.keys(chunkData).sort().map(function (k) { return k + '=' + chunkData[k].rev; }).join(',');
      if (rv === st.baseRev && st.base !== null) return;
      st.base = arr; st.baseRev = rv; st.src = null; pickSource(); tick();
    }
    function syncChunks() {
      if (mainD === null) return; const now = Date.now(), want = {};
      (mainD.chunks || []).forEach(function (c) { if (c.to > now - 12 * 3600e3 && c.from < now + 36 * 3600e3) want[c.doc] = 1; });
      Object.keys(chunkUnsub).forEach(function (k) { if (!want[k]) { try { chunkUnsub[k](); } catch (e) {} delete chunkUnsub[k]; delete chunkData[k]; } });
      Object.keys(want).forEach(function (k) { if (chunkUnsub[k]) return;
        chunkUnsub[k] = db.collection('schedules').doc(k).onSnapshot(function (cs) { if (cs.exists) { const cd = cs.data(); chunkData[k] = {items: cd.items || [], rev: cd.rev || 0}; } else delete chunkData[k]; rebuildBase(); },
          function (e) { say('ERRORE Firestore (blocco palinsesto): ' + e.code); }); });
      rebuildBase();
    }
    db.collection('schedules').doc(o.channelId).onSnapshot(s => {
      mainD = s.exists ? s.data() : {}; if (st.base === null) { st.base = mainD.items || []; st.baseRev = (mainD.rev || 0) + ':'; st.src = null; pickSource(); tick(); }
      syncChunks();
    }, e => { st.err = 'ERRORE Firestore (palinsesto): ' + e.code; say(st.err); });
    setInterval(syncChunks, 60000);
    db.collection('eventSchedules').where('channelId', '==', o.channelId).onSnapshot(q => {
      st.events = q.docs.map(function (d) { return Object.assign({id: d.id}, d.data()); }); st.src = null; pickSource(); tick();
    }, e => { say('ERRORE Firestore (eventi): ' + e.code); });
    setInterval(tick, 1000);

    /* ----- stacchi intelligenti: sequenza di clip nello stacco, film in pausa e ripresa esatta, transizioni morbide ----- */
    const adEl = document.createElement('div');
    adEl.style.cssText = 'position:fixed;inset:0;z-index:500;background:#000;display:none;opacity:0;transition:opacity .6s ease;align-items:center;justify-content:center;pointer-events:none';
    const adV = document.createElement('video'); adV.setAttribute('playsinline', ''); adV.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#000';
    const adT = document.createElement('div'); adT.style.cssText = 'position:absolute;color:#fff;font:700 4vh sans-serif;letter-spacing:.3em;text-align:center;opacity:.9;padding:0 6vw';
    adEl.appendChild(adV); adEl.appendChild(adT); document.body.appendChild(adEl);
    const nbEl = document.createElement('div'); nbEl.style.cssText = 'position:fixed;z-index:996;display:none;opacity:0;transition:opacity .5s ease;pointer-events:none;font-family:Arial,Helvetica,sans-serif;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#fff';
    document.body.appendChild(nbEl);
    let adHls = null, adKey = null, adHideT = 0, adSwapT = 0, volSave = null, volT = 0, fading = false, nbKey = null;
    function filmEl() { try { if (o.getVideo) return o.getVideo(); const t = player.tech && player.tech(true); return t && t.el ? t.el() : null; } catch (e) { return null; } }
    function rampVol(v, to, ms, done) {
      clearInterval(volT); const from = v.volume, t0 = Date.now();
      volT = setInterval(function () { const k = Math.min(1, (Date.now() - t0) / ms); try { v.volume = from + (to - from) * k; } catch (e) {} if (k >= 1) { clearInterval(volT); if (done) done(); } }, 50);
    }
    function pauseFilm() {
      try { const v = filmEl(); if (!v || v.paused || fading) return; if (volSave === null) volSave = v.volume; fading = true;
        rampVol(v, 0, 250, function () { try { v.pause(); } catch (e) {} try { v.volume = volSave; } catch (e) {} fading = false; }); } catch (e) { fading = false; }
    }
    function resumeFilm(pos) {
      try { const v = filmEl(); if (!v) return; if (isFinite(pos) && isFinite(v.currentTime) && Math.abs(v.currentTime - pos) > 0.15) v.currentTime = pos;
        const target = volSave !== null ? volSave : v.volume; volSave = null; try { v.volume = 0; } catch (e) {}
        const p = v.play(); if (p && p.catch) p.catch(function () { v.muted = true; const r = v.play(); if (r && r.catch) r.catch(function () {}); });
        rampVol(v, target, 600); } catch (e) {}
    }
    function clearClip() { try { if (adHls) { adHls.destroy(); adHls = null; } } catch (e) {} try { adV.pause(); adV.removeAttribute('src'); adV.load(); } catch (e) {} adT.textContent = ''; }
    function hideAd(instant) {
      clearTimeout(adSwapT); if (adKey === null && !instant) return; adKey = null; clearTimeout(adHideT);
      if (instant) { clearClip(); adEl.style.transition = 'none'; adEl.style.opacity = '0'; adEl.style.display = 'none'; adEl.offsetHeight; adEl.style.transition = 'opacity .6s ease'; return; }
      adEl.style.opacity = '0'; adHideT = setTimeout(function () { if (adKey === null) { clearClip(); adEl.style.display = 'none'; } }, 700);
    }
    function clipAt(b, off) {
      const seq = b.seq && b.seq.length ? b.seq : [{url: b.url, title: b.title, dur: b.dur}]; let acc = 0;
      for (let i = 0; i < seq.length; i++) { if (off < acc + seq[i].dur) return {i: i, c: seq[i], off: off - acc}; acc += seq[i].dur; }
      const l = seq[seq.length - 1]; return {i: seq.length - 1, c: l, off: l.dur};
    }
    function loadClip(c, off) {
      clearClip(); adT.textContent = c.url ? '' : (c.title || 'PUBBLICITÀ'); if (!c.url) return;
      const go = function () { try { if (off > 0.3) adV.currentTime = Math.min(off, Math.max(0, (adV.duration || 1e9) - 1)); } catch (e) {} const p = adV.play(); if (p && p.catch) p.catch(function () { adV.muted = true; const r = adV.play(); if (r && r.catch) r.catch(function () {}); }); };
      adV.muted = false;
      if (adV.canPlayType('application/vnd.apple.mpegURL') || !/\.m3u8/i.test(c.url)) { adV.src = c.url; adV.addEventListener('loadedmetadata', function f() { adV.removeEventListener('loadedmetadata', f); go(); }); }
      else if (window.Hls && window.Hls.isSupported()) { adHls = new window.Hls(); adHls.loadSource(c.url); adHls.attachMedia(adV); adHls.on(window.Hls.Events.MANIFEST_PARSED, go); }
      else { adT.textContent = c.title || 'PUBBLICITÀ'; }
    }
    function showAd(key, b, off) {
      const ca = clipAt(b, off), ck = key + '/' + ca.i; clearTimeout(adHideT);
      adEl.style.display = 'flex'; requestAnimationFrame(function () { adEl.style.opacity = '1'; });
      if (adKey === ck) return;
      const first = adKey === null; adKey = ck; clearTimeout(adSwapT);
      if (first) { loadClip(ca.c, ca.off); return; }
      loadClip(ca.c, ca.off);
    }
    function segOf(item, el) {
      const br = (item.brk || []).slice().sort(function (a, b) { return a.at - b.at; }); let shift = 0;
      for (let k = 0; k < br.length; k++) { const bs = br[k].at + shift; if (el < bs) break; if (el < bs + br[k].dur) return {ad: k, b: br[k], off: el - bs, film: br[k].at}; shift += br[k].dur; }
      return {ad: -1, film: el - shift, br: br};
    }
    /* preavviso "FINE PRIMA PARTE" */
    const ORD = ['PRIMA', 'SECONDA', 'TERZA', 'QUARTA', 'QUINTA', 'SESTA'];
    function setNotice(n, key) {
      if (!n) { if (nbKey !== null) { nbKey = null; nbEl.style.opacity = '0'; setTimeout(function () { if (nbKey === null) nbEl.style.display = 'none'; }, 600); } return; }
      if (nbKey === key) return; nbKey = key;
      const sz = +n.size || 2.6, pos = n.pos || 'bl';
      nbEl.style.cssText = nbEl.style.cssText.replace(/(top|bottom|left|right):[^;]*;?/g, '');
      nbEl.style[pos[0] === 't' ? 'top' : 'bottom'] = pos[0] === 't' ? '6vh' : '11vh'; nbEl.style[pos[1] === 'r' ? 'right' : 'left'] = '4vw';
      nbEl.style.fontSize = sz + 'vh'; nbEl.textContent = n.text;
      if (n.style === 'plain') { nbEl.style.background = 'none'; nbEl.style.borderLeft = '0'; nbEl.style.padding = '0'; nbEl.style.textShadow = '0 .2vh 1vh #000'; }
      else { nbEl.style.background = 'rgba(0,0,0,.72)'; nbEl.style.borderLeft = '.7vh solid #ef4444'; nbEl.style.padding = '1vh 1.8vw'; nbEl.style.textShadow = 'none'; }
      nbEl.style.display = 'block'; requestAnimationFrame(function () { nbEl.style.opacity = '1'; });
    }
    function noticeFor(item, sg) {
      if (!sg.br || !sg.br.length) return null;
      for (let k = 0; k < sg.br.length; k++) { const b = sg.br[k]; if (b.at > sg.film) { const n = b.notice; if (n && n.sec > 0 && b.at - sg.film <= n.sec) return {n: {text: n.text || ('FINE ' + (ORD[k] || (k + 1) + 'ª') + ' PARTE'), pos: n.pos, style: n.style, size: n.size}, key: item.id + '#n' + k}; return null; } }
      return null;
    }
    /* ----- testi scorrevoli (ticker) programmabili ----- */
    const tkEl = document.createElement('div');
    tkEl.style.cssText = 'position:fixed;left:0;right:0;z-index:997;overflow:hidden;display:none;pointer-events:none';
    const tkS = document.createElement('span'); tkS.style.cssText = 'position:absolute;left:0;top:50%;margin-top:-0.65em;white-space:nowrap;line-height:1.3;will-change:transform;font-family:Arial,Helvetica,sans-serif;font-weight:700';
    tkEl.appendChild(tkS); document.body.appendChild(tkEl);
    let tkKey = null, tkAnim = null;
    function pickTicker(ch, now, item) {
      const list = (ch && ch.tickers) || [];
      for (let i = 0; i < list.length; i++) {
        const t = list[i]; if (t.enabled === false || !t.text) continue;
        if (t.from && now < t.from) continue; if (t.to && now >= t.to) continue;
        if (t.scope === 'item') { if (!item) continue; const ids = t.itemIds || [], tt = t.titles || []; if (!(ids.indexOf(item.id) >= 0 || (item.libId && ids.indexOf(item.libId) >= 0) || tt.indexOf(item.title) >= 0)) continue; }
        const dur = Math.max(5, +t.dur || 30) * 1000, per = (+t.every || 0) * 60000, anchor = t.scope === 'item' && item ? item.start : 0;
        if (!per) return {t: t, key: t.id + ':c', phase: (now % dur), dur: dur, loop: true};
        const ph = ((now - anchor) % per + per) % per;
        if (ph < dur) return {t: t, key: t.id + ':' + Math.floor((now - anchor) / per) + ':' + (item ? item.id : ''), phase: ph, dur: dur, loop: false};
      }
      return null;
    }
    /* scritte scorrevoli messe sul singolo contenuto dalla timeline titoli (item.titles, kind 'ticker') */
    function itemTicker(item, sg) {
      if (!item || !item.titles || sg.ad >= 0) return null;
      for (let i = 0; i < item.titles.length; i++) { const t = item.titles[i]; if (t.kind !== 'ticker' || !t.text || !(sg.film >= t.at && sg.film < t.at + t.dur)) continue;
        const n = Math.max(1, +t.loops || 1), per = t.dur * 1000 / n, ph = (sg.film - t.at) * 1000;
        return {t: {text: t.text, size: t.size, color: t.color, bg: t.bg, pos: t.pos, top: t.top}, key: item.id + '#tk' + t.id, phase: ph, dur: per, loop: false, iter: n}; }
      return null;
    }
    function setTicker(a) {
      if (!a) { if (tkKey !== null) { tkKey = null; try { if (tkAnim) tkAnim.cancel(); } catch (e) {} tkAnim = null; tkEl.style.display = 'none'; } return; }
      if (a.key === tkKey) return; tkKey = a.key;
      const t = a.t, size = +t.size || 4;
      tkEl.style.cssText = tkEl.style.cssText.replace(/(top|bottom):[^;]*;?/g, '');
      tkEl.style[t.pos === 'top' ? 'top' : 'bottom'] = '0'; tkEl.style.height = (size * 1.9) + 'vh';
      tkEl.style.background = t.bg || 'rgba(0,0,0,.75)'; tkEl.style.display = 'block';
      tkS.style.opacity = t.top != null ? t.top : 1; tkS.style.color = t.color || '#fff'; tkS.style.fontSize = size + 'vh'; tkS.textContent = t.text;
      try { if (tkAnim) tkAnim.cancel(); } catch (e) {}
      tkAnim = tkS.animate([{transform: 'translateX(100vw)'}, {transform: 'translateX(-100%)'}], {duration: a.dur, iterations: a.loop ? Infinity : (a.iter || 1), easing: 'linear', fill: 'forwards'});
      try { tkAnim.currentTime = a.phase; } catch (e) {}
    }
    function stopVideo() {
      hideAd(true); setNotice(null); st.seg = -1;
      if (o.stopVideo) { o.stopVideo(); return; }
      try { player.pause(); player.muted(true); } catch (e) {}
      try { player.reset(); } catch (e) {}
    }
    function defaultPlay(item, off) {
      if (!item.url) { stopVideo(); return; }
      player.muted(false);
      player.src({src: item.url, type: 'application/x-mpegURL'});
      player.one('loadedmetadata', function () { try { player.currentTime(off); } catch (e) {} });
      const p = player.play();
      if (p && p.catch) p.catch(function () { player.muted(true); const r = player.play(); if (r && r.catch) r.catch(function () {}); });
    }

    let logoBusy = Promise.resolve();
    function setLogo(L) {
      const el = o.logoEl; if (!el) return;
      const fx = (st.ch && st.ch.logoFx) || {in: 'fade', out: 'fade', dur: 800};
      logoBusy = logoBusy.then(async function () {
        const url = L ? L.url : '';
        if (url && el.getAttribute('src') === url && el.style.display !== 'none') { applyLogoStyle(el, L.style); return; } // stesso logo: cambiano solo le misure
        if (el.getAttribute('src') && el.style.display !== 'none') await playFx(el, fx.out, fx.dur, true);
        if (!url) { el.style.display = 'none'; el.classList.add('hidden'); return; }
        applyLogoStyle(el, L.style);
        el.src = url; el.style.display = ''; el.classList.remove('hidden');
        await playFx(el, fx.in, fx.dur, false);
      });
    }
    function ltShow(sel) {
      const cur = st.lt;
      if (!sel) { if (cur) { st.lt = null; ltAnim(cur.el, cur.r.anim, true).then(function () { cur.el.remove(); }); } return; }
      ovRoot.style.setProperty('--u', ovRoot.clientHeight / 100 + 'px');
      if (cur && cur.sig === sel.sig) { const s = cur.el.querySelector('.lt-sub'); if (s && sel.d.sub) { const t = sel.d.sub.charAt(0).toUpperCase() + sel.d.sub.slice(1); if (s.textContent !== t) s.textContent = t; } return; }
      if (cur) ltAnim(cur.el, cur.r.anim, true).then(function () { cur.el.remove(); });
      const el = ltBuild(sel.r, sel.d); ovRoot.appendChild(el); st.lt = {sig: sel.sig, el: el, r: sel.r}; ltAnim(el, sel.r.anim, false);
    }
    function setOverlay(els) {
      els = els || []; const sig = JSON.stringify(els);
      if (sig === st.ovSig) return; st.ovSig = sig;
      ovRoot.style.setProperty('--u', ovRoot.clientHeight / 100 + 'px');
      const keep = [], pending = els.map(function (e) { return {e: e, k: JSON.stringify(e)}; });
      st.ovEls.forEach(function (x) {
        const ix = pending.findIndex(function (p) { return p.k === x.k; });
        if (ix >= 0) { pending.splice(ix, 1); keep.push(x); }
        else playFx(x.d, x.e.outFx, x.e.dur, true).then(function () { x.d.remove(); });
      });
      st.ovEls = keep;
      pending.forEach(function (p) { const d = mkEl(p.e); ovRoot.appendChild(d); st.ovEls.push({d: d, e: p.e, k: p.k}); playFx(d, p.e.inFx, p.e.dur, false); });
    }
    if (TESTMODE && !document.getElementById('bry-testbadge')) {
      const bd = document.createElement('div'); bd.id = 'bry-testbadge'; bd.textContent = '🧪 PLAYER DI TEST · ' + o.channelId + ' (clic: cambia canale)';
      bd.style.cssText = 'position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483646;background:rgba(220,38,38,.85);color:#fff;font:700 11px Arial,sans-serif;padding:3px 10px;border-radius:99px;cursor:pointer;opacity:.75';
      bd.onclick = function () { const v = prompt('ID del canale da provare (come in Regia TV):', o.channelId); if (v && v.trim()) { try { localStorage.setItem('regiaTestCh', v.trim()); } catch (e) {} location.href = location.pathname + '?ch=' + encodeURIComponent(v.trim()); } };
      document.body.appendChild(bd);
    }
    window.addEventListener('resize', function () { ovRoot.style.setProperty('--u', ovRoot.clientHeight / 100 + 'px'); });

    function tick() {
      pickSource();
      if (st.err) { say(st.err); return; }
      if (!st.ch || st.items === null) { say('In attesa di Firebase... canale ' + o.channelId + (st.items === null ? '' : ' | canale NON TROVATO (crealo in Regia TV con questo ID)')); return; }
      const now = Date.now(), pw = resolvePower(st.ch, now);
      if (o.active && !o.active(st.items) && pw.on) { if (st.cur !== null) { st.cur = null; st.curUrl = null; } return; }

      // ----- spento / acceso -----
      if (!pw.on) {
        setTicker(null);
        if (st.power || st.offUrl !== (pw.screenUrl || '')) {
          st.power = false; st.offUrl = pw.screenUrl || '';
          stopVideo(); st.cur = null; st.curUrl = null;
          offRoot.style.backgroundImage = st.offUrl ? 'url("' + st.offUrl + '")' : 'none';
          offRoot.style.display = 'block';
          if (typeof window.showChannelInfo === 'function') { try { window.showChannelInfo(); } catch (e) {} }
        }
        return;
      }
      if (!st.power) { st.power = true; offRoot.style.display = 'none'; st.cur = null; st.curUrl = null; st.logo = undefined; st.ovSig = null; }

      // ----- logo -----
      const lg = resolveLogo(st.ch, now), lsig = lg ? lg.url + '|' + JSON.stringify(lg.style) : '';
      if (lsig !== st.logo) { st.logo = lsig; if (lg) setLogo(lg); }

      // ----- overlay -----
      const tt = st.ch && st.ch[TESTMODE ? 'titleTestT' : 'titleTest'], testTk = tt && tt.tk && now >= tt.ts - 4000 && now < tt.ts + (tt.dur || 10) * 1000 ? {t: tt.tk, key: 'tt' + tt.ts, phase: Math.max(0, now - tt.ts), dur: (tt.dur || 10) * 1000 / Math.max(1, +tt.tk.loops || 1), loop: false, iter: Math.max(1, +tt.tk.loops || 1)} : null, testEls = tt && tt.els && now >= tt.ts - 4000 && now < tt.ts + (tt.dur || 10) * 1000 ? tt.els : [];
      const baseOv = resolveOverlay(st.ch, now).concat(testEls);
      if (!st.ltCss) { st.ltCss = 1; const sty = document.createElement('style'); sty.textContent = LT_CSS; document.head.appendChild(sty); }

      // ----- programma in onda -----
      let item = null;
      for (let i = 0; i < st.items.length; i++) { const x = st.items[i]; if (x.start <= now && now < x.start + x.dur * 1000) { item = x; break; } }
      say('canale ' + o.channelId + ' | elementi: ' + st.items.length + ' | ' + (o.active && !o.active(st.items) ? 'palinsesto vuoto: uso il ciclo locale' : 'sync Firebase attiva'));
      /* Transizioni pulite: ogni clip parte dal primo fotogramma e finisce fino all'ultimo, senza tagli.
         - se il cambio avviene con pochi secondi di ritardo (o il caricamento ha ritardato la clip) NON si salta avanti: si parte da 0
           e l'elemento viene "spostato" di quel ritardo (shift);
         - alla fine programmata, se il video sta ancora andando (clip piu' lunga della durata indicata) lo si lascia finire (max 5 s). */
      const vEl = filmEl();
      if (vEl && !vEl._bryEnd) { vEl._bryEnd = 1; vEl.addEventListener('ended', function () { setTimeout(tick, 0); }); }
      let hold = false;
      if (st.curItem && (!item || item.id !== st.cur)) {
        const c = st.items.filter(function (x) { return x.id === st.cur && x.url === st.curUrl; })[0];
        if (c) {
          const endAt = c.start + c.dur * 1000 + (st.shift || 0) * 1000, ended = !!(vEl && vEl.ended);
          if (!ended && (now < endAt || (now < endAt + 5000 && vEl && !vEl.paused))) { item = c; hold = true; }
        }
      }
      if (!item) {
        setOverlay(baseOv); ltShow(ltSelect(st.ch, null, null, st.items, now)); setTicker(testTk || pickTicker(st.ch, now, null));
        if (st.cur !== null) { stopVideo(); st.cur = null; st.curUrl = null; st.curItem = null; if (o.onNoProgram) o.onNoProgram(); }
        return;
      }
      if (st.cur !== item.id || st.curUrl !== item.url) { const late = (now - item.start) / 1000; st.shift = late > 0 && late <= (item.dur <= 600 ? 8 : 2.5) ? late : 0; }
      st.curItem = item;
      clearTimeout(st.tm);
      st.tm = setTimeout(tick, hold ? 150 : Math.min(1000, Math.max(30, item.start + item.dur * 1000 + (st.shift || 0) * 1000 - now + 15)));
      const el = Math.max(0, (now - item.start) / 1000 - (st.shift || 0)), sg = item.brk && item.brk.length ? segOf(item, el) : {ad: -1, film: el};
      if (st.cur !== item.id || st.curUrl !== item.url) {
        st.cur = item.id; st.curUrl = item.url; hideAd(true); setNotice(null); st.seg = -1;
        (o.playItem || defaultPlay)(item, sg.film);
        if (o.onProgram) o.onProgram(item, sg.film);
      }
      setOverlay(baseOv.concat(titleEls(st.ch, item, sg, now)));
      setTicker(testTk || itemTicker(item, sg) || pickTicker(st.ch, now, item));
      ltShow(ltSelect(st.ch, item, sg, st.items, now));
      { let nb = null; const brs = (item.brk || []).slice().sort(function (a, b) { return a.at - b.at; }); let sh = 0;
        for (let k = 0; k < brs.length && nb === null; k++) { const bs = brs[k].at + sh, be = bs + brs[k].dur;
          if (el < bs) nb = bs - el;
          else if (el < be) { const q = clipAt(brs[k], el - bs); let a = 0, sq = brs[k].seq && brs[k].seq.length ? brs[k].seq : [brs[k]]; for (let j = 0; j <= q.i; j++) a += sq[j].dur; nb = Math.min(be, bs + a) - el; }
          sh += brs[k].dur; }
        if (nb !== null && nb < 1.1) { clearTimeout(st.bt); st.bt = setTimeout(tick, Math.max(10, nb * 1000 + 8)); } }
      if (sg.ad >= 0) { setNotice(null); pauseFilm(); showAd(item.id + '#' + sg.ad, sg.b, sg.off); st.seg = sg.ad; }
      else { if (st.seg >= 0 || adKey !== null) { hideAd(); st.seg = -1; resumeFilm(sg.film); } const nt = noticeFor(item, sg); if (nt) setNotice(nt.n, nt.key); else setNotice(null); }
    }
    return {tick: tick};
  }
  window.BryChannelSync = {start: start};
})();
