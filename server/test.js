// Интеграционни тестове по design/Acceptance.md — всеки играч е отделен клиент със собствен поток.
'use strict';
const http = require('http');
const assert = require('assert');
const { server, rooms, T } = require('./server.js');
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
async function toNight(g) {
  await g.cs[0].must('start');
  await waitFor(() => g.phase() === 'roles');
  for (const c of g.cs) await c.must('ready');
  await waitFor(() => g.phase() === 'night', 4000, 'night');
}

(async () => {
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;

  // --- 4 души: на първото разсъмване всички са живи; следата показва двама, единият е извършителят
  {
    const g = await privateRoom(4);
    await toNight(g);
    const [wolf] = g.byRole('werewolf');
    const villager = g.byRole('villager')[0];
    await sleep(250);
    assert.ok(wolf.state.pack, 'wolf sees pack panel');
    assert.ok(!villager.state.pack && !villager.last.includes('actorVotes'), 'villager gets no night votes');
    assert.equal((await wolf.act('night', { target: villager.id() })).status, 400, 'no target on Night 1');
    await wolf.must('night', { actor: wolf.id() });
    await waitFor(() => g.phase() === 'dawn', 4000, 'dawn');
    await sleep(200);
    const t = villager.state.trails[0];
    const members = t.places.flatMap((p) => p.members);
    assert.equal(members.length, 2);
    assert.ok(members.includes(wolf.id()), 'actor inside the clue');
    assert.equal(villager.state.players.filter((p) => p.alive).length, 4);
    assert.ok(!villager.last.includes('"actor"'), 'actor never sent to clients');
    console.log('ok: 4 души — Нощ 1 без жертва, следа от 2 места с извършителя, Жителят не вижда нощните гласове');

    // --- обсъждане: невярна препратка се отказва без да харчи действието; вярната минава
    await waitFor(() => g.phase() === 'discuss', 4000, 'discuss');
    const outsider = g.cs.find((c) => !members.includes(c.id()) && c !== villager); // друг играч извън следата
    const inside = g.cs.find((c) => members.includes(c.id()) && c !== villager) || g.cs.find((c) => members.includes(c.id()));
    const bad = await villager.act('argue', { stance: 'suspect', player: outsider.id(), ref: { type: 'in', trail: 1 } });
    assert.equal(bad.status, 400); assert.equal(bad.body.error, 'falseRef');
    await sleep(250);
    assert.ok(!villager.state.used.arg, 'false reference did not spend the argument');
    await villager.must('argue', { stance: 'suspect', player: inside.id(), ref: { type: 'in', trail: 1 } });
    await outsider.must('argue', { stance: 'defend', player: outsider.id(), ref: { type: 'out', trail: 1 } });
    assert.equal((await villager.act('argue', { stance: 'suspect', player: inside.id(), ref: { type: 'in', trail: 1 } })).body.error, 'argUsed');
    await sleep(250);
    const argId = villager.state.args[0].id;
    assert.equal((await villager.act('reply', { arg: argId, kind: 'support' })).body.error, 'ownArg');
    await outsider.must('reply', { arg: argId, kind: 'contest' });
    console.log('ok: невярна препратка → отказ без изразходване; вярна и „Извън следата съм“ минават; по един аргумент и отговор');

    // --- вот: телефонът отпада след гласа; при връщане вижда приетия глас и не гласува втори път
    for (const c of g.cs) await c.must('ready');
    await waitFor(() => g.phase() === 'vote', 4000, 'vote');
    const voter = g.cs[1];
    const tgt = g.cs.find((c) => c !== voter);
    await voter.must('vote', { target: tgt.id() });
    voter.drop();
    await sleep(200);
    await voter.listen(g.code);
    await sleep(250);
    assert.equal(voter.state.myVote, tgt.id(), 'accepted vote is restored');
    assert.equal((await voter.act('vote', { target: 'skip' })).body.error, 'already');
    assert.equal(voter.state.voteProgress.done, 1);
    assert.ok(!voter.last.includes('"votes":{'), 'live votes are not exposed during the ballot');
    console.log('ok: повторно влизане по време на вота пази приетия глас и не позволява втори');

    // --- изравнени кандидати: никой от групата не отпада
    const others = g.cs.filter((c) => c !== voter);
    // гласове: voter→tgt (вече), и останалите така, че да има равенство 2:2
    const a = tgt; const b = g.cs.find((c) => c !== voter && c !== tgt);
    const rest = g.cs.filter((c) => c !== voter);
    for (const c of rest) await c.must('vote', { target: (c === b ? a : c === a ? b : b).id() });
    await waitFor(() => g.phase() === 'result', 4000, 'result');
    await sleep(200);
    const res = g.cs[0].state.result;
    assert.equal(res.deaths.length, 0, 'tied group stays'); assert.equal(res.tie, true);
    assert.equal(res.votes.length, 4, 'individual votes public after the ballot');
    console.log('ok: равенство на границата → никой не отпада; гласовете се показват след вота');
    void others;
  }

  // --- таймер и последно потвърждение едновременно → фазата се изчислява веднъж
  {
    const g = await privateRoom(5);
    await toNight(g);
    const [wolf] = g.byRole('werewolf');
    await wolf.must('night', { actor: wolf.id() });
    await waitFor(() => g.phase() === 'discuss', 5000, 'discuss');
    g.room.settings.vote = 1; // много кратък вот
    for (const c of g.cs) await c.must('ready');
    await waitFor(() => g.phase() === 'vote', 4000, 'vote');
    await sleep(700);
    await Promise.all(g.cs.map((c, i) => c.act('vote', { target: g.cs[(i + 1) % g.cs.length].id() })));
    await waitFor(() => g.phase() !== 'vote', 4000);
    await sleep(1500);
    assert.equal(g.room.voteHistory.length, 1, 'vote resolved exactly once');
    console.log('ok: таймер + последен глас едновременно → резултатът е заключен веднъж');
  }

  // --- равен брой след нощ → разсъмване и директно финал (без дневен вот); отпаднал не може да публикува
  {
    const g = await privateRoom(4);
    await toNight(g);
    const [wolf] = g.byRole('werewolf');
    const vs = g.byRole('villager');
    await wolf.must('night', { actor: wolf.id() });
    await waitFor(() => g.phase() === 'discuss', 5000, 'discuss');
    for (const c of g.cs) await c.must('ready');
    await waitFor(() => g.phase() === 'vote');
    for (const c of g.cs) await c.must('vote', { target: (c === vs[0] ? vs[1] : vs[0]).id() });
    await waitFor(() => g.phase() === 'night', 5000, 'night 2');
    const dead = vs[0];
    await sleep(200);
    assert.equal((await dead.act('argue', { stance: 'suspect', player: wolf.id(), ref: { type: 'in', trail: 1 } })).body.error, 'notNow');
    await wolf.must('night', { actor: wolf.id(), target: vs[1].id() });
    const seen = [];
    const iv = setInterval(() => { if (seen.at(-1) !== g.phase()) seen.push(g.phase()); }, 10);
    await waitFor(() => g.phase() === 'end', 6000, 'end');
    clearInterval(iv);
    if (seen.at(-1) !== 'end') seen.push('end');
    assert.deepEqual(seen.filter((p) => p !== 'night'), ['dawn', 'end'], 'dawn then directly the final: ' + seen.join(','));
    assert.equal(g.room.winner, 'pack');
    await sleep(200);
    assert.ok(g.cs[0].state.players.every((p) => p.role), 'final reveals all roles');
    console.log('ok: 1:1 след нощта → разсъмване и директно финал, Глутницата печели; всички роли се разкриват');
  }

  // --- отпаднал публикува аргумент → отказ; публичният дневник остава видим
  {
    const g = await privateRoom(5);
    await toNight(g);
    const [wolf] = g.byRole('werewolf');
    const vs = g.byRole('villager');
    await wolf.must('night', { actor: wolf.id() });
    await waitFor(() => g.phase() === 'discuss', 5000);
    for (const c of g.cs) await c.must('ready');
    await waitFor(() => g.phase() === 'vote');
    for (const c of g.cs) await c.must('vote', { target: (c === vs[0] ? vs[1] : vs[0]).id() });
    await waitFor(() => g.phase() === 'night', 5000);
    await wolf.must('night', { actor: wolf.id(), target: vs[1].id() });
    await waitFor(() => g.phase() === 'discuss', 5000);
    const r = await vs[0].act('argue', { stance: 'suspect', player: wolf.id(), ref: { type: 'in', trail: 1 } });
    assert.equal(r.body.error, 'deadCantPost');
    await sleep(200);
    assert.ok(vs[0].state.trails.length === 2 && vs[0].state.voteHistory.length === 1, 'dead still sees the public log');
    console.log('ok: отпаднал не може да публикува, но вижда следите и гласовете');
  }

  // --- капацитет 16 и без нови участници след старта
  {
    const g = await privateRoom(16);
    assert.equal((await post('/api/join', { token: tok(), name: 'X', code: g.code })).body.error, 'full');
    await toNight(g);
    assert.equal(g.byRole('werewolf').length, 4, '16 → 4 Върколака');
    assert.equal(g.room.groups.length, 8, '16 живи → 8 места по двама');
    console.log('ok: 16 души — 17-ият е отказан, 4 Върколака, 8 места по двама');
  }

  // --- опашка: 8 непознати потвърждават → само една партия, всеки вижда своята карта
  {
    const cs = Array.from({ length: 8 }, (_, i) => client('Q' + i));
    cs.forEach((c) => c.qlisten());
    await sleep(100);
    const before = [...rooms.values()].filter((r) => r.isPublic).length;
    for (const c of cs) await post('/api/queue/join', { token: c.token, lang: 'bg' });
    await waitFor(() => cs.every((c) => c.ready), 5000, 'ready check');
    const mid = cs[0].ready.id;
    await Promise.all(cs.map((c) => post('/api/queue/ready', { token: c.token, match: mid })));
    await waitFor(() => cs.every((c) => c.matched), 4000, 'matched');
    const codes = new Set(cs.map((c) => c.matched.code));
    assert.equal(codes.size, 1, 'one match');
    assert.equal([...rooms.values()].filter((r) => r.isPublic).length, before + 1);
    for (const c of cs) await c.listen(c.matched.code);
    await sleep(200);
    assert.ok(cs.every((c) => c.state.phase === 'roles' && c.state.me.role), 'everyone sees their card');
    assert.equal(cs.filter((c) => c.state.me.role === 'werewolf').length, 2, '8 → 2 Върколака');
    assert.ok(cs.every((c) => c.state.me.name.includes(' ')), 'server pseudonyms');
    console.log('ok: опашка BG — 8 потвърждават → една партия, 2 Върколака, псевдоними');
  }

  // --- опашка: 7 потвърждават, един закъснява → седемте се връщат с предишния си ред, без партия
  {
    const cs = Array.from({ length: 8 }, (_, i) => client('L' + i));
    cs.forEach((c) => c.qlisten());
    await sleep(100);
    for (const c of cs) { await post('/api/queue/join', { token: c.token, lang: 'en' }); await sleep(5); }
    await waitFor(() => cs.every((c) => c.ready), 5000, 'ready check');
    const mid = cs[0].ready.id;
    const late = cs[3];
    for (const c of cs) if (c !== late) await post('/api/queue/ready', { token: c.token, match: mid });
    const publicBefore = [...rooms.values()].filter((r) => r.isPublic).length;
    await waitFor(() => cs.every((c) => c.expired), 5000, 'expired');
    assert.equal((await post('/api/queue/ready', { token: late.token, match: mid })).body.error, 'expired');
    assert.equal([...rooms.values()].filter((r) => r.isPublic).length, publicBefore, 'no match created');
    const { queues } = require('./server.js');
    assert.deepEqual(queues.en.map((x) => x.token), cs.filter((c) => c !== late).map((c) => c.token), 'previous order kept');
    assert.equal(late.expired.back, false);
    cs.forEach((c) => post('/api/queue/leave', { token: c.token }));
    console.log('ok: 7 потвърждават, 1 закъснява → 7-те се връщат в предишния ред, закъснялото потвърждение не създава партия');
  }

  // --- 80 връзки: 5 стаи × 16 души едновременно; всеки получава само своя изглед
  {
    const games = [];
    for (let i = 0; i < 5; i++) games.push(await privateRoom(16));
    await Promise.all(games.map(toNight));
    await sleep(400);
    const conns = games.reduce((s, g) => s + g.cs.length, 0);
    let leaks = 0; let maxLen = 0;
    for (const g of games) for (const c of g.cs) {
      maxLen = Math.max(maxLen, c.len);
      const others = c.state.players.filter((p) => p.id !== c.id() && p.role);
      if (c.state.me.role === 'villager' && others.length) leaks++;
      if (c.state.me.role === 'werewolf' && others.some((p) => p.role !== 'werewolf')) leaks++;
    }
    assert.equal(conns, 80); assert.equal(leaks, 0);
    console.log(`ok: 80 едновременни връзки в 5 стаи; 0 изтекли роли; най-голям изглед ${maxLen} байта`);
    games.forEach((g) => g.cs.forEach((c) => c.drop()));
  }

  console.log('ALL OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
