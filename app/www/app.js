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
const roleName = (r, v) => t(`role.${r}.${v === 'f' ? 'f' : 'm'}`);
const myVar = () => (LS.get('var') === 'f' ? 'f' : 'm');
// ---------- профил и прогрес (на устройството)
const FRAMES = [['gold', 1], ['silver', 2], ['moon', 4], ['crimson', 6], ['thorn', 8], ['royal', 10]];
function prof() { try { return Object.assign({ xp: 0, games: 0, wins: 0, roles: {}, roleWins: {}, streak: 0, last: '', seen: [] }, JSON.parse(LS.get('prof') || '{}')); } catch { return { xp: 0, games: 0, wins: 0, roles: {}, roleWins: {}, streak: 0, last: '', seen: [] }; } }
const levelOf = (xp) => 1 + Math.floor(Math.sqrt(xp / 40));
const xpFor = (lv) => (lv - 1) * (lv - 1) * 40;
const myFrame = () => { const f = LS.get('frame') || 'gold'; const lv = levelOf(prof().xp); const ok = FRAMES.find(([id, need]) => id === f && lv >= need); return ok ? f : 'gold'; };
// Записва резултата веднъж за всяка завършена партия.
function recordResult() {
  if (!S || S.phase !== 'end' || !S.winner || !S.me.role) return;
  const key = S.code + ':' + (S.gameNo || 0) + ':' + S.round;
  const P = prof();
  if (P.seen.includes(key)) return;
  const won = (S.winner === 'pack') === (S.me.role === 'werewolf');
  P.seen = [...P.seen.slice(-40), key];
  P.games += 1; if (won) P.wins += 1;
  P.roles[S.me.role] = (P.roles[S.me.role] || 0) + 1;
  if (won) P.roleWins[S.me.role] = (P.roleWins[S.me.role] || 0) + 1;
  const today = new Date().toISOString().slice(0, 10);
  const yest = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  if (P.last !== today) { P.streak = P.last === yest ? P.streak + 1 : 1; P.last = today; }
  const before = levelOf(P.xp);
  const gain = 20 + (won ? 30 : 0) + (S.me.alive ? 10 : 0) + (P.streak > 1 ? 5 : 0);
  P.xp += gain;
  LS.set('prof', JSON.stringify(P));
  ui.lastGain = { gain, won, up: levelOf(P.xp) > before ? levelOf(P.xp) : 0 };
}
const pVar = (id) => S.players.find((p) => p.id === id)?.variant || 'm';
const FACTION = (r) => (r === 'werewolf' ? 'pack' : 'village');
// карта на роля: портрет + име + отбор + умение (текстът е от приложението, на двата езика)
function roleCard(r, v, cls = '', frame = 'gold') {
  return `<div class="tcard frame-${frame} ${cls}"><img src="img/cards/${r}-${v === 'f' ? 'f' : 'm'}.webp" alt=""><div class="tc-text"><div class="tc-name">${esc(roleName(r, v))}</div><div class="tc-fac ${FACTION(r)}">${esc(t('fac.' + FACTION(r)))}</div><p>${esc(t('ab.' + r))}</p></div></div>`;
}
const varChips = (cur = myVar()) => `<div class="split">${['m', 'f'].map((v) => `<button class="chip ${cur === v ? 'selected' : ''}" data-var="${v}" aria-pressed="${cur === v}">${esc(t('var.' + v))}</button>`).join('')}</div>`;
const varPanel = () => `<div class="panel stack"><strong>${esc(t('varTitle'))}</strong>${varChips()}</div>`;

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
  if (v.phase !== 'end') ui.lastGain = null;
  const key = v.phase + ':' + v.round;
  if (key !== ui.phaseKey) { ui.phaseKey = key; ui.sel = null; ui.build = null; ui.pack = null; ui.q = ''; ui.heal = false; ui.bind = null; ui.spot = null; ui.total = v.phaseEndsAt ? v.phaseEndsAt - v.serverNow : 0; }
  S = v;
  recordResult();
  try { ui.muted = new Set(JSON.parse(LS.get('mute:' + v.code) || '[]')); } catch { ui.muted = new Set(); }
  render();
}

// ------------------------------------------------------------ опашка
function queueStream() {
  if (qes) qes.close();
  qes = new EventSource(`${BASE}/api/queue/stream?token=${encodeURIComponent(token())}`);
  qes.onmessage = (ev) => {
    const v = JSON.parse(ev.data);
    if (v.q) { Q.q = v.q; Q.q.recv = Date.now(); Q.ready = null; }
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
  try { await api('/api/queue/join', { lang: ql, variant: myVar(), frame: myFrame() }); } catch (e) { toast(e.message); }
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
  const cl = $('#chatlog'); if (cl && !ui.chatUp) cl.scrollTop = cl.scrollHeight;
  tick();
}
const phaseBar = (label, timer = true) => `<div class="phase"><span>${esc(label)}</span><span class="row"><span class="tm" id="tmr">${timer ? '--:--' : ''}</span><span class="icons">${S ? `<button data-act="players" aria-label="${esc(t('players'))}">${S.players.filter((p) => p.alive).length}</button>` : ''}<button data-act="rules" aria-label="${esc(t('rules'))}">?</button><button data-act="menu" aria-label="${esc(t('menu'))}">☰</button></span></span></div>${timer ? '<div class="timerbar"><i id="prog" style="width:100%"></i></div>' : ''}`;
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
  else if (ui.view === 'profile') blocks = profileView();
  else blocks = homeView();
  document.documentElement.lang = lang;
  mount(blocks);
}

