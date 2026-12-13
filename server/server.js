// Вълчи вот / WOLFVOTE (работно име) — режим „Разследване“ + опашка за бърза игра + класическият режим.
// Сървър без външни библиотеки: Node http + Server-Sent Events. Праща кодове и данни, клиентът превежда (BG/EN).
// Източник на правилата: design/Rules.md; чистите функции са в rules.js и са сверени с design/model.py.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const R = require('./rules.js');
const classic = require('./classic.js'); // класическият режим с водещ (/api/rooms/…)
const { makeBots } = require('./bots.js');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.resolve(process.env.WWW_DIR || path.join(__dirname, '..', 'app', 'www'));

// ---------------------------------------------------------------- настройки
const T = {
  roles: 12, dawn: 10, result: 10, readyCheck: 15, gather: 10, // секунди
  night: 45, discuss: 90, vote: 35, // по подразбиране; домакинът на частна стая може да ги смени
  abandon: 5 * 60, // ако никой от живите не се върне за 5 минути → стаята се закрива
  fill: 30, // бърза игра: ако 30 сек няма 8 души, допълваме с ботове
};
const QUICK_MIN = 8; // бърза игра: започва при 8 в опашката…
const QUICK_MAX = 16; // …и изчаква кратко да се съберат до 16
const PLACES = ['mill', 'chapel', 'barn', 'well', 'inn', 'bridge']; // шестте места от илюстрованото село
const PACK_REACTIONS = ['agree', 'other', 'mine', 'unsure', 'wait'];
const LANGS = ['bg', 'en'];
// Специални роли за селото — включват се по ред според броя играчи (винаги остават поне 2 обикновени Жители).
const SPECIALS = ['warden', 'oracle', 'herbalist', 'tracker', 'scout', 'oathkeeper', 'bellkeeper'];
const VARIANTS = ['m', 'f'];
const FRAMES = ['gold', 'silver', 'moon', 'crimson', 'thorn', 'royal'];
const cleanFrame = (f) => (FRAMES.includes(f) ? f : 'gold');
const cleanVariant = (v) => (VARIANTS.includes(v) ? v : 'm');
function roleList(n, special = true) {
  const w = R.wolfCount(Math.max(n, R.MIN_PLAYERS));
  const v = Math.max(0, n - w);
  const k = special ? Math.min(SPECIALS.length, Math.max(0, v - 2)) : 0;
  return [...Array(w).fill('werewolf'), ...SPECIALS.slice(0, k), ...Array(v - k).fill('villager')];
}

// ---------------------------------------------------------------- помощни
const newId = () => crypto.randomBytes(6).toString('hex');
const pick = (arr) => arr[crypto.randomInt(arr.length)];
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do { c = Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join(''); } while (rooms.has(c));
  return c;
}
function fail(code) { const e = new Error(code); e.user = true; throw e; }
const validToken = (t) => typeof t === 'string' && /^[a-zA-Z0-9-]{16,64}$/.test(t);
const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 18);

// Псевдоними за публичните партии (генерира ги сървърът).
const PSEUDO = {
  bg: { a: ['Тих', 'Сив', 'Бърз', 'Мъдър', 'Смел', 'Нощен', 'Горски', 'Хитър', 'Стар', 'Млад', 'Самотен', 'Зорък', 'Кротък', 'Ловък', 'Ранен', 'Далечен'],
    n: ['Бухал', 'Гарван', 'Елен', 'Заек', 'Сокол', 'Таралеж', 'Язовец', 'Бобър', 'Кос', 'Глиган', 'Рис', 'Кълвач', 'Пъдпъдък', 'Сърнец', 'Щъркел', 'Чапла'] },
  en: { a: ['Quiet', 'Grey', 'Swift', 'Wise', 'Brave', 'Night', 'Forest', 'Clever', 'Old', 'Young', 'Lone', 'Keen', 'Gentle', 'Nimble', 'Early', 'Distant'],
    n: ['Owl', 'Raven', 'Stag', 'Hare', 'Falcon', 'Hedgehog', 'Badger', 'Beaver', 'Blackbird', 'Boar', 'Lynx', 'Woodpecker', 'Quail', 'Deer', 'Stork', 'Heron'] },
};
function pseudonyms(lang, n) {
  const P = PSEUDO[lang] || PSEUDO.en;
  const all = [];
  for (const a of P.a) for (const b of P.n) all.push(`${a} ${b}`);
  return R.shuffle(all).slice(0, n);
}

// ---------------------------------------------------------------- стаи
const rooms = new Map(); // code -> room
const streams = new Map(); // code -> Set<{res, playerId}>

function createRoom({ isPublic = false, lang = 'bg' } = {}) {
  const room = {
    code: newCode(), isPublic, lang, hostId: null, players: [], createdAt: Date.now(), touchedAt: Date.now(),
    settings: { night: T.night, discuss: T.discuss, vote: T.vote, special: true },
    reports: [],
  };
  resetGame(room);
  rooms.set(room.code, room);
  return room;
}

function resetGame(room) {
  clearTimeout(room.timer);
  room.phase = 'lobby';
  room.phaseEndsAt = null;
  room.round = 0; // номер на нощта
  room.groups = null; // местата за текущата нощ: [{place, members:[id]}]
  room.night = null;
  room.trails = []; // архив на следите
  room.args = []; // всички аргументи по рундове (стар режим, не се ползва в интерфейса)
  room.chat = []; // публичен чат през деня
  room.used = {}; // кой какво е използвал в текущото обсъждане
  room.packChat = [];
  room.votes = {};
  room.voteHistory = []; // публични индивидуални гласове по рундове
  room.result = null;
  room.dawn = null;
  room.winner = null;
  room.ready = new Set();
  room.abandonedSince = null;
  room.powers = { heal: true, poison: true, oracle: true, bell: true, lastGuard: null, lovers: null, shot: true };
  room.secret = {}; // само на сървъра: истинското място по номер на следа
  room.shooter = null; room.tie = null;
  for (const p of room.players) { p.alive = true; p.role = null; p.charmUsed = false; }
}

