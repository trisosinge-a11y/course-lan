const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 3000;
const VERSION = 'V2.01.19', CUT_MS = 45000, MIN_MS = 5000, WEATHERS = ['clear', 'rain', 'fog', 'snow'];
const MAPS_N = 9, NO_SNOW = [1, 5, 6, 7];   // 9 maps ; pas de neige dans le désert (1), la lave (5), les palmiers (6) ni le canyon (7)   // CUT_MS : délai laissé aux autres après la 1re arrivée

// voiture personnalisée : mêmes champs et mêmes limites que cleanCu() dans index.html (uniquement des nombres dans les bonnes plages)
const CU_MAX = { L: 10, W: 10, H: 10, w: 10, cb: 3, sp: 3, sc: 2, rs: 2, fn: 3, hs: 2, ts: 1, us: 3, nn: 1, pt: 5, gl: 2 }, CU_COL = ['c', 'a', 'hl', 'tl', 'ug', 'ne', 'rc'];
function cleanCu(o) {
  if (!o || typeof o !== 'object') return null;
  const r = {};
  for (const k in CU_MAX) r[k] = Math.min(CU_MAX[k], Math.max(0, Math.round(+o[k]) || 0));
  for (const k of CU_COL) r[k] = (+o[k] | 0) & 0xffffff;
  return r;
}

// fichiers servis (liste fermée) : la page + ceux qui permettent d'installer le jeu comme une appli
const FILES = {
  '/manifest.webmanifest': ['application/manifest+json', 'no-cache'],
  '/sw.js': ['text/javascript; charset=utf-8', 'no-cache'],
  '/icon-192.png': ['image/png', 'public, max-age=86400'],
  '/icon-512.png': ['image/png', 'public, max-age=86400'],
};
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0], f = FILES[url];
  if (url === '/ping') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end('ok'); }   // sert à réveiller le serveur Render
  fs.readFile(path.join(__dirname, f ? url.slice(1) : 'index.html'), (e, d) => {
    res.writeHead(e ? (f ? 404 : 500) : 200, { 'Content-Type': f ? f[0] : 'text/html; charset=utf-8', 'Cache-Control': f ? f[1] : 'no-cache' });
    res.end(e ? 'Erreur' : d);
  });
});
const wss = new WebSocketServer({ server, maxPayload: 2048 });
const send = (ws, o) => ws.readyState === 1 && ws.send(JSON.stringify(o));

// Salle : state = lobby | race | results | ask ; specs = spectateurs
const mk = solo => ({ solo, state: 'lobby', map: 0, players: new Map(), specs: new Map(), results: [], cd: [], cut: null, t0: 0, wx: 'clear' });
let multi = mk(false), nextId = 1;
const list = r => [...r.players.values()];
const bc = (r, o, except) => [r.players, r.specs].forEach(m => m.forEach((p, ws) => ws !== except && send(ws, o)));
const push = r => bc(r, { t: 'room', state: r.state, solo: r.solo, map: r.map, wx: r.wx, results: r.results, specs: r.specs.size, players: list(r) });
// classement : arrivés par temps, puis non-arrivés par avancement
const cmp = (a, b) => (!!a.dnf - !!b.dnf) || (a.dnf ? (b.prog || 0) - (a.prog || 0) : a.time - b.time);
function closeRace(r) {
  clearTimeout(r.cut); r.cut = null;
  list(r).forEach(p => { if (!p.done) { p.done = true; r.results.push({ id: p.id, name: p.name, skin: p.skin, time: 0, best: 0, dnf: true, prog: p.prog || 0 }); } });
  r.state = 'results'; r.results.sort(cmp); list(r).forEach(p => p.again = false); push(r);
}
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
    const c = new Array(MAPS_N).fill(0); list(r).forEach(p => p.vote >= 0 && p.vote < MAPS_N && c[p.vote]++);
    const m = Math.max(...c), best = c.map((v, i) => v === m ? i : -1).filter(i => i >= 0);
    r.map = best[Math.floor(Math.random() * best.length)];
  }
  const opts = NO_SNOW.includes(r.map) ? WEATHERS.filter(w => w !== 'snow') : WEATHERS;
  r.wx = opts[Math.floor(Math.random() * opts.length)];                         // météo aléatoire à chaque course
  r.state = 'race'; r.results = []; clearTimeout(r.cut); r.cut = null; r.t0 = Date.now() + 3000;
  list(r).forEach(p => Object.assign(p, { ready: false, again: false, chg: null, done: false, stop: false, prog: 0 }));
  push(r); bc(r, { t: 'reset', map: r.map, wx: r.wx });
  r.cd.forEach(clearTimeout);
  r.cd = [3, 2, 1].map((n, i) => setTimeout(() => bc(r, { t: 'count', n }), i * 1000));
  r.cd.push(setTimeout(() => { r.t0 = Date.now(); bc(r, { t: 'go' }); }, 3000));
}
function endSession(r) {
  r.cd.forEach(clearTimeout); clearTimeout(r.cut);
  [r.players, r.specs].forEach(m => m.forEach((p, ws) => { send(ws, { t: 'ended' }); ws.room = ws.p = null; }));
  r.players.clear(); r.specs.clear();
  if (r === multi) multi = mk(false);
}
function recheck(r) {
  const ps = list(r), n = ps.length, min = r.solo ? 1 : 2;
  if (!n) return;
  if (ps.every(p => p.stop)) return endSession(r);
  if (r.state === 'lobby' && n >= min && ps.every(p => p.ready)) startRace(r);
  else if (r.state === 'race' && r.results.length && ps.every(p => p.done)) closeRace(r);
  else if (r.state === 'results' && ps.every(p => p.again)) {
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
    r.cd.forEach(clearTimeout); clearTimeout(r.cut); Object.assign(r, { state: 'lobby', map: 0, results: [], cut: null, wx: 'clear' });
    if (r.specs.size) { promote(r); push(r); }
  }
}