// ------------------------------------------------------------ начало, бърза игра, приятели
const langChips = (attr = 'lang', cur = lang) => `<div class="chips">${LANGS.map((l) => `<button class="chip ${cur === l ? 'selected' : ''}" data-${attr}="${l}" aria-pressed="${cur === l}">${l.toUpperCase()}</button>`).join('')}</div>`;
function deckSheet() {
  const v = myVar();
  const roles = ['werewolf', 'villager', 'warden', 'oracle', 'herbalist', 'tracker', 'scout', 'oathkeeper', 'bellkeeper'];
  openSheet(`<h3>${esc(t('allCards'))}</h3>${varChips(v)}<div class="deck">${roles.map((r) => `<button class="deck-tile" data-card="${r}|${v}"><img src="img/cards/${r}-${v}.webp" alt=""><span>${esc(roleName(r, v))}</span></button>`).join('')}</div><button class="secondary" data-act="close">${esc(t('close'))}</button>`);
}
function profileView() {
  const P = prof(); const lv = levelOf(P.xp); const cur = myFrame();
  const pct = Math.min(100, Math.round(((P.xp - xpFor(lv)) / (xpFor(lv + 1) - xpFor(lv))) * 100));
  const roles = ['werewolf', 'villager', 'warden', 'oracle', 'herbalist', 'tracker', 'scout', 'oathkeeper', 'bellkeeper'];
  const rows = roles.filter((r) => P.roles[r]).map((r) => `<li><span>${esc(roleName(r, myVar()))}</span><span class="muted">${P.roleWins[r] || 0}/${P.roles[r]}</span></li>`).join('');
  return [
    ['ph', `<div class="phase"><span>${esc(t('profile'))}</span></div>`],
    ['h', `<h2>${esc(LS.get('name') || t('profile'))}</h2>`],
    ['lv', `<div class="panel stack"><div class="row"><strong>${esc(t('levelN', { n: lv }))}</strong><span class="muted">${P.xp} XP</span></div><div class="xpbar"><i style="width:${pct}%"></i></div><p class="muted small">${esc(t('toNext', { n: xpFor(lv + 1) - P.xp }))}</p></div>`],
    ['st', `<div class="grid3"><div class="panel stat"><b>${P.games}</b><span>${esc(t('games'))}</span></div><div class="panel stat"><b>${P.wins}</b><span>${esc(t('wins'))}</span></div><div class="panel stat"><b>🔥 ${P.streak}</b><span>${esc(t('streak'))}</span></div></div>`],
    ['rr', rows ? `<div class="panel"><strong>${esc(t('byRole'))}</strong><ul class="rolestats">${rows}</ul></div>` : `<p class="muted">${esc(t('noGames'))}</p>`],
    ['fr', `<div class="panel stack"><strong>${esc(t('frames'))}</strong><p class="muted small">${esc(t('framesHint'))}</p><div class="frames">${FRAMES.map(([id, need]) => { const open = lv >= need; return `<button class="frame-pick frame-${id} ${cur === id ? 'selected' : ''}" data-frame="${id}" ${open ? '' : 'disabled'} aria-pressed="${cur === id}"><img src="img/cards/villager-${myVar()}.webp" alt=""><span>${esc(open ? t('frame.' + id) : t('lockedLv', { n: need }))}</span></button>`; }).join('')}</div></div>`],
    ['actions', `<button class="secondary" data-act="home">${esc(t('back'))}</button>`],
  ];
}
function homeView() {
  return [
    ['hero', `<div class="hero"><h2>${esc(t('brand'))}</h2></div>`],
    ['tag', `<div class="row"><p class="muted">${esc(t('tagline'))}</p>${langChips()}</div>`],
    ['me', `<button class="panel row profbtn" data-act="toProfile"><span>👤 ${esc(LS.get('name') || t('profile'))}</span><span class="muted">${esc(t('levelN', { n: levelOf(prof().xp) }))} ›</span></button>`],
    ['actions', `<button class="primary" data-act="toQuick">${esc(t('quick'))}</button><button class="secondary" data-act="toFriends">${esc(t('friends'))}</button><button class="secondary" data-act="tutorial">🎓 ${esc(t('tutorial'))}</button>
      <button class="secondary" data-act="deck">${esc(t('allCards'))}</button><button class="secondary" data-act="rules">${esc(t('rules'))}</button><a class="center" href="classic/">${esc(t('classic'))}</a>`],
  ];
}
function quickView() {
  const ql = ui.qlang || lang;
  return [
    ['ph', `<div class="phase"><span>${esc(t('quick'))}</span></div>`],
    ['h', `<h2>${esc(t('quick'))}</h2><p class="muted">${esc(t('queueWait', { need: 8, max: 16 }))}</p>`],
    ['l', `<div class="panel stack"><label><span>${esc(t('queueLang'))}</span></label>${langChips('qlang', ql)}</div>`],
    ['v', varPanel()],
    ['actions', `<button class="primary" data-act="queue">${esc(t('joinQueue'))}</button><button class="secondary" data-act="home">${esc(t('back'))}</button>`],
  ];
}
function queueView() {
  const q = Q.q || { size: 0, need: 8, max: 16 };
  return [
    ['ph', `<div class="phase"><span>${esc(t('quick'))}</span></div>`],
    ['h', `<h2>${esc(t('queue'))}</h2>`],
    ['p', `<div class="panel"><div class="big">${esc(t('queueCount', { size: q.size, need: q.need }))}</div><p class="muted">${esc(t(Q.lang === 'bg' ? 'queueBg' : 'queueEn'))}</p><p class="muted">${esc(t('queueWait', { need: q.need, max: q.max }))}</p>${q.fillAt ? `<p class="muted">🤖 ${esc(t('fillIn'))} <b id="filltmr">--</b></p>` : ''}</div>`],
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
    ['v', varPanel()],
    ['actions', `<button class="primary" data-act="create">${esc(t('createRoom'))}</button><button class="secondary" data-act="join">${esc(t('joinRoom'))}</button><button class="secondary" data-act="home">${esc(t('back'))}</button>`],
  ];
}

