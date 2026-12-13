(function () {
'use strict';
var BASE = (window.SERVER_URL || '').replace(/\/$/, '');
var IN_APP = !!(window.Capacitor) || location.protocol === 'capacitor:' || location.protocol === 'file:';
var ROLES = {}; window.ROLE_COPY.forEach(function (r) { ROLES[r.id] = r; });
var ORDER = ['wolf', 'seer', 'healer', 'witch', 'cupid', 'hunter', 'girl', 'mayor'];
function R(id) { return ROLES[id] || ROLES[(window.ROLE_ALIAS || {})[id]] || ROLES.villager; }
function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
var ERR = {
  no_room: 'Няма стая с този код. Провери го при водещия.',
  started: 'Партията вече започна. Попитай водещия за следващата.',
  name_taken: 'Това име вече е заето в стаята. Добави инициал.',
  name_required: 'Въведи име.', full: 'Стаята е пълна.', busy: 'Сървърът е зает. Опитай след малко.',
  count_mismatch: 'Участниците трябва да са колкото картите.', girl_needs_hunter: 'Червеният плащ се включва само заедно със Следотърсач.', bad_config: 'Съставът не е валиден.'
};
var S = null;           // сесия {mode, code, token, name}
var V = null;           // състояние от сървъра
var ui = { screen: 'home', err: '', revealed: false, qr: false, mark: null, confirm: false, drawn: false, wasPlaying: false, night: 'first', join: { code: '', name: '' }, cfg: null };
var es = null;

function el(tag, a) {
  var n = document.createElement(tag), i = 2, k;
  a = a || {};
  for (k in a) { if (k === 'class') n.className = a[k]; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), a[k]); else if (a[k] !== false && a[k] != null) n.setAttribute(k, a[k]); }
  for (; i < arguments.length; i++) { var c = arguments[i]; if (c == null || c === false) continue; n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(c) : c); }
  return n;
}
var $app = document.getElementById('app');
function save() { try { if (S) localStorage.setItem('vk', JSON.stringify(S)); else localStorage.removeItem('vk'); } catch (e) {} }
function load() { try { S = JSON.parse(localStorage.getItem('vk') || 'null'); } catch (e) { S = null; } }
function api(path, body) {
  return fetch(BASE + '/api/rooms' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'server'); return j; }); });
}
function fail(e) { ui.err = ERR[e.message] || (e instanceof TypeError ? 'Няма връзка със сървъра.' : 'Нещо се обърка. Опитай пак.'); render(); }
function act(path, body) { return api('/' + S.code + path, Object.assign({ token: S.token }, body || {})).catch(fail); }

// ---------- връзка на живо ----------
function connect() {
  disconnect();
  if (!S) return;
  es = new EventSource(BASE + '/api/rooms/' + S.code + '/events?token=' + encodeURIComponent(S.token));
  es.addEventListener('state', function (e) { document.getElementById('net').hidden = true; setState(JSON.parse(e.data)); });
  es.addEventListener('gone', function () { leave(); });
  es.onerror = function () { document.getElementById('net').hidden = false; checkAlive(); if (es && es.readyState === 2) setTimeout(connect, 3000); };
}
// ако стаята е изчезнала (сървърът е заспал или рестартиран), излизаме вместо да висим на „Свързване…“
function checkAlive() {
  if (!S) return;
  fetch(BASE + '/api/rooms/' + S.code + '/ping?token=' + encodeURIComponent(S.token)).then(function (r) {
    if (r.status === 404 || r.status === 403) { ui.err = 'Тази стая вече не съществува. Създай нова или влез с нов код.'; leave(); }
  }).catch(function () {});
}
function disconnect() { if (es) { es.close(); es = null; } }
function leave() { disconnect(); document.getElementById('net').hidden = true; S = null; V = null; save(); ui.screen = 'home'; ui.drawn = false; ui.wasPlaying = false; render(); }
function setState(v) {
  var prevPhase = V && V.phase;
  V = v;
  if (v.kind === 'player') {
    if (v.phase === 'playing') { ui.wasPlaying = true; ui.drawn = lsGet('vkd-' + v.code) === '1'; } else { ui.drawn = false; lsSet('vkd-' + v.code, null); }
    if (prevPhase === 'playing' && v.phase === 'lobby') ui.revealed = false;
  } else if (ui.screen === 'home' || ui.screen === 'join') ui.screen = 'host';
  if (v.kind === 'host' && v.phase === 'playing' && prevPhase === 'lobby') ui.screen = 'host';
  if (v.kind === 'host' && v.phase === 'lobby' && prevPhase === 'playing') { ui.screen = 'host'; ui.confirm = false; }
  render();
}

