// Sandtable relay server – lockstep multiplayer for two players.
//
// The server never runs the game. It keeps rooms (4-letter invite codes) and is the clock: every TURN_MS it
// sends both players one numbered "turn" with every command it received since the last one. Both games run
// turn n at the same simulation tick (n × TURN_TICKS), so they stay identical. The host's start state is sent
// to the guest, so both start from the same game whatever map generator version they have.
//
// Messages are JSON. Client → server:
//   { t:'host', version, state }          create a room; state = serialized start state (player 0 = host)
//   { t:'join', code, version }           join a room as player 1
//   { t:'rejoin', code, p, token }        come back after a dropped connection
//   { t:'cmd', cmd }                      a game command (js/commands.js); the server adds p
//   { t:'hash', turn, h }                 state hash after a turn (desync check)
//   { t:'snapshot', turn, state }         answer to snapshotReq (for a player who rejoins)
//   { t:'ping', id }                      round-trip time
//   { t:'leave' }
// Server → client:
//   { t:'hosted', code, p:0, token }      room made, waiting for the guest
//   { t:'start', p, token, state, turn, turnTicks, turns:[...] }   start (or restart after rejoin) from this state at turn
//   { t:'turn', n, cmds:[{p, ...}] }      one turn
//   { t:'paused', reason } / { t:'resumed' }
//   { t:'snapshotReq', turn }             send your state as it is after running turn `turn`
//   { t:'desync', turn, hashes }          the two games differ
//   { t:'pong', id } · { t:'error', msg } · { t:'left' }
//
// Usage: PORT=8787 node relay.js   (behind nginx/caddy for wss:// in production)
import { WebSocketServer } from 'ws';
import { randomBytes } from 'node:crypto';
import http from 'node:http';

const PORT = +process.env.PORT || 8787;
let TURN_MS = 100;                   // one turn every 100 ms … (tests may run the clock faster)
const TURN_TICKS = 6;         // … = 6 simulation ticks of 1/60 s
const HASH_EVERY = 50;               // clients send a hash every 50 turns (5 s)
const ROOM_IDLE_MS = 10 * 60 * 1000; // a room with nobody connected is dropped after 10 min
const MAX_MSG = 4 * 1024 * 1024;     // start states are ~0.1–1 MB
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O (look like 1/0)

const rooms = new Map();             // code → room
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function newCode() {
  for (;;) {
    const b = randomBytes(4);
    const code = Array.from(b, x => CODE_CHARS[x % CODE_CHARS.length]).join('');
    if (!rooms.has(code)) return code;
  }
}
const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
const both = (room, msg) => { const s = JSON.stringify(msg); for (const pl of room.players) if (pl && pl.ws && pl.ws.readyState === 1) pl.ws.send(s); };

function startTurns(room) {
  if (room.timer) return;
  room.timer = setInterval(() => {
    const n = room.turn++;
    const t = { t: 'turn', n, cmds: room.pending };
    room.pending = [];
    room.log.push(t);
    both(room, t);
  }, TURN_MS);
}
function stopTurns(room) { clearInterval(room.timer); room.timer = null; }

function allConnected(room) { return room.players.every(pl => pl && pl.ws && pl.ws.readyState === 1 && pl.ready); }

