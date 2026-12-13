// Сверка на rules.js с design/model.py: същите примери и пълни симулации (30 на размер, 4–16 и до 80 за логиката).
'use strict';
const assert = require('assert');
const R = require('./rules.js');

// Детерминиран генератор (mulberry32), за да са повторими симулациите.
function seeded(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { int: (n) => Math.floor(next() * n), pick: (arr) => arr[Math.floor(next() * arr.length)] };
}

// --- примерите от model.py
assert.deepEqual([4, 8, 24, 80].map(R.wolfCount), [1, 2, 5, 16]);
assert.deepEqual([4, 5, 6, 7, 10, 11, 15, 16].map(R.wolfCount), [1, 1, 1, 2, 2, 3, 3, 4]);
{
  const small = R.places([0, 1, 2, 3], seeded(0));
  const pair = R.clue(0, small, seeded(0));
  assert.equal(pair.reduce((s, i) => s + small[i].length, 0), 2);
}
assert.deepEqual(R.eliminated(8, [1, 2, 3], [1, 2, 1, 2]), []);
assert.deepEqual(R.eliminated(80, [1, 2, 3, 4, 5], [...Array(5).fill(1), ...Array(3).fill(2), 3, 3, 4, 4, 5, 5]), [1, 2]);
assert.deepEqual(R.eliminated(8, [1, 2], []), []);
assert.deepEqual(R.eliminated(8, [1, 2, 3], [3, 3, 1]), [3]);
assert.equal(R.winner([1], [2]), 'pack');
assert.equal(R.winner([], [2]), 'village');
assert.equal(R.winner([1], [2, 3]), null);
console.log('rules: примерите от модела съвпадат');

// --- пълни партии, както в model.py: всяка следа съдържа изпълнителя, никога не обхваща всички живи
let finished = 0;
for (let size = 4; size <= 80; size++) {
  for (let seed = 0; seed < 30; seed++) {
    const rng = seeded(size * 100 + seed);
    const living = new Set(Array.from({ length: size }, (_, i) => i));
    const wolves = new Set(R.shuffle([...living], rng).slice(0, R.wolfCount(size)));
    let won = null;
    for (let number = 1; number <= size + 1; number++) {
      const villagers = [...living].filter((p) => !wolves.has(p));
      const groups = R.places([...living], rng);
      const hits = R.night([...wolves], villagers, groups, [], [], number === 1, rng);
      assert.equal(groups.reduce((s, g) => s + g.length, 0), living.size);
      assert.equal(new Set(hits.map((h) => h.actor)).size, hits.length);
      const suspects = new Set();
      for (const h of hits) {
        assert.equal(h.places.length, 2);
        const members = [...groups[h.places[0]], ...groups[h.places[1]]];
        assert.ok(members.includes(h.actor), 'actor inside clue');
        assert.ok(members.length < living.size, 'clue never covers everyone');
        members.forEach((m) => suspects.add(m));
        if (number === 1) assert.equal(h.target, null);
        else { assert.ok(villagers.includes(h.target)); living.delete(h.target); }
      }
      won = R.winner([...wolves], [...living].filter((p) => !wolves.has(p)));
      if (won) break;
      const alive = [...living].sort((a, b) => a - b);
      const possible = [...suspects].filter((p) => living.has(p));
      const ballot = alive;
      const votes = alive.map((voter) => rng.pick(ballot.filter((p) => p !== voter && (possible.length < 2 || possible.includes(p))) .concat([]).length ? ballot.filter((p) => p !== voter && (possible.length < 2 || possible.includes(p))) : ballot.filter((p) => p !== voter)));
      const out = R.eliminated(living.size, ballot, votes);
      out.forEach((p) => { living.delete(p); wolves.delete(p); });
      won = R.winner([...wolves], [...living].filter((p) => !wolves.has(p)));
      if (won) break;
    }
    assert.ok(won === 'village' || won === 'pack', `size ${size} seed ${seed}`);
    finished++;
  }
}
assert.equal(finished, 77 * 30);
console.log(`rules: ${finished} завършени симулации, по 30 за всеки размер от 4 до 80`);
