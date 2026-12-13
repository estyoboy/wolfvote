// Проверка на сървъра: node test.js
const assert = require('assert');
const { server } = require('./classic');
(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = async (p, b) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { s: r.status, j: await r.json() }; };
  const state = async (code, token) => { // първото SSE съобщение
    const ac = new AbortController();
    const r = await fetch(base + '/api/rooms/' + code + '/events?token=' + token, { signal: ac.signal });
    if (r.status !== 200) { return { s: r.status }; }
    const rd = r.body.getReader(); let buf = '';
    while (!buf.includes('event: state')) { buf += new TextDecoder().decode((await rd.read()).value); }
    ac.abort();
    return JSON.parse(buf.split('data: ')[1].split('\n')[0]);
  };
  const room = (await post('/api/rooms', {})).j; const { code } = room, H = room.token;
  assert.equal(code.length, 4);
  assert.equal((await post('/api/rooms/ZZZZ/join', { name: 'A' })).s, 404);
  const names = ['Денис', 'Адриана', 'Габриела', 'Иван', 'Мария', 'Петър', 'Ели', 'Тони'];
  const pl = [];
  for (const n of names) { const r = await post('/api/rooms/' + code.toLowerCase() + '/join', { name: n }); assert.equal(r.s, 200); pl.push({ n, ...r.j }); }
  assert.equal((await post('/api/rooms/' + code + '/join', { name: 'денис' })).s, 409, 'дублирано име');
  assert.equal((await post('/api/rooms/' + code + '/join', { name: 'Денис', token: pl[0].token })).s, 200, 'повторно влизане');
  assert.equal((await post('/api/rooms/' + code + '/join', { name: 'X'.repeat(30) })).s, 200);
  let h = await state(code, H); assert.equal(h.players.length, 9);
  assert.equal((await post('/api/rooms/' + code + '/deal', { token: H })).s, 409, '9 играчи, 8 карти');
  const kicked = h.players.find((p) => p.name.startsWith('XXX'));
  assert.equal((await post('/api/rooms/' + code + '/kick', { token: pl[0].token, pid: kicked.id })).s, 403, 'само водещ');
  assert.equal((await post('/api/rooms/' + code + '/kick', { token: H, pid: kicked.id })).s, 200);
  assert.equal((await post('/api/rooms/' + code + '/config', { token: H, n: 8, counts: { wolf: 0 } })).s, 400);
  assert.equal((await post('/api/rooms/' + code + '/config', { token: H, n: 8, counts: { wolf: 2, seer: 1, healer: 1, witch: 1 } })).s, 200);
  assert.equal((await post('/api/rooms/' + code + '/deal', { token: H })).s, 200);
  h = await state(code, H);
  const c = {}; h.players.forEach((p) => { c[p.role] = (c[p.role] || 0) + 1; });
  assert.deepEqual(c, { ...c, wolf: 2, seer: 1, healer: 1, witch: 1, villager: 3 });
  const p0 = await state(code, pl[0].token);
  assert.equal(p0.me.role, h.players.find((p) => p.name === 'Денис').role);
  assert.equal(p0.players, undefined, 'играчът не вижда другите');
  assert.equal((await post('/api/rooms/' + code + '/join', { name: 'Нов' })).s, 409, 'партията е започнала');
  await post('/api/rooms/' + code + '/seen', { token: pl[1].token });
  h = await state(code, H); assert.equal(h.players.filter((p) => p.seen).length, 1);
  const target = h.players[2];
  assert.equal((await post('/api/rooms/' + code + '/mark', { token: H, pid: target.id, how: 'vote' })).s, 200);
  assert.equal((await state(code, pl[2].token)).me.out.how, 'vote');
  assert.equal((await post('/api/rooms/' + code + '/unmark', { token: H, pid: target.id })).s, 200);
  await post('/api/rooms/' + code + '/mark', { token: H, pid: target.id, how: 'night' });
  assert.equal((await post('/api/rooms/' + code + '/restart', { token: H })).s, 200);
  h = await state(code, H);
  assert.equal(h.phase, 'lobby'); assert.equal(h.players.length, 8); assert.ok(h.players.every((p) => !p.role && !p.out && !p.seen));
  assert.equal((await state(code, pl[3].token)).me.role, null);
  assert.equal((await post('/api/rooms/' + code + '/deal', { token: H })).s, 200, 'ново раздаване със същия код');
  assert.equal((await state(code, 'bad')).s, 403);
  console.log('Всички проверки минаха.');
  server.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
