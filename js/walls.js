// Walls and gates: palisades (any villager builds them), stone walls (only a Mason builds them),
// gates of 1–3 touching tiles with a switchable mode and a post of up to 4 military units.
// Runs inside sim.update(); no DOM access.
import { BUILDINGS, UNITS, GATE, WALL_UPGRADE, MAP_W, MAP_H, INTERACT, NEUTRAL } from './config.js';
import { idx, inBounds, passable, ownGate, GATE_SHUT } from './map.js';
import { findPath } from './path.js';
import { computeTerritory } from './economy.js';
import { get, approach, centerOf, rectOf, distToRect, addBuilding, removeBuilding, pay, canAfford, nearestFreeTile, shoot, atPeace, endJob, units, clearQueues, REPAIR_COST_FACTOR as REPAIR_COST } from './sim.js';
import { record } from './stats.js';

const N = MAP_W * MAP_H;
const def = b => BUILDINGS[b.type];
export const isWall = b => !!(b && b.kind === 'b' && !b.dead && BUILDINGS[b.type].wall);
export const isGate = b => !!(b && b.kind === 'b' && !b.dead && BUILDINGS[b.type].gate);
const at = (state, x, y) => inBounds(x, y) ? state.byId.get(state.map.occ[idx(x, y)]) : null;
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// ---------- gates ----------
// all gate tiles touching this one (same owner): they form one gate
export function gateGroup(state, b) {
  const out = [b], seen = new Set([b.id]);
  for (let k = 0; k < out.length; k++) for (const [dx, dy] of N4) {
    const o = at(state, out[k].tx + dx, out[k].ty + dy);
    if (isGate(o) && o.owner === b.owner && !seen.has(o.id)) { seen.add(o.id); out.push(o); }
  }
  return out.sort((a, c) => a.id - c.id);
}
// a set of tiles makes a valid gate: at most GATE.maxWidth, in one straight line
const validGate = tiles => tiles.length <= GATE.maxWidth && (tiles.every(t => t[1] === tiles[0][1]) || tiles.every(t => t[0] === tiles[0][0]));
// the gate tiles that would touch (x,y) plus that tile, as [x,y]
function gateTilesWith(state, owner, x, y, extra = new Set()) {
  const out = [[x, y]], seen = new Set([y * MAP_W + x]);
  for (let k = 0; k < out.length; k++) for (const [dx, dy] of N4) {
    const nx = out[k][0] + dx, ny = out[k][1] + dy, i = ny * MAP_W + nx;
    if (!inBounds(nx, ny) || seen.has(i)) continue;
    const o = at(state, nx, ny);
    if ((isGate(o) && o.owner === owner) || extra.has(i)) { seen.add(i); out.push([nx, ny]); }
  }
  return out;
}

export function setGateMode(state, bid, mode) {
  const b = get(state, bid);
  if (!isGate(b)) return;
  for (const t of gateGroup(state, b)) t.mode = mode;
}
// update the gate layer for one tile (owner + shut flag)
export function refreshGate(state, b) {
  const i = idx(b.tx, b.ty);
  state.map.gate[i] = b.dead || b.owner < 0 ? 0 : (1 + b.owner) | (b.shut ? GATE_SHUT : 0);
}

// units posted to a gate (also while out fighting)
const postTask = u => u.task && (u.task.k === 'post' ? u.task : u.task.k === 'attack' && u.task.resume && u.task.resume.k === 'post' ? u.task.resume : null);
export const isPostedAt = (u, gateId) => { const t = postTask(u); return !!t && t.ids.includes(gateId); };
export function postedTo(state, group) {
  const ids = new Set(group.map(g => g.id));
  return state.ents.filter(u => u.kind === 'u' && !u.dead && postTask(u) && postTask(u).ids.some(id => ids.has(id))).sort((a, c) => a.id - c.id);
}