const player = (room, id) => room.players.find((p) => p.id === id);
const alive = (room) => room.players.filter((p) => p.alive);
const online = (p) => p.bot || p.connected > 0;
const humans = (room) => room.players.filter((p) => !p.bot);
const wolvesAlive = (room) => alive(room).filter((p) => p.role === 'werewolf');
const villagersAlive = (room) => alive(room).filter((p) => p.role !== 'werewolf'); // всички от селото
const roleAlive = (room, r) => alive(room).find((p) => p.role === r) || null;
// „Всички допустими са действали“ — офлайн играчите не бавят фазата; за тях работи таймерът.
const allDone = (list, fn) => list.filter(online).length > 0 && list.filter(online).every(fn);

// ---------------------------------------------------------------- фази
function setPhase(room, phase, seconds) {
  clearTimeout(room.timer);
  room.phase = phase;
  room.phaseKey = (room.phaseKey || 0) + 1;
  room.phaseEndsAt = seconds ? Date.now() + seconds * 1000 : null;
  const key = room.phaseKey;
  // Таймерът и последното действие могат да дойдат едновременно: фазата се приключва само веднъж (по ключ).
  if (seconds) room.timer = setTimeout(() => { if (room.phaseKey === key) onTimeout(room); }, seconds * 1000 + 250);
  broadcast(room);
  if (BOT) BOT.schedule(room);
}
// Приключва текущата фаза точно веднъж, без значение дали я вика таймерът или последното действие.
function closePhase(room, phase, fn) {
  if (room.phase !== phase || room.closing === room.phaseKey) return;
  room.closing = room.phaseKey;
  fn(room);
}

function onTimeout(room) {
  if (!rooms.has(room.code)) return;
  switch (room.phase) {
    case 'roles': return startNight(room);
    case 'night': return closePhase(room, 'night', resolveNight);
    case 'dawn': return afterDawn(room);
    case 'shot': return closePhase(room, 'shot', (r) => finishShot(r, null));
    case 'tiebreak': return closePhase(room, 'tiebreak', (r) => finishTie(r, null));
    case 'discuss': return startVote(room);
    case 'vote': return closePhase(room, 'vote', resolveVote);
    case 'result': return afterResult(room);
  }
}

function startGame(room) {
  const n = room.players.length;
  const roles = R.shuffle(roleList(n, room.settings.special !== false));
  room.gameNo = (room.gameNo || 0) + 1; // номер на партията в стаята (за статистиката при реванш)
  room.chat = []; // чатът от лобито не се пренася в партията
  room.players.forEach((p, i) => { p.role = roles[i]; p.alive = true; });
  room.ready = new Set();
  setPhase(room, 'roles', T.roles);
}

function startNight(room) {
  room.round += 1;
  let groups = R.places(alive(room).map((p) => p.id));
  if (groups.length > PLACES.length) { // при много живи: събираме ги в шестте места (по 2–3 души)
    const all = groups.flat(); groups = PLACES.map(() => []);
    all.forEach((id, i) => groups[i % PLACES.length].push(id));
  }
  const names = R.shuffle(PLACES); // местата се разбъркват наново всяка нощ
  room.groups = groups.map((members, i) => ({ place: names[i], members }));
  room.night = { actorVotes: {}, targetVotes: {}, first: false, hit: null, guard: null, potion: null, bind: null }; // глутницата убива още от първата нощ
  room.packChat = [];
  room.ready = new Set();
  setPhase(room, 'night', room.settings.night);
}

function wolvesDone(room) {
  const n = room.night;
  return allDone(wolvesAlive(room), (w) => n.actorVotes[w.id] && n.targetVotes[w.id]);
}
// Кой още трябва да действа тази нощ (според ролята и оставащите сили).
function needsNight(room, p) {
  if (!p.alive) return false;
  const n = room.night;
  if (p.role === 'warden') return !n.guard;
  if (p.role === 'herbalist') return (room.powers.heal || room.powers.poison) && !n.potion;
  if (p.role === 'oathkeeper') return room.round === 1 && !room.powers.lovers && !n.bind;
  return false;
}
function nightDone(room) {
  if (!wolvesDone(room)) return false;
  return !alive(room).filter(online).some((p) => needsNight(room, p));
}
// Когато глутницата е решила, изборът се заключва (Билкарката вече вижда жертвата).
function lockHit(room) {
  const n = room.night;
  if (n.hit || !wolvesDone(room)) return;
  const groups = room.groups.map((g) => g.members);
  n.hit = R.night(wolvesAlive(room).map((p) => p.id), villagersAlive(room).map((p) => p.id), groups, Object.values(n.actorVotes), Object.values(n.targetVotes), false)[0];
}
function maybeEndNight(room) {
  lockHit(room);
  if (nightDone(room)) { broadcast(room); setTimeout(() => closePhase(room, 'night', resolveNight), 1200); return true; }
  return false;
}
function kill(room, p, cause, out) {
  if (!p || !p.alive) return;
  p.alive = false;
  out.push({ id: p.id, name: p.name, role: p.role, variant: p.variant, cause });
}
// Обетът: ако единият от свързаните отпадне, отпада и другият.
function chainOath(room, out) {
  const L = room.powers.lovers;
  if (!L) return;
  const [a, b] = L.map((id) => player(room, id));
  if (a && b && a.alive !== b.alive) kill(room, a.alive ? a : b, 'oath', out);
}

