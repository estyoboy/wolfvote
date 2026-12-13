"""Executable rules reference. Standard library only. Run python3 model.py."""
from collections import Counter
from math import ceil
from random import Random
import unittest


def wolf_count(size):
    if not 4 <= size <= 80:
        raise ValueError("room capacity must be between 4 and 80")
    return 1 if size <= 6 else ceil(size / 5)


def rank(candidates, votes, rng):
    eligible = list(sorted(candidates))
    rng.shuffle(eligible)
    return sorted(eligible, key=Counter(votes).__getitem__, reverse=True)


def places(players, rng):
    people = sorted(players)
    rng.shuffle(people)
    if len(people) <= 6:
        return [[player] for player in people]
    count = len(people) // 2
    return [people[i::count] for i in range(count)]


def clue(actor, groups, rng):
    actual = next(i for i, group in enumerate(groups) if actor in group)
    others = [i for i in range(len(groups)) if i != actual]
    equal = [i for i in others if len(groups[i]) == len(groups[actual])]
    decoy = rng.choice(equal or others)
    return sorted((actual, decoy))


def night(wolves, villagers, groups, actor_votes, target_votes, first, rng):
    size = len(wolves) + len(villagers)
    count = 1 if first or size <= 16 else min(len(wolves), len(villagers), ceil(size / 20))
    actors = rank(wolves, actor_votes, rng)[:count]
    targets = [None] if first else rank(villagers, target_votes, rng)[:count]
    return [(actor, target, clue(actor, groups, rng)) for actor, target in zip(actors, targets)]


def nominees(alive, votes, rng):
    if len(alive) <= 16:
        return sorted(alive)
    counts = Counter(votes)
    ranked = rank(alive, votes, rng)
    count = min(6, max(2, sum(counts[p] > 0 for p in alive)))
    return ranked[:count]


def eliminated(alive_count, ballot, submitted):
    counts = Counter(v for v in submitted if v in ballot)
    limit = ceil(alive_count / 25) if alive_count >= 17 else 1
    result = []
    for total in sorted(set(counts.values()), reverse=True):
        tied = sorted(p for p in ballot if counts[p] == total)
        if len(result) + len(tied) > limit:
            break
        result.extend(tied)
    return result


def winner(wolves, villagers):
    if not wolves:
        return 'village'
    if len(wolves) >= len(villagers):
        return 'pack'
    return None


class Rules(unittest.TestCase):
    def test_examples(self):
        self.assertEqual([wolf_count(n) for n in (4, 8, 24, 80)], [1, 2, 5, 16])
        small = places(range(4), Random(0))
        self.assertEqual(sum(len(small[i]) for i in clue(0, small, Random(0))), 2)
        self.assertEqual(eliminated(8, [1, 2, 3], [1, 2, 1, 2]), [])
        self.assertEqual(eliminated(80, [1, 2, 3, 4, 5], [1]*5+[2]*3+[3]*2+[4]*2+[5]*2), [1, 2])
        self.assertEqual(eliminated(8, [1, 2], []), [])
        self.assertEqual(winner({1}, {2}), 'pack')
        self.assertEqual(winner(set(), {2}), 'village')

    def test_full_games(self):
        finished = Counter()
        for size in range(4, 81):
            for seed in range(30):
                rng = Random(size * 100 + seed)
                living = set(range(size))
                wolves = set(rng.sample(sorted(living), wolf_count(size)))
                for number in range(1, size + 2):
                    villagers = living - wolves
                    groups = places(living, rng)
                    night_hits = night(wolves, villagers, groups, [], [], number == 1, rng)
                    self.assertEqual(sum(map(len, groups)), len(living))
                    self.assertEqual(len({h[0] for h in night_hits}), len(night_hits))
                    self.assertEqual(len({h[1] for h in night_hits}), len(night_hits))
                    suspects = set()
                    for actor, target, pair in night_hits:
                        self.assertEqual(len(pair), 2)
                        self.assertIn(actor, groups[pair[0]] + groups[pair[1]])
                        self.assertLess(len(groups[pair[0]] + groups[pair[1]]), len(living))
                        suspects.update(groups[pair[0]] + groups[pair[1]])
                        if number == 1:
                            self.assertIsNone(target)
                        else:
                            self.assertIn(target, villagers)
                            living.remove(target)
                    won = winner(wolves, living - wolves)
                    if won:
                        break
                    possible = sorted(suspects & living)
                    nominations = [rng.choice([p for p in possible if p != voter] or sorted(living - {voter})) for voter in sorted(living)]
                    ballot = nominees(living, nominations, rng)
                    votes = [rng.choice([p for p in ballot if p != voter]) for voter in sorted(living)]
                    out = eliminated(len(living), ballot, votes)
                    living.difference_update(out)
                    wolves.difference_update(out)
                    won = winner(wolves, living - wolves)
                    if won:
                        break
                self.assertIn(won, ['village', 'pack'], (size, seed))
                finished[size] += 1
        self.assertEqual(sum(finished.values()), 2310)
        print('2,310 completed simulations, 30 per room size from 4 to 80.')


if __name__ == '__main__':
    unittest.main()
