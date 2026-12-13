'use strict';
/* Вълчи вот / WOLFVOTE — клиент. Сървърът е източникът на истината и праща само разрешения изглед.
   Текстовете са в i18n.js (BG/EN); интерфейсът и езикът на опашката се избират поотделно. */

// ------------------------------------------------------------ език и помощни
const LANGS = ['bg', 'en'];
let lang = (() => { try { const l = localStorage.getItem('wv_lang'); if (LANGS.includes(l)) return l; } catch { /* */ } return (navigator.language || '').toLowerCase().startsWith('bg') ? 'bg' : 'en'; })();
function t(k, p) { let s = (I18N[lang] && I18N[lang][k]) ?? I18N.bg[k] ?? k; if (p) s = s.replace(/\{(\w+)\}/g, (m, x) => (x in p ? p[x] : m)); return s; }
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = {
  get(k) { try { return localStorage.getItem('wv_' + k); } catch { return null; } },
  set(k, v) { try { if (v == null) localStorage.removeItem('wv_' + k); else localStorage.setItem('wv_' + k, v); } catch { /* */ } },
};
function token() {
  let x = LS.get('token');
  if (!x) { x = crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); LS.set('token', x); }
  return x;
}
const BASE = (window.SERVER_URL || '').replace(/\/$/, '');
const roleName = (r) => t(r);

// ------------------------------------------------------------ състояние
let S = null; // изглед на стаята
let Q = null; // състояние на опашката {lang, q, ready, waiting}
let es = null; let qes = null; let offset = 0;
const ui = { view: 'home', sel: null, build: null, phaseKey: '', total: 0, busy: false, muted: new Set() };

async function api(path, body) {
  let r;
  try { r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token(), ...body }) }); } catch { const e = new Error(t('err.net')); e.status = 0; throw e; }
  let j = {}; try { j = await r.json(); } catch { /* */ }
  if (!r.ok) { const e = new Error(I18N[lang]['err.' + j.error] ? t('err.' + j.error) : t('err.other')); e.status = r.status; e.code = j.error; throw e; }
  return j;
}
async function act(type, extra = {}) { if (!S) return false; try { await api('/api/action', { code: S.code, type, ...extra }); return true; } catch (e) { toast(e.message); return false; } }
function toast(m) { const el = $('#toast'); el.textContent = m; el.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => { el.hidden = true; }, 2600); }

// ------------------------------------------------------------ връзка със стая
function connect(code) {
  if (es) es.close();
  LS.set('code', code); LS.set('queue', null);
  es = new EventSource(`${BASE}/api/stream?code=${encodeURIComponent(code)}&token=${encodeURIComponent(token())}`);
  es.onopen = () => { $('#banner').hidden = true; };
  es.onmessage = (ev) => { const v = JSON.parse(ev.data); if (v.kicked) return leaveLocal(); $('#banner').hidden = true; setState(v); };
  es.onerror = () => { if (S) { $('#banner').textContent = t('reconnect'); $('#banner').hidden = false; } if (es.readyState === 2) setTimeout(() => recheck(code), 2000); };
}
async function recheck(code) {
  try { await api('/api/join', { code, name: LS.get('name') || '' }); connect(code); }
  catch (e) { if (e.status === 400 || e.status === 404) leaveLocal(); else setTimeout(() => recheck(code), 3000); }
}
function leaveLocal() { if (es) es.close(); es = null; S = null; LS.set('code', null); $('#banner').hidden = true; closeSheet(); ui.view = 'home'; history.replaceState(null, '', location.pathname); render(); }
function setState(v) {
  offset = v.serverNow - Date.now();
  const key = v.phase + ':' + v.round;
  if (key !== ui.phaseKey) { ui.phaseKey = key; ui.sel = null; ui.build = null; ui.pack = null; ui.q = ''; ui.total = v.phaseEndsAt ? v.phaseEndsAt - v.serverNow : 0; }
  S = v;
  try { ui.muted = new Set(JSON.parse(LS.get('mute:' + v.code) || '[]')); } catch { ui.muted = new Set(); }
  render();
}

// ------------------------------------------------------------ опашка
function queueStream() {
  if (qes) qes.close();
  qes = new EventSource(`${BASE}/api/queue/stream?token=${encodeURIComponent(token())}`);
  qes.onmessage = (ev) => {
    const v = JSON.parse(ev.data);
    if (v.q) { Q.q = v.q; Q.ready = null; }
    if (v.ready) { Q.ready = v.ready; Q.readyOffset = v.ready.serverNow - Date.now(); }
    if (v.expired) { Q.ready = null; if (v.expired.back) toast(t('readyBack')); else { toast(t('readyGone')); stopQueue(); return; } }
    if (v.matched) { stopQueue(); ui.view = 'room'; connect(v.matched.code); return; }
    render();
  };
}
async function joinQueue(ql) {
  Q = { lang: ql, q: null, ready: null };
  LS.set('queue', ql);
  ui.view = 'queue';
  queueStream();
  try { await api('/api/queue/join', { lang: ql }); } catch (e) { toast(e.message); }
  render();
}
async function stopQueue(leave) {
  if (leave) { try { await api('/api/queue/leave', {}); } catch { /* */ } }
  if (qes) qes.close(); qes = null; Q = null; LS.set('queue', null);
  if (ui.view === 'queue') ui.view = 'home';
  render();
}