wss.on('connection', ws => {
  ws.alive = true; ws.n = 0;
  ws.on('pong', () => ws.alive = true);
  ws.on('error', () => {});                                  // une trame invalide ne doit jamais faire tomber le serveur
  ws.on('message', raw => {
    if (++ws.n > 150) return ws.terminate();                 // anti-flood : 150 messages/s max
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'join') {
      if (ws.room) return;
      const solo = !!m.solo, r = solo ? mk(true) : multi; let spec = false;
      if (!solo && r.state !== 'lobby') { if (!m.spec) return send(ws, { t: 'busy' }); spec = true; }
      if (!spec && r.players.size >= 8) return send(ws, { t: 'full' });
      const sk = m.skin || {}, nm = String(m.name || '').trim().slice(0, 12) || 'Pilote';
      const cu = cleanCu(sk.cu);
      const p = { id: nextId++, name: nm, skin: { c: Math.abs(sk.c | 0) % 8, s: Math.abs(sk.s | 0) % 5, g: sk.g && nm.toLowerCase() === 'wanby' ? 1 : 0, f: sk.f && nm.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() === 'israel' ? 1 : 0, b: sk.b && ['boublik', 'bublik', 'boublic', 'бублик'].includes(nm.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()) ? 1 : 0, k: (sk.k | 0) & 0xffffff, p: Math.abs(sk.p | 0) % 4, d: Math.abs(sk.d | 0) % 8, u: cu && sk.u ? 1 : 0, cu },
        slot: spec ? 0 : slotFor(r), prog: 0, ready: false, vote: -1, again: false, chg: null, done: false, stop: false, spec };
      (spec ? r.specs : r.players).set(ws, p); ws.room = r; ws.p = p;
      send(ws, { t: 'welcome', me: p, v: VERSION }); push(r); return;
    }
    const r = ws.room, p = ws.p; if (!r) return;
    if (m.t === 'leave') return leave(ws);
    if (p.spec) return;
    if (m.t === 'vote' && r.state === 'lobby') { p.vote = Number.isInteger(m.map) && m.map >= 0 && m.map < MAPS_N ? m.map : -1; push(r); }
    else if (m.t === 'ready' && r.state === 'lobby') { p.ready = !p.ready; push(r); recheck(r); }
    else if (m.t === 's' && r.state === 'race') {
      const x = +m.x, y = +m.y, a = +m.a, q = +m.p;
      if ([x, y, a, q].every(Number.isFinite)) { p.prog = q; bc(r, { t: 's', id: p.id, x, y, a, p: q }, ws); }
    }
    else if (m.t === 'done' && r.state === 'race' && !p.done) {
      const time = Date.now() - r.t0;                        // temps mesuré par le serveur, pas par le client
      if (time < MIN_MS) return;                             // arrivée impossible : ignorée
      p.done = true;
      const best = Math.min(Math.max(0, +m.best || 0), time);
      r.results.push({ id: p.id, name: p.name, skin: p.skin, time, best });
      const bt = +m.bot; if (r.solo && Number.isFinite(bt) && bt > 0) r.results.push({ id: 'bot', name: 'Bot', skin: { c: 1, s: 1, g: 0 }, time: bt });
      if (!r.solo && !r.cut && !list(r).every(q => q.done)) {  // 1re arrivée : les autres ont CUT_MS pour finir
        r.cut = setTimeout(() => r.state === 'race' && closeRace(r), CUT_MS); bc(r, { t: 'cut', ms: CUT_MS });
      }
      recheck(r);
    }
    else if (m.t === 'again' && r.state === 'results') { p.again = true; push(r); recheck(r); }
    else if (m.t === 'chg' && r.state === 'ask') { p.chg = !!m.v; push(r); recheck(r); }
    else if (m.t === 'stop') { p.stop = !p.stop; push(r); recheck(r); }
  });
  ws.on('close', () => leave(ws));
});

// ping régulier (évite les coupures d'inactivité sur Render) + remise à zéro du compteur anti-flood
setInterval(() => wss.clients.forEach(c => { if (!c.alive) return c.terminate(); c.alive = false; c.ping(); }), 25000);
setInterval(() => wss.clients.forEach(c => c.n = 0), 1000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🏁 Course 3D ${VERSION} (par Wanby) — serveur lancé ! Adresses :`);
  for (const l of Object.values(os.networkInterfaces()))
    for (const i of l) if (i.family === 'IPv4' && !i.internal) console.log(`   http://${i.address}:${PORT}`);
});
