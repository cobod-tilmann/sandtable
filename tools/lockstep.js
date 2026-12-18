// Lockstep determinism test. Usage: node tools/lockstep.js [seed] [minutes]
// 1. Twin run: two separate games from the same seed, both sides played by the AI, stepped alternately tick by
//    tick (so module-level caches shared by both would show up). Every 30 s the full saved state of both is
//    hashed and compared.
// 2. Save/load continuity: game B is saved and loaded halfway (as a player joining late or resyncing would),
//    then both go on; their hashes must still match.
// 3. With a 4th argument 'sites': the map from the seed gets a castle with guards, a school of magic and a trade port
//    per side (mirrored), so guards, claiming, hauling, trading, healing and fireballs are covered too.
// Exit code 1 on the first mismatch, with the first differing part of the state.
import { newGame, update, serialize, deserialize } from '../js/sim.js';
import { aiUpdate } from '../js/ai.js';
import { SIM_TICK } from '../js/config.js';
import { fnv } from '../js/det.js';
import * as MF from '../js/mapfile.js';
import { MAP_W, MAP_H } from '../js/config.js';

const seed = +process.argv[2] || 7, minutes = +process.argv[3] || 10, withSites = process.argv[4] === 'sites';
const dt = SIM_TICK, ticks = Math.round(minutes * 60 / dt), every = Math.round(30 / dt);

// special sites near each base (mirrored), on free land; a port on the nearest shore if there is one
function sitesMap() {
  const m = MF.fromSeed(seed);
  const free = (tx, ty, n) => { for (let y = ty; y < ty + n; y++) for (let x = tx; x < tx + n; x++) { const i = y * MAP_W + x; if (x < 1 || y < 1 || x >= MAP_W - 1 || y >= MAP_H - 1 || m.terrain[i] || m.res[i]) return false; } return !m.buildings.some(b => Math.abs(b.tx - tx) < 5 && Math.abs(b.ty - ty) < 5); };
  const near = (cx, cy, n, test = free) => { for (let r = 0; r < 20; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (test(cx + dx, cy + dy, n)) return [cx + dx, cy + dy]; return null; };
  const mid = [MAP_W / 2, MAP_H / 2];
  for (const [type, k, opts] of [['castle', 0.12, { guards: 2, stock: 'small' }], ['magicschool', 0.6]]) {
    const at = near(Math.round(mid[0] + (m.bases[0].tx - mid[0]) * k), Math.round(mid[1] + (m.bases[0].ty - mid[1]) * k), 3);
    if (!at) continue;
    m.buildings.push({ type, owner: -1, tx: at[0], ty: at[1], ...(opts ? { opts } : {}) });
    m.buildings.push({ type, owner: -1, tx: MAP_W - 3 - at[0], ty: MAP_H - 3 - at[1], ...(opts ? { opts } : {}) });
  }
  const port = near(mid[0], mid[1], 2, (x, y, n) => free(x, y, n) && MF.atShore(m, x, y, n));
  if (port) m.buildings.push({ type: 'tradeport', owner: -1, tx: port[0], ty: port[1] }, { type: 'tradeport', owner: -1, tx: MAP_W - 2 - port[0], ty: MAP_H - 2 - port[1] });
  return m;
}
const mapData = withSites ? sitesMap() : null;
if (mapData) console.log('special sites:', mapData.buildings.map(b => `${b.type}@${b.tx},${b.ty}`).join(' '), '| map problems:', MF.problems(mapData).join('; ') || 'none');
function game() { const s = mapData ? newGame(undefined, { aiMode: 'aggressive', mapData: JSON.parse(JSON.stringify(mapData)) }) : newGame(seed, { aiMode: 'aggressive' }); return { s, ai: [null, null] }; }
function step(g) {
  for (let p = 0; p < 2; p++) { g.s.ai = g.ai[p]; aiUpdate(g.s, p, dt); g.ai[p] = g.s.ai; }
  update(g.s, dt);
}
// the AI memory lives outside the state in this two-AI setup: hash it too
const snap = g => JSON.stringify({ state: JSON.parse(serialize(g.s)), ai: g.ai });

function firstDiff(a, b) {
  const A = JSON.parse(a), B = JSON.parse(b);
  const walk = (x, y, path) => {
    if (typeof x !== typeof y) return path + ` (${typeof x} vs ${typeof y})`;
    if (x && typeof x === 'object') {
      const keys = new Set([...Object.keys(x), ...Object.keys(y || {})]);
      for (const k of keys) { const r = walk(x[k], y ? y[k] : undefined, path + '.' + k); if (r) return r; }
      return null;
    }
    return x === y || (Number.isNaN(x) && Number.isNaN(y)) ? null : `${path}: ${JSON.stringify(x)} vs ${JSON.stringify(y)}`;
  };
  return walk(A, B, '');
}

let A = game(), B = game(), reloaded = false;
const t0 = Date.now();
for (let i = 1; i <= ticks; i++) {
  step(A); step(B);
  if (!reloaded && i === Math.floor(ticks / 2)) {
    const ai = B.ai;
    B = { s: deserialize(serialize(B.s)), ai: JSON.parse(JSON.stringify(ai)) };
    reloaded = true;
    console.log(`t=${(A.s.time / 60).toFixed(1)}m game B saved and loaded`);
  }
  if (i % every === 0 || i === ticks) {
    const a = snap(A), b = snap(B);
    const ha = fnv(a), hb = fnv(b);
    if (ha !== hb) {
      console.log(`✗ DESYNC at t=${(A.s.time / 60).toFixed(2)}m (tick ${i}${reloaded ? ', after the reload' : ''}): ${ha} vs ${hb}`);
      console.log('  first difference:', firstDiff(a, b));
      process.exit(1);
    }
    if (i % (every * 4) === 0 || i === ticks) console.log(`t=${(A.s.time / 60).toFixed(1)}m hash ${ha} ✓ (${A.s.ents.filter(e => !e.dead).length} entities, ${(a.length / 1024).toFixed(0)} kB state)`);
  }
}
console.log(`✓ seed ${seed}${withSites ? ' + special sites (' + ['castle', 'magicschool', 'tradeport'].map(t => t + ' ' + A.s.ents.filter(e => e.type === t && e.owner >= 0).length + ' claimed').join(', ') + `, magic units made: ${A.s.nextId && A.s.ents.filter(e => e.type === 'mage' || e.type === 'wizard').length} alive)` : ''}: ${minutes} min (${ticks} ticks of ${dt.toFixed(4)} s) identical in both games, incl. save/load halfway · ${Date.now() - t0} ms`);