// ------------------------------------------------------------ рендер (на блокове, за да не губим фокус и задържане)
const mounted = { layout: '', cache: new Map() };
function mount(blocks) {
  const el = $('#screen');
  const layout = lang + '|' + blocks.map((b) => b[0]).join('|');
  if (layout !== mounted.layout) {
    el.innerHTML = blocks.map(([k, h]) => `<div data-b="${k}" class="${k === 'actions' ? 'actions' : 'blk'}">${h}</div>`).join('');
    mounted.layout = layout; mounted.cache = new Map(blocks);
    window.scrollTo(0, 0);
  } else {
    for (const [k, h] of blocks) { if (mounted.cache.get(k) === h) continue; mounted.cache.set(k, h); const b = el.querySelector(`[data-b="${k}"]`); if (b) b.innerHTML = h; }
  }
  tick();
}
const phaseBar = (label, timer = true) => `<div class="phase"><span>${esc(label)}</span><span class="row"><span class="tm" id="tmr">${timer ? '--:--' : ''}</span><span class="icons">${S ? `<button data-act="players" aria-label="${esc(t('players'))}">${S.players.filter((p) => p.alive).length}</button>` : ''}<button data-act="menu" aria-label="${esc(t('menu'))}">☰</button></span></span></div>${timer ? '<div class="timerbar"><i id="prog" style="width:100%"></i></div>' : ''}`;
const pName = (id) => S.players.find((p) => p.id === id)?.name || '?';
const choices = (list, { selected = ui.sel, attr = 'pick', locked = false } = {}) => `<div class="choices" role="listbox">${list.map((x) => `<button class="choice row ${selected === x.id ? 'selected' : ''}" data-${attr}="${x.id}" aria-pressed="${selected === x.id}" ${locked ? 'disabled' : ''}>${esc(x.label)}<span aria-hidden="true">${selected === x.id ? '✓' : '○'}</span></button>`).join('')}</div>`;
const searchBox = (n) => (n > 8 ? `<input class="input" type="search" id="q" placeholder="${esc(t('search'))}" aria-label="${esc(t('search'))}" value="${esc(ui.q || '')}">` : '');
const matchQ = (x) => !ui.q || x.label.toLowerCase().includes(ui.q.toLowerCase());

function render() {
  let blocks;
  if (ui.view === 'queue' && Q) blocks = Q.ready ? readyView() : queueView();
  else if (S) blocks = roomView();
  else if (ui.view === 'friends') blocks = friendsView();
  else if (ui.view === 'quick') blocks = quickView();
  else blocks = homeView();
  document.documentElement.lang = lang;
  mount(blocks);
}

// ------------------------------------------------------------ начало, бърза игра, приятели
const langChips = (attr = 'lang', cur = lang) => `<div class="chips">${LANGS.map((l) => `<button class="chip ${cur === l ? 'selected' : ''}" data-${attr}="${l}" aria-pressed="${cur === l}">${l.toUpperCase()}</button>`).join('')}</div>`;
function homeView() {
  return [
    ['hero', `<div class="hero"><h2>${esc(t('brand'))}</h2></div>`],
    ['tag', `<div class="row"><p class="muted">${esc(t('tagline'))}</p>${langChips()}</div>`],
    ['actions', `<button class="primary" data-act="toQuick">${esc(t('quick'))}</button><button class="secondary" data-act="toFriends">${esc(t('friends'))}</button>
      <button class="secondary" data-act="rules">${esc(t('rules'))}</button><a class="center" href="classic/">${esc(t('classic'))}</a>`],
  ];
}
function quickView() {
  const ql = ui.qlang || lang;
  return [
    ['ph', `<div class="phase"><span>${esc(t('quick'))}</span></div>`],
    ['h', `<h2>${esc(t('quick'))}</h2><p class="muted">${esc(t('queueWait', { need: 8, max: 16 }))}</p>`],
    ['l', `<div class="panel stack"><label><span>${esc(t('queueLang'))}</span></label>${langChips('qlang', ql)}</div>`],
    ['actions', `<button class="primary" data-act="queue">${esc(t('joinQueue'))}</button><button class="secondary" data-act="home">${esc(t('back'))}</button>`],
  ];
}
function queueView() {
  const q = Q.q || { size: 0, need: 8, max: 16 };
  return [
    ['ph', `<div class="phase"><span>${esc(t('quick'))}</span></div>`],
    ['h', `<h2>${esc(t('queue'))}</h2>`],
    ['p', `<div class="panel"><div class="big">${esc(t('queueCount', { size: q.size, need: q.need }))}</div><p class="muted">${esc(t(Q.lang === 'bg' ? 'queueBg' : 'queueEn'))}</p><p class="muted">${esc(t('queueWait', { need: q.need, max: q.max }))}</p></div>`],
    ['actions', `<button class="secondary" data-act="leaveQueue">${esc(t('leaveQueue'))}</button>`],
  ];
}
function readyView() {
  const r = Q.ready;
  return [
    ['ph', `<div class="phase"><span>${esc(t('foundN', { n: r.total }))}</span><span class="tm" id="rtmr">--:--</span></div>`],
    ['h', `<h2>${esc(t('readyCheck'))}</h2>`],
    ['p', `<div class="panel"><strong>${esc(t('readyCount', { done: r.confirmed, total: r.total }))}</strong><p class="muted">${esc(t('readyStay'))}</p></div>`],
    ['actions', r.me ? `<div class="done">✓ ${esc(t('recorded'))}</div>` : `<button class="primary" data-act="readyYes">${esc(t('ready'))}</button><button class="secondary" data-act="readyNo">${esc(t('decline'))}</button>`],
  ];
}
function friendsView() {
  const pre = new URLSearchParams(location.search).get('c') || '';
  return [
    ['ph', `<div class="phase"><span>${esc(t('privateRoom'))}</span></div>`],
    ['h', `<h2>${esc(t('friends'))}</h2>`],
    ['f', `<div class="panel stack"><label><span>${esc(t('name'))}</span><input class="input" id="nm" maxlength="18" autocomplete="nickname" placeholder="${esc(t('namePh'))}" value="${esc(LS.get('name') || '')}"></label>
      <label><span>${esc(t('roomCode'))}</span><input class="input code" id="cd" maxlength="4" autocapitalize="characters" autocomplete="off" placeholder="${esc(t('codePh'))}" value="${esc(pre.toUpperCase())}"></label></div>`],
    ['actions', `<button class="primary" data-act="create">${esc(t('createRoom'))}</button><button class="secondary" data-act="join">${esc(t('joinRoom'))}</button><button class="secondary" data-act="home">${esc(t('back'))}</button>`],
  ];
}

