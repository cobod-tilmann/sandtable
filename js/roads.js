// Roads and trodden paths.
// Units walk at ROAD.offroad speed on open ground and at full speed on roads.
// Ground that is walked on a lot wears into a visible dirt path (cosmetic only)
// and grows back slowly when nobody uses it.
import { MAP_W, MAP_H, ROAD } from './config.js';
import { passable } from './map.js';
import { computeTerritory } from './economy.js';
import { record } from './stats.js';

const N = MAP_W * MAP_H;
const WEAR_STEP = 10;     // wear added per unit or cart entering a tile (255 = fully worn)
const WEAR_DECAY = 6;     // seconds per point of wear that grows back

export const wearLevel = w => w >> 5;   // 0..7, what the renderer shows

export function ensureRoadLayers(map) {
  if (!map.road || map.road.length !== N) map.road = new Uint8Array(N);
  if (!map.wear || map.wear.length !== N) map.wear = new Uint8Array(N);
}

// speed factor for something standing at world position (x,y)
export function speedAt(map, x, y) {
  const tx = Math.floor(x), ty = Math.floor(y);
  if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return 1;
  const i = ty * MAP_W + tx;
  return map.road[i] || map.terrain[i] === 1 ? 1 : ROAD.offroad; // boats on water are not slowed
}

// pathfinding cost factor for stepping onto tile i
export const stepCost = (map, i) => (map.road[i] ? 1 : 1 / ROAD.offroad);

// called when a unit or cart moves; wears the tile it just entered
export function tread(state, o) {
  const tx = Math.floor(o.x), ty = Math.floor(o.y);
  if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return;
  const i = ty * MAP_W + tx;
  if (o.wt === i) return;
  o.wt = i;
  const m = state.map;
  if (m.road[i] || m.terrain[i] !== 0 || m.occ[i]) return;
  const before = wearLevel(m.wear[i]);
  m.wear[i] = Math.min(255, m.wear[i] + WEAR_STEP);
  if (wearLevel(m.wear[i]) !== before) state.dirtyTiles.push(i);
}

// worn ground slowly grows back
export function updateWear(state, dt) {
  state.wearT = (state.wearT || 0) + dt;
  if (state.wearT < WEAR_DECAY) return;
  state.wearT -= WEAR_DECAY;
  const w = state.map.wear;
  for (let i = 0; i < N; i++) {
    if (!w[i]) continue;
    const before = wearLevel(w[i]);
    w[i]--;
    if (wearLevel(w[i]) !== before) state.dirtyTiles.push(i);
  }
}

function ownsTile(state, owner, i) {
  if (state.noTerritory) return true;
  if (state.territoryDirty || !state.territory) computeTerritory(state);
  return state.territory[i] === owner;
}

// a road can go on open ground (no building, tree or deposit) inside own territory
export function roadProblem(state, owner, x, y) {
  if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return 'blocked';
  const i = y * MAP_W + x;
  if (!passable(state.map, x, y) || state.map.occ[i]) return 'blocked';
  if (!ownsTile(state, owner, i)) return 'territory';
  return null;
}

/**
 * Cheapest 4-direction road from tile a to tile b inside own territory.
 * Existing road tiles are reused (nearly free), so a new road joins the network.
 * Returns { tiles: [[x,y]...], newTiles, problem }.
 */
// tiles ordered but not paved yet (a villager lays them)
export const roadJobs = state => state.roadJobs || (state.roadJobs = []);
export const pendingRoad = (state, i) => roadJobs(state).some(j => j.i === i);

export function planRoad(state, owner, a, b) {
  const m = state.map;
  const pend = new Set(roadJobs(state).filter(j => j.owner === owner).map(j => j.i));
  const has = i => m.road[i] || pend.has(i);
  const ok = i => has(i) || !roadProblem(state, owner, i % MAP_W, (i / MAP_W) | 0);
  const s = a[1] * MAP_W + a[0], t = b[1] * MAP_W + b[0];
  if (!ok(s)) return { problem: roadProblem(state, owner, a[0], a[1]) };
  if (!ok(t)) return { problem: roadProblem(state, owner, b[0], b[1]) };
  const dist = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  dist[s] = 0;
  const open = [s];
  while (open.length) {
    // small maps: a linear scan for the cheapest open tile is fast enough
    let bi = 0; for (let k = 1; k < open.length; k++) if (dist[open[k]] < dist[open[bi]]) bi = k;
    const cur = open[bi]; open[bi] = open[open.length - 1]; open.pop();
    if (done[cur]) continue;
    done[cur] = 1;
    if (cur === t) break;
    const cx = cur % MAP_W, cy = (cur / MAP_W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= MAP_W || ny >= MAP_H) continue;
      const n = ny * MAP_W + nx;
      if (done[n] || !ok(n)) continue;
      // reuse roads; small penalty for turning keeps roads straight
      const turn = came[cur] >= 0 && (cur - came[cur]) !== (n - cur) ? 0.3 : 0;
      const d = dist[cur] + (has(n) ? 0.1 : 1) + turn;
      if (d < dist[n]) { dist[n] = d; came[n] = cur; open.push(n); }
    }
  }
  if (!done[t]) return { problem: 'unreachable' };
  const tiles = [];
  for (let n = t; n !== -1; n = came[n]) tiles.push([n % MAP_W, (n / MAP_W) | 0]);
  tiles.reverse();
  return { tiles, newTiles: tiles.filter(([x, y]) => !has(y * MAP_W + x)).length };
}

