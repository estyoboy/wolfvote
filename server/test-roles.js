// Интеграционни тестове по design/Acceptance.md — всеки играч е отделен клиент със собствен поток.
'use strict';
const http = require('http');
const assert = require('assert');
const { server, rooms, T, roleList } = require('./server.js');
Object.assign(T, { roles: 1, dawn: 1, result: 1, readyCheck: 2, gather: 1 });

let base;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tok = () => 'tk-' + require('crypto').randomBytes(10).toString('hex');
function post(p, b) {
  return new Promise((res, rej) => {
    const d = JSON.stringify(b);
    const r = http.request(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) } }, (x) => {
      let s = ''; x.on('data', (c) => (s += c)); x.on('end', () => res({ status: x.statusCode, body: JSON.parse(s || '{}') }));
    });
    r.on('error', rej); r.end(d);
  });
}
function stream(path, onData) {
  const req = http.get(base + path, (res) => {
    let buf = '';
    res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); const l = ev.split('\n').find((x) => x.startsWith('data: ')); if (l) onData(JSON.parse(l.slice(6)), l.length); } });
  });
  req.on('error', () => {});
  return req;
}
function client(name) {
  const c = { name, token: tok(), state: null, raw: [], q: null };
  c.listen = (code) => new Promise((resolve) => { c.code = code; c.req = stream(`/api/stream?code=${code}&token=${c.token}`, (v, len) => { c.state = v; c.last = JSON.stringify(v); c.len = len; resolve(); }); });
  c.drop = () => { c.req && c.req.destroy(); };
  c.act = (type, extra = {}) => post('/api/action', { token: c.token, code: c.code, type, ...extra });
  c.must = async (type, extra = {}) => { const r = await c.act(type, extra); assert.equal(r.status, 200, `${c.name} ${type} → ${JSON.stringify(r.body)}`); };
  c.qlisten = () => { c.qreq = stream(`/api/queue/stream?token=${c.token}`, (v) => { c.raw.push(v); if (v.q) c.q = v.q; if (v.ready) c.ready = v.ready; if (v.matched) c.matched = v.matched; if (v.expired) c.expired = v.expired; }); };
  c.id = () => c.state.me.id;
  return c;
}
async function waitFor(fn, ms = 6000, what = '') { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await sleep(20); } throw new Error('timeout: ' + what); }

async function privateRoom(n) {
  const cs = Array.from({ length: n }, (_, i) => client('P' + (i + 1)));
  const r = await post('/api/create', { token: cs[0].token, name: cs[0].name });
  const code = r.body.code;
  for (const c of cs.slice(1)) assert.equal((await post('/api/join', { token: c.token, name: c.name, code })).status, 200);
  for (const c of cs) await c.listen(code);
  const room = rooms.get(code);
  return { cs, code, room, phase: () => room.phase, byRole: (r) => cs.filter((c) => room.players.find((p) => p.token === c.token).role === r) };
}
async function toNight(g, special = false) {
  if (!special) await g.cs[0].must('settings', { settings: { special: false } }); // основните тестове: само Жители и Вълци
  await g.cs[0].must('start');
  await waitFor(() => g.phase() === 'roles');
  for (const c of g.cs) await c.must('ready');
  await waitFor(() => g.phase() === 'night', 4000, 'night');
}


// Задава ролите по индекс (след раздаването, преди първата нощ) — за детерминирани тестове.
async function setup(roles) {
  const g = await privateRoom(roles.length);
  await g.cs[0].must('start');
  await waitFor(() => g.phase() === 'roles');
  g.room.players.forEach((p, i) => { p.role = roles[i]; });
  for (const c of g.cs) await c.must('ready');
  await waitFor(() => g.phase() === 'night', 4000, 'night');
  await sleep(150);
  g.at = (i) => g.cs[i];
  g.p = (i) => g.room.players[i];
  return g;
}
const count = (arr, r) => arr.filter((x) => x === r).length;