// ---------- екрани ----------
function orn() { var d = el('div', { class: 'orn' }); d.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2l5 10-5 10-5-10z"/></svg>'; return d; }
function head(title, sub) { return [el('p', { class: 'brand' }, 'Вълчи вот · Класика'), el('h1', {}, title), orn(), sub ? el('p', { class: 'sub' }, sub) : null]; }
function errBox() { return ui.err ? el('p', { class: 'err' }, ui.err) : null; }
function go(s) { ui.screen = s; ui.err = ''; render(); }

function home() {
  return [el('div', { class: 'banner' }, el('h1', {}, 'Вълчи вот · Класика')), el('img', { class: 'hero', src: '../img/bell-dawn.webp', alt: 'Камбаната на селото на разсъмване' }),
    errBox(), el('button', { class: 'pri', onclick: createRoom }, 'Създай стая'), el('button', { class: 'sec', onclick: function () { go('join'); } }, 'Влез с код')];
}
function createRoom() {
  if (IN_APP && !BASE) { ui.err = 'Липсва адрес на сървъра (app/www/config.js).'; return render(); }
  api('').then(function (r) { S = { mode: 'host', code: r.code, token: r.token }; save(); ui.screen = 'host'; connect(); }).catch(fail);
}
function join() {
  var code = el('input', { class: 'code', maxlength: 4, placeholder: 'ABCD', value: ui.join.code, autocapitalize: 'characters', autocomplete: 'off', oninput: function () { ui.join.code = code.value; } });
  var name = el('input', { maxlength: 20, placeholder: 'Как да те наричат', value: ui.join.name, oninput: function () { ui.join.name = name.value; } });
  function submit() {
    if (IN_APP && !BASE) { ui.err = 'Липсва адрес на сървъра (app/www/config.js).'; return render(); }
    var c = ui.join.code.trim().toUpperCase(), n = ui.join.name.trim();
    if (c.length !== 4) { ui.err = 'Въведи 4-знаковия код.'; return render(); }
    var old = null; try { old = JSON.parse(localStorage.getItem('vk-' + c) || 'null'); } catch (e) {}
    api('/' + c + '/join', { name: n, token: old && old.name.toLowerCase() === n.toLowerCase() ? old.token : undefined })
      .then(function (r) { S = { mode: 'player', code: c, token: r.token, name: n }; try { localStorage.setItem('vk-' + c, JSON.stringify({ name: n, token: r.token })); } catch (e) {} save(); ui.err = ''; connect(); })
      .catch(fail);
  }
  return [head('Влез в стая'), errBox(), el('label', {}, 'Код на стаята'), code, el('label', {}, 'Твоето име'), name,
    el('button', { class: 'pri', onclick: submit }, 'Присъедини се'), el('button', { onclick: function () { go('home'); } }, 'Назад')];
}

function qrSvg(text) {
  var Q = window.QRCodeLib, q = new Q(-1, 0); q.addData(text); q.make();
  var n = q.getModuleCount(), d = '', r, c;
  for (r = 0; r < n; r++) for (c = 0; c < n; c++) if (q.isDark(r, c)) d += 'M' + c + ' ' + r + 'h1v1h-1z';
  var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 ' + n + ' ' + n); s.setAttribute('shape-rendering', 'crispEdges');
  var p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); p.setAttribute('fill', '#000'); s.appendChild(p);
  return s;
}
function roleName(id) { return id ? R(id).name : ''; }
function total(counts) { var t = 0; for (var k in counts) t += counts[k]; return t; }