// ------------------------------------------------------------ стая
function roomView() {
  const ph = S.phase;
  if (ph === 'lobby') return lobbyView();
  if (ph === 'roles') return rolesView();
  if (ph === 'end' || ph === 'closed') return endView();
  if (ph === 'dawn') return dawnView();
  if (ph === 'result') return resultView();
  if (!S.me.alive) return watchView();
  if (ph === 'night') return S.me.role === 'werewolf' ? packView() : nightView();
  if (ph === 'discuss') return ui.build ? buildView() : boardView();
  if (ph === 'vote') return voteView();
  return [['x', '']];
}

function lobbyView() {
  const n = S.players.length; const host = S.me.isHost; const s = S.settings;
  const chips = (k, vals) => `<div class="chips">${vals.map((v) => `<button class="chip ${s[k] === v ? 'selected' : ''}" data-set="${k}" data-val="${v}" ${host ? '' : 'disabled'}>${esc(t('sec', { n: v }))}</button>`).join('')}</div>`;
  return [
    ['ph', phaseBar(t('privateRoom'), false)],
    ['h', `<h2>${esc(t('friends'))}</h2>`],
    ['code', `<div class="panel"><p class="muted">${esc(t('roomCode'))}</p><div class="row"><div class="code">${esc(S.code)}</div><button data-act="share">${esc(t('share'))}</button></div><p class="muted">${esc(t('capacity', { n, min: S.minPlayers, max: S.maxPlayers }))} · ${esc(t('wolvesN', { n: S.wolves }))}</p></div>`],
    ['names', `<div class="panel"><div class="names">${S.players.map((p) => `<span class="${p.connected ? '' : 'off'}">${esc(p.name)}${p.id === S.me.id ? ' ' + esc(t('you')) : ''}${p.isHost ? ' ★' : ''}</span>`).join('')}</div></div>`],
    ['timers', `<div class="panel stack"><strong>${esc(t('timers'))}</strong><div class="row"><span>${esc(t('tNight'))}</span>${chips('night', [35, 45, 55])}</div><div class="row"><span>${esc(t('tDiscuss'))}</span>${chips('discuss', [60, 90, 120])}</div><div class="row"><span>${esc(t('tVote'))}</span>${chips('vote', [25, 35, 40])}</div></div>`],
    ['actions', `${host ? `<button class="primary" data-act="start" ${n < S.minPlayers ? 'disabled' : ''}>${esc(t('start'))}</button>${n < S.minPlayers ? `<p class="foot-note">${esc(t('needN', { n: S.minPlayers }))}</p>` : ''}` : `<div class="done">${esc(t('waitHost'))}</div>`}<button class="secondary" data-act="exit">${esc(t('leaveRoom'))}</button>`],
  ];
}

function rolesView() {
  const role = S.me.role;
  const pack = S.players.filter((p) => p.role === 'werewolf' && p.id !== S.me.id).map((p) => p.name);
  const info = role === 'werewolf' ? `${t('roleW')} ${pack.length ? t('pack', { names: pack.join(', ') }) : t('alone')}` : t('roleV');
  const readyN = S.players.filter((p) => p.ready).length;
  return [
    ['ph', phaseBar(t('role'))],
    ['h', `<h2>${esc(t('role'))}</h2>`],
    ['card', `<button class="card" data-hold aria-label="${esc(t('hold'))}"><img src="img/cards/card-back.webp" alt="" data-back><img src="img/cards/${role}.webp" alt="" data-face hidden></button>
      <p class="center" id="roleinfo" data-hidden="${esc(t('hold'))}" data-shown="${esc(roleName(role) + ' · ' + info)}">${esc(t('hold'))}</p>`],
    ['actions', S.me.ready ? `<div class="done">✓ ${esc(t('recorded'))} · ${readyN}/${S.players.length}</div>` : `<button class="primary" data-act="ready">${esc(t('done'))}</button>`],
  ];
}