// Assign military units to a gate (up to GATE.posts per gate). Returns how many didn't fit.
export function cmdPost(state, ids, gateId) {
  const b = get(state, gateId);
  if (!isGate(b)) return ids.length;
  const group = gateGroup(state, b);
  let free = GATE.posts - postedTo(state, group).length, left = 0;
  for (const u of clearQueues(units(state, ids))) {
    if (!UNITS[u.type].military || u.owner !== b.owner) continue;
    if (isPostedAt(u, b.id) || isPostedAt(u, group[0].id)) continue;
    if (free <= 0) { left++; continue; }
    u.task = { k: 'post', ids: group.map(g => g.id) }; u.path = null; free--;
  }
  return left;
}

// Where a posted unit stands: ranged ones on the wall next to the gate (if there is wall),
// melee ones on the inside of the gate.
function postSpots(state, group, owner) {
  const horiz = group.length > 1 ? group[0].ty === group[1].ty : (isWall(at(state, group[0].tx - 1, group[0].ty)) || isWall(at(state, group[0].tx + 1, group[0].ty))) || !(isWall(at(state, group[0].tx, group[0].ty - 1)) || isWall(at(state, group[0].tx, group[0].ty + 1)));
  const along = horiz ? [1, 0] : [0, 1], perp = horiz ? [0, 1] : [1, 0];
  const tiles = group.map(g => [g.tx, g.ty]).sort((a, c) => (a[0] + a[1]) - (c[0] + c[1]));
  // inside = the side in own territory, or nearer to an own Town Center
  if (state.territoryDirty || !state.territory) computeTerritory(state);
  const tc = state.ents.find(e => e.type === 'towncenter' && e.owner === owner && !e.dead);
  const mid = tiles[Math.floor(tiles.length / 2)];
  const score = s => {
    const x = mid[0] + perp[0] * s, y = mid[1] + perp[1] * s;
    let v = inBounds(x, y) && state.territory[idx(x, y)] === owner ? 10 : 0;
    if (tc) v -= Math.hypot(x + 0.5 - centerOf(tc)[0], y + 0.5 - centerOf(tc)[1]) / 100;
    return v + (passable(state.map, x, y) ? 1 : 0);
  };
  const s = score(1) >= score(-1) ? 1 : -1;
  const inner = [];
  for (const depth of [1, 2]) for (const [x, y] of tiles) {
    const px = x + perp[0] * s * depth, py = y + perp[1] * s * depth;
    if (passable(state.map, px, py)) inner.push({ x: px, y: py, wall: false });
  }
  const first = tiles[0], last = tiles[tiles.length - 1], walls = [];
  for (const k of [1, 2]) for (const [x, y] of [[first[0] - along[0] * k, first[1] - along[1] * k], [last[0] + along[0] * k, last[1] + along[1] * k]]) {
    const w = at(state, x, y);
    if (isWall(w) && !isGate(w) && w.owner === owner && w.done) walls.push({ x, y, wall: true });
  }
  return { inner: inner.length ? inner : [{ x: mid[0] + perp[0] * s, y: mid[1] + perp[1] * s, wall: false }], walls, center: [mid[0] + 0.5, mid[1] + 0.5] };
}

// leave the wall: back onto the nearest free tile
export function stepOff(state, u) {
  const t = nearestFreeTile(state.map, Math.floor(u.x), Math.floor(u.y));
  if (t) { u.x = t[0] + 0.5; u.y = t[1] + 0.5; }
  u.onWall = false; u.path = null;
}
const hostile = (state, u, e) => e.kind === 'u' && !e.dead && e.owner !== u.owner && (e.owner === NEUTRAL || !atPeace(state));