function hostLobby() {
  var link = (BASE || location.origin) + '/classic/?code=' + V.code, ready = V.players.length === V.n;
  var list = V.players.map(function (p) {
    return el('div', { class: 'panel row' }, el('span', { class: 'nm' }, p.name), el('button', { class: 'sm danger', onclick: function () { act('/kick', { pid: p.id }); } }, 'Махни'));
  });
  return [head('Стая', 'Сподели кода или QR кода с играчите.'), el('div', { class: 'center' }, el('div', { class: 'big' }, V.code)), errBox(),
    el('button', { onclick: function () { ui.qr = !ui.qr; render(); } }, ui.qr ? 'Скрий QR кода' : 'Покажи QR кода'),
    ui.qr ? el('div', {}, el('div', { class: 'qr' }, qrSvg(link)), el('p', { class: 'sub', style: 'text-align:center;word-break:break-all' }, link)) : null,
    el('h2', {}, 'В стаята: ' + V.players.length + ' от ' + V.n), list.length ? list : el('p', { class: 'sub' }, 'Още никой не се е присъединил.'),
    el('p', { class: 'sub' }, 'Състав: ' + composition(V.counts, V.n)),
    el('button', { onclick: function () { ui.cfg = { n: V.n, counts: Object.assign({}, V.counts) }; go('roles'); } }, 'Настрой роли'),
    el('button', { class: 'pri', disabled: !ready, onclick: function () { act('/deal'); } }, 'Раздай роли'),
    !ready ? el('p', { class: 'sub' }, V.players.length < V.n ? 'Чакаме още ' + (V.n - V.players.length) + '.' : 'Играчите са повече от картите. Махни излишните или увеличи броя.') : null];
}
function composition(counts, n) {
  var parts = [], k;
  ORDER.forEach(function (k) { if (counts[k]) parts.push(counts[k] + ' ' + roleName(k).toLowerCase()); });
  parts.push((n - total(counts)) + ' жители');
  return parts.join(', ');
}
function hostRoles() {
  var c = ui.cfg, vill = c.n - total(c.counts), rows = [];
  function stepper(label, val, minus, plus, dis) {
    return el('div', { class: 'panel row' }, el('span', { class: 'nm' }, label), el('span', { class: 'step' }, el('button', { onclick: minus }, '−'), el('b', {}, val), el('button', { onclick: plus, disabled: dis }, '+')));
  }
  rows.push(stepper('Играчи', c.n, function () { if (c.n > 4) { c.n--; render(); } }, function () { if (c.n < 24) { c.n++; render(); } }));
  ORDER.forEach(function (k) {
    var max = k === 'wolf' ? 8 : 1, min = k === 'wolf' ? 1 : 0, cur = c.counts[k] || 0;
    var blocked = vill <= 0 || (k === 'girl' && !(c.counts.hunter > 0));
    rows.push(stepper(roleName(k), cur,
      function () { if (cur > min) { c.counts[k] = cur - 1; if (k === 'hunter' && c.counts.hunter < 1) c.counts.girl = 0; render(); } },
      function () { if (cur < max) { c.counts[k] = cur + 1; render(); } }, blocked));
  });
  return [head('Настрой роли', 'Останалите места се попълват с жители.'), errBox(), rows,
    el('div', { class: 'panel row' }, el('span', { class: 'nm' }, 'Жители'), el('b', {}, Math.max(vill, 0))),
    el('p', { class: 'sub' }, 'Червеният плащ се включва само заедно със Следотърсач.'),
    el('button', { class: 'pri', disabled: vill < 0, onclick: function () { act('/config', { n: c.n, counts: c.counts }).then(function () { go('host'); }); } }, 'Запази състава'),
    el('button', { onclick: function () { go('host'); } }, 'Назад')];
}

