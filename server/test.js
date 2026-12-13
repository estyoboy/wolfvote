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
async function toNight(g, special = false) {
  if (!special) await g.cs[0].must('settings', { settings: { special: false } }); // основните тестове: само Жители и Вълци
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
    await g.cs[1].must('chat', { text: 'здрасти от лобито' });
    await sleep(200);
    assert.equal(g.cs[0].state.chat[0].text, 'здрасти от лобито', 'chat works in the lobby');
    await toNight(g);
    const [wolf] = g.byRole('werewolf');
    const vs = g.byRole('villager');
    const villager = vs[0]; const victim = vs[2];
    await sleep(250);
    assert.ok(wolf.state.pack, 'wolf sees pack panel');
    assert.ok(!villager.state.pack && !villager.last.includes('actorVotes'), 'villager gets no night votes');
    assert.equal((await villager.act('night', { target: vs[1].id() })).status, 400, 'villager cannot act at night');
    await wolf.must('night', { actor: wolf.id(), target: victim.id() });
    await waitFor(() => g.phase() === 'dawn', 4000, 'dawn');
    await sleep(200);
    const t = villager.state.trails[0];
    const members = t.places.flatMap((p) => p.members);
    assert.equal(members.length, 2);
    assert.ok(members.includes(wolf.id()), 'actor inside the clue');
    assert.equal(villager.state.players.filter((p) => p.alive).length, 3, 'Night 1 already kills');
    assert.equal(t.victim.id, victim.id());
    assert.ok(!villager.last.includes('"actor"'), 'actor never sent to clients');
    console.log('ok: 4 души — Нощ 1 вече има жертва, подсказка от 2 места с извършителя, Жителят не вижда нощните гласове');

    // --- чат: живите пишат, празно се отказва, отпадналият не може
    await waitFor(() => g.phase() === 'discuss', 4000, 'discuss');
    await villager.must('chat', { text: '  Мисля, че е   Kur  ' });
    assert.equal(villager.state.chat.filter((m) => m.text === 'здрасти от лобито').length, 0, 'lobby chat cleared at start');
    assert.equal((await vs[1].act('chat', { text: '   ' })).body.error, 'emptyMsg');
    assert.equal((await villager.act('chat', { text: 'пак' })).body.error, 'tooFast');
    assert.equal((await victim.act('chat', { text: 'аз съм жив' })).body.error, 'deadCantPost');
    await wolf.must('chat', { text: 'x'.repeat(500) });
    await sleep(250);
    assert.equal(victim.state.chat.length, 2, 'dead still reads the chat');
    assert.equal(victim.state.chat[0].text, 'Мисля, че е Kur');
    assert.equal(victim.state.chat[1].text.length, 200, 'messages are capped');
    console.log('ok: чат — живите пишат, празно/бързо се отказва, отпаднал само чете');

    // --- вот: гласовете се виждат на живо; повторно влизане пази приетия глас
    const al = g.cs.filter((c) => c !== victim);
    for (const c of al) await c.must('ready');
    await waitFor(() => g.phase() === 'vote', 4000, 'vote');
    const voter = al[1];
    const tgt = al.find((c) => c !== voter);
    await voter.must('vote', { target: tgt.id() });
    voter.drop();
    await sleep(200);
    await voter.listen(g.code);
    await sleep(250);
    assert.equal(voter.state.myVote, tgt.id(), 'accepted vote is restored');
    assert.equal((await voter.act('vote', { target: 'skip' })).body.error, 'already');
    assert.equal(al[0].state.votes[voter.id()], tgt.id(), 'live votes visible to everyone');
    console.log('ok: гласовете се виждат на живо; повторното влизане пази приетия глас');

    // --- равенство: никой не отпада
    const b = al.find((c) => c !== voter && c !== tgt);
    await tgt.must('vote', { target: b.id() });
    await b.must('vote', { target: 'skip' });
    await waitFor(() => g.phase() === 'result', 4000, 'result');
    await sleep(200);
    const res = g.cs[0].state.result;
    assert.equal(res.deaths.length, 0, 'tie → nobody'); assert.equal(res.tie, true);
    assert.equal(res.votes.length, 3);
    console.log('ok: равенство → никой не отпада');
  }

  // --- таймер и последно потвърждение едновременно → фазата се изчислява веднъж
  {
    const g = await privateRoom(5);
    await toNight(g);
    const [wolf] = g.byRole('werewolf');
    const dead0 = g.byRole('villager')[3];
    await wolf.must('night', { actor: wolf.id(), target: dead0.id() });
    await waitFor(() => g.phase() === 'discuss', 5000, 'discuss');
    g.room.settings.vote = 1; // много кратък вот
    g.cs = g.cs.filter((c) => c !== dead0);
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
    await wolf.must('night', { actor: wolf.id(), target: vs[2].id() });
    await waitFor(() => g.phase() === 'discuss', 5000, 'discuss');
    const al = g.cs.filter((c) => c !== vs[2]);
    for (const c of al) await c.must('ready');
    await waitFor(() => g.phase() === 'vote');
    for (const c of al) await c.must('vote', { target: 'skip' });
    await waitFor(() => g.phase() === 'night', 5000, 'night 2');
    await sleep(200);
    assert.equal((await vs[0].act('chat', { text: 'нощем?' })).body.error, 'notNow', 'villagers cannot chat at night');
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

  // --- глутницата си пише нощем; жителите не виждат
  {
    const g = await privateRoom(7);
    await toNight(g);
    const [w1, w2] = g.byRole('werewolf');
    const [v] = g.byRole('villager');
    await w1.must('chat', { text: 'вземаме Иван' });
    await sleep(250);
    assert.equal(w2.state.pack.chat[0].text, 'вземаме Иван');
    assert.ok(!v.last.includes('вземаме Иван'), 'villager never receives pack chat');
    assert.ok(!v.state.chat.length, 'pack chat is not public');
    console.log('ok: чатът на глутницата нощем е само за вълците');
  }

  // --- капацитет 16 и без нови участници след старта
  {
    const g = await privateRoom(16);
    assert.equal((await post('/api/join', { token: tok(), name: 'X', code: g.code })).body.error, 'full');
    await toNight(g);
    assert.equal(g.byRole('werewolf').length, 4, '16 → 4 Върколака');
    assert.equal(g.room.groups.length, 6, '16 живи → 6-те места на селото');
    assert.deepEqual(g.room.groups.map((x) => x.members.length).sort(), [2, 2, 3, 3, 3, 3]);
    console.log('ok: 16 души — 17-ият е отказан, 4 Върколака, 6 места по 2–3');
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
