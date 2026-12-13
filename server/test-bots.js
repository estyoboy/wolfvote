// Ботове: цели партии само с ботове завършват; бързата игра се допълва с ботове; урокът тръгва веднага.
'use strict';
const http = require('http');
const assert = require('assert');
const { server, rooms, T, queues } = require('./server.js');
Object.assign(T, { roles: 1, dawn: 1, result: 1, readyCheck: 2, gather: 1, fill: 1, botScale: 0.05 });
let base;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tok = () => 'tk-' + require('crypto').randomBytes(10).toString('hex');
function post(p, b) {
  return new Promise((res, rej) => {
    const d = JSON.stringify(b);
    const r = http.request(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) } }, (x) => { let s = ''; x.on('data', (c) => (s += c)); x.on('end', () => res({ status: x.statusCode, body: JSON.parse(s || '{}') })); });
    r.on('error', rej); r.end(d);
  });
}
function stream(path, on) { const req = http.get(base + path, (res) => { let buf = ''; res.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); const l = ev.split('\n').find((x) => x.startsWith('data: ')); if (l) on(JSON.parse(l.slice(6))); } }); }); req.on('error', () => {}); return req; }
async function waitFor(fn, ms, what) { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await sleep(25); } throw new Error('timeout: ' + what); }

(async () => {
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;

  // --- частна стая: домакин + ботове; домакинът добавя/маха ботове; партия с всички роли стига до край
  for (let g = 0; g < 6; g++) {
    const host = tok();
    const r = await post('/api/create', { token: host, name: 'Домакин' });
    const code = r.body.code; const room = rooms.get(code);
    const act = (type, extra = {}) => post('/api/action', { token: host, code, type, ...extra });
    for (let i = 0; i < 9; i++) assert.equal((await act('addBot')).status, 200);
    const bot = room.players.find((p) => p.bot);
    assert.equal((await act('removeBot', { id: bot.id })).status, 200);
    assert.equal(room.players.length, 9);
    assert.ok(room.players.filter((p) => p.bot).every((p) => p.name.startsWith('🤖')), 'bots are marked');
    const es = stream(`/api/stream?code=${code}&token=${host}`, () => {});
    Object.assign(room.settings, { night: 4, discuss: 4, vote: 4 });
    assert.equal((await act('start')).status, 200);
    // домакинът е „пасивен“ — таймерите и ботовете водят партията
    await waitFor(() => room.phase === 'end', 120000, 'bot game ends');
    assert.ok(['village', 'pack'].includes(room.winner));
    es.destroy();
    process.stdout.write(room.winner === 'village' ? 'V' : 'P');
  }
  console.log('\nok: 6 партии с 9 души (1 човек + 8 бота, всички роли) завършват с победител');

  // --- бърза игра: 3 души чакат → след T.fill се допълват с ботове до 8
  {
    const ts = [tok(), tok(), tok()];
    const got = {};
    const qs = ts.map((t) => stream(`/api/queue/stream?token=${t}`, (v) => { if (v.ready) got[t] = v.ready; if (v.matched) got[t + 'm'] = v.matched; }));
    await sleep(100);
    for (const t of ts) await post('/api/queue/join', { token: t, lang: 'bg' });
    await waitFor(() => ts.every((t) => got[t]), 5000, 'ready check');
    for (const t of ts) await post('/api/queue/ready', { token: t, match: got[t].id });
    await waitFor(() => ts.every((t) => got[t + 'm']), 5000, 'matched');
    const room = rooms.get(got[ts[0] + 'm'].code);
    assert.equal(room.players.length, 8); assert.equal(room.players.filter((p) => p.bot).length, 5);
    assert.equal(queues.bg.length, 0);
    qs.forEach((q) => q.destroy());
    console.log('ok: бърза игра — 3 души + 5 бота след изчакването');
  }

  // --- урок: веднага в игра, човекът е Жител, 5 бота
  {
    const t = tok();
    const r = await post('/api/tutorial', { token: t, name: 'Аз' });
    const room = rooms.get(r.body.code);
    assert.equal(room.phase, 'roles'); assert.ok(room.tutorial);
    assert.equal(room.players.find((p) => !p.bot).role, 'villager');
    assert.equal(room.players.filter((p) => p.bot).length, 5);
    assert.equal(room.players.filter((p) => p.role === 'werewolf').length, 1);
    console.log('ok: урокът стартира веднага, играчът е Жител срещу 5 бота');
  }
  console.log('BOTS OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