function placesGrid(groups, mark) {
  return `<div class="grid">${groups.map((g) => `<div class="panel"><h3>${esc(t('place.' + g.place))}</h3><p class="muted">${g.members.map((id) => { const p = S.players.find((x) => x.id === id); const dead = p && !p.alive; return `<span class="${dead ? 'dead' : ''}">${esc(pName(id))}${mark && dead ? ' †' : ''}</span>`; }).join(', ')}</p></div>`).join('')}</div>`;
}
function nightView() {
  return [
    ['ph', phaseBar(t('nightN', { n: S.round }))],
    ['h', `<h2>${esc(t('sleeps'))}</h2><p class="muted">${esc(t('whereTonight'))}</p>`],
    ['map', placesGrid(S.groups || [])],
    ['actions', `<button class="secondary" data-act="mycard">${esc(t('role'))}</button>`],
  ];
}
function packView() {
  const P = S.pack || {};
  const wolves = S.players.filter((p) => p.alive && p.role === 'werewolf');
  const villagers = S.players.filter((p) => p.alive && p.role !== 'werewolf');
  const tally = (votes) => { const c = {}; Object.values(votes || {}).forEach((id) => { c[id] = (c[id] || 0) + 1; }); return c; };
  const ac = tally(P.actorVotes); const tc = tally(P.targetVotes);
  const sel = ui.pack || (ui.pack = { actor: null, target: null });
  const lbl = (p, c) => `${p.name}${p.id === S.me.id ? ' ' + t('you') : ''}${c[p.id] ? ` · ◆${c[p.id]}` : ''}`;
  const reactions = ['agree', 'other', 'mine', 'unsure', 'wait'];
  const chat = (P.chat || []).slice(-6).map((m) => `<span>${esc(pName(m.by))}: ${esc(t('r.' + m.key))}</span>`).join('<br>');
  const doneAll = P.myActor && (P.first || P.myTarget);
  return [
    ['ph', phaseBar(`${t('nightN', { n: S.round })} · ${t('packNight')}`)],
    ['h', `<h2>${esc(P.first ? t('bellQ') : t('nightActor'))}</h2><p class="muted">${esc(t('packOnly'))}</p>`],
    ['actor', choices(wolves.map((p) => ({ id: p.id, label: lbl(p, ac) })), { selected: P.myActor || sel.actor, attr: 'actor', locked: !!P.myActor })],
    ['target', P.first ? '' : `<h3>${esc(t('nightTarget'))}</h3>${choices(villagers.map((p) => ({ id: p.id, label: lbl(p, tc) })), { selected: P.myTarget || sel.target, attr: 'target', locked: !!P.myTarget })}`],
    ['react', `<div class="panel stack"><strong>${esc(t('reactions'))}</strong><div class="chips">${reactions.map((k) => `<button class="chip" data-react="${k}">${esc(t('r.' + k))}</button>`).join('')}</div>${chat ? `<p class="muted">${chat}</p>` : ''}</div>`],
    ['map', placesGrid(S.groups || [])],
    ['actions', doneAll ? `<div class="done">✓ ${esc(t('recorded'))}</div>` : `<button class="primary" data-act="packGo" ${(P.myActor || sel.actor) && (P.first || P.myTarget || sel.target) ? '' : 'disabled'}>${esc(P.first ? t('confirmActor') : t('confirmTarget'))}</button>`],
  ];
}

function trailText(tr) { return t('trail', { place1: t('at.' + tr.places[0].place), place2: t('at.' + tr.places[1].place) }); }
function trailPanel(tr, withPlaces) {
  const title = tr.bell ? t('bellBroken') : tr.victim ? t('fellRole', { name: tr.victim.name, role: roleName(tr.victim.role) }) : t('noElimination');
  return `<section class="panel fact"><span class="pill">${esc(t('trailN', { n: String(tr.n).padStart(2, '0'), round: tr.round }))}</span><h3>${esc(title)}</h3><p class="muted">${esc(trailText(tr))}</p></section>${withPlaces ? placesGrid(tr.places, true) : ''}`;
}
function dawnView() {
  const d = S.dawn || { deaths: [], trails: [] };
  const title = d.deaths.length ? t('fell', { name: d.deaths.map((x) => x.name).join(', ') }) : t('noElimination');
  const trails = S.trails.filter((x) => d.trails.includes(x.n));
  return [
    ['ph', phaseBar(t('dawnN', { n: d.round }))],
    ['hero', `<div class="hero compact"><h2>${esc(title)}</h2></div>`],
    ['tr', trails.map((x) => trailPanel(x, true)).join('')],
    ['actions', `<p class="foot-note">${esc(t('toBoard'))} …</p>`],
  ];
}