export function doPost(state, u, t, dt) {
  // the gate may have grown (tiles added) or split (a tile destroyed): follow the biggest part
  let tiles = t.ids.map(id => get(state, id)).filter(g => isGate(g) && g.owner === u.owner);
  if (!tiles.length) { if (u.onWall) stepOff(state, u); u.task = null; u.path = null; return; }
  let group = gateGroup(state, tiles[0]);
  for (const g of tiles) { const o = gateGroup(state, g); if (o.length > group.length) group = o; }
  t.ids = group.map(g => g.id);
  const sig = t.ids.join(',') + '|' + (state.wallsVersion || 0);
  const posted = postedTo(state, group);
  if (posted.indexOf(u) >= GATE.posts) { if (u.onWall) stepOff(state, u); u.task = null; u.path = null; return; } // gate merged: too many
  const ranged = !!UNITS[u.type].projectile, d = UNITS[u.type];
  if (t.sig !== sig) {
    const spots = postSpots(state, group, u.owner);
    const same = posted.filter(o => !!UNITS[o.type].projectile === ranged);
    const k = same.indexOf(u);
    const list = ranged && spots.walls.length ? spots.walls : spots.inner;
    t.spot = list[k % list.length]; t.center = spots.center; t.sig = sig;
    t.x = t.spot.x + 0.5; t.y = t.spot.y + 0.5;
    if (u.onWall && !(t.spot.wall && Math.floor(u.x) === t.spot.x && Math.floor(u.y) === t.spot.y)) stepOff(state, u);
  }
  const sp = t.spot;
  // get to the spot (onto the wall for archers)
  if (!u.onWall && !(Math.floor(u.x) === sp.x && Math.floor(u.y) === sp.y)) {
    const r = approach(state, u, { x: sp.x, y: sp.y, w: 1, h: 1 }, sp.wall ? INTERACT : 0, dt);
    if (r === 'arrived' && sp.wall) { u.onWall = true; u.x = sp.x + 0.5; u.y = sp.y + 0.5; u.path = null; }
    else if (r === 'fail') { t.sig = null; }
    return;
  }
  u.working = true;   // not pushed around while on post
  u.scan -= dt;
  if (u.scan > 0) return;
  u.scan = 0.25;
  if (ranged) {   // archers shoot from their spot (from the wall: further and safer); melee units sally out (updateWalls)
    const range = d.range + (u.onWall ? GATE.rangeBonus : 0);
    let best = null, bd = Infinity;
    for (const e of state.ents) {
      if (!hostile(state, u, e)) continue;
      const dd = Math.hypot(e.x - u.x, e.y - u.y);
      if (dd <= range && dd < bd) { bd = dd; best = e; }
    }
    t.target = best ? best.id : null;
    if (best && u.cd <= 0) { u.cd = d.cooldown; u.working = true; u.face = best.x >= u.x ? 1 : -1; u.swing = 0.25; shoot(state, u.x, u.y - (u.onWall ? 0.3 : 0), best, d.attack, u.owner); }
    return;
  }
}
// melee units on post go out against rivals near the gate (called from doPost's scan; separate for clarity)
export function sallyCheck(state, u, t) {
  if (UNITS[u.type].projectile || !t.center) return false;
  let best = null, bd = Infinity;
  for (const e of state.ents) {
    if (!hostile(state, u, e)) continue;
    const dg = Math.hypot(e.x - t.center[0], e.y - t.center[1]);
    if (dg <= GATE.sally && dg < bd) { bd = dg; best = e; }
  }
  if (!best) return false;
  u.task = { k: 'attack', id: best.id, resume: t, leash: 1, leashR: GATE.sally + 2 }; u.path = null;
  return true;
}

// gates shut while a rival unit is near (mode 'close'); units waiting at a shut gate stay put
export function updateWalls(state, dt) {
  state.gateT = (state.gateT || 0) - dt;
  if (state.gateT > 0) return;
  state.gateT = 0.25;
  const seen = new Set();
  for (const b of state.ents) {
    if (!isGate(b) || seen.has(b.id)) continue;
    const group = gateGroup(state, b);
    for (const g of group) seen.add(g.id);
    const mode = b.mode || 'close';
    let near = false;
    if (mode === 'close') for (const u of state.ents) {
      if (u.kind !== 'u' || u.dead || u.owner === b.owner) continue;
      if (group.some(g => distToRect(u.x, u.y, rectOf(g)) <= GATE.shutRange)) { near = true; break; }
    }
    for (const g of group) { g.mode = mode; if (g.shut !== near) { g.shut = near; } refreshGate(state, g); }
  }
  // melee gate guards: sally out
  for (const u of state.ents) if (u.kind === 'u' && !u.dead && u.task && u.task.k === 'post' && u.task.spot && !u.onWall) sallyCheck(state, u, u.task);
}

