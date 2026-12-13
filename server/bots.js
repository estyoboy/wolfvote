// Ботове: попълват бързата игра и могат да се добавят в частна стая. Действат само през същите
// действия като хората (act), без достъп до скрита информация освен своята роля — като истински играч.
'use strict';
const crypto = require('crypto');
const rnd = (a, b) => a + crypto.randomInt(b - a + 1);
const pick = (arr) => (arr.length ? arr[crypto.randomInt(arr.length)] : null);

const NAMES = {
  bg: ['Ива', 'Боян', 'Рада', 'Пламен', 'Нели', 'Тошко', 'Вяра', 'Мирко', 'Калина', 'Стоян', 'Деси', 'Ангел', 'Зара', 'Велин', 'Мими', 'Рони'],
  en: ['Ivy', 'Ben', 'Rosa', 'Leo', 'Nell', 'Toby', 'Vera', 'Milo', 'Kara', 'Sam', 'Dee', 'Ash', 'Zara', 'Vince', 'Mia', 'Ronnie'],
};
const TXT = {
  bg: {
    sus: ['Подозирам {p} — беше при {place}.', '{p}, какво прави при {place}?', 'Гласувам за {p}, по следата е.', 'Мисля, че е {p}.'],
    me: ['Не съм аз! Бях при {place}, но не съм вълк.', 'Аз бях при {place}, обаче не съм аз.'],
    none: ['Нищо не е ясно… да гледаме гласовете.', 'Кой какво мисли?', 'Нека не бързаме.'],
    trust: ['Вярвам на {p}.', '{p} изглежда чист.'],
    trio: ['{p} е сред тримата. Подозрително…', 'Гласувам за {p} от тримата.'],
  },
  en: {
    sus: ['I suspect {p} — they were at the {place}.', '{p}, what were you doing at the {place}?', 'Voting {p}, they are on the trail.', 'I think it is {p}.'],
    me: ['It is not me! I was at the {place}, but I am no wolf.', 'I was at the {place}, but it was not me.'],
    none: ['Nothing is clear… let us watch the votes.', 'What does everyone think?', 'Let us not rush.'],
    trust: ['I trust {p}.', '{p} looks clean.'],
    trio: ['{p} is one of the three. Suspicious…', 'Voting {p} from the three.'],
  },
};
const PLACE = {
  bg: { mill: 'Мелницата', chapel: 'Параклиса', barn: 'Хамбара', well: 'Кладенеца', inn: 'Хана', bridge: 'Моста' },
  en: { mill: 'mill', chapel: 'chapel', barn: 'barn', well: 'well', inn: 'inn', bridge: 'bridge' },
};
const fill = (s, o) => s.replace(/\{(\w+)\}/g, (m, k) => (k in o ? o[k] : m));