function factsFor(pid) {
  const out = [];
  for (const tr of S.trails) {
    const inside = tr.places.some((pl) => pl.members.includes(pid));
    if (inside) out.push({ ref: { type: 'in', trail: tr.n }, text: t('citeTrail', { player: pName(pid), trail: String(tr.n).padStart(2, '0') }) });
    else if (tr.present.includes(pid)) out.push({ ref: { type: 'out', trail: tr.n }, text: t('outsideTrail', { player: pName(pid), trail: String(tr.n).padStart(2, '0') }) });
  }
  for (const h of S.voteHistory) for (const v of h.votes) if (v.voter === pid && v.target !== 'skip') out.push({ ref: { type: 'vote', round: h.round, target: v.target }, text: t('citeVote', { player: pName(pid), target: pName(v.target), round: h.round }) });
  for (const a of S.args) for (const r of a.replies) if (r.by === pid) out.push({ ref: { type: 'reply', arg: a.id, kind: r.kind }, text: `${pName(pid)}: ${t(r.kind)} → ${t(a.stance === 'suspect' ? 'argSuspect' : 'argDefend', { a: pName(a.by), p: pName(a.player) })}` });
  return out;
}
function refText(a) {
  const r = a.ref; const who = pName(a.player);
  if (r.type === 'in') return t('citeTrail', { player: who, trail: String(r.trail).padStart(2, '0') });
  if (r.type === 'out') return t('outsideTrail', { player: who, trail: String(r.trail).padStart(2, '0') });
  if (r.type === 'vote') return t('citeVote', { player: who, target: pName(r.target), round: r.round });
  const src = S.args.find((x) => x.id === r.arg);
  return src ? `${who}: ${t(r.kind)} → ${t(src.stance === 'suspect' ? 'argSuspect' : 'argDefend', { a: pName(src.by), p: pName(src.player) })}` : '';
}
function argPanel(a, canReply) {
  if (ui.muted.has(a.by)) return '';
  const sup = a.replies.filter((r) => r.kind === 'support' && !ui.muted.has(r.by)).length;
  const con = a.replies.filter((r) => r.kind === 'contest' && !ui.muted.has(r.by)).length;
  const mine = a.by === S.me.id;
  return `<section class="panel arg ${mine ? 'mine' : ''}"><span class="pill">${esc(t('argLabel').toUpperCase())}</span><h3>${esc(t(a.stance === 'suspect' ? 'argSuspect' : 'argDefend', { a: pName(a.by), p: pName(a.player) }))}</h3><p class="muted">${esc(refText(a))}</p>
    <div class="row"><span class="meta"><span>${esc(t('supportN', { n: sup }))}</span><span>${esc(t('contestN', { n: con }))}</span></span>${canReply && !mine ? `<span class="btns"><button data-reply="${a.id}" data-kind="support">${esc(t('support'))}</button><button data-reply="${a.id}" data-kind="contest">${esc(t('contest'))}</button></span>` : ''}</div></section>`;
}
function boardView() {
  const al = S.players.filter((p) => p.alive);
  const readyN = al.filter((p) => p.ready).length;
  const cur = S.args.filter((a) => a.round === S.round);
  const canReply = S.me.alive && !S.used.reply;
  return [
    ['ph', phaseBar(t('discuss'))],
    ['h', `<h2>${esc(t('investigation'))}</h2>`],
    ['tr', S.trails.slice().reverse().map((x) => trailPanel(x, false)).join('')],
    ['args', cur.length ? cur.map((a) => argPanel(a, canReply)).join('') : `<p class="muted">${esc(t('noArgs'))}</p>`],
    ['actions', `${S.used.arg ? `<div class="done">✓ ${esc(t('argUsed'))}</div>` : `<button class="primary" data-act="build">${esc(t('argument'))}</button>`}
      <button class="secondary" data-act="ready">${esc(S.me.ready ? t('readyVote') : t('toVote'))} · ${esc(t('readyN', { a: readyN, b: al.length }))}</button>`],
  ];
}
function buildView() {
  const b = ui.build;
  const al = S.players.filter((p) => p.alive);
  const stance = `<div class="split"><button class="chip ${b.stance === 'suspect' ? 'selected' : ''}" data-stance="suspect" aria-pressed="${b.stance === 'suspect'}">${esc(t('suspect'))}</button><button class="chip ${b.stance === 'defend' ? 'selected' : ''}" data-stance="defend" aria-pressed="${b.stance === 'defend'}">${esc(t('defend'))}</button></div>`;
  const people = al.map((p) => ({ id: p.id, label: p.name + (p.id === S.me.id ? ' ' + t('you') : '') })).filter(matchQ);
  const facts = b.player ? factsFor(b.player) : [];
  return [
    ['ph', phaseBar(t('discuss'))],
    ['h', `<h2>${esc(t(b.stance === 'defend' ? 'defend' : 'suspect'))}</h2>`],
    ['s1', `<p class="muted">${esc(t('build1'))}</p>${stance}`],
    ['s2', `<p class="muted">${esc(t('build2'))}</p>${searchBox(al.length)}`],
    ['s2l', choices(people, { selected: b.player, attr: 'bplayer' })],
    ['s3', b.player ? `<p class="muted">${esc(t('build3'))}</p>${facts.length ? `<div class="choices">${facts.map((f, i) => `<button class="choice row ${b.fact === i ? 'selected' : ''}" data-fact="${i}" aria-pressed="${b.fact === i}">${esc(f.text)}<span aria-hidden="true">${b.fact === i ? '✓' : '○'}</span></button>`).join('')}</div>` : `<p class="muted">${esc(t('noFacts'))}</p>`}` : ''],
    ['actions', `<button class="primary" data-act="publish" ${b.stance && b.player && b.fact != null ? '' : 'disabled'}>${esc(t('publish'))}</button><button class="secondary" data-act="unbuild">${esc(t('back'))}</button>`],
  ];
}
function voteView() {
  const opts = S.players.filter((p) => p.alive && p.id !== S.me.id).map((p) => ({ id: p.id, label: p.name })).filter(matchQ);
  opts.push({ id: 'skip', label: t('abstain') });
  const pr = S.voteProgress || { done: 0, total: 0 };
  return [
    ['ph', phaseBar(t('vote'))],
    ['h', `<h2>${esc(t('whoOut'))}</h2><p class="muted">${esc(t('ballotHint'))}</p>`],
    ['q', searchBox(opts.length)],
    ['list', choices(opts, { selected: S.myVote || ui.sel, locked: !!S.myVote })],
    ['actions', `${S.myVote ? `<div class="done">✓ ${esc(t('recorded'))}</div>` : `<button class="primary" data-act="vote" ${ui.sel ? '' : 'disabled'}>${esc(t('confirmVote'))}</button>`}<p class="foot-note">${esc(t('progress', pr))}</p>`],
  ];
}
function resultView() {
  const r = S.result || { deaths: [], votes: [] };
  const skipped = r.votes.filter((v) => v.target === 'skip').length;
  const title = r.deaths.length ? t('fell', { name: r.deaths.map((x) => x.name).join(', ') }) : (r.tie ? t('tied') + ' ' : '') + t('nobodyOut');
  const counts = Object.entries(r.counts || {}).sort((a, b) => b[1] - a[1]).map(([id, c]) => `${pName(id)} ${c}`).join(' · ');
  return [
    ['ph', phaseBar(t('result'))],
    ['h', `<h2>${esc(title)}</h2>`],
    ['roles', r.deaths.map((d) => `<div class="panel"><h3>${esc(t('roleIs', { role: roleName(d.role) }))}</h3><p class="muted">${esc(counts)}${skipped ? ' · ' + esc(t('skipped', { n: skipped })) : ''}</p></div>`).join('') || `<div class="panel"><p class="muted">${esc(counts || '—')}${skipped ? ' · ' + esc(t('skipped', { n: skipped })) : ''}</p></div>`],
    ['votes', `<div class="panel"><h3>${esc(t('publicVotes'))}</h3><p class="muted">${r.votes.map((v) => `${esc(pName(v.voter))} → ${esc(v.target === 'skip' ? t('abstain') : pName(v.target))}`).join(' · ')}</p></div>`],
    ['actions', `<p class="foot-note">${esc(t('nextNight'))}</p>`],
  ];
}
function watchView() {
  const lastVote = S.voteHistory.at(-1);
  return [
    ['ph', phaseBar(t('spectating'))],
    ['h', `<h2>${esc(t('watchTitle'))}</h2><p class="muted">${esc(t('watchText'))}</p>`],
    ['tr', S.trails.slice().reverse().map((x) => trailPanel(x, false)).join('')],
    ['args', S.args.filter((a) => a.round === S.round).map((a) => argPanel(a, false)).join('')],
    ['v', lastVote ? `<div class="panel"><h3>${esc(t('publicVotes'))}</h3><p class="muted">${lastVote.votes.map((v) => `${esc(pName(v.voter))} → ${esc(v.target === 'skip' ? t('abstain') : pName(v.target))}`).join(' · ')}</p></div>` : ''],
  ];
}
function endView() {
  if (S.phase === 'closed') {
    return [['ph', phaseBar(t('endTitle'), false)], ['h', `<h2>${esc(t('closed'))}</h2><p class="muted">${esc(t('closedText'))}</p>`], ['actions', `<button class="primary" data-act="exit">${esc(t('back'))}</button>`]];
  }
  const wolves = S.players.filter((p) => p.role === 'werewolf').map((p) => p.name);
  return [
    ['ph', phaseBar(t('endTitle'), false)],
    ['hero', `<div class="hero compact"><h2>${esc(t(S.winner === 'village' ? 'villageWin' : 'packWin'))}</h2></div>`],
    ['roles', `<div class="panel"><h3>${esc(t('rolesRevealed'))}</h3><p class="muted">${esc(wolves.join(', '))} · ${esc(t('werewolf'))}</p><div class="names" style="margin-top:6px">${S.players.map((p) => `<span class="${p.alive ? '' : 'dead'}">${esc(p.name)} <span class="role-badge ${p.role}">${esc(roleName(p.role))}</span></span>`).join('')}</div></div>`],
    ['tr', S.trails.slice().reverse().map((x) => trailPanel(x, false)).join('')],
    ['actions', S.isPublic
      ? `<button class="primary" data-act="again">${esc(t('again'))}</button><button class="secondary" data-act="exit">${esc(t('back'))}</button>`
      : `${S.me.isHost ? `<button class="primary" data-act="rematch">${esc(t('rematch'))}</button>` : `<div class="done">${esc(t('waitHost'))}</div>`}<button class="secondary" data-act="exit">${esc(t('back'))}</button>`],
  ];
}

