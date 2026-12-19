// End-to-end multiplayer test: the real relay (server/relay.js) and two clients (js/net.js) in one process.
// Each client runs its own game; a small bot per player sends commands through the relay. The relay clock runs
// SPEED× faster than real time so a few minutes of game take seconds. Checks:
//  - the relay's own desync check (hash every 50 turns) never fires
//  - the guest's connection is dropped once; it reconnects, rejoins with a snapshot from the host and goes on
//  - at the end both games, stopped at the same turn, have the same full-state hash
// Usage: node tools/netplay.js [game minutes] [seed]
import { startServer } from '../server/relay.js';
import { connect } from '../js/net.js';
import { newGame, serialize, canPlace, centerOf } from '../js/sim.js';
import { findNearestResource } from '../js/map.js';
import { UNITS } from '../js/config.js';
import { fnv } from '../js/det.js';

const minutes = +process.argv[2] || 4, seed = +process.argv[3] || 5;
const SPEED = 5, PORT = 8799, TURN_MS = 100 / SPEED;
const server = await startServer(PORT, { turnMs: TURN_MS });
const url = `ws://localhost:${PORT}`;
const ok = (c, m) => { console.log((c ? '✓ ' : '✗ FAIL ') + m); if (!c) process.exitCode = 1; };
let desyncs = 0;

function client(name) {
  const c = { name, runner: null, started: null, rejoined: 0, paused: 0 };
  c.net = connect(url, {
    onHosted: m => { c.code = m.code; },
    onStart: m => { if (c.runner) c.rejoined++; c.runner = m.runner; c.started && c.started(); },
    onDesync: m => { desyncs++; console.log(`  ${name}: DESYNC at turn ${m.turn}`, m.hashes); },
    onPaused: () => c.paused++,
    onError: m => console.log(`  ${name} error: ${m.msg}`),
  });
  return c;
}
// bot: decides from its own game, sends commands through the relay
function bot(c) {
  const s = c.runner.state, p = c.runner.p, send = cmd => c.net.cmd(cmd);
  const mine = s.ents.filter(e => e.owner === p && !e.dead), res = s.players[p].res;
  const tc = mine.find(e => e.type === 'towncenter'); if (!tc) return;
  const base = centerOf(tc), vills = mine.filter(e => e.type === 'villager');
  vills.filter(v => !v.task).forEach((v, k) => { const r = findNearestResource(s.map, base[0], base[1], ['wood', 'food', 'gold'][k % 3], 30); if (r) send({ t: 'gather', ids: [v.id], tx: r.tx, ty: r.ty }); });
  if (!tc.queue.length && vills.length < 12 && res.food >= 50) send({ t: 'train', bid: tc.id, unit: 'villager' });
  const pl = s.players[p];
  if (pl.popCap - pl.pop <= 2 && !mine.some(e => e.type === 'house' && !e.done) && res.wood >= 30) {
    for (let r = 3; r < 12; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = Math.floor(base[0]) + dx, y = Math.floor(base[1]) + dy;
      if (Math.max(Math.abs(dx), Math.abs(dy)) === r && canPlace(s, 'house', x, y, p, { gap: 1, needExplored: true })) { send({ t: 'place', type: 'house', tx: x, ty: y, ids: [vills[0].id] }); return; }
    }
  }
  const army = mine.filter(e => e.kind === 'u' && UNITS[e.type].military);
  if (army.length) send({ t: 'move', ids: army.map(a => a.id), x: base[0] + 3, y: base[1] + 3 });
}

const host = client('host'), guest = client('guest');
const startState = newGame(seed, { mp: true, goal: 'conquest' });
host.net.host(startState, 'test');
await new Promise(r => { const i = setInterval(() => { if (host.code) { clearInterval(i); r(); } }, 5); });
console.log(`room ${host.code} hosted; guest joining`);
await new Promise(r => { let n = 0; host.started = guest.started = () => { if (++n === 2) r(); }; guest.net.join(host.code, 'test'); });
ok(host.runner.p === 0 && guest.runner.p === 1, 'host is player 0, guest is player 1');
ok(fnv(serialize(host.runner.state)) === fnv(serialize(guest.runner.state)), 'both start from the same state');

// run: each client advances by real time × SPEED, bots think every 2 game seconds
const targetTurn = Math.round(minutes * 60 * 10);
let dropped = false, lastBot = [0, 0];
const t0 = Date.now();
await new Promise(resolve => {
  let last = Date.now();
  const loop = setInterval(() => {
    const now = Date.now(), dt = (now - last) / 1000 * SPEED; last = now;
    [host, guest].forEach((c, i) => {
      if (!c.runner) return;
      c.runner.advance(dt, 200);
      if (c.runner.state.time - lastBot[i] >= 2) { lastBot[i] = c.runner.state.time; bot(c); }
    });
    if (!dropped && guest.runner.next > targetTurn / 3) { dropped = true; console.log(`  dropping the guest's connection at turn ${guest.runner.next}`); guest.net.drop(); }
    if (host.runner.next >= targetTurn && guest.runner.next >= targetTurn) { clearInterval(loop); resolve(); }
  }, 4);
});
ok(guest.rejoined === 1, `guest reconnected and rejoined (${guest.rejoined}×, paused ${host.paused}× on the host side)`);
// bring both to exactly the same turn and compare
const stopAt = Math.max(host.runner.next, guest.runner.next) + 2;
await new Promise(r => { const i = setInterval(() => { for (const c of [host, guest]) while (c.runner.next < stopAt && c.runner.advance(1 / 60, 1)); if (host.runner.next >= stopAt && guest.runner.next >= stopAt) { clearInterval(i); r(); } }, 4); });
const hh = fnv(serialize(host.runner.state)), hg = fnv(serialize(guest.runner.state));
const s = host.runner.state, count = p => s.ents.filter(e => e.owner === p && !e.dead && e.kind === 'u').length;
ok(desyncs === 0, `no desync reported by the relay (${Math.floor(stopAt / 50)} hash checks)`);
ok(hh === hg, `same state at turn ${stopAt} (t=${(s.time / 60).toFixed(1)} min): ${hh} / ${hg} · units P0 ${count(0)}, P1 ${count(1)}`);
console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s real time`);
host.net.leave(); guest.net.leave();
setTimeout(() => { server.close(); process.exit(); }, 300);