// ------------------------------------------------------------ стая
function roomView() {
  const blocks = roomBlocks();
  if (S.tutorial && t('tut.' + S.phase) !== 'tut.' + S.phase) blocks.splice(1, 0, ['tut', `<div class="panel tut">🎓 ${esc(t('tut.' + S.phase))}</div>`]);
  return blocks;
}
function roomBlocks() {
  const ph = S.phase;
  if (ph === 'lobby') return lobbyView();
  if (ph === 'roles') return rolesView();
  if (ph === 'end' || ph === 'closed') return endView();
  if (ph === 'dawn') return dawnView();
  if (ph === 'shot') return shotView();
  if (ph === 'tiebreak') return tieView();
  if (ph === 'result') return resultView();
  if (!S.me.alive) return watchView();
  if (ph === 'night') return S.me.role === 'werewolf' ? packView() : nightView();
  if (ph === 'discuss') return boardView();
  if (ph === 'vote') return voteView();
  return [['x', '']];
}

function lineupPanel() {
  const c = {}; for (const r of S.lineup || []) c[r] = (c[r] || 0) + 1;
  const list = Object.entries(c).map(([r, k]) => `<span class="role-badge ${r}">${k > 1 ? k + '× ' : ''}${esc(roleName(r))}</span>`).join(' ');
  const sw = !S.isPublic ? `<div class="row"><span>${esc(t('specialRoles'))}</span><div class="chips"><button class="chip ${S.settings.special !== false ? 'selected' : ''}" data-set="special" data-val="1" ${S.me.isHost ? '' : 'disabled'}>${esc(t('on'))}</button><button class="chip ${S.settings.special === false ? 'selected' : ''}" data-set="special" data-val="0" ${S.me.isHost ? '' : 'disabled'}>${esc(t('off'))}</button></div></div>` : '';
  return `<div class="panel stack"><strong>${esc(t('lineup'))}</strong><div class="names">${list}</div>${sw}<button class="secondary" data-act="deck">${esc(t('allCards'))}</button></div>`;
}
const voiceBtn = () => (S && S.settings && S.settings.voice ? `<a class="btnlink" href="${esc(S.settings.voice)}" target="_blank" rel="noopener noreferrer">🎙 ${esc(t('voiceJoin'))}</a>` : '');
function voicePanel() {
  if (S.isPublic) return '';
  if (!S.me.isHost) return S.settings.voice ? `<div class="panel stack">${voiceBtn()}</div>` : '';
  return `<div class="panel stack"><strong>🎙 ${esc(t('voice'))}</strong><p class="muted small">${esc(t('voiceHint'))}</p><div class="say"><input class="input" id="voice" maxlength="200" placeholder="https://discord.gg/…" value="${esc(S.settings.voice || '')}"><button class="secondary" data-act="saveVoice">${esc(t('save'))}</button></div>${voiceBtn()}</div>`;
}
function lobbyView() {
  const n = S.players.length; const host = S.me.isHost; const s = S.settings;
  const chips = (k, vals) => `<div class="chips">${vals.map((v) => `<button class="chip ${s[k] === v ? 'selected' : ''}" data-set="${k}" data-val="${v}" ${host ? '' : 'disabled'}>${esc(t('sec', { n: v }))}</button>`).join('')}</div>`;
  return [
    ['ph', phaseBar(t('privateRoom'), false)],
    ['h', `<h2>${esc(t('friends'))}</h2>`],
    ['code', `<div class="panel"><p class="muted">${esc(t('roomCode'))}</p><div class="row"><div class="code">${esc(S.code)}</div><button data-act="share">${esc(t('share'))}</button></div><p class="muted">${esc(t('capacity', { n, min: S.minPlayers, max: S.maxPlayers }))} · ${esc(t('wolvesN', { n: S.wolves }))}</p></div>`],
    ['names', `<div class="panel"><strong>${esc(t('players'))}</strong><ol class="plist">${S.players.map((p) => `<li class="${p.connected ? '' : 'off'}">${esc(p.name)}${p.id === S.me.id ? ' ' + esc(t('you')) : ''}${p.isHost ? ' ★' : ''}${p.connected ? '' : ' · ⚠'}${p.bot && S.me.isHost ? ` <button class="mini" data-rmbot="${p.id}" aria-label="${esc(t('removeBot'))}">✕</button>` : ''}</li>`).join('')}</ol>${S.me.isHost && !S.isPublic && n < S.maxPlayers ? `<button class="secondary" data-act="addBot">🤖 ${esc(t('addBot'))}</button>` : ''}</div>`],
    ['voice', voicePanel()],
    ['chat', `<strong>${esc(t('lobbyChat'))}</strong>${chatLog(S.chat, t('lobbyNoMsgs'))}`],
    ['say', sayBox()],
    ['lineup', lineupPanel()],
    ['v', `<div class="panel row"><span>${esc(t('varTitle'))}</span>${varChips(S.me.variant)}</div>`],
    ['timers', `<div class="panel stack"><strong>${esc(t('timers'))}</strong><div class="row"><span>${esc(t('tNight'))}</span>${chips('night', [35, 45, 55])}</div><div class="row"><span>${esc(t('tDiscuss'))}</span>${chips('discuss', [60, 90, 120])}</div><div class="row"><span>${esc(t('tVote'))}</span>${chips('vote', [25, 35, 40])}</div></div>`],
    ['actions', `${host ? `<button class="primary" data-act="start" ${n < S.minPlayers ? 'disabled' : ''}>${esc(t('start'))}</button>${n < S.minPlayers ? `<p class="foot-note">${esc(t('needN', { n: S.minPlayers }))}</p>` : ''}` : `<div class="done">${esc(t('waitHost'))}</div>`}<button class="secondary" data-act="rules">📖 ${esc(t('rules'))}</button><button class="secondary" data-act="exit">${esc(t('leaveRoom'))}</button>`],
  ];
}