// ---------- walls: planning and building ----------
// kind: 'wood' | 'stone'. A line from a to b (4 directions, prefers straight runs) through own territory
// over open ground; existing own wall is reused; where it crosses a road it becomes a gate.
export const WALL_TYPE = { wood: 'palisade', stone: 'stonewall' }, GATE_TYPE = { wood: 'gate', stone: 'stonegate' };
function ownsTile(state, owner, i) {
  if (state.noTerritory) return true;
  if (state.territoryDirty || !state.territory) computeTerritory(state);
  return state.territory[i] === owner;
}
export function wallProblem(state, owner, x, y) {
  if (!inBounds(x, y)) return 'blocked';
  const i = idx(x, y), o = at(state, x, y);
  if (isWall(o) && o.owner === owner) return null;
  if (!passable(state.map, x, y) || state.map.occ[i]) return 'blocked';
  if (!ownsTile(state, owner, i)) return 'territory';
  return null;
}
export function planWall(state, owner, a, b, kind = 'wood') {
  const ok = i => !wallProblem(state, owner, i % MAP_W, (i / MAP_W) | 0);
  const s = a[1] * MAP_W + a[0], t = b[1] * MAP_W + b[0];
  if (!ok(s)) return { problem: wallProblem(state, owner, a[0], a[1]) };
  if (!ok(t)) return { problem: wallProblem(state, owner, b[0], b[1]) };
  const dist = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  dist[s] = 0;
  const open = [s];
  while (open.length) {
    let bi = 0; for (let k = 1; k < open.length; k++) if (dist[open[k]] < dist[open[bi]]) bi = k;
    const cur = open[bi]; open[bi] = open[open.length - 1]; open.pop();
    if (done[cur]) continue;
    done[cur] = 1;
    if (cur === t) break;
    const cx = cur % MAP_W, cy = (cur / MAP_W) | 0;
    for (const [dx, dy] of N4) {
      const nx = cx + dx, ny = cy + dy;
      if (!inBounds(nx, ny)) continue;
      const n = ny * MAP_W + nx;
      if (done[n] || !ok(n)) continue;
      const turn = came[cur] >= 0 && (cur - came[cur]) !== (n - cur) ? 0.6 : 0;
      const own = isWall(at(state, nx, ny));
      const d = dist[cur] + (own ? 0.2 : 1) + (state.map.road[n] ? 0.5 : 0) + turn;
      if (d < dist[n]) { dist[n] = d; came[n] = cur; open.push(n); }
    }
  }
  if (!done[t]) return { problem: 'unreachable' };
  const tiles = [];
  for (let n = t; n !== -1; n = came[n]) tiles.push([n % MAP_W, (n / MAP_W) | 0]);
  tiles.reverse();
  // new tiles: wall, or gate where it crosses a road
  const fresh = tiles.filter(([x, y]) => !isWall(at(state, x, y))).map(([x, y]) => ({ x, y, gate: !!state.map.road[idx(x, y)] }));
  const newGates = new Set(fresh.filter(f => f.gate).map(f => f.y * MAP_W + f.x));
  for (const f of fresh) if (f.gate && !validGate(gateTilesWith(state, owner, f.x, f.y, newGates))) return { problem: 'gatewidth' };
  const cost = {};
  for (const f of fresh) for (const [k, v] of Object.entries(BUILDINGS[(f.gate ? GATE_TYPE : WALL_TYPE)[kind]].cost)) cost[k] = (cost[k] || 0) + v;
  return { tiles, fresh, cost, kind };
}
export const WALL_WHY = { blocked: 'Walls go on open ground – not on buildings, trees, deposits or water', territory: 'Walls can only be built in your territory', unreachable: 'No way through your territory to there', gatewidth: 'A gate can be at most 3 tiles wide – the wall would run along a road' };

// Order the planned tiles (paid now; villagers or Masons build them). Returns how many were ordered.
export function buildWall(state, owner, plan) {
  let n = 0;
  for (const f of plan.fresh) {
    if (wallProblem(state, owner, f.x, f.y) || isWall(at(state, f.x, f.y))) continue;
    const type = (f.gate ? GATE_TYPE : WALL_TYPE)[plan.kind];
    if (!canAfford(state, owner, BUILDINGS[type].cost)) break;
    pay(state, owner, BUILDINGS[type].cost, 1, 'Walls');
    const b = addBuilding(state, type, owner, f.x, f.y, false);
    if (f.gate) { const g = gateGroup(state, b).find(o => o !== b && o.mode); b.mode = g ? g.mode : 'close'; refreshGate(state, b); }
    n++;
  }
  return n;
}

