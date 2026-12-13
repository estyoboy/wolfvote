// Правилата на „Разследване“ като чисти функции — пренесени едно към едно от design/model.py.
// Сървърът ги ползва, а тестът ги сверява с примерите и симулациите от модела.
'use strict';

const crypto = require('crypto');

// Сървърен жребий. За тестове може да се подаде детерминиран генератор.
const serverRng = { int: (n) => crypto.randomInt(n) };
function shuffle(arr, rng = serverRng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = rng.int(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const MIN_PLAYERS = 4;
const MAX_PLAYERS = 16; // решение на автора: до 16 души

// 1 при 4–6, 2 при 7–10, после закръгляне нагоре до кратно на 5, делено на 5.
function wolfCount(size) {
  if (size < MIN_PLAYERS || size > 80) throw new Error('size');
  return size <= 6 ? 1 : Math.ceil(size / 5);
}

// Подреждане по гласове; равенствата и липсата на гласове се решават със сървърния жребий.
function rank(candidates, votes, rng = serverRng) {
  const count = {};
  for (const v of votes) count[v] = (count[v] || 0) + 1;
  return shuffle(candidates, rng).sort((a, b) => (count[b] || 0) - (count[a] || 0));
}

// Места за нощта: до 6 живи — всеки сам; при 7+ — групи от двама (и една от трима при нечетен брой).
function places(players, rng = serverRng) {
  const people = shuffle(players, rng);
  if (people.length <= 6) return people.map((p) => [p]);
  const count = Math.floor(people.length / 2);
  return Array.from({ length: count }, (_, i) => people.filter((_, k) => k % count === i));
}

// Следа: мястото на изпълнителя + едно друго място (за предпочитане със същия размер), в случаен ред.
function clue(actor, groups, rng = serverRng) {
  const actual = groups.findIndex((g) => g.includes(actor));
  const others = groups.map((_, i) => i).filter((i) => i !== actual);
  const equal = others.filter((i) => groups[i].length === groups[actual].length);
  const pool = equal.length ? equal : others;
  const decoy = pool[rng.int(pool.length)];
  return shuffle([actual, decoy], rng);
}

// Нощ: при до 16 живи (винаги в тази версия) — едно действие. Нощ 1 е счупване на камбаната без жертва.
function night(wolves, villagers, groups, actorVotes, targetVotes, first, rng = serverRng) {
  const size = wolves.length + villagers.length;
  const count = first || size <= 16 ? 1 : Math.min(wolves.length, villagers.length, Math.ceil(size / 20));
  const actors = rank(wolves, actorVotes, rng).slice(0, count);
  const targets = first ? [null] : rank(villagers, targetVotes, rng).slice(0, count);
  return actors.map((actor, i) => ({ actor, target: targets[i] ?? null, places: clue(actor, groups, rng) }));
}

// Вот: само кандидати с поне един глас; равна група, която пресича лимита, остава цялата.
function eliminated(aliveCount, ballot, submitted) {
  const counts = {};
  for (const v of submitted) if (ballot.includes(v)) counts[v] = (counts[v] || 0) + 1;
  const limit = aliveCount >= 17 ? Math.ceil(aliveCount / 25) : 1;
  const result = [];
  for (const total of [...new Set(Object.values(counts))].sort((a, b) => b - a)) {
    const tied = ballot.filter((p) => counts[p] === total).sort();
    if (result.length + tied.length > limit) break;
    result.push(...tied);
  }
  return result;
}

function winner(wolves, villagers) {
  if (!wolves.length) return 'village';
  if (wolves.length >= villagers.length) return 'pack';
  return null;
}

module.exports = { MIN_PLAYERS, MAX_PLAYERS, wolfCount, rank, places, clue, night, eliminated, winner, shuffle, serverRng };