function hostGame() {
  var inGame = V.players.filter(function (p) { return !p.out; }), out = V.players.filter(function (p) { return p.out; });
  var seen = V.players.filter(function (p) { return p.seen; }).length;
  var wolves = inGame.filter(function (p) { return p.role === 'wolf'; }).length;
  function status(p) { return p.seen ? 'Видя ролята си' : 'Картата е готова'; }
  var live = inGame.map(function (p) {
    var open = ui.mark === p.id;
    return el('div', { class: 'panel' }, el('div', { class: 'row' }, el('div', {}, el('div', { class: 'nm' }, p.name), el('div', { class: 'rolen' }, roleName(p.role)), el('div', { class: 'rl' }, status(p))),
      el('button', { class: 'sm', onclick: function () { ui.mark = open ? null : p.id; render(); } }, open ? 'Затвори' : 'Отбележи')),
      open ? el('div', { class: 'opts' }, el('button', { onclick: function () { ui.mark = null; act('/mark', { pid: p.id, how: 'night' }); } }, 'Убит през нощта'),
        el('button', { onclick: function () { ui.mark = null; act('/mark', { pid: p.id, how: 'vote' }); } }, 'Изгонен при гласуване')) : null);
  });
  var gone = out.map(function (p) {
    return el('div', { class: 'panel row out' }, el('div', {}, el('div', { class: 'nm' }, p.name + ' · ' + roleName(p.role)), el('div', { class: 'rl' }, p.out.how === 'night' ? 'Убит през нощта' : 'Изгонен при гласуване')),
      el('button', { class: 'sm', onclick: function () { act('/unmark', { pid: p.id }); } }, 'Върни'));
  });
  return [head('Партия', 'Стая ' + V.code + ' · ' + inGame.length + ' в играта · ' + out.length + ' отпаднал' + (out.length === 1 ? '' : 'и')), errBox(),
    el('p', { class: 'sub' }, seen + ' от ' + V.players.length + ' играчи са видели ролята си. Живи върколаци: ' + wolves + ', други: ' + (inGame.length - wolves) + '.'),
    el('h2', {}, 'В играта'), live, out.length ? el('h2', {}, 'Отпаднали') : null, gone,
    el('div', { style: 'height:14px' }), el('button', { onclick: function () { go('night'); } }, 'Нощен ред'),
    el('button', { onclick: function () { ui.confirm = true; render(); } }, 'Рестартирай партията')];
}
function restartConfirm() {
  return el('div', { class: 'panel' }, el('h2', { style: 'margin-top:4px' }, 'Рестартирай партията?'),
    el('p', { class: 'sub' }, 'Картите ще се приберат и всички ще се върнат в стаята. Кодът и имената се запазват.'),
    el('button', { class: 'pri', onclick: function () { act('/restart').then(function () { ui.confirm = false; ui.mark = null; render(); }); } }, 'Рестартирай'),
    el('button', { onclick: function () { ui.confirm = false; render(); } }, 'Назад'));
}
function night() {
  var c = V.counts, items = [], tab = ui.night || 'first';
  function say(t) { items.push(el('div', { class: 'say' }, t)); }
  function note(t) { items.push(el('div', { class: 'note' }, el('b', {}, 'За водещия: '), t)); }
  function sect(t) { items.push(el('h3', { class: 'sect' }, t)); }
  // Репликите са написани наново за „Вълчи вот“ (не следват чужд правилник). Вътрешните id остават старите.
  function cupid() { if (!c.cupid) return; sect('Пазител на обета');
    say('Пазителю на обета, отвори очи. Покажи ми двама души, чиито съдби ще свържеш. Можеш да посочиш и себе си.'); note('Запиши Пазителя и двамата свързани. Отпадне ли единият, другият отпада веднага.');
    say('Обетът е даден. Пазителю, затвори очи.');
    say('Ще докосна по рамото двама от вас. Вие двамата отворете очи и се разпознайте.'); note('Обиколи всички, но докосни само свързаните.');
    say('Съдбите ви вече са общи. Затворете очи.'); }
  function wolves() { sect('Глутницата');
    say('Глутница, отворете очи и се огледайте. Без звук изберете кого ще нападнете тази нощ.');
    note('Изборът трябва да е общ. Ако не се разберат след още един опит, тази нощ няма нападение. Запиши целта, без да я казваш.');
    if (c.girl) note('Червеният плащ не може да бъде нападнат, докато Следотърсачът е жив.');
    say('Глутницата реши. Затворете очи.'); note('Кажи го и когато няма избрана цел, за да не издадеш нищо.'); }
  function seer() { if (!c.seer) return; sect('Оракул');
    say('Оракуле, отвори очи и посочи един човек. Ще ти покажа дали е от глутницата.');
    note('От глутницата: палец нагоре. Не е: палец надолу.');
    say('Оракулът видя каквото трябваше. Затвори очи.'); }
  function witch() { if (!c.witch) return; sect('Билкарка');
    say('Билкарке, отвори очи. Ето кого нападна глутницата. Искаш ли да го спасиш с лечебната отвара?');
    note('Посочи целта. Палец нагоре — спасява я (отварата е само веднъж за партията). Палец надолу — не.');
    say('Имаш и отрова. Искаш ли да я използваш върху някого?');
    note('Отровата също е еднократна. Отровеният отпада сутринта. Палец надолу — не я ползва.');
    say('Билкарке, затвори очи.'); }
  function healer() { if (!c.healer) return; sect('Нощен страж');
    say('Нощен стражо, отвори очи и посочи кого ще пазиш тази нощ.');
    note('Не може да пази един и същ човек две нощи подред. Отровата на Билкарката минава през защитата.');
    say('Стражът е на пост. Затвори очи.'); }
  if (tab === 'first') {
    say('Слънцето залезе. Всички затворете очи.');
    cupid(); wolves(); seer(); witch(); healer();
    if (c.hunter) { sect('Следотърсач'); say('Следотърсачо, отвори очи за миг.'); note('Запиши кой е. Когато отпадне, веднага посочва още един човек, който отпада.'); say('Следотърсачо, затвори очи.'); }
    if (c.girl) { sect('Червен плащ'); say('Червен плащ, отвори очи за миг.'); note('Запиши кой е. Пазят я, докато Следотърсачът е жив; ако той отпадне същата нощ, отпада и тя. Не я пазят от отрова и вот.'); say('Червен плащ, затвори очи.'); }
    if (c.mayor) { sect('Камбанар'); say('Камбанарю, отвори очи за миг.'); note('Запиши кой е. При равенство в дневния вот гласът му решава.'); say('Камбанарю, затвори очи.'); }
  } else if (tab === 'next') {
    say('Нощта пада отново. Затворете очи.'); wolves(); seer(); witch(); healer();
    note('След първата нощ останалите роли не се будят.');
  } else {
    say('Камбаната удари. Всички отворете очи.');
    note('Ако е използвана отрова, обяви първо отровения, после нападнатия. Отпадналият обръща картата си. Ако целта е спасена (или е Червеният плащ при жив Следотърсач): „Тази нощ никой не отпадна.“');
    say('Обсъдете кого подозирате и предложете кандидат. Брой до три — на три палец нагоре „отпада“, палец надолу „остава“.');
    note('Повече палци нагоре — отпада. При равенство решава гласът на живия Камбанар. Ако кандидатът остане, не може да бъде предложен отново днес.');
    note('Говори за всички еднакво. Играта свършва, когато няма живи от глутницата (селото печели) или глутницата е поне колкото жителите.');
  }
  var tabs = el('div', { class: 'tabs' });
  [['first', 'Първа нощ'], ['next', 'Следващи'], ['day', 'Денят']].forEach(function (t) { tabs.appendChild(el('button', { class: 'tab' + (tab === t[0] ? ' on' : ''), onclick: function () { ui.night = t[0]; render(); } }, t[1])); });
  return [head('Нощен ред', 'Прочети наслух репликите. Инструкциите са само за теб.'), tabs, items, el('button', { class: 'pri', onclick: function () { go('host'); } }, 'Към партията')];
}