const holdCard = () => `<button class="card" data-hold aria-label="${esc(t('hold'))}"><img src="img/cards/card-back.webp" alt="" data-back><div data-face hidden>${roleCard(S.me.role, S.me.variant, '', (S.players.find((p) => p.id === S.me.id) || {}).frame)}</div></button>`;
function rolesView() {
  const role = S.me.role;
  const pack = S.players.filter((p) => p.role === 'werewolf' && p.id !== S.me.id).map((p) => p.name);
  const info = role === 'werewolf' ? (pack.length ? t('pack', { names: pack.join(', ') }) : t('alone')) : '';
  const readyN = S.players.filter((p) => p.ready).length;
  return [
    ['ph', phaseBar(t('role'))],
    ['h', `<h2>${esc(t('role'))}</h2>`],
    ['card', holdCard() + `<p class="center" id="roleinfo" data-hidden="${esc(t('hold'))}" data-shown="${esc(roleName(role, S.me.variant) + (info ? ' · ' + info : ''))}">${esc(t('hold'))}</p>`],
    ['actions', S.me.ready ? `<div class="done">✓ ${esc(t('recorded'))} · ${readyN}/${S.players.length}</div>` : `<button class="primary" data-act="ready">${esc(t('done'))}</button>`],
  ];
}

// ---------- карта на селото: илюстрация + места като бутони; изглед „Карта/Списък“
const SPOTS = { mill: [19, 32], chapel: [54, 30], barn: [84, 36], well: [51, 56], inn: [24, 85], bridge: [79, 80] };
function spotNames(g) {
  return g.members.map((id) => { const p = S.players.find((q) => q.id === id); return `<span class="${p && !p.alive ? 'dead' : ''}${id === S.me.id ? ' me' : ''}">${esc(pName(id))}</span>`; }).join('');
}
function villageMap(groups, hi = []) {
  if (!groups || !groups.length) return '';
  const view = ui.mapView || LS.get('mapView') || 'map';
  const label = (g) => `${t('place.' + g.place)}: ${g.members.map(pName).join(', ')}${hi.includes(g.place) ? ' · ' + t('onTrail') : ''}`;
  const sw = `<div class="toolbar"><h3>${esc(t('village'))}</h3><div class="chips"><button class="chip ${view === 'map' ? 'selected' : ''}" data-mapview="map" aria-pressed="${view === 'map'}">${esc(t('viewMap'))}</button><button class="chip ${view === 'list' ? 'selected' : ''}" data-mapview="list" aria-pressed="${view === 'list'}">${esc(t('viewList'))}</button></div></div>`;
  const btn = (g, cls, style = '') => `<button class="${cls} ${hi.includes(g.place) ? 'is-clue' : ''} ${ui.spot === g.place ? 'picked' : ''}" ${style} data-spot="${g.place}" aria-pressed="${ui.spot === g.place}" aria-label="${esc(label(g))}"><strong>${esc(t('place.' + g.place))}</strong>${hi.includes(g.place) ? `<em>${esc(t('onTrail'))}</em>` : ''}<small>${spotNames(g)}</small></button>`;
  const body = view === 'list'
    ? `<div class="spotlist">${groups.map((g) => btn(g, 'spotrow')).join('')}</div>`
    : `<div class="vmap">${groups.map((g) => { const [x, y] = SPOTS[g.place] || [50, 50]; return btn(g, 'pin', `style="left:${x}%;top:${y}%"`); }).join('')}</div>`;
  const pg = groups.find((g) => g.place === ui.spot);
  const det = pg ? `<div class="details"><strong>${esc(t('place.' + pg.place))}</strong>${hi.includes(pg.place) ? ` <span class="badge">${esc(t('onTrail'))}</span>` : ''}<div class="vlist">${spotNames(pg)}</div></div>`
    : `<div class="details muted small">${esc(t('tapPlace'))}</div>`;
  return sw + body + (view === 'list' ? '' : det);
}
const hintPlaces = (tr) => {
  if (tr.kind === 'trio') { const sus = tr.suspects.filter((id) => id !== tr.ruledOut); return (S.groups || []).filter((g) => g.members.some((id) => sus.includes(id))).map((g) => g.place); }
  return tr.places.map((p) => p.place).filter((p) => p !== tr.ruledOut);
};
const hintText = (tr) => {
  if (tr.kind === 'trio') { const sus = tr.suspects.filter((id) => id !== tr.ruledOut); return t(sus.length === 2 ? 'hintTwo' : 'hintTrio'); }
  if (tr.ruledOut) { const real = tr.places.find((p) => p.place !== tr.ruledOut).place; return t('hintSure', { place: t('at.' + real) }); }
  return t('hint', { place1: t('at.' + tr.places[0].place), place2: t('at.' + tr.places[1].place) });
};
const cluePanel = (tr) => `<div class="panel fact"><strong class="clue-h">${esc(t('clueN', { n: tr.round }))}</strong><p>${esc(hintText(tr))}</p>${tr.kind === 'trio' ? `<div class="vlist sus">${tr.suspects.filter((id) => id !== tr.ruledOut).map((id) => `<span>• ${esc(pName(id))}</span>`).join('')}</div>` : ''}</div>`;