// ------------------------------------------------------------ листове
function openSheet(h) { const o = $('#overlay'); o.innerHTML = `<div class="sheet">${h}</div>`; o.hidden = false; }
function closeSheet() { const o = $('#overlay'); o.hidden = true; o.innerHTML = ''; }
function confirmSheet(text, yes, label) { openSheet(`<h3>${esc(t('sure'))}</h3><p class="muted">${esc(text)}</p><button class="primary" data-act="confirm-yes">${esc(label)}</button><button class="secondary" data-act="close">${esc(t('cancel'))}</button>`); confirmSheet.yes = yes; }
function menuSheet() {
  openSheet(`<h3>${esc(t('menu'))}</h3><div class="row"><span>${esc(t('lang'))}</span>${langChips()}</div>
    <button data-act="rules">${esc(t('rules'))}</button>${S && S.me.role ? `<button data-act="mycard">${esc(t('role'))}</button>` : ''}
    ${S ? `<button data-act="exit">${esc(S.phase === 'lobby' ? t('leaveRoom') : t('exitGame'))}</button>` : ''}<button class="secondary" data-act="close">${esc(t('close'))}</button>`);
}
function playersSheet() {
  openSheet(`<h3>${esc(t('players'))}</h3>${S.players.map((p) => `<div class="panel row"><span class="${p.alive ? '' : 'dead'}">${esc(p.name)}${p.id === S.me.id ? ' ' + esc(t('you')) : ''}${p.role && (p.id !== S.me.id || !p.alive) ? ` <span class="role-badge ${p.role}">${esc(roleName(p.role))}</span>` : ''}${p.connected ? '' : ' · ⚠'}</span>
    ${p.id !== S.me.id ? `<span class="btns row"><button data-mute="${p.id}">${esc(ui.muted.has(p.id) ? t('unmute') : t('mute'))}</button><button data-report="${p.id}">${esc(t('report'))}</button></span>` : ''}</div>`).join('')}
    <button class="secondary" data-act="close">${esc(t('close'))}</button>`);
}
function cardSheet() {
  openSheet(`<h3>${esc(t('role'))}</h3><button class="card" data-hold aria-label="${esc(t('hold'))}"><img src="img/cards/card-back.webp" alt="" data-back><img src="img/cards/${S.me.role}.webp" alt="" data-face hidden></button><p class="center muted">${esc(t('hold'))}</p><button class="secondary" data-act="close">${esc(t('close'))}</button>`);
}