function onMessage(ws, msg) {
  const room = ws.room && rooms.get(ws.room);
  switch (msg.t) {
    case 'ping': return send(ws, { t: 'pong', id: msg.id });
    case 'host': {
      if (typeof msg.state !== 'string') return send(ws, { t: 'error', msg: 'No start state' });
      const code = newCode(), token = randomBytes(8).toString('hex');
      rooms.set(code, { code, version: msg.version, start: msg.state, startTurn: 0, turn: 0, pending: [], log: [], hashes: new Map(),
        players: [{ ws, token, ready: true }, null], timer: null, idleSince: 0, created: Date.now() });
      ws.room = code; ws.p = 0;
      log(`room ${code} hosted (${(msg.state.length / 1024).toFixed(0)} kB start state, ${msg.version})`);
      return send(ws, { t: 'hosted', code, p: 0, token });
    }
    case 'join': {
      const r = rooms.get(String(msg.code || '').toUpperCase().trim());
      if (!r) return send(ws, { t: 'error', msg: 'No game with that code' });
      if (r.players[1]) return send(ws, { t: 'error', msg: 'That game already has two players' });
      if (r.version !== msg.version) return send(ws, { t: 'error', msg: `Different game versions (host ${r.version}, you ${msg.version}) – both reopen the app to update` });
      const token = randomBytes(8).toString('hex');
      r.players[1] = { ws, token, ready: true };
      ws.room = r.code; ws.p = 1;
      log(`room ${r.code}: guest joined, starting`);
      for (const p of [0, 1]) send(r.players[p].ws, { t: 'start', p, token: r.players[p].token, state: r.start, turn: 0, turnTicks: TURN_TICKS, hashEvery: HASH_EVERY, turns: [] });
      return startTurns(r);
    }
    case 'rejoin': {
      const r = rooms.get(String(msg.code || '').toUpperCase());
      const pl = r && r.players[msg.p];
      if (!pl || pl.token !== msg.token) return send(ws, { t: 'error', msg: 'Can\'t rejoin that game' });
      if (pl.ws && pl.ws !== ws) try { pl.ws.terminate(); } catch (e) { /* ignore */ }
      pl.ws = ws; pl.ready = false; ws.room = r.code; ws.p = msg.p;
      const other = r.players[1 - msg.p];
      log(`room ${r.code}: player ${msg.p} rejoining`);
      if (!other || !other.ws || other.ws.readyState !== 1) {
        // nobody to take a snapshot from: restart from the last snapshot we have and the turn log after it
        pl.ready = true;
        send(ws, { t: 'start', p: msg.p, token: pl.token, state: r.start, turn: r.startTurn, turnTicks: TURN_TICKS, hashEvery: HASH_EVERY, turns: r.log.filter(t => t.n >= r.startTurn) });
        return;
      }
      // the turns stop; the other player sends its state as it is after the last turn sent
      stopTurns(r);
      r.awaitSnapshot = { turn: r.turn - 1, for: msg.p };
      return send(other.ws, { t: 'snapshotReq', turn: r.turn - 1 });
    }
    case 'snapshot': {
      if (!room || !room.awaitSnapshot || msg.turn !== room.awaitSnapshot.turn || typeof msg.state !== 'string') return;
      const p = room.awaitSnapshot.for, pl = room.players[p];
      room.start = msg.state; room.startTurn = msg.turn + 1;
      room.log = room.log.filter(t => t.n > msg.turn);
      room.awaitSnapshot = null;
      pl.ready = true;
      send(pl.ws, { t: 'start', p, token: pl.token, state: msg.state, turn: msg.turn + 1, turnTicks: TURN_TICKS, hashEvery: HASH_EVERY, turns: [] });
      log(`room ${room.code}: player ${p} back (snapshot after turn ${msg.turn}, ${(msg.state.length / 1024).toFixed(0)} kB)`);
      if (allConnected(room)) { both(room, { t: 'resumed' }); startTurns(room); }
      return;
    }
    case 'cmd': {
      if (!room || !room.timer || !msg.cmd || typeof msg.cmd.t !== 'string') return;
      room.pending.push({ ...msg.cmd, p: ws.p });   // the sender's seat, whatever the client claims
      return;
    }
    case 'hash': {
      if (!room || !Number.isInteger(msg.turn)) return;
      const h = room.hashes.get(msg.turn) || [null, null];
      h[ws.p] = String(msg.h);
      room.hashes.set(msg.turn, h);
      if (h[0] && h[1]) {
        room.hashes.delete(msg.turn);
        if (h[0] !== h[1]) { log(`room ${room.code}: DESYNC at turn ${msg.turn} (${h[0]} vs ${h[1]})`); both(room, { t: 'desync', turn: msg.turn, hashes: h }); }
      }
      // keep the turn log short: only what a rejoining player could need since the last snapshot
      if (room.log.length > 6000) { room.log.splice(0, room.log.length - 6000); }
      return;
    }
    case 'leave': {
      if (!room) return;
      log(`room ${room.code}: player ${ws.p} left`);
      stopTurns(room);
      both(room, { t: 'left', p: ws.p });
      rooms.delete(room.code);
      return;
    }
  }
}

function onClose(ws) {
  const room = ws.room && rooms.get(ws.room);
  if (!room) return;
  const pl = room.players[ws.p];
  if (pl && pl.ws === ws) {
    pl.ready = false;
    log(`room ${room.code}: player ${ws.p} disconnected`);
    if (room.timer) { stopTurns(room); both(room, { t: 'paused', reason: 'disconnected', p: ws.p }); }
    if (!room.players[1]) { rooms.delete(room.code); log(`room ${room.code}: closed (host left before anyone joined)`); }
  }
}

// drop rooms nobody is connected to
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    const anyone = r.players.some(pl => pl && pl.ws && pl.ws.readyState === 1);
    if (anyone) { r.idleSince = 0; continue; }
    if (!r.idleSince) r.idleSince = now;
    else if (now - r.idleSince > ROOM_IDLE_MS) { stopTurns(r); rooms.delete(code); log(`room ${code}: dropped (idle)`); }
  }
}, 30000).unref();

export function startServer(port = PORT, { turnMs } = {}) {
  if (turnMs) TURN_MS = turnMs;
  const server = http.createServer((req, res) => {
    // health check (and a hint for anyone opening the URL in a browser)
    res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
    res.end(`Sandtable relay · ${rooms.size} room(s)\n`);
  });
  const wss = new WebSocketServer({ server, maxPayload: MAX_MSG });
  wss.on('connection', ws => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', data => { let msg; try { msg = JSON.parse(data); } catch (e) { return; } try { onMessage(ws, msg); } catch (e) { log('error', e); } });
    ws.on('close', () => onClose(ws));
  });
  // detect dead connections (phone locked, Wi-Fi lost) within ~20 s
  setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); } }, 10000).unref();
  return new Promise(res => server.listen(port, () => { log(`Sandtable relay listening on :${port}`); res(server); }));
}

if (import.meta.url === `file://${process.argv[1]}`) startServer();