export const roadCost = n => Object.fromEntries(Object.entries(ROAD.cost).map(([k, v]) => [k, v * n]));

function dirtyAround(state, x, y) {
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const nx = x + dx, ny = y + dy;
    if (nx >= 0 && ny >= 0 && nx < MAP_W && ny < MAP_H) state.dirtyTiles.push(ny * MAP_W + nx);
  }
}

// orders the planned tiles that are still free and affordable (paid now, a villager lays them
// in this order); returns how many were ordered
export function buildRoad(state, owner, tiles) {
  const pl = state.players[owner], m = state.map, jobs = roadJobs(state);
  let n = 0;
  for (const [x, y] of tiles) {
    const i = y * MAP_W + x;
    if (m.road[i] || pendingRoad(state, i) || roadProblem(state, owner, x, y)) continue;
    if (Object.entries(ROAD.cost).some(([k, v]) => (pl.res[k] || 0) < v)) break;
    for (const [k, v] of Object.entries(ROAD.cost)) { pl.res[k] -= v; record(state, owner, 'used', k, v, 'Roads'); }
    jobs.push({ i, owner, t: 0 }); n++;
  }
  return n;
}

// a villager finished paving tile i (returns false if the tile can no longer take a road: refunded)
export function layRoad(state, job) {
  const jobs = roadJobs(state), k = jobs.indexOf(job);
  if (k >= 0) jobs.splice(k, 1);
  const x = job.i % MAP_W, y = (job.i / MAP_W) | 0, m = state.map;
  if (m.road[job.i] || roadProblem(state, job.owner, x, y)) {
    for (const [r, v] of Object.entries(ROAD.cost)) state.players[job.owner].res[r] += v;
    return false;
  }
  m.road[job.i] = 1 + job.owner; m.wear[job.i] = 0;
  dirtyAround(state, x, y);
  return true;
}

// cancel an ordered tile that isn't paved yet: full refund
export function cancelRoadJob(state, owner, x, y) {
  const jobs = roadJobs(state), k = jobs.findIndex(j => j.i === y * MAP_W + x && j.owner === owner);
  if (k < 0) return false;
  jobs.splice(k, 1);
  for (const [r, v] of Object.entries(ROAD.cost)) state.players[owner].res[r] += v;
  return true;
}

export function removeRoad(state, owner, x, y) {
  const i = y * MAP_W + x, m = state.map;
  if (!m.road[i]) return false;
  if (!state.noTerritory && m.road[i] !== 1 + owner && ownsTile(state, 1 - owner, i)) return false;
  m.road[i] = 0;
  for (const [k, v] of Object.entries(ROAD.refund)) state.players[owner].res[k] += v;
  dirtyAround(state, x, y);
  return true;
}

// a building placed over a road replaces it
export function clearRoadUnder(state, b) {
  for (let y = b.ty; y < b.ty + b.size; y++) for (let x = b.tx; x < b.tx + b.size; x++) {
    const i = y * MAP_W + x;
    if (state.map.road[i]) { state.map.road[i] = 0; dirtyAround(state, x, y); }
    if (state.map.wear[i]) { state.map.wear[i] = 0; state.dirtyTiles.push(i); }
  }
}

// AI: pave its most trodden ground, a few tiles at a time
export function aiPave(state, owner, maxTiles = 4) {
  const pl = state.players[owner], m = state.map;
  const reserve = Object.entries(ROAD.cost).every(([k, v]) => (pl.res[k] || 0) >= v * maxTiles + 80);
  if (!reserve) return 0;
  const cand = [];
  for (let i = 0; i < N; i++) if (m.wear[i] >= 160 && !m.road[i]) cand.push(i);
  cand.sort((a, b) => m.wear[b] - m.wear[a]);
  const tiles = cand.slice(0, maxTiles * 3).map(i => [i % MAP_W, (i / MAP_W) | 0]).filter(([x, y]) => !roadProblem(state, owner, x, y)).slice(0, maxTiles);
  return buildRoad(state, owner, tiles);
}