function resolveNight(room) {
  const n = room.night;
  const groups = room.groups.map((g) => g.members);
  const hit = n.hit || R.night(wolvesAlive(room).map((p) => p.id), villagersAlive(room).map((p) => p.id), groups, Object.values(n.actorVotes), Object.values(n.targetVotes), false)[0];
  if (n.bind) room.powers.lovers = n.bind;
  const deaths = [];
  let saved = false;
  const victim = hit && hit.target ? player(room, hit.target) : null;
  if (victim && victim.alive) {
    if (n.guard === victim.id) saved = true; // Нощният страж
    else if (victim.role === 'scout' && !victim.charmUsed) { victim.charmUsed = true; saved = true; } // амулетът на Червения плащ
    else if (n.potion && n.potion.heal && room.powers.heal) { room.powers.heal = false; saved = true; } // лечебната отвара
    else kill(room, victim, 'pack', deaths);
  }
  if (n.potion && n.potion.poison && room.powers.poison) {
    room.powers.poison = false;
    kill(room, player(room, n.potion.poison), 'poison', deaths);
  }
  chainOath(room, deaths);
  room.powers.lastGuard = n.guard || null;
  if (hit) {
    const num = room.trails.length + 1;
    const actorGroup = room.groups.find((g) => g.members.includes(hit.actor));
    const present = room.groups.flatMap((g) => g.members);
    // Четните нощи (при 5+ души): следа „трима заподозрени“ вместо две места — за разнообразие.
    const pool = present.filter((id) => id !== hit.actor && id !== hit.target);
    const trio = room.round % 2 === 0 && pool.length >= 2;
    room.secret[num] = trio ? hit.actor : actorGroup ? actorGroup.place : null; // никога не се праща към клиент
    // Публично: двете места (или тримата) в случаен ред. Изпълнителят не се пази в публичните данни.
    room.trails.push({
      n: num, round: room.round, kind: trio ? 'trio' : 'places',
      places: trio ? [] : hit.places.map((gi) => ({ place: room.groups[gi].place, members: room.groups[gi].members.slice() })),
      suspects: trio ? R.shuffle([hit.actor, ...R.shuffle(pool).slice(0, 2)]) : [],
      present,
      victim: deaths.find((d) => d.cause === 'pack') || null,
      saved, ruledOut: null,
    });
  }
  const tracker = deaths.find((d) => d.cause === 'pack' && d.role === 'tracker');
  room.shooter = tracker && room.powers.shot ? tracker.id : null;
  room.dawn = { round: room.round, deaths, saved, trails: hit ? [room.trails.length] : [], shot: null };
  room.night = null;
  setPhase(room, 'dawn', T.dawn);
}

// Следотърсачът, паднал от нападение, повлича още един играч.
function finishShot(room, targetId) {
  room.powers.shot = false;
  const out = [];
  const t = targetId ? player(room, targetId) : null;
  if (t && t.alive) kill(room, t, 'shot', out);
  chainOath(room, out);
  room.dawn.shot = { by: room.shooter, deaths: out };
  room.shooter = null;
  toDay(room);
}

function checkWinner(room) {
  return R.winner(wolvesAlive(room), villagersAlive(room));
}

function afterDawn(room) {
  if (room.shooter) return setPhase(room, 'shot', 20);
  toDay(room);
}
function toDay(room) {
  const w = checkWinner(room);
  if (w) return endGame(room, w); // победа нощем: разсъмване → директно финал, без дневен вот
  room.used = {};
  room.ready = new Set();
  setPhase(room, 'discuss', room.settings.discuss);
}

function startVote(room) {
  if (room.phase !== 'discuss') return;
  room.votes = {};
  setPhase(room, 'vote', room.settings.vote);
}

function resolveVote(room) {
  const al = alive(room);
  const ballot = al.map((p) => p.id); // при до 16 живи в бюлетината са всички живи
  // Без приет глас = пропуск (и при прекъсната връзка).
  const submitted = Object.entries(room.votes).filter(([v, t]) => t !== 'skip' && player(room, v)?.alive).map(([, t]) => t);
  const outs = R.eliminated(al.length, ballot, submitted);
  const counts = {};
  for (const t of submitted) counts[t] = (counts[t] || 0) + 1;
  const top = Math.max(0, ...Object.values(counts));
  const tie = outs.length === 0 && top > 0;
  const votes = al.map((p) => ({ voter: p.id, target: room.votes[p.id] || 'skip' }));
  room.voteHistory.push({ round: room.round, votes });
  room.result = { round: room.round, deaths: [], votes, tie, counts, bell: null };
  const bell = roleAlive(room, 'bellkeeper');
  if (tie && bell && room.powers.bell) {
    room.tie = { cands: Object.keys(counts).filter((id) => counts[id] === top), by: bell.id };
    return setPhase(room, 'tiebreak', 15);
  }
  applyVote(room, outs);
}
function applyVote(room, outs) {
  const deaths = [];
  for (const id of outs) kill(room, player(room, id), 'vote', deaths);
  chainOath(room, deaths);
  room.result.deaths = deaths;
  setPhase(room, 'result', T.result);
}
// Камбанарът решава равенството (веднъж в партията) или го оставя.
function finishTie(room, choice) {
  const tie = room.tie; room.tie = null;
  if (choice && tie.cands.includes(choice)) { room.powers.bell = false; room.result.bell = choice; room.result.tie = false; return applyVote(room, [choice]); }
  applyVote(room, []);
}

function afterResult(room) {
  const w = checkWinner(room);
  if (w) return endGame(room, w);
  startNight(room);
}

function endGame(room, w) {
  room.winner = w;
  setPhase(room, 'end', 0);
}

