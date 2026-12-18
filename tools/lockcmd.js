// Lockstep with commands. Usage: node tools/lockcmd.js [seed] [minutes]
// Player 0 is a small scripted bot that only acts through command objects (js/commands.js), player 1 is the AI.
// The bot decides from game A; every command is turned into JSON and back (as if sent over the network) and
// runs on game A and game B DELAY ticks later, at the same tick on both – like lockstep turns. Game B is also
// saved and loaded once on the way. The full state hashes of both games must stay equal.
import { newGame, update, serialize, deserialize, canPlace, centerOf } from '../js/sim.js';
import { aiUpdate } from '../js/ai.js';
import { apply } from '../js/commands.js';
import { SIM_TICK, UNITS } from '../js/config.js';
import { findNearestResource } from '../js/map.js';
import { fnv } from '../js/det.js';

const seed = +process.argv[2] || 5, minutes = +process.argv[3] || 12;
const DELAY = 6;                                   // ticks between deciding a command and running it (~100 ms)
const ticks = Math.round(minutes * 60 / SIM_TICK);
const mk = () => ({ s: newGame(seed, { aiMode: 'aggressive' }) });
let A = mk(), B = mk();
const pending = [];                                // { at, json }
const sent = { n: 0, kinds: {} };
const send = (tick, cmd) => { pending.push({ at: tick + DELAY, json: JSON.stringify({ p: 0, ...cmd }) }); sent.n++; sent.kinds[cmd.t] = (sent.kinds[cmd.t] || 0) + 1; };

function spot(s, type, near) {
  for (let r = 3; r < 16; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
    const x = Math.floor(near[0]) + dx, y = Math.floor(near[1]) + dy;
    if (canPlace(s, type, x, y, 0, { gap: 1 })) return [x, y];
  }
  return null;
}
// the bot: looks at game A, sends commands
function bot(s, tick) {
  const mine = s.ents.filter(e => e.owner === 0 && !e.dead), res = s.players[0].res;
  const tc = mine.find(e => e.type === 'towncenter'); if (!tc) return;
  const base = centerOf(tc), vills = mine.filter(e => e.type === 'villager');
  const has = t => mine.filter(e => e.type === t);
  vills.filter(v => !v.task).forEach((v, k) => {
    const r = findNearestResource(s.map, base[0], base[1], ['wood', 'food', 'wood', 'gold'][k % 4], 30);
    if (r) send(tick, { t: 'gather', ids: [v.id], tx: r.tx, ty: r.ty });
  });
  if (!tc.queue.length && vills.length < 16 && res.food >= 50) send(tick, { t: 'train', bid: tc.id, unit: 'villager' });
  const pl = s.players[0];
  const want = pl.popCap - pl.pop <= 2 && !has('house').some(h => !h.done) ? 'house'
    : vills.length >= 8 && !has('barracks').length ? 'barracks' : vills.length >= 10 && has('farm').length < 3 ? 'farm' : null;
  if (want && vills.length) { const p = spot(s, want, base); if (p) send(tick, { t: 'place', type: want, tx: p[0], ty: p[1], ids: [vills[vills.length - 1].id] }); }
  for (const b of has('barracks').filter(b => b.done && b.queue.length < 2)) if (res.food >= 60 && res.gold >= 20) send(tick, { t: 'train', bid: b.id, unit: 'swordsman' });
  const army = mine.filter(e => e.kind === 'u' && UNITS[e.type].military);
  if (s.time > 7 * 60 && army.length >= 3 && army.every(a => !a.task)) {
    const etc = s.ents.find(e => e.type === 'towncenter' && e.owner === 1 && !e.dead);
    if (etc) send(tick, { t: 'move', ids: army.map(a => a.id), x: centerOf(etc)[0], y: centerOf(etc)[1], amove: true });
  }
  const bk = has('barracks').find(b => b.done && !b.rally);
  if (bk) send(tick, { t: 'rally', bid: bk.id, rally: { x: base[0] + 4, y: base[1] + 4 } });
}

const t0 = Date.now();
for (let tick = 1; tick <= ticks; tick++) {
  if (tick % 120 === 0) bot(A.s, tick);              // the bot thinks every 2 s
  for (const g of [A, B]) {
    for (const c of pending) if (c.at === tick) apply(g.s, JSON.parse(c.json));
    aiUpdate(g.s, 1, SIM_TICK);
    update(g.s, SIM_TICK);
  }
  while (pending.length && pending[0].at <= tick) pending.shift();
  if (tick === Math.floor(ticks / 3)) { B.s = deserialize(serialize(B.s)); console.log(`t=${(A.s.time / 60).toFixed(1)}m game B saved and loaded`); }
  if (tick % 1800 === 0 || tick === ticks || A.s.winner >= 0) {
    const ha = fnv(serialize(A.s)), hb = fnv(serialize(B.s));
    if (ha !== hb) { console.log(`✗ DESYNC at t=${(A.s.time / 60).toFixed(2)}m: ${ha} vs ${hb}`); process.exit(1); }
    console.log(`t=${(A.s.time / 60).toFixed(1)}m hash ${ha} ✓ · bot: ${A.s.ents.filter(e => e.owner === 0 && !e.dead && e.kind === 'u').length} units, ${A.s.ents.filter(e => e.owner === 0 && !e.dead && e.kind === 'b').length} buildings`);
    if (A.s.winner >= 0) { console.log('winner', A.s.winner); break; }
  }
}
console.log(`✓ seed ${seed}: ${sent.n} commands (${Object.entries(sent.kinds).map(([k, v]) => k + ' ' + v).join(', ')}) ran identically on both games · ${Date.now() - t0} ms`);