function playerWait() {
  var msg = ui.wasPlaying ? 'Водещият започва нова партия. Изчакай новата си карта.' : 'Вече си в стаята. Изчакай водещият да раздаде ролите.';
  return [head(V.me.name, 'Стая ' + V.code), el('div', { class: 'panel' }, el('p', { class: 'nm', style: 'margin:0 0 4px' }, msg), el('p', { class: 'rl', style: 'margin:0' }, V.joined === 1 ? 'В стаята си само ти.' : 'В стаята са ' + V.joined + ' души.')),
    el('button', { onclick: function () { if (confirm('Излизане от стаята?')) leave(); } }, 'Излез от стаята')];
}
var cardImg, skillBox, holdBtn;
var LBL_HOLD = 'Задръж, за да видиш ролята си', LBL_REL = 'Пусни, за да скриеш';
function faceUrl(role) { return 'assets/cards/' + (ROLES[role] ? role : ((window.ROLE_ALIAS || {})[role] || 'villager')) + '.webp'; }
function playerCard() {
  var out = V.me.out;
  var wrap = [el('div', { class: 'cardhead' }, el('h1', {}, 'Твоята карта'), el('p', { class: 'sub' }, 'Стая ' + V.code)), errBox(), out ? el('div', { class: 'panel' }, el('b', {}, 'Отпаднал си. '), 'Водещият те отбеляза като отпаднал.') : null];
  cardImg = el('img', { src: 'assets/cards/back.webp', alt: 'Гръб на карта', draggable: 'false' });
  new Image().src = faceUrl(V.me.role);
  wrap.push(el('div', { class: 'stage' }, cardImg));
  skillBox = el('div', { class: 'skill off' });
  holdBtn = null;
  if (!ui.drawn) {
    wrap.push(el('button', { class: 'pri', onclick: function () { ui.drawn = true; lsSet('vkd-' + V.code, '1'); lastCardKey = null; render(); } }, 'Изтегли карта'));
  } else {
    holdBtn = el('button', { class: 'pri' }, LBL_HOLD);
    var on = function (e) { e.preventDefault(); setReveal(true); }, off = function () { setReveal(false); };
    holdBtn.addEventListener('pointerdown', on);
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (t) { holdBtn.addEventListener(t, off); });
    holdBtn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    holdBtn.style.touchAction = 'none';
    wrap.push(holdBtn, skillBox);
  }
  ui.revealed = false;
  return wrap;
}
function paintCard() {
  if (!cardImg) return;
  var show = !!(ui.drawn && ui.revealed && V && V.me && V.me.role);
  cardImg.src = show ? faceUrl(V.me.role) : 'assets/cards/back.webp';
  if (holdBtn) holdBtn.textContent = show ? LBL_REL : LBL_HOLD;
  skillBox.classList.toggle('off', !show);
  if (show) {
    skillBox.textContent = ''; var r = R(V.me.role); skillBox.appendChild(el('p', { class: 'tm' }, r.name + ' · ' + r.team)); skillBox.appendChild(el('p', {}, r.action)); }
}
function setReveal(v) {
  if (ui.revealed === v) return;
  ui.revealed = v; paintCard();
  if (v && !V.me.seen) act('/seen');
}
function hideNow() { if (ui.revealed) { ui.revealed = false; paintCard(); } }
document.addEventListener('visibilitychange', function () { if (document.hidden) hideNow(); });
window.addEventListener('pagehide', hideNow);
window.addEventListener('blur', hideNow);