// ---------------------------------------------------------------- аргументи
// Публична препратка, която сървърът проверява по реалните данни.
//  in:    {type:'in',  trail:n}         играчът е в следа n
//  out:   {type:'out', trail:n}         играчът е извън следа n (бил е жив в началото на онази нощ)
//  vote:  {type:'vote', round:r, target:id}   играчът е гласувал срещу target в рунд r
//  reply: {type:'reply', arg:id, kind:'support'|'contest'}  играчът е подкрепил/оспорил аргумент
function refHolds(room, who, ref) {
  if (!ref || typeof ref !== 'object') return false;
  if (ref.type === 'in' || ref.type === 'out') {
    const t = room.trails.find((x) => x.n === ref.trail);
    if (!t) return false;
    const inside = t.places.some((pl) => pl.members.includes(who));
    if (ref.type === 'in') return inside;
    return !inside && t.present.includes(who); // извън следата, но жив в онази нощ
  }
  if (ref.type === 'vote') {
    const h = room.voteHistory.find((x) => x.round === ref.round);
    return !!h && h.votes.some((v) => v.voter === who && v.target === ref.target && ref.target !== 'skip');
  }
  if (ref.type === 'reply') {
    const a = room.args.find((x) => x.id === ref.arg);
    return !!a && a.replies.some((r) => r.by === who && (!ref.kind || r.kind === ref.kind));
  }
  return false;
}

// ---------------------------------------------------------------- изглед за всеки играч
// Всеки получава само разрешеното: своята роля, съотборниците (ако е Върколак), публичните следи,
// гласовете след края на вота и ролите на отпадналите. Нощните гласове и изпълнителят не излизат навън.
function viewFor(room, me) {
  const inGame = room.phase !== 'lobby';
  const ended = room.phase === 'end' || room.phase === 'closed';
  const wolf = me.role === 'werewolf';
  const v = {
    serverNow: Date.now(), code: room.code, isPublic: room.isPublic, lang: room.lang, tutorial: !!room.tutorial, gameNo: room.gameNo || 0,
    phase: room.phase, phaseEndsAt: room.phaseEndsAt, round: room.round, settings: room.settings,
    minPlayers: R.MIN_PLAYERS, maxPlayers: R.MAX_PLAYERS, wolves: R.wolfCount(Math.max(room.players.length, R.MIN_PLAYERS)),
    me: { id: me.id, name: me.name, alive: me.alive, isHost: room.hostId === me.id, role: inGame ? me.role : null, ready: room.ready.has(me.id), variant: me.variant || 'm' },
    lineup: roleList(Math.max(room.players.length, R.MIN_PLAYERS), room.settings.special !== false),
    players: room.players.map((p) => ({
      id: p.id, name: p.name, alive: p.alive, connected: online(p), isHost: room.hostId === p.id, variant: p.variant || 'm', bot: !!p.bot, frame: p.frame || 'gold',
      role: ended || (inGame && !p.alive) || p.id === me.id || (inGame && wolf && p.alive && p.role === 'werewolf') ? p.role : null,
      ready: room.ready.has(p.id),
    })),
    trails: room.trails, voteHistory: room.voteHistory, dawn: room.dawn, result: room.result, winner: room.winner,
  };
  v.chat = room.chat; // в лобито също
  if (inGame) {
    v.groups = room.groups;
    v.args = room.args;
    v.used = room.used[me.id] || {};
  }
  if (inGame) {
    const L = room.powers.lovers;
    if (L && L.includes(me.id)) v.partner = L.find((id) => id !== me.id); // свързаните знаят един за друг
    if (me.role === 'oathkeeper' && L) v.bound = L;
    v.power = {
      warden: me.role === 'warden' ? { lastGuard: room.powers.lastGuard } : undefined,
      herbalist: me.role === 'herbalist' ? { heal: room.powers.heal, poison: room.powers.poison } : undefined,
      oracle: me.role === 'oracle' ? { ready: room.powers.oracle } : undefined,
      bellkeeper: me.role === 'bellkeeper' ? { ready: room.powers.bell } : undefined,
      scout: me.role === 'scout' ? { charm: !me.charmUsed } : undefined,
    }[me.role] || null;
    v.shooter = room.shooter;
    if (room.tie) v.tie = { cands: room.tie.cands, mine: room.tie.by === me.id };
  }
  if (room.phase === 'night' && me.alive && room.night) {
    const n = room.night;
    v.mine = { guard: n.guard, potion: n.potion, bind: n.bind, needs: needsNight(room, me) };
    if (me.role === 'herbalist' && n.hit && room.powers.heal) v.victim = n.hit.target; // вижда жертвата едва след решението на глутницата
    if (me.role === 'herbalist') v.packDone = !!n.hit;
  }
  if (room.phase === 'night') {
    if (wolf && me.alive) {
      v.pack = {
        first: room.night.first,
        myActor: room.night.actorVotes[me.id] || null,
        myTarget: room.night.targetVotes[me.id] || null,
        // съотборниците виждат кой какво е предложил (само в глутницата)
        actorVotes: room.night.actorVotes, targetVotes: room.night.targetVotes,
        chat: room.packChat,
      };
    }
  }
  if (room.phase === 'vote') {
    v.myVote = room.votes[me.id] || null;
    v.voteProgress = { done: alive(room).filter((p) => room.votes[p.id]).length, total: alive(room).length };
    v.votes = room.votes; // гласовете се виждат на живо: кой за кого
  }
  return v;
}

function send(res, data) { res.write(`data: ${JSON.stringify(data)}\n\n`); }
function broadcastSoon(room) {
  if (room.bTimer) return;
  room.bTimer = setTimeout(() => { room.bTimer = null; broadcast(room); }, 150);
}
function broadcast(room) {
  if (room.bTimer) { clearTimeout(room.bTimer); room.bTimer = null; }
  room.touchedAt = Date.now();
  for (const s of streams.get(room.code) || []) {
    const p = player(room, s.playerId);
    send(s.res, p ? viewFor(room, p) : { kicked: true });
  }
}