// Turn a wall tile into a gate (1–3 touching gate tiles in a line form one gate)
export function cmdMakeGate(state, owner, wallId) {
  const w = get(state, wallId);
  if (!isWall(w) || w.owner !== owner) return 'Tap a tile of your wall';
  if (isGate(w)) return 'That is a gate already';
  const kind = def(w).wall, type = GATE_TYPE[kind];
  if (!validGate(gateTilesWith(state, owner, w.tx, w.ty))) return 'A gate can be at most 3 tiles wide, in a straight line';
  const cost = BUILDINGS[type].cost;
  if (!canAfford(state, owner, cost)) return 'Not enough ' + Object.keys(cost).filter(k => state.players[owner].res[k] < cost[k]).join(' & ');
  if (!w.done) removeBuilding(state, w, true); else removeBuilding(state, w, false);
  pay(state, owner, cost, 1, 'Walls');
  const g = addBuilding(state, type, owner, w.tx, w.ty, false);
  const other = gateGroup(state, g).find(o => o !== g && o.mode);
  g.mode = other ? other.mode : 'close';
  refreshGate(state, g);
  return null;
}

// Upgrade a wooden wall (the tapped tile and every wooden tile connected to it) to stone, as far as the
// stone goes. A Mason does the work. Returns { n, left } (tiles ordered, tiles left for lack of stone).
export function cmdUpgradeWall(state, owner, wallId, max = Infinity) {
  const w = get(state, wallId);
  if (!isWall(w) || w.owner !== owner || def(w).wall !== 'wood') return { n: 0, left: 0 };
  const list = [w], seen = new Set([w.id]);
  for (let k = 0; k < list.length; k++) for (const [dx, dy] of N4) {
    const o = at(state, list[k].tx + dx, list[k].ty + dy);
    if (isWall(o) && o.owner === owner && def(o).wall === 'wood' && !seen.has(o.id)) { seen.add(o.id); list.push(o); }
  }
  let n = 0, left = 0;
  for (const b of list) {
    if (b.upgrade || !b.done) continue;
    if (n >= max) break;
    const cost = BUILDINGS[WALL_UPGRADE[b.type]].cost;
    if (!canAfford(state, owner, cost)) { left++; continue; }
    pay(state, owner, cost, 1, 'Walls');
    b.upgrade = { t: 0 }; n++;
  }
  return { n, left };
}
export function cmdCancelUpgrade(state, owner, wallId) {
  const w = get(state, wallId);
  if (!w || !w.upgrade || w.owner !== owner) return;
  pay(state, owner, BUILDINGS[WALL_UPGRADE[w.type]].cost, -1, 'Walls');
  w.upgrade = null;
}

// next wooden wall foundation for a villager building walls (nearest, nobody else on it)
export function nextWallJob(state, u, skip) {
  let best = null, bd = Infinity;
  for (const b of state.ents) {
    if (b.kind !== 'b' || b.dead || b.done || b.owner !== u.owner || !def(b).wall || def(b).masonBuilt || b.id === skip) continue;
    if (b.skipT && state.time - b.skipT < 10) continue;
    if (state.ents.some(o => o !== u && o.kind === 'u' && !o.dead && o.task && o.task.k === 'build' && o.task.id === b.id)) continue;
    const d = Math.hypot(b.tx + 0.5 - u.x, b.ty + 0.5 - u.y);
    if (d < bd) { bd = d; best = b; }
  }
  return best;
}