(async () => {
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;

  // --- разпределение: вълци по формулата, специалните по ред, винаги поне 2 обикновени Жители
  for (let n = 4; n <= 16; n++) {
    const L = roleList(n);
    assert.equal(L.length, n);
    assert.ok(count(L, 'villager') >= 2, 'at least 2 villagers at ' + n);
    assert.equal(new Set(L.filter((r) => !['werewolf', 'villager'].includes(r))).size, L.filter((r) => !['werewolf', 'villager'].includes(r)).length, 'each special once');
  }
  assert.deepEqual(roleList(4), ['werewolf', 'warden', 'villager', 'villager']);
  assert.equal(count(roleList(16), 'werewolf'), 4);
  assert.deepEqual(roleList(6, false).filter((r) => r !== 'villager'), ['werewolf']);
  console.log('ok: роли по брой — 4: Звяр+Страж+2 Жители … 16: 4 Звяра, 7 специални, 5 Жители; изключени → само Жители');

  // --- Нощен страж спасява; не може същия две нощи подред
  {
    const g = await setup(['werewolf', 'warden', 'villager', 'villager', 'villager']);
    await g.at(1).must('guard', { target: g.at(2).id() });
    await g.at(0).must('night', { actor: g.at(0).id(), target: g.at(2).id() });
    await waitFor(() => g.phase() === 'dawn', 4000, 'dawn');
    assert.ok(g.p(2).alive, 'guarded player survives'); assert.equal(g.room.dawn.saved, true);
    await sleep(150);
    assert.ok(!g.at(3).last.includes('"guard":"'), 'guard choice is private');
    await waitFor(() => g.phase() === 'discuss', 4000);
    for (const c of g.cs) await c.must('ready');
    await waitFor(() => g.phase() === 'vote');
    for (const c of g.cs) await c.must('vote', { target: 'skip' });
    await waitFor(() => g.phase() === 'night', 5000, 'night 2');
    assert.equal((await g.at(1).act('guard', { target: g.at(2).id() })).body.error, 'sameGuard');
    console.log('ok: Нощният страж спасява жертвата и не пази същия две нощи подред');
  }

  // --- Билкарката вижда жертвата едва след глутницата; лекува и трови
  {
    const g = await setup(['werewolf', 'herbalist', 'villager', 'villager', 'villager']);
    assert.equal(g.at(1).state.victim, undefined, 'no victim before the pack decides');
    assert.equal((await g.at(1).act('potion', { heal: true })).body.error, 'noPotion');
    await g.at(0).must('night', { actor: g.at(0).id(), target: g.at(2).id() });
    await sleep(250);
    assert.equal(g.at(1).state.victim, g.at(2).id(), 'herbalist sees the victim');
    assert.equal(g.at(3).state.victim, undefined, 'villager does not');
    await g.at(1).must('potion', { heal: true, poison: g.at(3).id() });
    await waitFor(() => g.phase() === 'dawn', 4000, 'dawn');
    assert.ok(g.p(2).alive, 'healed'); assert.ok(!g.p(3).alive, 'poisoned');
    assert.equal(g.room.dawn.deaths[0].cause, 'poison');
    console.log('ok: Билкарката вижда жертвата след избора на глутницата, лекува я и трови друг');
  }

  // --- Червен плащ: амулетът спира първото нападение
  {
    const g = await setup(['werewolf', 'scout', 'villager', 'villager', 'villager']);
    await g.at(0).must('night', { actor: g.at(0).id(), target: g.at(1).id() });
    await waitFor(() => g.phase() === 'dawn', 4000, 'dawn');
    assert.ok(g.p(1).alive && g.p(1).charmUsed, 'charm used once');
    console.log('ok: амулетът на Червения плащ спира първото нападение');
  }

  // --- Пазител на обета: свързаните знаят един за друг и отпадат заедно
  {
    const g = await setup(['werewolf', 'oathkeeper', 'villager', 'villager', 'villager', 'villager']);
    assert.equal((await g.at(1).act('bind', { players: [g.at(2).id(), g.at(2).id()] })).body.error, 'badTarget');
    await g.at(1).must('bind', { players: [g.at(2).id(), g.at(3).id()] });
    await g.at(0).must('night', { actor: g.at(0).id(), target: g.at(2).id() });
    await waitFor(() => g.phase() === 'dawn', 4000, 'dawn');
    assert.ok(!g.p(2).alive && !g.p(3).alive, 'both fall');
    assert.deepEqual(g.room.dawn.deaths.map((d) => d.cause), ['pack', 'oath']);
    await sleep(150);
    assert.equal(g.at(3).state.partner, g.at(2).id());
    assert.equal(g.at(4).state.partner, undefined);
    console.log('ok: обетът — свързаните знаят един за друг и отпадат заедно');
  }

  // --- Следотърсач: паднал от нападение, повлича още един (тук — вълка → селото печели)
  {
    const g = await setup(['werewolf', 'tracker', 'villager', 'villager', 'villager', 'villager']);
    await g.at(0).must('night', { actor: g.at(0).id(), target: g.at(1).id() });
    await waitFor(() => g.phase() === 'shot', 4000, 'shot');
    assert.equal((await g.at(2).act('shoot', { target: g.at(0).id() })).body.error, 'notNow');
    await g.at(1).must('shoot', { target: g.at(0).id() });
    await waitFor(() => g.phase() === 'end', 4000, 'end');
    assert.equal(g.room.winner, 'village');
    console.log('ok: Следотърсачът, паднал от глутницата, повлича вълка → селото печели');
  }

  // --- Четец на следи: изключва невярното място (публично, анонимно), веднъж
  {
    const g = await setup(['werewolf', 'oracle', 'villager', 'villager', 'villager']);
    await g.at(0).must('night', { actor: g.at(0).id(), target: g.at(2).id() });
    await waitFor(() => g.phase() === 'discuss', 5000, 'discuss');
    await g.at(1).must('rule');
    await sleep(200);
    const tr = g.at(3).state.trails.at(-1);
    assert.ok(tr.ruledOut, 'public result');
    const real = tr.places.find((p) => p.place !== tr.ruledOut);
    assert.ok(real.members.includes(g.at(0).id()), 'remaining place holds the actor');
    assert.equal((await g.at(1).act('rule')).body.error, 'already');
    assert.ok(!g.at(3).last.includes('secret') && !g.at(3).last.includes(g.at(1).id() + '","ruled'), 'anonymous');
    console.log('ok: Четецът на следи изключва невярното място — публично, анонимно, веднъж');
  }

  // --- втора нощ: следа „трима заподозрени“; Четецът изключва един невинен
  {
    const g = await setup(['werewolf', 'oracle', 'villager', 'villager', 'villager']);
    await g.at(0).must('night', { actor: g.at(0).id(), target: g.at(2).id() });
    await waitFor(() => g.phase() === 'discuss', 5000, 'discuss');
    assert.equal(g.room.trails[0].kind, 'places');
    for (const i of [0, 1, 3, 4]) await g.at(i).must('ready');
    await waitFor(() => g.phase() === 'vote');
    for (const i of [0, 1, 3, 4]) await g.at(i).must('vote', { target: 'skip' });
    await waitFor(() => g.phase() === 'night', 5000, 'night 2');
    await g.at(0).must('night', { actor: g.at(0).id(), target: g.at(3).id() });
    await waitFor(() => g.phase() === 'discuss', 5000, 'discuss 2');
    const tr = g.room.trails[1];
    assert.equal(tr.kind, 'trio'); assert.equal(tr.suspects.length, 3);
    assert.ok(tr.suspects.includes(g.at(0).id()), 'actor among the three');
    assert.ok(!tr.suspects.includes(g.at(3).id()), 'victim is not a suspect');
    await g.at(1).must('rule');
    assert.ok(tr.ruledOut && tr.ruledOut !== g.at(0).id(), 'an innocent is ruled out');
    console.log('ok: втора нощ — следа от трима заподозрени с извършителя; Четецът изключва невинен');
  }

  // --- Камбанар решава равенството
  {
    const g = await setup(['werewolf', 'bellkeeper', 'villager', 'villager', 'villager', 'villager']);
    await g.at(0).must('night', { actor: g.at(0).id(), target: g.at(5).id() });
    await waitFor(() => g.phase() === 'discuss', 5000, 'discuss');
    const al = [0, 1, 2, 3, 4];
    for (const i of al) await g.at(i).must('ready');
    await waitFor(() => g.phase() === 'vote');
    // 2:2 между Звяра (0) и Жител (2), Камбанарът пропуска
    await g.at(2).must('vote', { target: g.at(0).id() });
    await g.at(3).must('vote', { target: g.at(0).id() });
    await g.at(0).must('vote', { target: g.at(2).id() });
    await g.at(4).must('vote', { target: g.at(2).id() });
    await g.at(1).must('vote', { target: 'skip' });
    await waitFor(() => g.phase() === 'tiebreak', 4000, 'tiebreak');
    await sleep(150);
    assert.ok(g.at(1).state.tie.mine && !g.at(2).state.tie.mine);
    await g.at(1).must('tiebreak', { target: g.at(0).id() });
    await waitFor(() => g.phase() === 'result' || g.phase() === 'end', 4000, 'result');
    assert.ok(!g.p(0).alive, 'bellkeeper broke the tie');
    assert.equal(g.room.result.bell, g.at(0).id());
    console.log('ok: Камбанарът решава равенството веднъж в партията');
  }

  // --- вариант Мъж/Жена се пази и се вижда при разкриване
  {
    const c1 = client('A'); const c2 = client('B');
    const r = await post('/api/create', { token: c1.token, name: 'A', variant: 'f' });
    await post('/api/join', { token: c2.token, name: 'B', code: r.body.code, variant: 'x' });
    await c1.listen(r.body.code); await c2.listen(r.body.code);
    await sleep(150);
    assert.deepEqual(c2.state.players.map((p) => p.variant), ['f', 'm']);
    await c2.must('variant', { variant: 'f' });
    await sleep(250);
    assert.equal(c1.state.players[1].variant, 'f');
    console.log('ok: вариантът Мъж/Жена се пази и се сменя в лобито');
  }

  console.log('ROLES OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