// ---------- чат
const colorOf = (id) => `hsl(${[...id].reduce((a, c) => a + c.charCodeAt(0), 0) * 47 % 360} 70% 72%)`;
function chatLog(list, empty) {
  const msgs = (list || []).filter((m) => !ui.muted.has(m.by));
  return `<div class="chatlog" id="chatlog">${msgs.length ? msgs.map((m) => `<p><b style="color:${colorOf(m.by)}">${esc(pName(m.by))}</b> ${esc(m.text)}</p>`).join('') : `<p class="muted">${esc(empty)}</p>`}</div>`;
}
const PHRASES = [['sus', '🎯'], ['trust', '🤝'], ['was', '📍'], ['notme', '🙅'], ['vote', '🗳']];
const phraseBar = () => `<div class="phrases">${PHRASES.map(([k, i]) => `<button class="chip" data-act="phrase" data-kind="${k}">${i} ${esc(t('ph.' + k))}</button>`).join('')}</div>`;
function phraseSheet(kind) {
  const al = S.players.filter((p) => p.alive && p.id !== S.me.id);
  let opts;
  if (kind === 'sus' || kind === 'trust') opts = al.map((p) => [t('say.' + kind, { p: p.name }), p.name]);
  else if (kind === 'was') opts = (S.groups || []).map((g) => [t('say.was', { place: t('at.' + g.place) }), t('place.' + g.place)]);
  else { act('chat', { text: t('say.' + kind) }); return; }
  openSheet(`<h3>${esc(t('ph.' + kind))}</h3><div class="choices">${opts.map(([text, label]) => `<button class="choice" data-say="${esc(text)}">${esc(label)}</button>`).join('')}</div><button class="secondary" data-act="close">${esc(t('close'))}</button>`);
}
const sayBox = () => (S && ['dawn', 'discuss', 'vote', 'result'].includes(S.phase) ? phraseBar() : '') + `<div class="say"><input class="input" id="msg" maxlength="200" autocomplete="off" placeholder="${esc(t('chatPh'))}" aria-label="${esc(t('chatPh'))}"><button class="primary" data-act="say">${esc(t('send'))}</button></div>`;