// ------------------------------------------------------------ събития
document.addEventListener('click', async (e) => {
  const o = $('#overlay'); if (e.target === o) return closeSheet();
  const g = (sel) => e.target.closest(sel);
  let el;
  if ((el = g('[data-lang]'))) { lang = el.dataset.lang; try { localStorage.setItem('wv_lang', lang); } catch { /* */ } if (!o.hidden) menuSheet(); return render(); }
  if ((el = g('[data-qlang]'))) { ui.qlang = el.dataset.qlang; return render(); }
  if ((el = g('[data-pick]')) && !el.disabled) { ui.sel = el.dataset.pick; return render(); }
  if ((el = g('[data-actor]')) && !el.disabled) { ui.pack.actor = el.dataset.actor; return render(); }
  if ((el = g('[data-target]')) && !el.disabled) { ui.pack.target = el.dataset.target; return render(); }
  if ((el = g('[data-react]'))) { act('react', { key: el.dataset.react }); return; }
  if ((el = g('[data-stance]'))) { ui.build.stance = el.dataset.stance; return render(); }
  if ((el = g('[data-bplayer]'))) { ui.build.player = el.dataset.bplayer; ui.build.fact = null; return render(); }
  if ((el = g('[data-fact]'))) { ui.build.fact = Number(el.dataset.fact); return render(); }
  if ((el = g('[data-reply]'))) { await act('reply', { arg: el.dataset.reply, kind: el.dataset.kind }); return; }
  if ((el = g('[data-set]')) && S && S.me.isHost) { act('settings', { settings: { [el.dataset.set]: Number(el.dataset.val) } }); return; }
  if ((el = g('[data-mute]'))) { const id = el.dataset.mute; ui.muted.has(id) ? ui.muted.delete(id) : ui.muted.add(id); LS.set('mute:' + S.code, JSON.stringify([...ui.muted])); playersSheet(); return render(); }
  if ((el = g('[data-report]'))) { if (await act('report', { target: el.dataset.report })) toast(t('reported')); return; }
  const b = g('[data-act]'); if (!b || b.disabled) return;
  switch (b.dataset.act) {
    case 'home': ui.view = 'home'; render(); break;
    case 'toQuick': ui.view = 'quick'; render(); break;
    case 'toFriends': ui.view = 'friends'; render(); break;
    case 'queue': joinQueue(ui.qlang || lang); break;
    case 'leaveQueue': stopQueue(true); break;
    case 'readyYes': try { await api('/api/queue/ready', { match: Q.ready.id }); } catch (err) { toast(err.message); } break;
    case 'readyNo': try { await api('/api/queue/ready', { match: Q.ready.id, decline: true }); } catch { /* */ } stopQueue(true); break;
    case 'create': case 'join': {
      const name = ($('#nm')?.value || '').trim(); if (!name) { toast(t('enterName')); return; }
      LS.set('name', name);
      const code = ($('#cd')?.value || '').trim().toUpperCase();
      if (b.dataset.act === 'join' && code.length !== 4) { toast(t('enterCode')); return; }
      if (ui.busy) return; ui.busy = true;
      try { const r = b.dataset.act === 'create' ? await api('/api/create', { name }) : await api('/api/join', { name, code }); history.replaceState(null, '', location.pathname); ui.view = 'room'; connect(r.code); } catch (err) { toast(err.message); } finally { ui.busy = false; }
      break;
    }
    case 'share': {
      const url = `${BASE || location.origin}/?c=${S.code}`;
      if (navigator.share) { try { await navigator.share({ title: t('brand'), text: t('shareText', { code: S.code }), url }); } catch { /* */ } } else { try { await navigator.clipboard.writeText(url); toast(t('copied')); } catch { toast(url); } }
      break;
    }
    case 'start': act('start'); break;
    case 'ready': act('ready'); break;
    case 'packGo': { const P = S.pack || {}; const x = {}; if (!P.myActor && ui.pack.actor) x.actor = ui.pack.actor; if (!P.first && !P.myTarget && ui.pack.target) x.target = ui.pack.target; act('night', x); break; }
    case 'build': ui.build = { stance: 'suspect', player: null, fact: null }; ui.q = ''; render(); break;
    case 'unbuild': ui.build = null; render(); break;
    case 'publish': { const bl = ui.build; const f = factsFor(bl.player)[bl.fact]; if (await act('argue', { stance: bl.stance, player: bl.player, ref: f.ref })) { ui.build = null; render(); } break; }
    case 'vote': if (ui.sel) act('vote', { target: ui.sel }); break;
    case 'rematch': act('rematch'); break;
    case 'again': { const ql = S?.lang || lang; leaveLocal(); joinQueue(ql); break; }
    case 'menu': menuSheet(); break;
    case 'players': playersSheet(); break;
    case 'mycard': cardSheet(); break;
    case 'rules': openSheet(`<h3>${esc(t('rules'))}</h3><div class="rules">${t('rulesHtml')}</div><button class="secondary" data-act="close">${esc(t('close'))}</button>`); break;
    case 'close': closeSheet(); break;
    case 'exit':
      if (S && S.phase === 'lobby') confirmSheet(t('leaveQ'), async () => { await act('leave'); leaveLocal(); }, t('leaveRoom'));
      else if (S && !['end', 'closed'].includes(S.phase)) confirmSheet(t('exitQ'), leaveLocal, t('exitGame'));
      else leaveLocal();
      break;
    case 'confirm-yes': { const f = confirmSheet.yes; closeSheet(); if (f) f(); break; }
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'cd') e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (e.target.id === 'q') { ui.q = e.target.value; render(); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.target.id === 'nm' || e.target.id === 'cd')) document.querySelector(e.target.id === 'cd' ? '[data-act="join"]' : '[data-act="create"]')?.click(); });