// ---------------------------------------------------------------- действия в стая
function act(room, me, a) {
  const isHost = room.hostId === me.id;
  switch (a.type) {
    case 'settings': {
      if (room.isPublic || !isHost || room.phase !== 'lobby') fail('hostOnly');
      const s = room.settings; const x = a.settings || {};
      if ([35, 45, 55].includes(x.night)) s.night = x.night;
      if ([60, 90, 120].includes(x.discuss)) s.discuss = x.discuss;
      if ([25, 35, 40].includes(x.vote)) s.vote = x.vote;
      if (typeof x.special === 'boolean') s.special = x.special;
      if (typeof x.voice === 'string') { const v = x.voice.trim().slice(0, 200); s.voice = /^https:\/\/[^\s<>"']+$/.test(v) ? v : ''; }
      break;
    }
    case 'variant': // Мъж/Жена за портрета на картата — сменя се до старта
      if (room.phase !== 'lobby') fail('running');
      me.variant = cleanVariant(a.variant);
      if (a.frame) me.frame = cleanFrame(a.frame);
      break;
    case 'start':
      if (room.isPublic || !isHost) fail('hostOnly');
      if (room.phase !== 'lobby') fail('running');
      if (room.players.length < R.MIN_PLAYERS) fail('tooFew');
      startGame(room);
      return;
    case 'ready':
      if (room.phase === 'roles') {
        room.ready.add(me.id);
        if (allDone(room.players, (p) => room.ready.has(p.id))) return startNight(room);
      } else if (room.phase === 'discuss' && me.alive) {
        if (room.ready.has(me.id)) room.ready.delete(me.id); else room.ready.add(me.id);
        if (allDone(alive(room), (p) => room.ready.has(p.id))) return startVote(room);
      } else fail('notNow');
      break;
    case 'night': { // само Върколаци: изпълнител и (от Нощ 2) цел
      if (room.phase !== 'night' || !me.alive || me.role !== 'werewolf') fail('notNow');
      const n = room.night;
      if (a.actor) {
        if (n.actorVotes[me.id]) fail('already');
        const p = player(room, a.actor);
        if (!p || !p.alive || p.role !== 'werewolf') fail('badTarget');
        n.actorVotes[me.id] = p.id;
      }
      if (a.target) {
        if (n.targetVotes[me.id]) fail('already');
        const p = player(room, a.target);
        if (!p || !p.alive || p.role === 'werewolf') fail('badTarget');
        n.targetVotes[me.id] = p.id;
      }
      if (maybeEndNight(room)) return;
      break;
    }
    case 'guard': { // Нощният страж: всяка нощ пази един играч, не същия като миналата нощ
      if (room.phase !== 'night' || !me.alive || me.role !== 'warden') fail('notNow');
      const n = room.night;
      if (n.guard) fail('already');
      const p = player(room, a.target);
      if (!p || !p.alive) fail('badTarget');
      if (p.id === room.powers.lastGuard) fail('sameGuard');
      n.guard = p.id;
      if (maybeEndNight(room)) return;
      break;
    }
    case 'potion': { // Билкарката: лечебна отвара за жертвата и/или отровна за друг; или нищо
      if (room.phase !== 'night' || !me.alive || me.role !== 'herbalist') fail('notNow');
      const n = room.night;
      if (n.potion) fail('already');
      const heal = !!a.heal;
      if (heal && (!room.powers.heal || !n.hit)) fail('noPotion');
      let poison = null;
      if (a.poison) {
        if (!room.powers.poison) fail('noPotion');
        const p = player(room, a.poison);
        if (!p || !p.alive || p.id === me.id) fail('badTarget');
        poison = p.id;
      }
      n.potion = { heal, poison };
      if (maybeEndNight(room)) return;
      break;
    }
    case 'bind': { // Пазителят на обета: първата нощ свързва двама играчи
      if (room.phase !== 'night' || !me.alive || me.role !== 'oathkeeper' || room.round !== 1) fail('notNow');
      const n = room.night;
      if (n.bind || room.powers.lovers) fail('already');
      const ids = [...new Set(Array.isArray(a.players) ? a.players : [])];
      if (ids.length !== 2 || ids.some((id) => !player(room, id)?.alive)) fail('badTarget');
      n.bind = ids;
      if (maybeEndNight(room)) return;
      break;
    }
    case 'shoot': { // Следотърсачът (паднал от нападение) избира кого да повлече; 'skip' = никого
      if (room.phase !== 'shot' || room.shooter !== me.id) fail('notNow');
      const t = a.target === 'skip' ? null : player(room, a.target);
      if (a.target !== 'skip' && (!t || !t.alive)) fail('badTarget');
      closePhase(room, 'shot', (r) => finishShot(r, t ? t.id : null));
      return;
    }
    case 'tiebreak': { // Камбанарът решава равенството
      if (room.phase !== 'tiebreak' || !room.tie || room.tie.by !== me.id) fail('notNow');
      if (a.target !== 'skip' && !room.tie.cands.includes(a.target)) fail('badTarget');
      closePhase(room, 'tiebreak', (r) => finishTie(r, a.target === 'skip' ? null : a.target));
      return;
    }
    case 'rule': { // Четецът на следи: веднъж в партията изключва невярното място от последната подсказка (публично, анонимно)
      if (room.phase !== 'discuss' || !me.alive || me.role !== 'oracle') fail('notNow');
      if (!room.powers.oracle) fail('already');
      const tr = room.trails.at(-1);
      if (!tr || tr.round !== room.round || tr.ruledOut) fail('noClue');
      const truth = room.secret[tr.n];
      if (tr.kind === 'trio') {
        const innocent = R.shuffle(tr.suspects.filter((id) => id !== truth))[0];
        if (!innocent) fail('noClue');
        tr.ruledOut = innocent; // един невинен отпада от тримата
      } else {
        const other = tr.places.find((p) => p.place !== truth);
        if (!other) fail('noClue');
        tr.ruledOut = other.place;
      }
      room.powers.oracle = false;
      break;
    }
    case 'chat': { // свободен чат: през деня живите; нощем само глутницата помежду си
      const text = String(a.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!text) fail('emptyMsg');
      if (Date.now() - (me.lastChat || 0) < 600) fail('tooFast');
      if (room.phase === 'night') {
        if (!me.alive || me.role !== 'werewolf') fail('notNow');
        room.packChat.push({ by: me.id, text, t: Date.now() });
        if (room.packChat.length > 60) room.packChat.shift();
      } else {
        const day = ['dawn', 'discuss', 'vote', 'result'].includes(room.phase);
        if (!(day && me.alive) && !['end', 'lobby'].includes(room.phase)) fail(me.alive ? 'notNow' : 'deadCantPost');
        room.chat.push({ id: newId(), by: me.id, text, round: room.round, t: Date.now() });
        if (room.chat.length > 200) room.chat.shift();
      }
      me.lastChat = Date.now();
      break;
    }
    case 'react': { // готови реакции в глутницата — без свободен текст
      if (room.phase !== 'night' || !me.alive || me.role !== 'werewolf') fail('notNow');
      if (!PACK_REACTIONS.includes(a.key)) fail('badReaction');
      const about = a.about ? player(room, a.about) : null;
      room.packChat.push({ by: me.id, key: a.key, about: about ? about.id : null, t: Date.now() });
      if (room.packChat.length > 60) room.packChat.shift();
      break;
    }
    case 'argue': { // един аргумент на обсъждане: подозирам/защитавам + играч + проверена публична препратка
      if (room.phase !== 'discuss') fail('notNow');
      if (!me.alive) fail('deadCantPost');
      const used = (room.used[me.id] ||= {});
      if (used.arg) fail('argUsed');
      if (!['suspect', 'defend'].includes(a.stance)) fail('badArg');
      const who = player(room, a.player);
      if (!who || !who.alive) fail('badTarget');
      if (!refHolds(room, who.id, a.ref)) fail('falseRef'); // отказ без да изразходва действието
      const ref = { type: a.ref.type, trail: a.ref.trail, round: a.ref.round, target: a.ref.target, arg: a.ref.arg, kind: a.ref.kind };
      room.args.push({ id: newId(), round: room.round, by: me.id, stance: a.stance, player: who.id, ref, replies: [] });
      used.arg = true;
      break;
    }
    case 'reply': { // един отговор: подкрепям/оспорвам съществуващ аргумент
      if (room.phase !== 'discuss') fail('notNow');
      if (!me.alive) fail('deadCantPost');
      const used = (room.used[me.id] ||= {});
      if (used.reply) fail('replyUsed');
      if (!['support', 'contest'].includes(a.kind)) fail('badArg');
      const arg = room.args.find((x) => x.id === a.arg && x.round === room.round);
      if (!arg) fail('badArg');
      if (arg.by === me.id) fail('ownArg');
      arg.replies.push({ by: me.id, kind: a.kind });
      used.reply = true;
      break;
    }
    case 'vote': {
      if (room.phase !== 'vote') fail('notNow');
      if (!me.alive) fail('deadCantPost');
      if (room.votes[me.id]) fail('already');
      if (a.target !== 'skip') {
        const t = player(room, a.target);
        if (!t || !t.alive || t.id === me.id) fail('badTarget');
      }
      room.votes[me.id] = a.target;
      if (allDone(alive(room), (p) => room.votes[p.id])) { broadcast(room); setTimeout(() => closePhase(room, 'vote', resolveVote), 800); return; }
      break;
    }
    case 'report': {
      const t = player(room, a.target);
      if (!t || t.id === me.id) fail('badTarget');
      room.reports.push({ by: me.id, target: t.id, t: Date.now() });
      console.log(`report room=${room.code} target=${t.id}`);
      return;
    }
    case 'rematch':
      if (room.isPublic) fail('publicNoRematch');
      if (!isHost) fail('hostOnly');
      if (room.phase !== 'end' && room.phase !== 'closed') fail('notEnded');
      resetGame(room);
      break;
    case 'leave':
      if (room.phase !== 'lobby') fail('noLeave');
      room.players = room.players.filter((p) => p.id !== me.id);
      if (!humans(room).length) { rooms.delete(room.code); return; }
      if (room.hostId === me.id) room.hostId = humans(room)[0].id;
      break;
    case 'addBot':
      if (room.isPublic || !isHost || room.phase !== 'lobby') fail('hostOnly');
      if (room.players.length >= R.MAX_PLAYERS) fail('full');
      BOT.addBot(room);
      break;
    case 'removeBot': {
      if (room.isPublic || !isHost || room.phase !== 'lobby') fail('hostOnly');
      const b = player(room, a.id);
      if (!b || !b.bot) fail('badTarget');
      room.players = room.players.filter((p) => p !== b);
      break;
    }
    default: fail('unknown');
  }
  broadcastSoon(room);
}
const BOT = makeBots({ player, alive, act, rooms, scale: () => T.botScale || 1 });

// ---------------------------------------------------------------- опашка за бърза игра
// По една опашка за BG и EN. При 8+ чакащи изчакваме до 10 сек да станат до 16, после проверка за готовност 15 сек.
// Ако някой откаже или не потвърди: потвърдилите се връщат с предишния си ред, останалите се освобождават.
const queues = { bg: [], en: [] }; // [{token, joinedAt}]
const qstreams = new Map(); // token -> res
const matches = new Map(); // id -> {id, lang, members:[{token, joinedAt}], confirmed:Set, endsAt, state}
const gatherSince = { bg: null, en: null };
const inMatch = (token) => [...matches.values()].find((m) => m.state === 'pending' && m.members.some((x) => x.token === token));
const queued = (token) => LANGS.find((l) => queues[l].some((x) => x.token === token));
const lastRoom = new Map(); // token -> code (публична стая, в която играчът е)

function qsend(token, data) { const r = qstreams.get(token); if (r) send(r, data); }
function queueInfo(lang) {
  const q = queues[lang];
  q.forEach((x, i) => qsend(x.token, { q: { lang, size: q.length, pos: i + 1, need: QUICK_MIN, max: QUICK_MAX, fillAt: q.length ? q[0].joinedAt + T.fill * 1000 : null, serverNow: Date.now() } }));
}

function tickQueues() {
  for (const lang of LANGS) {
    const q = queues[lang];
    if (q.length && q.length < QUICK_MIN && Date.now() - q[0].joinedAt >= T.fill * 1000) { // малко хора → допълваме с ботове
      const members = q.splice(0);
      gatherSince[lang] = null;
      const m = { id: newId(), lang, members, bots: QUICK_MIN - members.length, confirmed: new Set(), endsAt: Date.now() + T.readyCheck * 1000, state: 'pending' };
      matches.set(m.id, m);
      m.timer = setTimeout(() => expireMatch(m), T.readyCheck * 1000 + 250);
      readyInfo(m);
      continue;
    }
    if (q.length < QUICK_MIN) { gatherSince[lang] = null; continue; }
    if (!gatherSince[lang]) gatherSince[lang] = Date.now();
    if (q.length >= QUICK_MAX || Date.now() - gatherSince[lang] >= T.gather * 1000) {
      const members = q.splice(0, Math.min(QUICK_MAX, q.length));
      gatherSince[lang] = null;
      const m = { id: newId(), lang, members, confirmed: new Set(), endsAt: Date.now() + T.readyCheck * 1000, state: 'pending' };
      matches.set(m.id, m);
      m.timer = setTimeout(() => expireMatch(m), T.readyCheck * 1000 + 250);
      readyInfo(m);
      queueInfo(lang);
    }
  }
}
function readyInfo(m) {
  for (const x of m.members) qsend(x.token, { ready: { id: m.id, endsAt: m.endsAt, serverNow: Date.now(), confirmed: m.confirmed.size, total: m.members.length, me: m.confirmed.has(x.token) } });
}
function confirmMatch(m, token) {
  if (m.state !== 'pending') fail('expired');
  if (!m.members.some((x) => x.token === token)) fail('notInMatch');
  m.confirmed.add(token);
  readyInfo(m);
  if (m.confirmed.size === m.members.length) startMatch(m);
}
function startMatch(m) {
  if (m.state !== 'pending') return; // партията се създава само веднъж
  m.state = 'started';
  clearTimeout(m.timer);
  const room = createRoom({ isPublic: true, lang: m.lang });
  const names = pseudonyms(m.lang, m.members.length);
  m.members.forEach((x, i) => {
    room.players.push({ id: newId(), token: x.token, name: names[i], alive: true, role: null, connected: 0, variant: x.variant || 'm', frame: x.frame || 'gold' });
    lastRoom.set(x.token, room.code);
  });
  for (let i = 0; i < (m.bots || 0); i++) BOT.addBot(room);
  startGame(room);
  for (const x of m.members) qsend(x.token, { matched: { code: room.code } });
  matches.delete(m.id);
}
function expireMatch(m) {
  if (m.state !== 'pending') return;
  m.state = 'expired';
  const back = m.members.filter((x) => m.confirmed.has(x.token));
  const gone = m.members.filter((x) => !m.confirmed.has(x.token));
  const q = queues[m.lang];
  q.push(...back);
  q.sort((a, b) => a.joinedAt - b.joinedAt); // връщат се с предишния си ред
  for (const x of back) qsend(x.token, { expired: { back: true } });
  for (const x of gone) qsend(x.token, { expired: { back: false } });
  matches.delete(m.id);
  queueInfo(m.lang);
}
function leaveQueue(token) {
  for (const lang of LANGS) {
    const i = queues[lang].findIndex((x) => x.token === token);
    if (i >= 0) { queues[lang].splice(i, 1); queueInfo(lang); }
  }
  const m = inMatch(token);
  if (m) { m.confirmed.delete(token); expireMatch(m); } // отказ по време на проверката
}
setInterval(tickQueues, 1000).unref();

// ---------------------------------------------------------------- присъствие
// Не елиминираме по отсъствие. Ако никой от живите не е свързан 5 минути, стаята се закрива като прекъсната.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const inGame = !['lobby', 'end', 'closed'].includes(room.phase);
    if (inGame) {
      const anyone = room.players.some((p) => !p.bot && online(p));
      if (anyone) room.abandonedSince = null;
      else if (!room.abandonedSince) room.abandonedSince = now;
      else if (now - room.abandonedSince > T.abandon * 1000) { room.winner = null; setPhase(room, 'closed', 0); }
    }
    const open = streams.get(code)?.size || 0;
    if (!open && now - room.touchedAt > 3 * 3600 * 1000) { clearTimeout(room.timer); rooms.delete(code); streams.delete(code); }
  }
}, 15000).unref();