function makeBots(H) {
  const { player, alive, act, rooms } = H;
  const sc = () => (H.scale ? H.scale() : 1);
  function botName(room) {
    const used = new Set(room.players.map((p) => p.name));
    const pool = (NAMES[room.lang] || NAMES.bg).map((n) => '🤖 ' + n).filter((n) => !used.has(n));
    return pick(pool) || '🤖 ' + crypto.randomBytes(2).toString('hex');
  }
  function addBot(room) {
    const b = { id: crypto.randomBytes(6).toString('hex'), token: 'bot-' + crypto.randomBytes(12).toString('hex'), name: botName(room), alive: true, role: null, connected: 0, bot: true, variant: pick(['m', 'f']), frame: 'gold' };
    room.players.push(b);
    return b;
  }
  // Подозрени според последната следа (без себе си и мъртвите), с мястото им.
  function suspects(room, me) {
    const tr = room.trails.at(-1);
    if (!tr) return [];
    const out = [];
    if (tr.kind === 'trio') {
      for (const id of tr.suspects) { const p = player(room, id); if (p && p.alive && p.id !== me.id && id !== tr.ruledOut) out.push({ p, place: null }); }
      return out;
    }
    for (const pl of tr.places) {
      if (pl.place === tr.ruledOut) continue;
      for (const id of pl.members) { const p = player(room, id); if (p && p.alive && p.id !== me.id) out.push({ p, place: pl.place }); }
    }
    return out;
  }
  const myPlace = (room, me) => { const tr = room.trails.at(-1); const pl = tr && tr.kind !== 'trio' && tr.places.find((x) => x.members.includes(me.id) && x.place !== tr.ruledOut); return pl ? pl.place : null; };
  const say = (room, me, key, o = {}) => { const T = TXT[room.lang] || TXT.bg; try { act(room, me, { type: 'chat', text: fill(pick(T[key]), o) }); } catch { /* */ } };
  const tryAct = (room, me, a) => { try { act(room, me, a); return true; } catch { return false; } };

  function step(room, me, key) {
    if (!rooms.has(room.code) || room.phaseKey !== key) return;
    const ph = room.phase;
    const L = room.lang;
    const others = alive(room).filter((p) => p.id !== me.id);
    const wolf = me.role === 'werewolf';
    if (ph === 'roles') return tryAct(room, me, { type: 'ready' });
    if (ph === 'night' && me.alive) {
      const n = room.night;
      if (wolf) {
        const mates = alive(room).filter((p) => p.role === 'werewolf');
        const prevT = Object.values(n.targetVotes)[0];
        const prevA = Object.values(n.actorVotes)[0];
        const target = prevT || (pick(alive(room).filter((p) => p.role !== 'werewolf')) || {}).id;
        tryAct(room, me, { type: 'night', actor: prevA || pick(mates).id, target });
      } else if (me.role === 'warden') {
        const opts = alive(room).filter((p) => p.id !== room.powers.lastGuard);
        tryAct(room, me, { type: 'guard', target: (crypto.randomInt(3) === 0 && me.id !== room.powers.lastGuard ? me : pick(opts)).id });
      } else if (me.role === 'herbalist' && !n.potion) {
        if (room.powers.heal && !n.hit) return setTimeout(() => step(room, me, key), 2500 * sc()); // изчаква глутницата
        const heal = !!(room.powers.heal && n.hit && crypto.randomInt(2) === 0);
        const s = suspects(room, me);
        const poison = room.powers.poison && s.length && crypto.randomInt(4) === 0 ? pick(s).p.id : null;
        tryAct(room, me, { type: 'potion', heal, poison });
      } else if (me.role === 'oathkeeper' && room.round === 1) {
        const two = alive(room).slice().sort(() => crypto.randomInt(3) - 1).slice(0, 2).map((p) => p.id);
        tryAct(room, me, { type: 'bind', players: two });
      }
      return;
    }
    if (ph === 'shot' && room.shooter === me.id) {
      const s = suspects(room, me).filter((x) => x.p.alive);
      return tryAct(room, me, { type: 'shoot', target: (s.length ? pick(s).p : pick(others) || { id: 'skip' }).id });
    }
    if (ph === 'tiebreak' && room.tie && room.tie.by === me.id) return tryAct(room, me, { type: 'tiebreak', target: pick(room.tie.cands.filter((id) => id !== me.id)) || 'skip' });
    if (ph === 'discuss' && me.alive) {
      if (!me.botTalked) {
        me.botTalked = true;
        const s = suspects(room, me);
        const mine = myPlace(room, me);
        if (me.role === 'oracle' && room.powers.oracle && crypto.randomInt(2) === 0) tryAct(room, me, { type: 'rule' });
        if (mine && crypto.randomInt(3) > 0) say(room, me, 'me', { place: PLACE[L][mine] });
        else if (s.length) {
          const pool = wolf ? s.filter((x) => x.p.role !== 'werewolf') : s;
          const x = pick(pool.length ? pool : s);
          if (x.place) say(room, me, 'sus', { p: x.p.name, place: PLACE[L][x.place] }); else say(room, me, 'trio', { p: x.p.name });
        } else say(room, me, 'none');
        return setTimeout(() => step(room, me, key), rnd(9, 16) * 1000 * sc());
      }
      if (!room.ready.has(me.id)) tryAct(room, me, { type: 'ready' });
      return;
    }
    if (ph === 'vote' && me.alive && !room.votes[me.id]) {
      // Следва мнозинството, ако то е по следата; иначе гласува за някого от следата (вълкът — не за своите).
      const s = suspects(room, me).filter((x) => !(wolf && x.p.role === 'werewolf'));
      const counts = {}; Object.values(room.votes).forEach((t) => { if (t !== 'skip') counts[t] = (counts[t] || 0) + 1; });
      const lead = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
      const leadOk = lead && lead !== me.id && s.some((x) => x.p.id === lead);
      let target = leadOk ? lead : s.length ? pick(s).p.id : 'skip';
      if (wolf && target === 'skip') target = (pick(others.filter((p) => p.role !== 'werewolf')) || { id: 'skip' }).id;
      tryAct(room, me, { type: 'vote', target });
    }
  }

  // Извиква се при всяка смяна на фаза.
  function schedule(room) {
    const key = room.phaseKey;
    const D = { roles: [1, 3], night: [3, 9], shot: [3, 6], tiebreak: [3, 6], discuss: [3, 12], vote: [4, 12] }[room.phase];
    if (!D) return;
    for (const b of room.players.filter((p) => p.bot)) {
      if (room.phase === 'discuss') b.botTalked = false;
      setTimeout(() => step(room, b, key), rnd(D[0] * 10, D[1] * 10) * 100 * sc());
    }
  }
  return { addBot, schedule };
}
module.exports = { makeBots };