// ---------- Mason ----------
// Builds stone wall and gate foundations, upgrades wooden parts and repairs stone ones (nearest first).
function masonNeeds(b) {
  if (b.kind !== 'b' || b.dead || !def(b).wall) return null;
  if (!b.done) return def(b).masonBuilt ? 'build' : null;
  if (b.upgrade) return 'upgrade';
  if (def(b).masonBuilt && b.hp < def(b).hp && !b.demolishing) return 'repair';
  return null;
}
export const masonWork = (state, owner) => state.ents.filter(b => b.owner === owner && masonNeeds(b));
export function doMasonJob(state, u, t, yard, dt) {
  let job = t.job && get(state, t.job);
  if (!job || !masonNeeds(job) || job.owner !== u.owner) {
    job = null; t.job = null;
    const taken = new Set(state.ents.filter(o => o !== u && o.kind === 'u' && !o.dead && o.task && o.task.k === 'work' && o.task.job).map(o => o.task.job));
    let bd = Infinity;
    for (const b of state.ents) {
      if (b.owner !== u.owner || taken.has(b.id) || !masonNeeds(b) || (b.skipT && state.time - b.skipT < 10)) continue;
      // repairs only if the stone is there
      const d = Math.hypot(b.tx + 0.5 - u.x, b.ty + 0.5 - u.y);
      if (d < bd) { bd = d; job = b; }
    }
    if (job) { t.job = job.id; u.path = null; }
  }
  if (!job) {
    yard.status = 'idle';
    if (distToRect(u.x, u.y, rectOf(yard)) > INTERACT + 0.3) approach(state, u, rectOf(yard), INTERACT, dt);
    return;
  }
  yard.status = 'working';
  const r = approach(state, u, rectOf(job), INTERACT, dt);
  if (r === 'fail') { job.skipT = state.time; t.job = null; return; }
  if (r !== 'arrived') return;
  u.working = true;
  u.face = job.tx + 0.5 >= u.x ? 1 : -1;
  const need = masonNeeds(job), d = def(job);
  if (need === 'build') {
    job.progress += dt / d.buildTime;
    job.hp = Math.min(d.hp, job.hp + d.hp * dt / d.buildTime);
    if (job.progress >= 1) { job.progress = 1; job.done = true; job.hp = Math.max(job.hp, d.hp * 0.999); job.hp = d.hp; state.territoryDirty = true; t.job = null; }
  } else if (need === 'upgrade') {
    const up = WALL_UPGRADE[job.type];
    job.upgrade.t += dt / BUILDINGS[up].buildTime;
    if (job.upgrade.t >= 1) {
      const ratio = job.hp / d.hp;
      job.type = up; job.hp = BUILDINGS[up].hp * Math.max(ratio, 0.5); job.upgrade = null; t.job = null;
      state.wallsVersion = (state.wallsVersion || 0) + 1;
      if (def(job).gate) refreshGate(state, job);
    }
  } else if (need === 'repair') {
    const hp = Math.min(d.hp - job.hp, d.hp * dt / (d.buildTime * 2));
    const cost = {};
    for (const [k, v] of Object.entries(d.cost)) cost[k] = v * REPAIR_COST * hp / d.hp;
    if (!canAfford(state, u.owner, cost)) { job.skipT = state.time; t.job = null; return; }
    pay(state, u.owner, cost, 1, 'Repairs');
    job.hp += hp;
    if (job.hp >= d.hp) { job.hp = d.hp; t.job = null; }
  }
}
export function yardStatus(state, yard) {
  const masons = state.ents.filter(u => u.kind === 'u' && !u.dead && u.task && u.task.k === 'work' && u.task.id === yard.id);
  if (!masons.length) return 'nomason';
  return masons.some(m => m.task.job) ? 'working' : 'idle';
}

// ---------- breaching ----------
// The first rival wall or gate tile on the way to `rect`, planning as if walls weren't there.
export function breachTarget(state, u, rect) {
  const { path, reached } = findPath(state.map, u.x, u.y, { ...rect, adjacent: true, owner: u.owner, ignoreWalls: true });
  if (!reached) return null;
  const m = state.map;
  for (const [px, py] of path) {
    const i = idx(Math.floor(px), Math.floor(py));
    if (!m.wall[i] || !m.block[i] || ownGate(m, i, u.owner)) continue;
    const b = state.byId.get(m.occ[i]);
    if (b && !b.dead && b.owner !== u.owner) return b;
    return null;   // own wall in the way: nothing to break
  }
  return null;
}
export { record, endJob, MAP_H };
