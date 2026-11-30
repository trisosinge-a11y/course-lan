const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 3000;
const COLORS = ['#e63946', '#f4a261', '#2a9d8f', '#4cc9f0', '#b5179e', '#ffd166', '#90be6d', '#f8f9fa'];

const server = http.createServer((req, res) => {
  fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
    res.writeHead(err ? 500 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(err ? 'Erreur' : data);
  });
});
const wss = new WebSocketServer({ server });
const players = new Map(); // ws -> {id,name,color,slot}
let nextId = 1, results = [];

const send = (ws, o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
const all = (o, except) => wss.clients.forEach(c => c !== except && send(c, o));
const roster = () => [...players.values()];

wss.on('connection', ws => {
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const me = players.get(ws);
    if (m.t === 'join') {
      const used = new Set(roster().map(p => p.slot));
      let slot = 0; while (used.has(slot)) slot++;
      if (slot >= 8) return send(ws, { t: 'full' });
      const p = { id: nextId++, name: String(m.name || 'Pilote').slice(0, 12), color: COLORS[slot], slot };
      players.set(ws, p);
      send(ws, { t: 'welcome', me: p });
      all({ t: 'roster', list: roster() }); send(ws, { t: 'roster', list: roster() });
    } else if (!me) return;
    else if (m.t === 's') all({ t: 's', id: me.id, x: m.x, y: m.y, a: m.a, p: m.p }, ws);
    else if (m.t === 'start') {
      if (players.size < 2) return;
      results = [];
      all({ t: 'reset' }); send(ws, { t: 'reset' });
      [3, 2, 1].forEach((n, i) => setTimeout(() => { all({ t: 'count', n }); send(ws, { t: 'count', n }); }, i * 1000));
      setTimeout(() => { all({ t: 'go' }); send(ws, { t: 'go' }); }, 3000);
    } else if (m.t === 'done') {
      results.push({ name: me.name, color: me.color, time: m.time });
      all({ t: 'results', results }); send(ws, { t: 'results', results });
    }
  });
  ws.on('close', () => {
    const p = players.get(ws); players.delete(ws);
    if (p) all({ t: 'left', id: p.id }), all({ t: 'roster', list: roster() });
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n🏁 Serveur lancé ! Ouvrez cette adresse sur chaque appareil (même Wi-Fi) :');
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list) if (i.family === 'IPv4' && !i.internal) console.log(`   http://${i.address}:${PORT}`);
  console.log();
});