function roleNightBlock() {
  const m = S.mine || {}; const P = S.power || {};
  const al = S.players.filter((p) => p.alive);
  const nm = (p) => p.name + (p.id === S.me.id ? ' ' + t('you') : '');
  if (S.me.role === 'warden') {
    if (m.guard) return `<div class="done">🛡 ${esc(t('guarding', { name: pName(m.guard) }))}</div>`;
    const opts = al.map((p) => ({ id: p.id, label: nm(p) + (p.id === P.lastGuard ? ' · ' + t('lastNight') : '') }));
    return `<h3>${esc(t('guardQ'))}</h3>${choices(opts.filter((o) => o.id !== P.lastGuard))}<button class="primary" data-act="guard" ${ui.sel ? '' : 'disabled'}>${esc(t('guardGo'))}</button>`;
  }
  if (S.me.role === 'herbalist' && (P.heal || P.poison)) {
    if (m.potion) return `<div class="done">✓ ${esc(t('recorded'))}</div>`;
    let h = '';
    if (P.heal) h += S.packDone ? (S.victim ? `<div class="panel stack"><strong>${esc(t('packChose', { name: pName(S.victim) }))}</strong><button class="${ui.heal ? 'choice selected' : 'choice'}" data-act="heal" aria-pressed="${!!ui.heal}">🌿 ${esc(t('healGo'))} ${ui.heal ? '✓' : ''}</button></div>` : '') : `<p class="muted">${esc(t('waitPack'))}</p>`;
    if (P.poison) h += `<h3>${esc(t('poisonQ'))}</h3>${choices([{ id: 'none', label: t('nobody') }, ...al.filter((p) => p.id !== S.me.id).map((p) => ({ id: p.id, label: p.name }))])}`;
    return h + `<button class="primary" data-act="potion">${esc(t('confirm'))}</button>`;
  }
  if (S.me.role === 'oathkeeper' && m.needs) {
    const b = ui.bind || [];
    return `<h3>${esc(t('bindQ'))}</h3><div class="choices">${al.map((p) => `<button class="choice row ${b.includes(p.id) ? 'selected' : ''}" data-bind="${p.id}" aria-pressed="${b.includes(p.id)}">${esc(nm(p))}<span aria-hidden="true">${b.includes(p.id) ? '✓' : '○'}</span></button>`).join('')}</div><button class="primary" data-act="bindGo" ${b.length === 2 ? '' : 'disabled'}>${esc(t('bindGo'))}</button>`;
  }
  if (S.me.role === 'oathkeeper' && m.bind) return `<div class="done">✓ ${esc(t('bound', { a: pName(m.bind[0]), b: pName(m.bind[1]) }))}</div>`;
  return '';
}
function nightView() {
  const rb = roleNightBlock();
  return [
    ['ph', phaseBar(t('nightN', { n: S.round }))],
    ['h', `<h2>${esc(rb ? roleName(S.me.role, S.me.variant) : t('sleeps'))}</h2><p class="muted">${esc(rb ? t('ab.' + S.me.role) : t('sleepsText'))}</p>`],
    ['rb', rb ? `<div class="stack">${rb}</div>` : ''],
    ['map', `${rb ? `<p class="muted">${esc(t('whereTonight'))}</p>` : ''}${villageMap(S.groups)}`],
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
  if (wolves.length === 1 && !sel.actor) sel.actor = S.me.id; // сам вълк — той е изпълнителят
  const lbl = (p, c) => `${p.name}${p.id === S.me.id ? ' ' + t('you') : ''}${c[p.id] ? ` · ◆${c[p.id]}` : ''}`;
  const doneAll = P.myActor && P.myTarget;
  return [
    ['ph', phaseBar(`${t('nightN', { n: S.round })} · ${t('packNight')}`)],
    ['h', `<h2>${esc(t('pickVictim'))}</h2><p class="muted">${esc(t('packOnly'))}</p>`],
    ['target', choices(villagers.map((p) => ({ id: p.id, label: lbl(p, tc) })), { selected: P.myTarget || sel.target, attr: 'target', locked: !!P.myTarget })],
    ['actor', wolves.length > 1 ? `<h3>${esc(t('nightActor'))}</h3><p class="muted">${esc(t('actorHint'))}</p>${choices(wolves.map((p) => ({ id: p.id, label: lbl(p, ac) })), { selected: P.myActor || sel.actor, attr: 'actor', locked: !!P.myActor })}` : ''],
    ['pchat', wolves.length > 1 ? `<h3>${esc(t('packChat'))}</h3>${chatLog(P.chat, t('noMsgs'))}` : ''],
    ['psay', wolves.length > 1 ? sayBox() : ''],
    ['map', `<p class="muted">${esc(t('whereTonight'))}</p>${villageMap(S.groups)}`],
    ['actions', doneAll ? `<div class="done">✓ ${esc(t('recorded'))}</div>` : `<button class="primary" data-act="packGo" ${(P.myActor || sel.actor) && (P.myTarget || sel.target) ? '' : 'disabled'}>${esc(t('confirmVictim'))}</button>`],
  ];
}
const deathLine = (d) => `<div class="panel death"><img src="img/cards/${d.role}-${d.variant === 'f' ? 'f' : 'm'}.webp" alt=""><div><strong>${esc(t('cause.' + d.cause, { name: d.name }))}</strong><p class="muted">${esc(t('roleIs', { role: roleName(d.role, d.variant) }))}</p></div></div>`;
function dawnView() {
  const d = S.dawn || { deaths: [], trails: [] };
  const title = d.deaths.length ? t('dawnDeaths', { n: d.deaths.length }) : t('noKill');
  const tr = S.trails.filter((x) => d.trails.includes(x.n)).at(-1);
  return [
    ['ph', phaseBar(t('dawnN', { n: d.round }))],
    ['hero', `<div class="hero compact"><h2>${esc(title)}</h2></div>`],
    ['deaths', d.deaths.map(deathLine).join('') + (d.saved ? `<p class="center muted">🛡 ${esc(t('savedNight'))}</p>` : '')],
    ['tr', tr ? cluePanel(tr) : ''],
    ['map', tr ? villageMap(S.groups, hintPlaces(tr)) : ''],
    ['actions', `<p class="foot-note">${esc(t('toBoard'))} …</p>`],
  ];
}
function shotView() {
  const mine = S.shooter === S.me.id;
  const opts = S.players.filter((p) => p.alive).map((p) => ({ id: p.id, label: p.name }));
  opts.push({ id: 'skip', label: t('nobody') });
  return [
    ['ph', phaseBar(t('trackerTurn'))],
    ['h', `<h2>${esc(mine ? t('shotQ') : t('shotWait', { name: pName(S.shooter) }))}</h2><p class="muted">${esc(t('ab.tracker'))}</p>`],
    ['list', mine ? choices(opts) : ''],
    ['actions', mine ? `<button class="primary" data-act="shoot" ${ui.sel ? '' : 'disabled'}>${esc(t('confirm'))}</button>` : `<p class="foot-note">…</p>`],
  ];
}
function tieView() {
  const T = S.tie || { cands: [] };
  const opts = T.cands.map((id) => ({ id, label: pName(id) }));
  opts.push({ id: 'skip', label: t('nobodyOut') });
  return [
    ['ph', phaseBar(t('bellTurn'))],
    ['h', `<h2>${esc(T.mine ? t('tieQ') : t('tieWait'))}</h2><p class="muted">${esc(t('tieList', { names: '' }))}</p><div class="vlist">${T.cands.map((id) => `<span>${esc(pName(id))}</span>`).join('')}</div>`],
    ['list', T.mine ? choices(opts) : ''],
    ['actions', T.mine ? `<button class="primary" data-act="tiebreak" ${ui.sel ? '' : 'disabled'}>${esc(t('confirm'))}</button>` : `<p class="foot-note">…</p>`],
  ];
}
function hintsBlock() {
  const last = S.trails.at(-1);
  if (!last) return '';
  const older = S.trails.slice(0, -1).reverse().map((tr) => `<p class="muted small">${esc(t('nightN', { n: tr.round }))}: ${esc(hintText(tr))}${tr.kind === 'trio' ? ' ' + esc(tr.suspects.filter((id) => id !== tr.ruledOut).map(pName).join(', ')) : ''}</p>`).join('');
  return `${cluePanel(last)}${older ? `<div class="older">${older}</div>` : ''}<button class="secondary" data-act="toggleMap" aria-expanded="${!!ui.mapOpen}">🗺 ${esc(ui.mapOpen ? t('hideMap') : t('showMap'))}</button>${ui.mapOpen ? villageMap(S.groups, hintPlaces(last)) : ''}`;
}
function boardView() {
  const al = S.players.filter((p) => p.alive);
  const readyN = al.filter((p) => p.ready).length;
  return [
    ['ph', phaseBar(t('discuss'))],
    ['hints', hintsBlock()],
    ['shot', S.dawn && S.dawn.shot && S.dawn.round === S.round ? S.dawn.shot.deaths.map(deathLine).join('') : ''],
    ['chat', chatLog(S.chat, t('noMsgs'))],
    ['say', sayBox()],
    ['actions', `${S.power && S.power.ready && S.me.role === 'oracle' && S.trails.at(-1)?.round === S.round && !S.trails.at(-1)?.ruledOut ? `<button class="secondary" data-act="rule">🔮 ${esc(t('ruleBtn'))}</button>` : ''}<button class="secondary" data-act="ready">${esc(S.me.ready ? t('readyVote') : t('toVote'))} · ${esc(t('readyN', { a: readyN, b: al.length }))}</button>`],
  ];
}
// под всяко име: кой е гласувал за него
function voteRows(votes, { pickable = false, mine = null, also = [] } = {}) {
  const by = {}; for (const [voter, target] of Object.entries(votes || {})) (by[target] ||= []).push(voter);
  const rows = S.players.filter((p) => p.alive || also.includes(p.id)).map((p) => ({ id: p.id, name: p.name + (p.id === S.me.id ? ' ' + t('you') : ''), self: p.id === S.me.id }));
  rows.push({ id: 'skip', name: t('abstain') });
  const cur = mine || ui.sel;
  return `<div class="votes">${rows.map((r) => {
    const vs = by[r.id] || [];
    const can = pickable && !mine && !r.self;
    return `<button class="vrow ${cur === r.id ? 'selected' : ''}" ${can ? `data-pick="${r.id}"` : 'disabled'} aria-pressed="${cur === r.id}"><span class="row"><b>${esc(r.name)}</b><span class="n">${vs.length ? '●'.repeat(Math.min(vs.length, 8)) + ' ' + vs.length : ''}</span></span>${vs.length ? `<span class="by">${vs.map((v) => `<span>← ${esc(pName(v))}</span>`).join('')}</span>` : ''}</button>`;
  }).join('')}</div>`;
}
function voteView() {
  const pr = S.voteProgress || { done: 0, total: 0 };
  return [
    ['ph', phaseBar(t('vote'))],
    ['h', `<h2>${esc(t('whoOut'))}</h2><p class="muted">${esc(t('ballotHint'))}</p>`],
    ['list', voteRows(S.votes, { pickable: true, mine: S.myVote })],
    ['chat', chatLog(S.chat, t('noMsgs'))],
    ['say', sayBox()],
    ['actions', `${S.myVote ? `<div class="done">✓ ${esc(t('recorded'))}</div>` : `<button class="primary" data-act="vote" ${ui.sel ? '' : 'disabled'}>${esc(t('confirmVote'))}</button>`}<p class="foot-note">${esc(t('progress', pr))}</p>`],
  ];
}
function resultView() {
  const r = S.result || { deaths: [], votes: [] };
  const out = r.deaths.filter((d) => d.cause === 'vote');
  const title = out.length ? t('votedOut', { name: out.map((x) => x.name).join(', ') }) : (r.tie ? t('tied') + ' ' : '') + t('nobodyOut');
  const votes = Object.fromEntries(r.votes.map((v) => [v.voter, v.target]));
  return [
    ['ph', phaseBar(t('result'))],
    ['h', `<h2>${esc(title)}</h2>${r.bell ? `<p class="muted">🔔 ${esc(t('bellDone'))}</p>` : ''}`],
    ['deaths', r.deaths.map(deathLine).join('')],
    ['list', voteRows(votes, { also: r.deaths.map((d) => d.id) })],
    ['actions', `<p class="foot-note">${esc(t('nextNight'))}</p>`],
  ];
}
function watchView() {
  return [
    ['ph', phaseBar(t('spectating'))],
    ['h', `<h2>${esc(t('watchTitle'))}</h2><p class="muted">${esc(t('watchText'))}</p>`],
    ['hints', S.phase === 'night' ? villageMap(S.groups) : hintsBlock()],
    ['list', S.phase === 'vote' ? voteRows(S.votes) : ''],
    ['chat', chatLog(S.chat, t('noMsgs'))],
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
    ['xp', ui.lastGain ? `<div class="panel xpgain"><strong>${esc(t(ui.lastGain.won ? 'youWon' : 'youLost'))}</strong><p>+${ui.lastGain.gain} XP${ui.lastGain.up ? ' · ' + esc(t('levelUp', { n: ui.lastGain.up })) : ''}</p></div>` : ''],
    ['roles', `<h3>${esc(t('rolesRevealed'))}</h3><div class="deck">${S.players.map((p) => `<button class="deck-tile frame-${p.frame || 'gold'} ${p.alive ? '' : 'gone'}" data-card="${p.role}|${p.variant}|${p.frame || 'gold'}"><img src="img/cards/${p.role}-${p.variant === 'f' ? 'f' : 'm'}.webp" alt=""><span>${esc(p.name)}</span><small class="role-badge ${p.role}">${esc(roleName(p.role, p.variant))}</small></button>`).join('')}</div>`],
    ['chat', chatLog(S.chat, t('noMsgs'))],
    ['say', sayBox()],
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
    <button data-act="rules">${esc(t('rules'))}</button>${S && S.settings && S.settings.voice ? voiceBtn() : ''}${S && S.me.role ? `<button data-act="mycard">${esc(t('role'))}</button>` : ''}
    ${S ? `<button data-act="exit">${esc(S.phase === 'lobby' ? t('leaveRoom') : t('exitGame'))}</button>` : ''}<button class="secondary" data-act="close">${esc(t('close'))}</button>`);
}
function playersSheet() {
  openSheet(`<h3>${esc(t('players'))}</h3>${S.players.map((p) => `<div class="panel row"><span class="${p.alive ? '' : 'dead'}">${esc(p.name)}${p.id === S.me.id ? ' ' + esc(t('you')) : ''}${p.role && (p.id !== S.me.id || !p.alive) ? ` <span class="role-badge ${p.role}">${esc(roleName(p.role, p.variant))}</span>` : ''}${p.connected ? '' : ' · ⚠'}</span>
    ${p.id !== S.me.id ? `<span class="btns row"><button data-mute="${p.id}">${esc(ui.muted.has(p.id) ? t('unmute') : t('mute'))}</button><button data-report="${p.id}">${esc(t('report'))}</button></span>` : ''}</div>`).join('')}
    <button class="secondary" data-act="close">${esc(t('close'))}</button>`);
}
function cardSheet() {
  const P = S.power || {};
  const extra = [
    S.partner ? `💞 ${t('partner', { name: pName(S.partner) })}` : '',
    S.bound ? `💞 ${t('bound', { a: pName(S.bound[0]), b: pName(S.bound[1]) })}` : '',
    S.me.role === 'herbalist' ? `🌿 ${t('potions', { heal: P.heal ? '✓' : '✗', poison: P.poison ? '✓' : '✗' })}` : '',
    S.me.role === 'scout' ? (P.charm ? t('charmOn') : t('charmOff')) : '',
    (S.me.role === 'oracle' || S.me.role === 'bellkeeper') ? (P.ready ? t('powerReady') : t('powerUsed')) : '',
  ].filter(Boolean).map((x) => `<p class="center muted">${esc(x)}</p>`).join('');
  openSheet(`<h3>${esc(t('role'))}</h3>${holdCard()}<p class="center muted">${esc(t('hold'))}</p>${extra}<button class="secondary" data-act="close">${esc(t('close'))}</button>`);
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
  if ((el = g('[data-set]')) && S && S.me.isHost) { const k = el.dataset.set; act('settings', { settings: { [k]: k === 'special' ? el.dataset.val === '1' : Number(el.dataset.val) } }); return; }
  if ((el = g('[data-var]'))) { LS.set('var', el.dataset.var); if (S && S.phase === 'lobby') act('variant', { variant: el.dataset.var, frame: myFrame() }); if (el.closest('.sheet')) deckSheet(); return render(); }
  if ((el = g('[data-frame]')) && !el.disabled) { LS.set('frame', el.dataset.frame); return render(); }
  if ((el = g('[data-rmbot]'))) { act('removeBot', { id: el.dataset.rmbot }); return; }
  if ((el = g('[data-say]'))) { closeSheet(); act('chat', { text: el.dataset.say }); return; }
  if ((el = g('[data-spot]'))) { ui.spot = ui.spot === el.dataset.spot ? null : el.dataset.spot; return render(); }
  if ((el = g('[data-mapview]'))) { ui.mapView = el.dataset.mapview; LS.set('mapView', ui.mapView); return render(); }
  if ((el = g('[data-bind]')) && !el.disabled) { const id = el.dataset.bind; const b = ui.bind || (ui.bind = []); const i = b.indexOf(id); if (i >= 0) b.splice(i, 1); else { b.push(id); if (b.length > 2) b.shift(); } return render(); }
  if ((el = g('[data-card]'))) { const [r, v, f] = el.dataset.card.split('|'); openSheet(`${roleCard(r, v, 'big', f || 'gold')}<button class="secondary" data-act="close">${esc(t('close'))}</button>`); return; }
  if ((el = g('[data-mute]'))) { const id = el.dataset.mute; ui.muted.has(id) ? ui.muted.delete(id) : ui.muted.add(id); LS.set('mute:' + S.code, JSON.stringify([...ui.muted])); playersSheet(); return render(); }
  if ((el = g('[data-report]'))) { if (await act('report', { target: el.dataset.report })) toast(t('reported')); return; }
  const b = g('[data-act]'); if (!b || b.disabled) return;
  switch (b.dataset.act) {
    case 'home': ui.view = 'home'; render(); break;
    case 'toQuick': ui.view = 'quick'; render(); break;
    case 'toFriends': ui.view = 'friends'; render(); break;
    case 'toProfile': ui.view = 'profile'; render(); break;
    case 'tutorial': { if (ui.busy) return; ui.busy = true; try { const r = await api('/api/tutorial', { name: LS.get('name') || '', variant: myVar(), frame: myFrame(), lang }); ui.view = 'room'; connect(r.code); } catch (err) { toast(err.message); } finally { ui.busy = false; } break; }
    case 'addBot': act('addBot'); break;
    case 'saveVoice': { const v = ($('#voice')?.value || '').trim(); if (v && !/^https:\/\//.test(v)) { toast(t('voiceBad')); return; } act('settings', { settings: { voice: v } }); toast(t('saved')); break; }
    case 'phrase': phraseSheet(b.dataset.kind); break;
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
      try { const r = b.dataset.act === 'create' ? await api('/api/create', { name, variant: myVar(), frame: myFrame() }) : await api('/api/join', { name, code, variant: myVar(), frame: myFrame() }); history.replaceState(null, '', location.pathname); ui.view = 'room'; connect(r.code); } catch (err) { toast(err.message); } finally { ui.busy = false; }
      break;
    }
    case 'share': {
      const url = `${BASE || location.origin}/?c=${S.code}`;
      if (navigator.share) { try { await navigator.share({ title: t('brand'), text: t('shareText', { code: S.code }), url }); } catch { /* */ } } else { try { await navigator.clipboard.writeText(url); toast(t('copied')); } catch { toast(url); } }
      break;
    }
    case 'start': act('start'); break;
    case 'ready': act('ready'); break;
    case 'packGo': { const P = S.pack || {}; const x = {}; if (!P.myActor && ui.pack.actor) x.actor = ui.pack.actor; if (!P.myTarget && ui.pack.target) x.target = ui.pack.target; act('night', x); break; }
    case 'say': { const inp = $('#msg'); const text = (inp?.value || '').trim(); if (!text) return; if (await act('chat', { text })) { inp.value = ''; ui.chatUp = false; inp.focus(); } break; }
    case 'vote': if (ui.sel) act('vote', { target: ui.sel }); break;
    case 'rematch': act('rematch'); break;
    case 'again': { const ql = S?.lang || lang; leaveLocal(); joinQueue(ql); break; }
    case 'menu': menuSheet(); break;
    case 'deck': deckSheet(); break;
    case 'toggleMap': ui.mapOpen = !ui.mapOpen; render(); break;
    case 'guard': if (ui.sel) act('guard', { target: ui.sel }); break;
    case 'heal': ui.heal = !ui.heal; render(); break;
    case 'potion': act('potion', { heal: !!ui.heal, poison: ui.sel && ui.sel !== 'none' ? ui.sel : null }); break;
    case 'bindGo': if (ui.bind && ui.bind.length === 2) act('bind', { players: ui.bind }); break;
    case 'shoot': if (ui.sel) act('shoot', { target: ui.sel }); break;
    case 'tiebreak': if (ui.sel) act('tiebreak', { target: ui.sel }); break;
    case 'rule': confirmSheet(t('ruleQ'), () => act('rule'), t('ruleGo')); break;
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
document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'msg') { e.preventDefault(); document.querySelector('[data-act="say"]')?.click(); } });
document.addEventListener('toggle', (e) => { if (e.target.id === 'hints') ui.mapOpen = e.target.open; }, true);
document.addEventListener('scroll', (e) => { if (e.target.id === 'chatlog') { const c = e.target; ui.chatUp = c.scrollHeight - c.scrollTop - c.clientHeight > 40; } }, true);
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
  const ft = $('#filltmr'); if (ft && Q && Q.q && Q.q.fillAt) ft.textContent = fmt(Q.q.fillAt - (Date.now() + (Q.q.serverNow ? Q.q.serverNow - Q.q.recv : 0)));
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
