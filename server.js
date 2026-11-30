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

// Salle : state = lobby | race | results | ask
const mk = solo => ({ solo, state: 'lobby', map: 0, players: new Map(), results: [], cd: [] });
let multi = mk(false), nextId = 1;
const list = r => [...r.players.values()];
const bc = (r, o, except) => r.players.forEach((p, ws) => ws !== except && send(ws, o));
const push = r => bc(r, { t: 'room', state: r.state, solo: r.solo, map: r.map, results: r.results, players: list(r) });

function startRace(r, keep) {
  if (!keep) {
    const c = [0, 0, 0]; list(r).forEach(p => p.vote >= 0 && c[p.vote]++);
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
  r.players.forEach((p, ws) => { send(ws, { t: 'ended' }); ws.room = ws.p = null; });
  r.players.clear();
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
    if (yes * 2 > n || n < min) { r.state = 'lobby'; ps.forEach(p => Object.assign(p, { ready: false, vote: -1, again: false, chg: null })); push(r); }
    else startRace(r, true);
  }
}
function leave(ws) {
  const r = ws.room; if (!r) return;
  r.players.delete(ws); ws.room = ws.p = null;
  if (r.players.size) { push(r); recheck(r); }
  else if (r === multi) { r.cd.forEach(clearTimeout); Object.assign(r, { state: 'lobby', map: 0, results: [] }); }
}

wss.on('connection', ws => {
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join') {
      if (ws.room) return;
      const solo = !!m.solo, r = solo ? mk(true) : multi;
      if (!solo && r.state !== 'lobby') return send(ws, { t: 'busy' });
      if (r.players.size >= 8) return send(ws, { t: 'full' });
      const used = new Set(list(r).map(p => p.slot)); let slot = 0; while (used.has(slot)) slot++;
      const sk = m.skin || {};
      const p = { id: nextId++, name: String(m.name || 'Pilote').slice(0, 12), skin: { c: Math.abs(sk.c | 0) % 8, s: Math.abs(sk.s | 0) % 3 },
        slot, ready: false, vote: -1, again: false, chg: null, done: false, stop: false };
      r.players.set(ws, p); ws.room = r; ws.p = p;
      send(ws, { t: 'welcome', me: p }); push(r); return;
    }
    const r = ws.room, p = ws.p; if (!r) return;
    if (m.t === 'leave') leave(ws);
    else if (m.t === 'vote' && r.state === 'lobby') { p.vote = [0, 1, 2].includes(m.map) ? m.map : -1; push(r); }
    else if (m.t === 'ready' && r.state === 'lobby') { p.ready = !p.ready; push(r); recheck(r); }
    else if (m.t === 's' && r.state === 'race') bc(r, { t: 's', id: p.id, x: m.x, y: m.y, a: m.a, p: m.p }, ws);
    else if (m.t === 'done' && r.state === 'race' && !p.done) {
      p.done = true;
      r.results.push({ id: p.id, name: p.name, skin: p.skin, time: +m.time || 0 });
      if (r.solo && m.bot) r.results.push({ id: 'bot', name: 'Bot', skin: { c: 1, s: 1 }, time: +m.bot });
      recheck(r);
    }
    else if (m.t === 'again' && r.state === 'results') { p.again = true; push(r); recheck(r); }
    else if (m.t === 'chg' && r.state === 'ask') { p.chg = !!m.v; push(r); recheck(r); }
    else if (m.t === 'stop') { p.stop = !p.stop; push(r); recheck(r); }
  });
  ws.on('close', () => leave(ws));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n🏁 Serveur lancé ! Adresses :');
  for (const l of Object.values(os.networkInterfaces()))
    for (const i of l) if (i.family === 'IPv4' && !i.internal) console.log(`   http://${i.address}:${PORT}`);
});