// ---------------------------------------------------------------- HTTP
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function sse(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 2000\n\n');
}
const findByToken = (room, token) => room.players.find((p) => p.token === token);

async function api(req, res, url) {
  const p = url.pathname;
  // поток на стаята
  if (p === '/api/stream' && req.method === 'GET') {
    const room = rooms.get((url.searchParams.get('code') || '').toUpperCase());
    const me = room && findByToken(room, url.searchParams.get('token'));
    if (!me) return json(res, 404, { error: 'noRoom' });
    sse(res);
    const entry = { res, playerId: me.id };
    if (!streams.has(room.code)) streams.set(room.code, new Set());
    streams.get(room.code).add(entry);
    me.connected = (me.connected || 0) + 1;
    broadcast(room);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => {
      clearInterval(ping);
      streams.get(room.code)?.delete(entry);
      me.connected = Math.max(0, (me.connected || 1) - 1);
      if (rooms.has(room.code)) broadcastSoon(room);
    });
    return;
  }
  // поток на опашката
  if (p === '/api/queue/stream' && req.method === 'GET') {
    const token = url.searchParams.get('token');
    if (!validToken(token)) return json(res, 400, { error: 'noToken' });
    sse(res);
    qstreams.set(token, res);
    const lang = queued(token);
    if (lang) queueInfo(lang);
    const m = inMatch(token);
    if (m) readyInfo(m);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clearInterval(ping); if (qstreams.get(token) === res) qstreams.delete(token); });
    return;
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'method' });
  let body;
  try { body = await readBody(req); } catch { return json(res, 400, { error: 'badRequest' }); }
  if (!validToken(body.token)) return json(res, 400, { error: 'noToken' });
  const token = body.token;
  try {
    if (p === '/api/queue/join') {
      const lang = LANGS.includes(body.lang) ? body.lang : 'bg';
      if (inMatch(token)) return json(res, 200, { ok: true });
      if (!queued(token)) queues[lang].push({ token, joinedAt: Date.now(), variant: cleanVariant(body.variant), frame: cleanFrame(body.frame) });
      queueInfo(lang);
      tickQueues();
      return json(res, 200, { ok: true });
    }
    if (p === '/api/queue/leave') { leaveQueue(token); return json(res, 200, { ok: true }); }
    if (p === '/api/queue/ready') {
      const m = matches.get(body.match);
      if (!m) fail('expired');
      if (body.decline) { m.confirmed.delete(token); expireMatch(m); return json(res, 200, { ok: true }); }
      confirmMatch(m, token);
      return json(res, 200, { ok: true });
    }
    if (p === '/api/tutorial') { // урок: частна стая с 5 бота, играчът е Жител
      const name = cleanName(body.name) || (body.lang === 'en' ? 'Player' : 'Играч');
      const room = createRoom({ isPublic: false, lang: LANGS.includes(body.lang) ? body.lang : 'bg' });
      room.tutorial = true;
      Object.assign(room.settings, { special: false, night: 55, discuss: 120, vote: 40 });
      const me = { id: newId(), token, name, alive: true, role: null, connected: 0, variant: cleanVariant(body.variant), frame: cleanFrame(body.frame) };
      room.players.push(me); room.hostId = me.id;
      for (let i = 0; i < 5; i++) BOT.addBot(room);
      startGame(room);
      if (me.role === 'werewolf') { const v = room.players.find((x) => x.bot && x.role === 'villager'); v.role = 'werewolf'; me.role = 'villager'; }
      return json(res, 200, { code: room.code });
    }
    if (p === '/api/create') {
      const name = cleanName(body.name);
      if (!name) fail('noName');
      const room = createRoom({ isPublic: false });
      const host = { id: newId(), token, name, alive: true, role: null, connected: 0, variant: cleanVariant(body.variant), frame: cleanFrame(body.frame) };
      room.players.push(host); room.hostId = host.id;
      return json(res, 200, { code: room.code });
    }
    if (p === '/api/join') {
      const room = rooms.get(String(body.code || '').toUpperCase().trim());
      if (!room) fail('noRoom');
      const again = findByToken(room, token);
      if (again) { if (room.phase === 'lobby' && body.variant) { again.variant = cleanVariant(body.variant); again.frame = cleanFrame(body.frame); broadcastSoon(room); } return json(res, 200, { code: room.code }); } // повторно влизане
      if (room.isPublic) fail('noRoom');
      if (room.phase !== 'lobby') fail('started'); // без нови участници след старта
      if (room.players.length >= R.MAX_PLAYERS) fail('full');
      const name = cleanName(body.name);
      if (!name) fail('noName');
      let n = name; let i = 2;
      while (room.players.some((x) => x.name.toLowerCase() === n.toLowerCase())) n = `${name} ${i++}`;
      room.players.push({ id: newId(), token, name: n, alive: true, role: null, connected: 0, variant: cleanVariant(body.variant), frame: cleanFrame(body.frame) });
      broadcastSoon(room);
      return json(res, 200, { code: room.code });
    }
    if (p === '/api/action') {
      const room = rooms.get(String(body.code || '').toUpperCase());
      const me = room && findByToken(room, token);
      if (!me) fail('notInRoom');
      act(room, me, body);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'notFound' });
  } catch (e) {
    if (e.user) return json(res, 400, { error: e.message });
    console.error(e);
    return json(res, 500, { error: 'server' });
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon',
};
function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/classic') { res.writeHead(301, { Location: '/classic/' + url.search }); return res.end(); }
  if (p.endsWith('/')) p += 'index.html';
  else if (!path.extname(p)) p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(file);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ['.jpg', '.png', '.webp'].includes(ext) ? 'public, max-age=604800' : 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz' || url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, game: 'wolfvote', rooms: rooms.size, queue: { bg: queues.bg.length, en: queues.en.length }, classicRooms: classic.rooms.size }));
  }
  if (url.pathname === '/api/rooms' || url.pathname.startsWith('/api/rooms/')) return classic.server.emit('request', req, res);
  if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); return res.end(); }
  if (url.pathname.startsWith('/api/')) { cors(res); return api(req, res, url); }
  serveStatic(req, res, url);
});

if (require.main === module) server.listen(PORT, () => console.log(`Вълчи вот слуша на порт ${PORT}`));
module.exports = { roleList, SPECIALS, server, rooms, queues, matches, T, refHolds, QUICK_MIN, QUICK_MAX };