// ---------- рисуване ----------
var lastKey = '', lastCardKey = null;
function render() {
  var out;
  // на екрана с картата не пребоядисваме при дребни промени (напр. „видя ролята си“), за да не се прекъсва задържането
  var ck = S && V && V.kind === 'player' && V.phase === 'playing' && V.me.role ? JSON.stringify(['c', V.code, V.me.role, V.me.out, ui.drawn, ui.err]) : null;
  if (ck && ck === lastCardKey && $app.firstChild) return;
  if (!ck) ui.revealed = false;
  lastCardKey = ck;
  if (!S) out = ui.screen === 'join' ? join() : home();
  else if (!V) out = [head('Свързване…'), el('p', { class: 'sub' }, 'Стая ' + S.code), el('button', { onclick: function () { ui.err = ''; leave(); } }, 'Отказ')];
  else if (V.kind === 'host') {
    if (ui.confirm) out = [head('Партия'), restartConfirm()];
    else if (ui.screen === 'roles' && V.phase === 'lobby') out = hostRoles();
    else if (ui.screen === 'night' && V.phase === 'playing') out = night();
    else out = V.phase === 'playing' ? hostGame() : hostLobby();
  } else out = V.phase === 'playing' && V.me.role ? playerCard() : playerWait();
  var key = JSON.stringify([ui.screen, !!S, V, ui.err, ui.qr, ui.mark, ui.confirm, ui.drawn, ui.cfg && ui.cfg.n, ui.cfg && ui.cfg.counts, ui.join]);
  var focused = document.activeElement && document.activeElement.tagName === 'INPUT';
  if (key === lastKey && focused) return;
  lastKey = key;
  $app.textContent = '';
  (Array.isArray(out) ? out : [out]).forEach(function (n) { appendAll($app, n); });
}
function appendAll(p, n) { if (Array.isArray(n)) n.forEach(function (x) { appendAll(p, x); }); else if (n) p.appendChild(n); }

// ---------- старт ----------
load();
var qc = new URLSearchParams(location.search).get('code');
if (qc) { ui.join.code = qc.toUpperCase().slice(0, 4); if (!S) ui.screen = 'join'; }
if (S) connect();
render();
})();