// --------------------------- тайна карта: показва се само докато се държи (докосване, мишка, Space/Enter)
function showCard(c, on) {
  c.querySelector('[data-back]').hidden = on; c.querySelector('[data-face]').hidden = !on;
  const info = c.parentElement.querySelector('#roleinfo');
  if (info) info.textContent = on ? info.dataset.shown : info.dataset.hidden;
}
function hideCards() { document.querySelectorAll('.card[data-hold]').forEach((c) => showCard(c, false)); }
document.addEventListener('pointerdown', (e) => { const c = e.target.closest('.card[data-hold]'); if (!c) return; e.preventDefault(); try { c.setPointerCapture(e.pointerId); } catch { /* */ } showCard(c, true); });
['pointerup', 'pointercancel', 'lostpointercapture', 'blur', 'pagehide'].forEach((ev) => window.addEventListener(ev, hideCards, true));
document.addEventListener('visibilitychange', hideCards);
document.addEventListener('keydown', (e) => { const c = e.target.closest && e.target.closest('.card[data-hold]'); if (c && (e.code === 'Space' || e.code === 'Enter')) { e.preventDefault(); showCard(c, true); } });
document.addEventListener('keyup', (e) => { if (e.code === 'Space' || e.code === 'Enter') hideCards(); });
document.addEventListener('contextmenu', (e) => { if (e.target.closest('.card')) e.preventDefault(); });

// ------------------------------------------------------------ таймери
function fmt(ms) { const s = Math.max(0, Math.ceil(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }
function tick() {
  const rt = $('#rtmr'); if (rt && Q && Q.ready) rt.textContent = fmt(Q.ready.endsAt - (Date.now() + (Q.readyOffset || 0)));
  const el = $('#tmr'); if (!el || !S || !S.phaseEndsAt) return;
  const left = S.phaseEndsAt - (Date.now() + offset);
  el.textContent = fmt(left); el.classList.toggle('low', left < 10000);
  const p = $('#prog'); if (p && ui.total > 0) p.style.width = Math.max(0, Math.min(100, (left / ui.total) * 100)) + '%';
}
setInterval(tick, 250);

// ------------------------------------------------------------ старт
(function boot() {
  const pre = new URLSearchParams(location.search).get('c');
  const saved = LS.get('code'); const ql = LS.get('queue');
  if (pre && pre.toUpperCase() !== saved) ui.view = 'friends';
  render();
  if (saved && (!pre || pre.toUpperCase() === saved)) { ui.view = 'room'; recheck(saved); }
  else if (ql) joinQueue(ql);
})();
