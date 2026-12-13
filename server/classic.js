// Класическият режим на „Вълчи вот“ (с човек водещ). Без външни зависимости, нужен е само Node.js 18+.
// HTTP + JSON за действията, Server-Sent Events за обновяване на живо.
// Стаите са в паметта: рестарт на сървъра ги изтрива.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const WWW = process.env.WWW_DIR || path.join(__dirname, '..', 'app', 'www');
const ROOM_TTL_MS = 12 * 3600 * 1000;
const MAX_ROOMS = 300, MAX_PLAYERS = 24, MAX_BODY = 8 * 1024;
const ROLES = ['wolf', 'villager', 'seer', 'healer', 'hunter', 'cupid', 'witch', 'girl', 'mayor'];
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const rooms = new Map();
const rnd = (n) => crypto.randomInt(n);
const tok = () => crypto.randomBytes(16).toString('hex');
const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, 20);
const key = (s) => norm(s).toLowerCase();

function newCode() {
  for (let t = 0; t < 50; t++) {
    let c = '';
    for (let i = 0; i < 4; i++) c += ALPHABET[rnd(ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}
function defaultCounts() { return { wolf: 2, seer: 1, healer: 1, hunter: 0, cupid: 0, witch: 0, girl: 0, mayor: 0 }; }
function specials(counts) { return Object.values(counts).reduce((a, b) => a + b, 0); }

function cleanConfig(n, counts) {
  n = Math.floor(Number(n));
  if (!(n >= 4 && n <= MAX_PLAYERS)) return null;
  const out = {};
  for (const r of ROLES) {
    if (r === 'villager') continue;
    const v = Math.floor(Number(counts && counts[r] || 0));
    if (!(v >= 0 && v <= 8)) return null;
    out[r] = v;
  }
  if (out.wolf < 1) return null;
  for (const r of ['seer', 'healer', 'hunter', 'cupid', 'witch', 'girl', 'mayor']) if (out[r] > 1) return null;
  if (out.girl > 0 && out.hunter < 1) return { err: 'girl_needs_hunter' };
  if (specials(out) > n) return null;
  return { n, counts: out };
}

function view(room, token) {
  const isHost = token === room.hostToken;
  const list = [...room.players.values()];
  if (isHost) {
    return {
      kind: 'host', code: room.code, phase: room.phase, n: room.n, counts: room.counts,
      players: list.map((p) => ({ id: p.id, name: p.name, seen: p.seen, out: p.out, role: room.phase === 'playing' ? p.role : null })),
    };
  }
  const me = list.find((p) => p.token === token);
  if (!me) return null;
  return {
    kind: 'player', code: room.code, phase: room.phase, joined: list.length,
    me: { id: me.id, name: me.name, role: room.phase === 'playing' ? me.role : null, out: me.out, seen: me.seen },
  };
}
function push(room) {
  room.updated = Date.now();
  for (const s of room.subs) {
    const v = view(room, s.token);
    if (!v) { s.res.write('event: gone\ndata: {}\n\n'); continue; }
    s.res.write('event: state\ndata: ' + JSON.stringify(v) + '\n\n');
  }
}

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((ok, bad) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > MAX_BODY) { bad(new Error('big')); req.destroy(); } });
    req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { bad(e); } });
  });
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // api, rooms, [code, action]
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, rooms: rooms.size });
  if (parts[1] !== 'rooms') return send(res, 404, { error: 'not_found' });

  if (req.method === 'POST' && parts.length === 2) {
    if (rooms.size >= MAX_ROOMS) return send(res, 503, { error: 'busy' });
    const code = newCode();
    if (!code) return send(res, 503, { error: 'busy' });
    const room = { code, hostToken: tok(), phase: 'lobby', n: 8, counts: defaultCounts(), players: new Map(), subs: new Set(), updated: Date.now() };
    rooms.set(code, room);
    return send(res, 200, { code, token: room.hostToken });
  }

  const code = String(parts[2] || '').toUpperCase();
  const action = parts[3];
  const room = rooms.get(code);

  if (req.method === 'GET' && action === 'ping') {
    if (!room) return send(res, 404, { error: 'no_room' });
    if (!view(room, url.searchParams.get('token') || '')) return send(res, 403, { error: 'forbidden' });
    return send(res, 200, { ok: true, phase: room.phase });
  }

  if (req.method === 'GET' && action === 'events') {
    const token = url.searchParams.get('token') || '';
    if (!room) return send(res, 404, { error: 'no_room' });
    const v = view(room, token);
    if (!v) return send(res, 403, { error: 'forbidden' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const sub = { res, token };
    room.subs.add(sub);
    res.write('event: state\ndata: ' + JSON.stringify(v) + '\n\n');
    const hb = setInterval(() => res.write(': hb\n\n'), 20000);
    req.on('close', () => { clearInterval(hb); room.subs.delete(sub); });
    return;
  }

  if (req.method !== 'POST') return send(res, 405, { error: 'method' });
  let body;
  try { body = await readBody(req); } catch (e) { return send(res, 400, { error: 'bad_body' }); }
  if (!room) return send(res, 404, { error: 'no_room' });

  if (action === 'join') {
    const name = norm(body.name);
    if (!name) return send(res, 400, { error: 'name_required' });
    const list = [...room.players.values()];
    const same = list.find((p) => key(p.name) === key(name));
    if (same) {
      if (body.token && body.token === same.token) return send(res, 200, { pid: same.id, token: same.token });
      return send(res, 409, { error: 'name_taken' });
    }
    if (room.phase !== 'lobby') return send(res, 409, { error: 'started' });
    if (list.length >= MAX_PLAYERS) return send(res, 409, { error: 'full' });
    const p = { id: tok().slice(0, 8), token: tok(), name, role: null, seen: false, out: null };
    room.players.set(p.id, p);
    push(room);
    return send(res, 200, { pid: p.id, token: p.token });
  }

  if (action === 'seen') {
    const p = [...room.players.values()].find((x) => x.token === body.token);
    if (!p) return send(res, 403, { error: 'forbidden' });
    if (room.phase === 'playing' && !p.seen) { p.seen = true; push(room); }
    return send(res, 200, { ok: true });
  }

  if (body.token !== room.hostToken) return send(res, 403, { error: 'forbidden' });

  if (action === 'config') {
    if (room.phase !== 'lobby') return send(res, 409, { error: 'started' });
    const c = cleanConfig(body.n, body.counts);
    if (!c || c.err) return send(res, 400, { error: (c && c.err) || 'bad_config' });
    room.n = c.n; room.counts = c.counts;
    push(room);
    return send(res, 200, { ok: true });
  }
  if (action === 'kick') {
    if (room.phase !== 'lobby') return send(res, 409, { error: 'started' });
    const p = room.players.get(body.pid);
    if (!p) return send(res, 404, { error: 'no_player' });
    room.players.delete(p.id);
    push(room);
    return send(res, 200, { ok: true });
  }
  if (action === 'deal') {
    if (room.phase !== 'lobby') return send(res, 409, { error: 'started' });
    const list = [...room.players.values()];
    if (list.length !== room.n) return send(res, 409, { error: 'count_mismatch' });
    const deck = [];
    for (const r of Object.keys(room.counts)) for (let i = 0; i < room.counts[r]; i++) deck.push(r);
    while (deck.length < room.n) deck.push('villager');
    for (let i = deck.length - 1; i > 0; i--) { const j = rnd(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    list.forEach((p, i) => { p.role = deck[i]; p.seen = false; p.out = null; });
    room.phase = 'playing';
    push(room);
    return send(res, 200, { ok: true });
  }
  if (action === 'mark' || action === 'unmark') {
    if (room.phase !== 'playing') return send(res, 409, { error: 'not_playing' });
    const p = room.players.get(body.pid);
    if (!p) return send(res, 404, { error: 'no_player' });
    if (action === 'mark') {
      if (!['night', 'vote'].includes(body.how)) return send(res, 400, { error: 'bad_how' });
      p.out = { how: body.how, at: Date.now() };
    } else p.out = null;
    push(room);
    return send(res, 200, { ok: true });
  }
  if (action === 'restart') {
    room.phase = 'lobby';
    for (const p of room.players.values()) { p.role = null; p.seen = false; p.out = null; }
    push(room);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'not_found' });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(WWW, p));
  if (!f.startsWith(path.normalize(WWW))) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) return api(req, res, url).catch(() => { if (!res.headersSent) send(res, 500, { error: 'server' }); });
  serveStatic(req, res, url);
});
setInterval(() => {
  const now = Date.now();
  for (const [c, r] of rooms) if (now - r.updated > ROOM_TTL_MS && r.subs.size === 0) rooms.delete(c);
}, 600000).unref();

if (require.main === module) server.listen(PORT, () => console.log('Вълчи вот · Класика: порт ' + PORT));
module.exports = { server, rooms };
