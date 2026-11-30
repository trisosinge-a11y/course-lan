const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  fs.readFile(path.join(__dirname, 'index.html'), (e, d) => {
    res.writeHead(e ? 500 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(e ? 'Erreur' : d);
  });
});
const wss = new WebSocketServer({ server });
const send = (ws, o) => ws.readyState === 1 && ws.send(JSON.stringify(o));

// Salle : state = lobby | race | results | ask ; specs = spectateurs
const mk = solo => ({ solo, state: 'lobby', map: 0, players: new Map(), specs: new Map(), results: [], cd: [] });
let multi = mk(false), nextId = 1;
const list = r => [...r.players.values()];
const bc = (r, o, except) => [r.players, r.specs].forEach(m => m.forEach((p, ws) => ws !== except && send(ws, o)));
const push = r => bc(r, { t: 'room', state: r.state, solo: r.solo, map: r.map, results: r.results, specs: r.specs.size, players: list(r) });
const slotFor = r => { const u = new Set(list(r).map(p => p.slot)); let s = 0; while (u.has(s)) s++; return s; };

function promote(r) { // les spectateurs deviennent joueurs quand la salle repasse en attente
  r.specs.forEach((p, ws) => {
    if (r.players.size >= 8) return;
    r.specs.delete(ws);
    Object.assign(p, { spec: false, slot: slotFor(r), ready: false, vote: -1, again: false, chg: null, done: false, stop: false });
    r.players.set(ws, p); send(ws, { t: 'promoted', me: p });
  });
}
function startRace(r, keep) {
  if (!keep) {
    const c = [0, 0, 0, 0]; list(r).forEach(p => p.vote >= 0 && c[p.vote]++);
    const m = Math.max(...c), best = c.map((v, i) => v === m ? i : -1).filter(i => i >= 0);
    r.map = best[Math.floor(Math.random() * best.length)];
  }
  r.state = 'race'; r.results = [];
  list(r).forEach(p => Object.assign(p, { ready: false, again: false, chg: null, done: false, stop: false }));
  push(r); bc(r, { t: 'reset', map: r.map });
  r.cd.forEach(clearTimeout);
  r.cd = [3, 2, 1].map((n, i) => setTimeout(() => bc(r, { t: 'count', n }), i * 1000));
  r.cd.push(setTimeout(() => bc(r, { t: 'go' }), 3000));
}
function endSession(r) {
  r.cd.forEach(clearTimeout);
  [r.players, r.specs].forEach(m => m.forEach((p, ws) => { send(ws, { t: 'ended' }); ws.room = ws.p = null; }));
  r.players.clear(); r.specs.clear();
  if (r === multi) multi = mk(false);
}
function recheck(r) {
  const ps = list(r), n = ps.length, min = r.solo ? 1 : 2;
  if (!n) return;
  if (ps.every(p => p.stop)) return endSession(r);
  if (r.state === 'lobby' && n >= min && ps.every(p => p.ready)) startRace(r);
  else if (r.state === 'race' && r.results.length && ps.every(p => p.done)) {
    r.state = 'results'; r.results.sort((a, b) => a.time - b.time); ps.forEach(p => p.again = false); push(r);
  } else if (r.state === 'results' && ps.every(p => p.again)) {
    r.state = 'ask'; ps.forEach(p => p.chg = null); push(r);
  } else if (r.state === 'ask' && ps.every(p => p.chg !== null)) {
    const yes = ps.filter(p => p.chg).length;
    if (yes * 2 > n || n < min) {
      r.state = 'lobby'; ps.forEach(p => Object.assign(p, { ready: false, vote: -1, again: false, chg: null }));
      promote(r); push(r);
    } else startRace(r, true);
  }
}
function leave(ws) {
  const r = ws.room; if (!r) return;
  r.players.delete(ws); r.specs.delete(ws); ws.room = ws.p = null;
  if (r.players.size) { push(r); recheck(r); }
  else {
    r.cd.forEach(clearTimeout); Object.assign(r, { state: 'lobby', map: 0, results: [] });
    if (r.specs.size) { promote(r); push(r); }
  }
}

wss.on('connection', ws => {
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join') {
      if (ws.room) return;
      const solo = !!m.solo, r = solo ? mk(true) : multi; let spec = false;
      if (!solo && r.state !== 'lobby') { if (!m.spec) return send(ws, { t: 'busy' }); spec = true; }
      if (!spec && r.players.size >= 8) return send(ws, { t: 'full' });
      const sk = m.skin || {};
      const p = { id: nextId++, name: String(m.name || 'Pilote').slice(0, 12), skin: { c: Math.abs(sk.c | 0) % 8, s: Math.abs(sk.s | 0) % 5, g: sk.g ? 1 : 0, k: (sk.k | 0) & 0xffffff, p: Math.abs(sk.p | 0) % 4, d: Math.abs(sk.d | 0) % 8 },
        slot: spec ? 0 : slotFor(r), ready: false, vote: -1, again: false, chg: null, done: false, stop: false, spec };
      (spec ? r.specs : r.players).set(ws, p); ws.room = r; ws.p = p;
      send(ws, { t: 'welcome', me: p, v: 'V2.01.07' }); push(r); return;
    }
    const r = ws.room, p = ws.p; if (!r) return;
    if (m.t === 'leave') return leave(ws);
    if (p.spec) return;
    if (m.t === 'vote' && r.state === 'lobby') { p.vote = [0, 1, 2, 3].includes(m.map) ? m.map : -1; push(r); }
    else if (m.t === 'ready' && r.state === 'lobby') { p.ready = !p.ready; push(r); recheck(r); }
    else if (m.t === 's' && r.state === 'race') bc(r, { t: 's', id: p.id, x: m.x, y: m.y, a: m.a, p: m.p }, ws);
    else if (m.t === 'done' && r.state === 'race' && !p.done) {
      p.done = true;
      r.results.push({ id: p.id, name: p.name, skin: p.skin, time: +m.time || 0, best: +m.best || 0 });
      if (r.solo && m.bot) r.results.push({ id: 'bot', name: 'Bot', skin: { c: 1, s: 1, g: 0 }, time: +m.bot });
      recheck(r);
    }
    else if (m.t === 'again' && r.state === 'results') { p.again = true; push(r); recheck(r); }
    else if (m.t === 'chg' && r.state === 'ask') { p.chg = !!m.v; push(r); recheck(r); }
    else if (m.t === 'stop') { p.stop = !p.stop; push(r); recheck(r); }
  });
  ws.on('close', () => leave(ws));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n🏁 Course 3D V2.01.07 (par Wanby) — serveur lancé ! Adresses :');
  for (const l of Object.values(os.networkInterfaces()))
    for (const i of l) if (i.family === 'IPv4' && !i.internal) console.log(`   http://${i.address}:${PORT}`);
});
