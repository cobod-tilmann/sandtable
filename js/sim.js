// Game simulation: state, entities, commands and the per-frame update.
// No DOM access here, so it can also run headless (node) for testing.
import { CLAIM, ROAD, DEMOLISH, PATROL, JOBS, HUT_BUFFER, IN_CAP, GOALS, MAP_W, MAP_H, UNITS, BUILDINGS, TILE_RES, R, CARRY, FARM_RATE, START_RES, POP_MAX, INTERACT, HELP_RADIUS, RES_TYPES, NEUTRAL, FANTASY_MAX, GATE, GUARD, DIFFICULTY } from './config.js';
import { generateMap, passable, passFor, ownGate, GATE_SHUT, ensureWallLayers, idx, inBounds, basePos, findNearestResource } from './map.js';
import { initSite, guardsOf, doGuard, doTradeJob, updateSites, castSpells, updateFireball, onSiteFlip, lootGood } from './sites.js';
import { updateWalls, doPost, doMasonJob, gateGroup, breachTarget, isPostedAt, stepOff, nextWallJob, refreshGate } from './walls.js';
import { findPath } from './path.js';
import { toGameMap } from './mapfile.js';
import { record } from './stats.js';
import { speedAt, tread, updateWear, clearRoadUnder, ensureRoadLayers, layRoad, cancelRoadJob } from './roads.js';
import { updateEconomy, updateProduction, computeTerritory, inTerritory, initHouse, autoLink, deliveryTarget, receive, resourceInRadius, digCode, DIG_GOOD, outputOf, CORNER } from './economy.js';
import { hyp, rand, rngSeed, DIRS16 } from './det.js';

const SAVE_VERSION = 2;

// ---------- state ----------

// aiMode: 'aggressive' = AI attacks on its own; 'friendly' = nobody auto-attacks until the player hurts the AI.
// goal: 'conquest' | 'res100' | 'res200' (see GOALS in config)
// difficulty: 'easy' | 'normal' | 'hard' (see DIFFICULTY in config; only changes the computer opponent)
// mapData: a custom map from the map builder (see mapfile.js) instead of a generated one
export function newGame(seed = (Math.random() * 1e9) | 0, { aiMode = 'aggressive', goal = 'conquest', difficulty = 'normal', mapData = null, mp = false } = {}) {
  if (!DIFFICULTY[difficulty]) difficulty = 'normal';
  const map = mapData ? toGameMap(mapData) : generateMap(seed);
  if (mapData) seed = mapData.seed ?? null;
  const state = {
    version: SAVE_VERSION, seed, mapName: mapData ? mapData.name : null, time: 0, nextId: 1, map,
    ents: [], byId: new Map(), projectiles: [],
    players: [0, 1].map(i => ({ res: { ...START_RES }, pop: 0, popCap: 0, isAI: i === 1, lastAlert: -99 })),
    exploredBy: [new Uint8Array(MAP_W * MAP_H), new Uint8Array(MAP_W * MAP_H)],   // per player (see updateFog)
    visible: new Uint8Array(MAP_W * MAP_H),
    fogT: 0, checkT: 0,
    winner: -1,
    aiMode, provoked: false, goal, difficulty, mp,
    rng: rngSeed(seed),                // seeded random numbers for the simulation (det.js rand)
    territoryDirty: true, carts: [], corridors: {}, fx: [],
    events: [], dirtyTiles: [],
    ai: null,
  };
  for (let p = 0; p < 2; p++) {
    const { tx, ty } = basePos(map)[p];
    const tc = addBuilding(state, 'towncenter', p, tx, ty, true);
    // villagers start beside the town center, on the side facing the middle of the map
    const sx = tx < MAP_W / 2 ? tx + 4.5 : tx - 1.5, sy = ty < MAP_H / 2 ? ty + 3.5 : ty - 0.5;
    for (let k = 0; k < 3; k++) spawnUnit(state, 'villager', p, sx + (k - 1) * 0.0, sy + (k - 1) * 1.0);
    tc.rally = null;
  }
  if (mp) state.players[1].isAI = false;   // multiplayer: both sides are people, no AI and no difficulty bonus
  else for (const [k, v] of Object.entries(DIFFICULTY[difficulty].bonus)) state.players[1].res[k] += v;
  // buildings placed in the map builder (unclaimed ones belong to nobody until claimed)
  for (const b of (mapData && mapData.buildings) || []) { const e = addBuilding(state, b.type, b.owner, b.tx, b.ty, true); if (BUILDINGS[b.type].special) initSite(state, e, b.opts || {}); }
  recountPop(state);
  setViewer(state, 0);
  updateFog(state);
  return state;
}

// the state being updated (movement helpers use it for road speed and path wear)
let state0 = null;

export function serialize(state) {
  const m = state.map;
  return JSON.stringify({
    ...state, byId: undefined, events: [], dirtyTiles: [], visible: undefined, territory: undefined, territoryVersion: undefined, territoryDirty: true,
    map: { terrain: Array.from(m.terrain), res: Array.from(m.res), amt: Array.from(m.amt), fish: Array.from(m.fish || []), road: Array.from(m.road), wear: Array.from(m.wear), tcPos: m.tcPos },
    explored: Array.from(state.exploredBy[0]), explored1: Array.from(state.exploredBy[1]), exploredBy: undefined, viewer: undefined,
  });
}

export function deserialize(json) {
  const d = JSON.parse(json);
  if (d.version === 1) migrateV1(d);
  if (d.version !== SAVE_VERSION) throw new Error('Save version mismatch');
  const n = MAP_W * MAP_H;
  d.map = {
    w: MAP_W, h: MAP_H,
    terrain: Uint8Array.from(d.map.terrain), res: Uint8Array.from(d.map.res), amt: Uint16Array.from(d.map.amt),
    block: new Uint8Array(n), occ: new Int32Array(n),
    fish: d.map.fish && d.map.fish.length ? Uint8Array.from(d.map.fish) : Uint8Array.from(d.map.terrain, t => t === 1 ? 20 : 0),
    tcPos: d.map.tcPos,
    road: d.map.road ? Uint8Array.from(d.map.road) : undefined, wear: d.map.wear ? Uint8Array.from(d.map.wear) : undefined,
  };
  ensureRoadLayers(d.map);
  ensureWallLayers(d.map);
  d.exploredBy = [Uint8Array.from(d.explored), d.explored1 ? Uint8Array.from(d.explored1) : new Uint8Array(n)];   // explored1: from the multiplayer version on
  delete d.explored1;
  setViewer(d, 0);
  d.visible = new Uint8Array(n);
  d.byId = new Map();
  if (!DIFFICULTY[d.difficulty]) d.difficulty = 'normal';   // saves from before v0.5.3
  if (!d.rng) d.rng = rngSeed((d.seed ?? 0) + Math.floor(d.time));   // saves from before the seeded generator
  d.events = []; d.dirtyTiles = []; d.projectiles = d.projectiles || []; d.carts = d.carts || []; d.fx = d.fx || [];
  for (const p of d.players) for (const g of ['wheat', 'flour', 'bread', 'iron', 'tools', 'wool', 'cloth', 'sheep', 'meat', 'fish']) p.res[g] = p.res[g] || 0;
  for (const e of d.ents) if (e.deliverTo != null && !e.routes) { e.routes = [e.deliverTo]; delete e.deliverTo; }   // very old saves
  const wallsVersion = d.wallsVersion;   // re-marking footprints bumps it; gate guards compare it with their saved signature
  for (const e of d.ents) {
    d.byId.set(e.id, e);
    if (e.kind === 'b') markFootprint(d, e, true);
  }
  d.wallsVersion = wallsVersion;
  for (const e of d.ents) if (BUILDINGS[e.type] && BUILDINGS[e.type].gate) refreshGate(d, e);
  // v0.2.24: sheep farms no longer switch between wool and sheep – relink old 'butcher' farms to a weaver too
  for (const e of d.ents) if (e.type === 'sheepfarm' && e.raise !== undefined) { delete e.raise; autoLink(d, e); }
  recountPop(d);
  updateFog(d);
  return d;
}

// v0.1 saves: add the v0.2 economy fields
function migrateV1(d) {
  for (const g of ['wheat', 'flour', 'bread', 'iron', 'tools']) for (const p of d.players) p.res[g] = p.res[g] || 0;
  d.carts = d.carts || [];
  for (const e of d.ents) if (e.type === 'house') initHouse(e);
  d.goal = d.goal || 'conquest';
  d.version = 2;
}

export const get = (state, id) => state.byId.get(id);

// True while a 'friendly' AI has not been attacked yet: no automatic targeting on either side.
export const atPeace = state => state.aiMode === 'friendly' && !state.provoked;

export function setAiMode(state, mode) {
  state.aiMode = mode;
  if (mode === 'friendly') {
    state.provoked = false;
    // call back AI units that are out attacking
    for (const e of state.ents) if (e.owner === 1 && e.kind === 'u' && e.task && (e.task.k === 'amove' || e.task.k === 'attack')) { e.task = null; e.path = null; }
  }
}

// ---------- entities ----------

export function spawnUnit(state, type, owner, x, y) {
  const def = UNITS[type];
  const u = { id: state.nextId++, kind: 'u', type, owner, x, y, hp: def.hp, task: null, path: null, pathKey: '', repath: 0, cd: 0, carry: { res: null, n: 0 }, acc: 0, scan: rand(state) * 0.5, face: 1 };
  state.ents.push(u); state.byId.set(u.id, u);
  return u;
}

export function addBuilding(state, type, owner, tx, ty, done = false) {
  const def = BUILDINGS[type];
  const b = { id: state.nextId++, kind: 'b', type, owner, tx, ty, size: def.size, hp: done ? def.hp : 1, progress: done ? 1 : 0, done, queue: [], rally: null, cd: 0 };
  if (type === 'house') initHouse(b);
  if (done) { state.territoryDirty = true; autoLink(state, b); }
  if (type === 'farm') {
    b.food = def.food; b.farmer = 0; b.sow = null; b.fallow = false; b.crop = 'food';
    const n = connectedFarms(state, b).find(f => f !== b);
    b.resow = n ? n.resow !== false : true;
  }
  state.ents.push(b); state.byId.set(b.id, b);
  markFootprint(state, b, true);
  clearRoadUnder(state, b);
  // push units out of the footprint
  if (!def.walkable) for (const u of state.ents) if (u.kind === 'u' && inRect(u.x, u.y, rectOf(b))) {
    const t = nearestFreeTile(state.map, Math.floor(u.x), Math.floor(u.y));
    if (t) { u.x = t[0] + 0.5; u.y = t[1] + 0.5; u.path = null; }
  }
  return b;
}

export function markFootprint(state, b, on) {
  const def = BUILDINGS[b.type], walk = def.walkable;
  for (let y = b.ty; y < b.ty + b.size; y++) for (let x = b.tx; x < b.tx + b.size; x++) {
    const i = idx(x, y);
    state.map.occ[i] = on ? b.id : 0;
    state.map.block[i] = on && !walk ? 1 : 0;
    if (state.map.wall) {
      state.map.wall[i] = on && def.wall ? 1 : 0;
      state.map.gate[i] = on && def.gate && b.owner >= 0 ? 1 + b.owner : 0;
    }
  }
  if (def.wall) state.wallsVersion = (state.wallsVersion || 0) + 1;
}

export const rectOf = b => ({ x: b.tx, y: b.ty, w: b.size, h: b.size });
const inRect = (x, y, r) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
export function distToRect(x, y, r) {
  const dx = Math.max(r.x - x, 0, x - (r.x + r.w));
  const dy = Math.max(r.y - y, 0, y - (r.y + r.h));
  return hyp(dx, dy);
}
export const isSpecial = b => !!(b && b.kind === 'b' && BUILDINGS[b.type].special);
export const isWallPart = b => !!(b && b.kind === 'b' && BUILDINGS[b.type].wall);
export const centerOf = e => e.kind === 'u' ? [e.x, e.y] : [e.tx + e.size / 2, e.ty + e.size / 2];
export const maxHp = e => (e.kind === 'u' ? UNITS : BUILDINGS)[e.type].hp;

export function nearestFreeTile(map, x, y, maxR = 12) {
  for (let r = 0; r <= maxR; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      if (passable(map, x + dx, y + dy)) return [x + dx, y + dy];
    }
  }
  return null;
}

export function kill(state, e) {
  e.hp = 0; e.dead = true;
  if (e.kind === 'b') { markFootprint(state, e, false); state.territoryDirty = true; }
  state.events.push({ type: 'death', kind: e.kind, owner: e.owner, x: centerOf(e)[0], y: centerOf(e)[1] });
}

export function recountPop(state) {
  for (const p of state.players) { p.pop = 0; p.popCap = 0; }
  for (const e of state.ents) {
    if (e.dead || e.owner < 0) continue;
    const p = state.players[e.owner];
    if (e.kind === 'u') p.pop++;
    else if (e.done && BUILDINGS[e.type].pop) p.popCap += BUILDINGS[e.type].pop;
  }
  for (const p of state.players) p.popCap = Math.min(POP_MAX, p.popCap);
}

// ---------- economy helpers ----------

export function canAfford(state, owner, cost) {
  const r = state.players[owner].res;
  return Object.entries(cost).every(([k, v]) => r[k] >= v);
}
export function pay(state, owner, cost, sign = 1, what = 'Construction') {
  const r = state.players[owner].res;
  for (const [k, v] of Object.entries(cost)) { r[k] -= v * sign; record(state, owner, 'used', k, v * sign, what); }
}
export function missing(state, owner, cost) {
  const r = state.players[owner].res;
  return Object.entries(cost).filter(([k, v]) => r[k] < v).map(([k]) => k);
}

export function canPlace(state, type, tx, ty, owner, opts = {}) { return !placeProblem(state, type, tx, ty, owner, opts); }

// null if the building can go there, otherwise 'blocked' | 'territory'
export function placeProblem(state, type, tx, ty, owner, opts = {}) {
  if (!canPlaceTiles(state, type, tx, ty, owner, opts)) return 'blocked';
  if (BUILDINGS[type].fish) {
    let water = false;
    for (let y = ty - 2; y < ty + BUILDINGS[type].size + 2 && !water; y++) for (let x = tx - 2; x < tx + BUILDINGS[type].size + 2; x++) if (inBounds(x, y) && state.map.terrain[idx(x, y)] === 1) { water = true; break; }
    if (!water) return 'nowater';
  }
  const gather = BUILDINGS[type].gather;
  if (gather && !gather.codes.some(code => resourceInRadius(state, { tx, ty, size: BUILDINGS[type].size }, code, gather.radius))) return gather.codes.includes(R.TREE) ? 'notrees' : 'nodeposit';
  if (!inTerritory(state, type, tx, ty, owner)) return 'territory';
  return null;
}

function touchesRes(state, tx, ty, s, code) {
  for (let y = ty - 1; y <= ty + s; y++) for (let x = tx - 1; x <= tx + s; x++) if (inBounds(x, y) && state.map.res[idx(x, y)] === code) return true;
  return false;
}

function canPlaceTiles(state, type, tx, ty, owner, { gap = 0, needExplored = false } = {}) {
  const s = BUILDINGS[type].size;
  for (let y = ty - gap; y < ty + s + gap; y++) for (let x = tx - gap; x < tx + s + gap; x++) {
    if (!inBounds(x, y)) return false;
    const i = idx(x, y);
    const inner = x >= tx && y >= ty && x < tx + s && y < ty + s;
    if (inner) {
      if (state.map.terrain[i] !== 0 || state.map.res[i] || state.map.occ[i]) return false;
      if (needExplored && !(state.exploredBy[owner] || state.explored)[i]) return false;
    } else if (state.map.occ[i] || state.map.res[i] === R.GOLD || state.map.res[i] === R.STONE || state.map.res[i] === R.IRON) return false;
  }
  return true;
}

// ---------- commands (used by UI and AI) ----------

// queue = true: villagers already building finish that first (used when placing several in a row)
export function cmdPlaceBuilding(state, owner, type, tx, ty, builderIds, { queue = false } = {}) {
  const def = BUILDINGS[type];
  const problem = placeProblem(state, type, tx, ty, owner, { needExplored: !state.players[owner].isAI });
  if (problem) return { ok: false, reason: problem === 'territory' ? 'Outside your territory' : problem === 'nodeposit' ? 'A Mine needs iron, gold or stone within 5 tiles' : problem === 'notrees' ? 'No trees within 6 tiles' : problem === 'nowater' ? 'A Fishery must be built at the shore' : 'Cannot build there' };
  if (!canAfford(state, owner, def.cost)) return { ok: false, reason: 'Not enough ' + missing(state, owner, def.cost).join(' & ') };
  pay(state, owner, def.cost);
  const b = addBuilding(state, type, owner, tx, ty, false);
  if (queue) cmdQueueBuild(state, builderIds, b.id); else cmdBuild(state, builderIds, b.id);
  // idle villagers nearby come and help
  const [cx, cy] = centerOf(b);
  const helpers = state.ents.filter(e => e.type === 'villager' && e.owner === owner && !e.dead && !e.task && !builderIds.includes(e.id) && hyp(e.x - cx, e.y - cy) <= HELP_RADIUS);
  if (helpers.length) cmdBuild(state, helpers.map(h => h.id), b.id);
  return { ok: true, building: b, helpers: helpers.length };
}

// Add a foundation to the villagers' build queue: villagers busy building do it next, others start now.
export function cmdQueueBuild(state, ids, bid) {
  for (const u of units(state, ids)) {
    if (u.type !== 'villager') continue;
    if (u.task && u.task.k === 'build') (u.buildQueue || (u.buildQueue = [])).push(bid);
    else { u.task = { k: 'build', id: bid }; u.path = null; u.buildQueue = []; }
  }
}

export function cmdTrain(state, bid, utype) {
  const b = get(state, bid);
  if (!b || !b.done) return { ok: false, reason: 'Not ready' };
  if (b.demolishing) return { ok: false, reason: 'Being demolished' };
  const def = UNITS[utype];
  if (b.queue.length >= 5) return { ok: false, reason: 'Queue full' };
  if (def.fantasy && fantasyCount(state, b.owner) >= FANTASY_MAX) return { ok: false, reason: `At most ${FANTASY_MAX} magic units (Mages and Wizards together)` };
  if (!canAfford(state, b.owner, def.cost)) return { ok: false, reason: 'Not enough ' + missing(state, b.owner, def.cost).join(' & ') };
  pay(state, b.owner, def.cost, 1, 'Training');
  b.queue.push({ type: utype, t: 0 });
  return { ok: true };
}

// magic units alive or in training for a side (FANTASY_MAX in total)
export function fantasyCount(state, owner) {
  let n = 0;
  for (const e of state.ents) {
    if (e.dead || e.owner !== owner) continue;
    if (e.kind === 'u' && UNITS[e.type].fantasy) n++;
    else if (e.kind === 'b') n += e.queue.filter(q => UNITS[q.type].fantasy).length;
  }
  return n;
}

// Demolish an own building. A foundation (not finished) refunds its full cost; a finished
// building refunds half. Goods stored in it go back to stock; queued units are refunded.
export const demolishRefund = b => Object.fromEntries(Object.entries(BUILDINGS[b.type].cost).map(([k, v]) => [k, Math.floor(b.done ? v / 2 : v)]));
export const demolishTime = b => Math.max(DEMOLISH.minTime, (BUILDINGS[b.type].buildTime || 20) * DEMOLISH.timeFactor);

// Demolish an own building. An unfinished foundation is cancelled at once (full refund).
// A finished building stops working and is taken down by villagers (see doDemolish); the
// refund comes when it is gone. Returns an error text or null.
export function cmdDemolish(state, owner, bid) {
  const b = get(state, bid);
  if (!b || b.kind !== 'b' || b.dead || b.owner !== owner) return 'Not your building';
  if (BUILDINGS[b.type].special) return 'Special sites can\'t be demolished – they can only change hands';
  if (b.type === 'towncenter' && b.done && !state.ents.some(e => e !== b && !e.dead && e.owner === owner && e.type === 'towncenter' && e.done)) return 'You can\'t demolish your last Town Center';
  while (b.queue && b.queue.length) cmdCancelTrain(state, bid, b.queue.length - 1);
  if (!b.done) { removeBuilding(state, b); return null; }
  b.demolishing = true; b.demoT = 0;
  // whoever worked or farmed there is free again
  for (const u of state.ents) if (u.kind === 'u' && u.task && (u.task.id === bid || u.task.drop === bid) && u.task.k !== 'demolish') { u.task = null; u.path = null; }
  dispatchJobs(state, true);
  return null;
}

export function cmdStopDemolish(state, bid) {
  const b = get(state, bid);
  if (!b || !b.demolishing) return;
  b.demolishing = false; b.demoT = 0;
  for (const u of state.ents) if (u.kind === 'u' && u.task && u.task.k === 'demolish' && u.task.id === bid) endJob(u);
}

// send villagers to help take a building down
export function cmdHelpDemolish(state, ids, bid) {
  for (const u of clearQueues(units(state, ids))) if (u.type === 'villager') { u.task = { k: 'demolish', id: bid }; u.path = null; }
}
// send villagers to pave ordered road tiles
export function cmdPave(state, ids, owner) {
  for (const u of clearQueues(units(state, ids))) if (u.type === 'villager') { u.task = { k: 'road', owner }; u.path = null; }
}

export function removeBuilding(state, b, refund = true) {
  const pl = state.players[b.owner];
  if (refund) for (const [k, v] of Object.entries(demolishRefund(b))) pl.res[k] = (pl.res[k] || 0) + v;
  if (b.out && BUILDINGS[b.type].prod) { const g = outputOf(b); if (g) pl.res[g] = (pl.res[g] || 0) + Math.floor(b.out); }
  for (const [k, v] of Object.entries(b.inStock || {})) pl.res[k] = (pl.res[k] || 0) + Math.floor(v);
  b.out = 0; b.inStock = {};
  b.hp = 0; b.dead = true;
  markFootprint(state, b, false);
  state.territoryDirty = true;
  for (const u of state.ents) if (u.kind === 'u' && u.task && (u.task.id === b.id || u.task.drop === b.id)) endJob(u);
  recountPop(state);
  if (refund) state.events.push({ type: 'demolished', owner: b.owner, building: b.type, done: b.done, x: centerOf(b)[0], y: centerOf(b)[1] });
}

// ---- jobs that need a villager: paving road tiles and demolishing ----
// A job borrows the nearest free villager (idle ones first). A borrowed gatherer goes back
// to gathering afterwards. Assigned workers (farmers, millers, ...) are never borrowed.
export function endJob(u) { u.task = u.task && u.task.resume || null; u.path = null; }
const BUSY = new Set(['build', 'repair', 'road', 'demolish', 'attack', 'move', 'drop', 'loot']);
function recruit(state, owner, x, y) {
  let best = null, bd = Infinity;
  for (const u of state.ents) {
    if (u.kind !== 'u' || u.dead || u.owner !== owner || u.type !== 'villager' || jobOf(state, u)) continue;
    if (u.task && BUSY.has(u.task.k)) continue;
    if (u.buildQueue && u.buildQueue.length) continue;
    const d = hyp(u.x - x, u.y - y) + (u.task ? 40 : 0); // idle villagers first
    if (d < bd) { bd = d; best = u; }
  }
  return best;
}
function dispatchJobs(state, now = false) {
  state.jobT = (state.jobT || 0) - (now ? 99 : 0);
  if (state.jobT > 0) return;
  state.jobT = 1;
  const on = (k, f) => state.ents.some(u => u.kind === 'u' && !u.dead && u.task && u.task.k === k && f(u));
  for (const b of state.ents) {
    if (b.kind !== 'b' || b.dead || !b.demolishing || on('demolish', u => u.task.id === b.id)) continue;
    const u = recruit(state, b.owner, ...centerOf(b));
    if (u) u.task = { k: 'demolish', id: b.id, resume: u.task && u.task.k === 'gather' ? u.task : null };
  }
  // wooden wall foundations: up to 2 borrowed villagers per side work along the wall
  for (const owner of [0, 1]) {
    const busy = state.ents.filter(u => u.kind === 'u' && !u.dead && u.owner === owner && u.task && u.task.k === 'build' && u.task.wall).length;
    if (busy >= 2) continue;
    const todo = state.ents.find(b => b.kind === 'b' && !b.dead && !b.done && b.owner === owner && BUILDINGS[b.type].wall && !BUILDINGS[b.type].masonBuilt && !(b.skipT && state.time - b.skipT < 30)
      && !state.ents.some(u => u.kind === 'u' && !u.dead && u.task && u.task.k === 'build' && u.task.id === b.id));
    if (!todo) continue;
    const u = recruit(state, owner, ...centerOf(todo));
    if (u) { u.task = { k: 'build', id: todo.id, wall: true, resume: u.task && u.task.k === 'gather' ? u.task : null }; u.path = null; }
  }
  for (const owner of [0, 1]) {
    const jobs = (state.roadJobs || []).filter(j => j.owner === owner);
    if (!jobs.length || on('road', u => u.owner === owner)) continue;
    const j = jobs[0], u = recruit(state, owner, j.i % MAP_W + 0.5, ((j.i / MAP_W) | 0) + 0.5);
    if (u) u.task = { k: 'road', owner, resume: u.task && u.task.k === 'gather' ? u.task : null };
  }
}

function doDemolish(state, u, t, dt) {
  const b = get(state, t.id);
  if (!b || b.dead || !b.demolishing) { endJob(u); return; }
  const r = approach(state, u, rectOf(b), INTERACT, dt);
  if (r === 'fail') { endJob(u); return; }
  if (r !== 'arrived') return;
  u.working = true;
  b.demoT += dt;                                   // several villagers add up
  if (b.demoT >= demolishTime(b)) removeBuilding(state, b);
}

function doRoad(state, u, t, dt) {
  const jobs = (state.roadJobs || []).filter(j => j.owner === t.owner);
  let j = t.job && jobs.find(x => x === t.job || x.i === t.job.i);
  if (!j) {
    // next tile: nearest one nobody else is paving
    const taken = new Set(state.ents.filter(o => o !== u && o.kind === 'u' && o.task && o.task.k === 'road' && o.task.job).map(o => o.task.job.i));
    let bd = Infinity;
    for (const x of jobs) { if (taken.has(x.i)) continue; const d = hyp(x.i % MAP_W + 0.5 - u.x, ((x.i / MAP_W) | 0) + 0.5 - u.y); if (d < bd) { bd = d; j = x; } }
    if (!j) { endJob(u); return; }
    t.job = j; u.path = null;
  }
  const r = approach(state, u, { x: j.i % MAP_W, y: (j.i / MAP_W) | 0, w: 1, h: 1 }, INTERACT, dt);
  if (r === 'fail') { cancelRoadJob(state, j.owner, j.i % MAP_W, (j.i / MAP_W) | 0); t.job = null; return; }
  if (r !== 'arrived') return;
  u.working = true;
  j.t += dt;
  if (j.t >= ROAD.time) { layRoad(state, j); t.job = null; }
}

export function cmdCancelTrain(state, bid, i) {
  const b = get(state, bid);
  if (!b || !b.queue[i]) return;
  pay(state, b.owner, UNITS[b.queue[i].type].cost, -1, 'Training');
  b.queue.splice(i, 1);
}

export function units(state, ids) { return ids.map(id => get(state, id)).filter(u => u && u.kind === 'u' && !u.dead); }
// a new order replaces the build queue (cmdQueueBuild is the exception)
export function clearQueues(us) { for (const u of us) u.buildQueue = []; return us; }

export function cmdStop(state, ids) { for (const u of clearQueues(units(state, ids))) { u.task = null; u.path = null; } }

export function cmdMove(state, ids, x, y, attackMove = false) {
  const us = clearQueues(units(state, ids));
  const slots = formationSlots(state.map, x, y, us.length);
  us.sort((a, b) => hyp(a.x - x, a.y - y) - hyp(b.x - x, b.y - y));
  us.forEach((u, i) => {
    const [sx, sy] = slots[i] || [x, y];
    u.task = attackMove && UNITS[u.type].military ? { k: 'amove', x: sx, y: sy } : { k: 'move', x: sx, y: sy };
    u.path = null;
  });
}

function formationSlots(map, x, y, n) {
  const out = [];
  const cx = Math.floor(x), cy = Math.floor(y);
  if (passable(map, cx, cy)) out.push([x, y]);
  for (let r = 1; out.length < n && r < 10; r++) {
    for (let dy = -r; dy <= r && out.length < n; dy++) for (let dx = -r; dx <= r && out.length < n; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      if (passable(map, cx + dx, cy + dy)) out.push([cx + dx + 0.5, cy + dy + 0.5]);
    }
  }
  return out;
}

export function cmdGather(state, ids, tx, ty) {
  const t = state.map.res[idx(tx, ty)];
  if (!t) return;
  const res = TILE_RES[t].res;
  if (res === 'iron') return 'mine-only'; // iron is dug by an Iron Mine built next to the deposit
  for (const u of clearQueues(units(state, ids))) {
    if (u.type !== 'villager') { cmdMove(state, [u.id], tx + 0.5, ty + 0.5); continue; }
    if (u.carry.res !== res) u.carry = { res, n: 0 };
    u.task = { k: 'gather', res, tx, ty, ph: 'go' };
    u.path = null;
  }
}

// Repair a damaged, finished building. Costs half the building's price for a full repair, paid as you go.
export const REPAIR_COST_FACTOR = 0.5;
export function cmdRepair(state, ids, bid) {
  const b = get(state, bid);
  if (b && BUILDINGS[b.type].masonBuilt) return 'mason';
  for (const u of units(state, ids)) {
    if (u.type !== 'villager') continue;
    u.task = { k: 'repair', id: bid }; u.path = null;
  }
}

// Farms whose footprints share an edge form one field group (flood fill from 'farm').
export function connectedFarms(state, farm) {
  const group = [farm], seen = new Set([farm.id]);
  for (let i = 0; i < group.length; i++) {
    const a = group[i];
    for (const b of state.ents) {
      if (b.type !== 'farm' || b.dead || b.owner !== farm.owner || seen.has(b.id)) continue;
      const touchX = a.tx <= b.tx + b.size && b.tx <= a.tx + a.size;
      const touchY = a.ty <= b.ty + b.size && b.ty <= a.ty + a.size;
      const overlapX = a.tx < b.tx + b.size && b.tx < a.tx + a.size;
      const overlapY = a.ty < b.ty + b.size && b.ty < a.ty + a.size;
      if ((touchX && overlapY) || (touchY && overlapX)) { seen.add(b.id); group.push(b); } // edge contact, not just a corner
    }
  }
  return group;
}

// Toggle auto-resow for a farm and every farm touching it.
export function cmdSetResow(state, fid, on) {
  const f = get(state, fid);
  if (!f || f.type !== 'farm') return 0;
  const group = connectedFarms(state, f);
  for (const g of group) g.resow = on;
  return group.length;
}

export function cmdBuild(state, ids, bid) {
  const b = get(state, bid);
  if (b && BUILDINGS[b.type].masonBuilt) return 'mason';   // stone walls: only Masons build them
  for (const u of units(state, ids)) {
    if (u.type !== 'villager') continue;
    u.task = { k: 'build', id: bid }; u.path = null; u.buildQueue = [];
  }
}

// Switch what a field grows: 'food' (eaten directly) or 'wheat' (for the mill). Applies to the field only.
export function cmdSetCrop(state, fid, crop) {
  const f = get(state, fid);
  if (!f || f.type !== 'farm') return;
  f.crop = crop;
  if (crop === 'wheat') autoLink(state, f); else f.routes = [];
}

// Production buildings: one worker each, same hand-over rules as fields.
// Villagers working at a building (task 'work'); most buildings take one, lumberjack huts two.
export function activeWorkers(state, b) {
  return state.ents.filter(u => u.kind === 'u' && !u.dead && u.task && u.task.k === 'work' && u.task.id === b.id);
}
export const activeWorker = (state, b) => activeWorkers(state, b)[0] || null;
export const workerSlots = b => BUILDINGS[b.type].workers || 1;

// A villager's job while assigned to a field or building (null = free). Assigned villagers are
// "locked" in the UI: they ignore normal orders until released.
export function jobOf(state, u) {
  if (!u.task) return null;
  if (u.task.k === 'post' || (u.task.k === 'attack' && u.task.resume && u.task.resume.k === 'post')) return 'Gate guard';
  if (u.type === 'watchman') return u.task.k === 'patrol' || (u.task.k === 'attack' && u.task.resume && u.task.resume.k === 'patrol') ? 'Watchman' : null;
  if (u.type !== 'villager') return null;
  if (u.task.k === 'farm') return 'Farmer';
  if (u.task.k === 'work') { const b = get(state, u.task.id); return b ? JOBS[b.type] || 'Worker' : null; }
  return null;
}

export function cmdWork(state, ids, bid) {
  const b = get(state, bid);
  const vs = clearQueues(units(state, ids)).filter(u => u.type === 'villager');
  if (!b || !(BUILDINGS[b.type].prod || BUILDINGS[b.type].trade || BUILDINGS[b.type].mason) || !vs.length) return 0;
  if (b.owner !== vs[0].owner) return vs.length;
  const [cx, cy] = centerOf(b);
  const sites = state.ents.filter(e => e.type === b.type && e.owner === b.owner && e.done && !e.dead && !e.demolishing && (e === b || hyp(centerOf(e)[0] - cx, centerOf(e)[1] - cy) < 12))
    .sort((a, c) => (a === b ? -1 : c === b ? 1 : hyp(centerOf(a)[0] - cx, centerOf(a)[1] - cy) - hyp(centerOf(c)[0] - cx, centerOf(c)[1] - cy)));
  // villagers already working at a site keep their place
  const used = new Map(sites.map(x => [x.id, activeWorkers(state, x).filter(w => !vs.includes(w)).length]));
  const waiting = [];
  vs.sort((a, c) => (a.task?.k === 'work' && sites.some(x => x.id === a.task.id) ? -1 : 0) - (c.task?.k === 'work' && sites.some(x => x.id === c.task.id) ? -1 : 0));
  for (const u of vs) {
    const keep = u.task && u.task.k === 'work' ? sites.find(x => x.id === u.task.id && used.get(x.id) < workerSlots(x)) : null;
    const site = keep || sites.find(x => used.get(x.id) < workerSlots(x));
    if (!site) { waiting.push(u); continue; }
    used.set(site.id, used.get(site.id) + 1);
    if (keep) continue;
    u.task = { k: 'work', id: site.id, ph: 'go' }; u.path = null;
  }
  if (waiting.length) cmdMove(state, waiting.map(v => v.id), cx, cy + b.size / 2 + 0.6);
  return waiting.length;
}

// Watchmen walk back and forth between two of their owner's Watch Towers.
export function cmdPatrol(state, ids, aId, bId) {
  const a = get(state, aId), b = get(state, bId);
  if (!a || !b || a === b || a.type !== 'tower' || b.type !== 'tower' || !a.done || !b.done) return 'Pick two finished Watch Towers';
  const d = hyp(a.tx - b.tx, a.ty - b.ty);
  if (d > PATROL.maxDist) return `Those towers are ${Math.round(d)} tiles apart – at most ${PATROL.maxDist}`;
  const ws = clearQueues(units(state, ids)).filter(u => u.type === 'watchman' && u.owner === a.owner);
  if (!ws.length) return 'Only Watchmen can patrol';
  ws.forEach((u, i) => { u.task = { k: 'patrol', a: a.id, b: b.id, leg: i % 2 }; u.path = null; });
  state.territoryDirty = true;
  return null;
}
export const corridorKey = (a, b) => a < b ? a + '-' + b : b + '-' + a;

// The villager currently working a field (or heading to it), if any.
export function activeFarmer(state, f) {
  const o = f.farmer && get(state, f.farmer);
  return o && !o.dead && o.task && o.task.k === 'farm' && o.task.id === f.id ? o : null;
}

// One farmer per field. Villagers sent to an occupied field take the nearest free field instead
// (within 12 tiles); if there is none they wait next to the field. Returns how many got no field.
export function cmdFarm(state, ids, fid) {
  const f = get(state, fid);
  const vs = units(state, ids).filter(u => u.type === 'villager');
  if (!f || !vs.length) return 0;
  if (f.demolishing) return vs.length;
  // (no clearQueues here: afterBuild calls this once the queue is empty anyway)
  const [cx, cy] = centerOf(f);
  const fields = state.ents.filter(e => e.type === 'farm' && e.owner === f.owner && e.done && !e.dead && (e === f || hyp(centerOf(e)[0] - cx, centerOf(e)[1] - cy) < 12))
    .sort((a, b) => (a === f ? -1 : b === f ? 1 : hyp(centerOf(a)[0] - cx, centerOf(a)[1] - cy) - hyp(centerOf(b)[0] - cx, centerOf(b)[1] - cy)));
  // the current farmer of the tapped field keeps it
  vs.sort((a, b) => (activeFarmer(state, f) === b) - (activeFarmer(state, f) === a));
  const taken = new Set();
  const waiting = [];
  for (const u of vs) {
    // free = nobody working it, or this villager already is (tasks are reassigned as we go, so a
    // selected villager that moves to another field frees its old one for the next in line)
    const field = fields.find(x => !taken.has(x.id) && (!activeFarmer(state, x) || activeFarmer(state, x) === u));
    if (!field) { waiting.push(u); continue; }
    taken.add(field.id);
    const crop = field.crop || 'food';
    if (u.carry.res !== crop) u.carry = { res: crop, n: 0 };
    field.farmer = u.id;
    u.task = { k: 'farm', id: field.id, ph: 'go', sowOrder: field.food <= 0 }; u.path = null;
  }
  if (waiting.length) cmdMove(state, waiting.map(v => v.id), cx, cy + f.size / 2 + 0.6);
  return waiting.length;
}

export function cmdDropoff(state, ids, bid) {
  for (const u of units(state, ids)) {
    if (u.type !== 'villager' || !u.carry.n) continue;
    u.task = { k: 'drop', id: bid }; u.path = null;
  }
}

export function cmdAttack(state, ids, tid) {
  const t = get(state, tid);
  if (isSpecial(t)) { const [cx, cy] = centerOf(t); cmdMove(state, ids, cx, cy); return 'claim'; }
  for (const u of clearQueues(units(state, ids))) { u.task = { k: 'attack', id: tid }; u.path = null; }
}

// Villagers carry goods out of a claimed castle to the nearest storehouse
export function cmdLoot(state, ids, bid) {
  const b = get(state, bid);
  if (!b || b.type !== 'castle' || !lootGood(b)) return 0;
  let n = 0;
  for (const u of clearQueues(units(state, ids))) if (u.type === 'villager' && u.owner === b.owner) { u.task = { k: 'loot', id: bid, ph: 'go' }; u.path = null; n++; }
  return n;
}

// ---------- update ----------

export function update(state, dt) {
  if (state.winner >= 0) return;
  state0 = state;
  state.time += dt;
  for (const e of state.ents) {
    if (e.dead) continue;
    if (e.kind === 'u') updateUnit(state, e, dt); else updateBuilding(state, e, dt);
  }
  separate(state, dt);
  updateProjectiles(state, dt);
  updateSites(state, dt);
  updateWalls(state, dt);
  if (state.fx && state.fx.length) state.fx = state.fx.filter(f => (f.t += dt) < (f.life || 1));
  updateEconomy(state, dt);
  updateProduction(state, dt);
  updateWear(state, dt);
  state.jobT = (state.jobT || 0) - dt; dispatchJobs(state);
  if (state.ents.some(e => e.dead)) {
    state.ents = state.ents.filter(e => { if (e.dead) state.byId.delete(e.id); return !e.dead; });
    recountPop(state);
  }
  updateClaims(state, dt);
  state.fogT -= dt;
  if (state.fogT <= 0) { state.fogT = 0.25; updateFog(state); }
  state.checkT -= dt;
  if (state.checkT <= 0) { state.checkT = 1; recountPop(state); checkWin(state); }
}

// Unclaimed buildings (custom maps): the side with a unit next to it for CLAIM.time seconds,
// and no rival unit within CLAIM.guard tiles, takes it over.
// Special sites can also be taken from their owner: rival units next to it for CLAIM.reclaim seconds,
// none of the owner's units within CLAIM.guard tiles. A castle can't be claimed while its guards live.
export const claimTime = b => b.owner >= 0 ? CLAIM.reclaim : CLAIM.time;
function updateClaims(state, dt) {
  for (const b of state.ents) {
    if (b.kind !== 'b' || b.dead || (b.owner >= 0 && !BUILDINGS[b.type].special)) continue;
    if (b.type === 'castle' && guardsOf(state, b).length) { b.claim = null; continue; }
    const r = rectOf(b);
    const near = state.ents.filter(u => u.kind === 'u' && !u.dead && distToRect(u.x, u.y, r) <= CLAIM.guard);
    const at = new Set(near.filter(u => distToRect(u.x, u.y, r) <= CLAIM.range).map(u => u.owner));
    const sides = new Set(near.map(u => u.owner));
    if (at.size !== 1 || sides.size !== 1) { b.claim = null; continue; }
    const p = [...at][0];
    if (p < 0 || p === b.owner) { b.claim = null; continue; }
    if (!b.claim || b.claim.p !== p) b.claim = { p, t: 0 };
    b.claim.t += dt;
    if (b.claim.t >= claimTime(b)) {
      const from = b.owner;
      if (from >= 0) onSiteFlip(state, b);
      b.owner = p; b.claim = null;
      if (from >= 0) state.events.push({ type: 'lostSite', owner: from, building: b.type });
      if (b.type === 'house') initHouse(b);
      state.territoryDirty = true; autoLink(state, b); recountPop(state);
      state.events.push({ type: 'claimed', owner: p, building: b.type, x: centerOf(b)[0], y: centerOf(b)[1] });
    }
  }
}

function checkWin(state) {
  const goal = GOALS.find(g => g.id === state.goal);
  if (goal && goal.residents) for (let p = 0; p < 2; p++) {
    if (state.players[p].isAI || (state.players[p].residents || 0) < goal.residents) continue;
    state.winner = p; state.events.push({ type: 'gameover', winner: p, reason: 'residents' }); return;
  }
  for (let p = 0; p < 2; p++) {
    const alive = state.ents.some(e => e.owner === p && !e.dead && (e.type === 'towncenter' || e.type === 'villager'));
    if (!alive) { state.winner = 1 - p; state.events.push({ type: 'gameover', winner: 1 - p }); }
  }
}

// explored land is kept per player (placement depends on it, so it is part of the simulation);
// visible is only for the screen: what state.viewer (the player on this device, not saved) sees right now
function updateFog(state) {
  const vis = state.visible; vis.fill(0);
  const viewer = state.viewer || 0;
  for (const e of state.ents) {
    if (!(e.owner === 0 || e.owner === 1) || e.dead) continue;
    const ex = state.exploredBy[e.owner], mark = e.owner === viewer;
    const sight = e.kind === 'u' ? UNITS[e.type].sight : (e.done ? BUILDINGS[e.type].sight : 2);
    const [cx, cy] = centerOf(e);
    const r = sight + (e.kind === 'b' ? e.size / 2 : 0);
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(MAP_W - 1, Math.floor(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(MAP_H - 1, Math.floor(cy + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) { const i = y * MAP_W + x; ex[i] = 1; if (mark) vis[i] = 1; }
    }
  }
}

// the player whose view this device shows (fog, visibility); not part of the simulation and not saved
export function setViewer(state, p) {
  state.viewer = p;
  state.explored = state.exploredBy[p];
}

// what the player on this device (state.viewer) sees; for the screen only
export function isVisibleTo0(state, e) {
  if (e.owner === (state.viewer || 0)) return true;
  if (e.kind === 'u') return state.visible[idx(Math.floor(e.x), Math.floor(e.y))] === 1;
  // buildings: seen once explored
  for (let y = e.ty; y < e.ty + e.size; y++) for (let x = e.tx; x < e.tx + e.size; x++) if (state.explored[idx(x, y)]) return true;
  return false;
}

// ---- movement ----

// Move unit towards a rect until within range. Returns 'arrived' | 'moving' | 'fail'.
export function approach(state, u, rect, range, dt, moving = false) {
  const d = distToRect(u.x, u.y, rect);
  if (d <= range) { u.path = null; return 'arrived'; }
  const key = rect.x + ',' + rect.y + ',' + rect.w;
  u.repath -= dt;
  if (!u.path || u.pathKey !== key && (!moving || u.repath <= 0)) {
    // range 0 = walk onto the rect (findPath falls back to "adjacent" if it is fully blocked)
    const { path, reached } = findPath(state.map, u.x, u.y, { ...rect, adjacent: range > 0.01, owner: u.owner });
    u.path = path; u.pathKey = key; u.reached = reached; u.repath = 0.6;
  }
  if (!u.path.length) {
    // at end of path but not in range: if target was unreachable, give up; else nudge straight to it
    if (!u.reached) return 'fail';
    const [tx, ty] = [Math.max(rect.x, Math.min(u.x, rect.x + rect.w)), Math.max(rect.y, Math.min(u.y, rect.y + rect.h))];
    stepTowards(u, tx, ty, dt);
    return distToRect(u.x, u.y, rect) <= range + 0.05 ? 'arrived' : 'moving';
  }
  followPath(u, dt);
  return 'moving';
}

export function stepTowards(u, x, y, dt) {
  u.moving = true;
  const dx = x - u.x, dy = y - u.y, d = hyp(dx, dy);
  const s = UNITS[u.type].speed * speedAt(state0.map, u.x, u.y) * dt;
  if (d <= s) { u.x = x; u.y = y; tread(state0, u); return true; }
  u.x += dx / d * s; u.y += dy / d * s; tread(state0, u);
  if (Math.abs(dx) > 0.01) u.face = dx > 0 ? 1 : -1;
  return false;
}

function followPath(u, dt) {
  let budget = dt;
  const map = state0.map;
  while (u.path.length && budget > 0) {
    const [px, py] = u.path[0];
    const ptx = Math.floor(px), pty = Math.floor(py);
    if (ptx !== Math.floor(u.x) || pty !== Math.floor(u.y)) {
      const i = idx(ptx, pty);
      // a wall went up on the way: plan again
      if (!passFor(map, ptx, pty, u.owner)) { u.path = null; u.moving = true; return; }
      // own gate shut (enemies near): wait at it, unless posted to this gate
      if (map.gate[i] & GATE_SHUT && !isPostedAt(u, map.occ[i])) { u.waitGate = true; return; }
    }
    const d = hyp(px - u.x, py - u.y);
    if (d < CORNER && u.path.length > 1) { u.path.shift(); continue; } // start the turn a bit early: rounded bends
    const v = UNITS[u.type].speed * speedAt(state0.map, u.x, u.y), s = v * budget;
    if (d <= s) { u.x = px; u.y = py; u.path.shift(); budget -= d / v; tread(state0, u); }
    else { stepTowards(u, px, py, budget); budget = 0; }
  }
  u.moving = true;
}

// Units only push *idle* units aside. Moving and working units are never pushed,
// and they may overlap each other briefly – this is what prevents head-on deadlocks
// and crowds blocking a tree or drop-off point.
function separate(state, dt) {
  const us = state.ents.filter(e => e.kind === 'u' && !e.dead);
  for (let i = 0; i < us.length; i++) {
    const a = us[i];
    for (let j = i + 1; j < us.length; j++) {
      const b = us[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const min = UNITS[a.type].radius + UNITS[b.type].radius;
      if (Math.abs(dx) > min || Math.abs(dy) > min) continue;
      const d = hyp(dx, dy);
      if (d >= min) continue;
      const wa = a.moving || a.working ? 0 : 1, wb = b.moving || b.working ? 0 : 1;
      if (!wa && !wb) continue;
      const push = Math.min(min - d, 2.5 * dt) / (wa + wb);
      let nx = dx / d, ny = dy / d;
      if (!(d > 0.001)) [nx, ny] = DIRS16[(a.id * 7) % 16];   // on top of each other: a fixed direction per unit (no trig)
      if (wa) nudge(state, a, -nx * push, -ny * push);
      if (wb) nudge(state, b, nx * push, ny * push);
    }
  }
}
// Move a unit by (dx,dy) unless that enters a blocked tile; slide along walls if possible.
function nudge(state, u, dx, dy) {
  const ok = (x, y) => passable(state.map, Math.floor(x), Math.floor(y)) || (Math.floor(x) === Math.floor(u.x) && Math.floor(y) === Math.floor(u.y));
  if (ok(u.x + dx, u.y + dy)) { u.x += dx; u.y += dy; }
  else if (ok(u.x + dx, u.y)) u.x += dx;
  else if (ok(u.x, u.y + dy)) u.y += dy;
}

// ---- unit behaviour ----

function updateUnit(state, u, dt) {
  const def = UNITS[u.type];
  if (u.boat && !(u.task && u.task.k === 'work')) {
    const tl = nearestFreeTile(state.map, Math.floor(u.x), Math.floor(u.y));
    if (tl) { u.x = tl[0] + 0.5; u.y = tl[1] + 0.5; }
    u.boat = false; u.path = null;
  }
  u.cd = Math.max(0, u.cd - dt);
  if (u.swing > 0) u.swing = Math.max(0, u.swing - dt);   // attack animation (here, not in the renderer: it is saved)
  u.moving = false; u.working = false; u.waitGate = false;
  if (u.onWall && !(u.task && u.task.k === 'post')) stepOff(state, u);
  if (def.fantasy) castSpells(state, u, dt);
  const t = u.task;
  if (!t) { if (u.owner === NEUTRAL) return; idleBehaviour(state, u, dt); return; }
  switch (t.k) {
    case 'move': {
      const r = approach(state, u, { x: Math.floor(t.x), y: Math.floor(t.y), w: 1, h: 1 }, 0, dt);
      if (r === 'arrived') { if (stepTowards(u, t.x, t.y, dt)) u.task = null; }
      else if (r === 'fail') u.task = null;
      break;
    }
    case 'patrol': {
      const a = get(state, t.a), b = get(state, t.b);
      if (!a || !b || a.dead || b.dead) { u.task = null; break; }
      u.scan -= dt;
      if (u.scan <= 0 && !atPeace(state)) {
        u.scan = 0.4;
        const enemy = findEnemy(state, u, def.sight, false);
        if (enemy) { u.task = { k: 'attack', id: enemy.id, resume: t }; u.path = null; break; }
      }
      const target = t.leg ? b : a;
      const r = approach(state, u, rectOf(target), 1.2, dt);
      if (r !== 'moving') { t.leg = t.leg ? 0 : 1; u.path = null; }
      break;
    }
    case 'amove': {
      u.scan -= dt;
      if (u.scan <= 0) {
        u.scan = 0.4;
        const enemy = findEnemy(state, u, def.sight, true, u.owner === 1 && atPeace(state));
        if (enemy) { u.task = { k: 'attack', id: enemy.id, resume: t }; u.path = null; break; }
      }
      const r = approach(state, u, { x: Math.floor(t.x), y: Math.floor(t.y), w: 1, h: 1 }, 0.3, dt);
      if (r === 'fail') { breach(state, u, { x: Math.floor(t.x), y: Math.floor(t.y), w: 1, h: 1 }, t); break; }
      if (r !== 'moving') u.task = null;
      break;
    }
    case 'guard': doGuard(state, u, t, dt); break;
    case 'post': doPost(state, u, t, dt); break;
    case 'loot': doLoot(state, u, t, dt); break;
    case 'attack': doAttack(state, u, t, dt); break;
    case 'gather': doGather(state, u, t, dt); break;
    case 'farm': doFarm(state, u, t, dt); break;
    case 'work': doWork(state, u, t, dt); break;
    case 'build': doBuild(state, u, t, dt); break;
    case 'repair': doRepair(state, u, t, dt); break;
    case 'demolish': doDemolish(state, u, t, dt); break;
    case 'road': doRoad(state, u, t, dt); break;
    case 'drop': {
      const b = get(state, t.id);
      if (!b || !b.done) { u.task = null; break; }
      const r = approach(state, u, rectOf(b), INTERACT, dt);
      if (r === 'arrived') { deposit(state, u, b); u.task = null; }
      else if (r === 'fail') u.task = null;
      break;
    }
  }
}

function idleBehaviour(state, u, dt) {
  if (!UNITS[u.type].military) return;
  u.scan -= dt;
  if (u.scan > 0) return;
  u.scan = 0.5;
  // at peace only neutral guards are fair game
  const enemy = findEnemy(state, u, UNITS[u.type].sight, true, atPeace(state));
  if (enemy) { u.task = { k: 'attack', id: enemy.id, resume: { k: 'move', x: u.x, y: u.y }, leash: 1 }; u.path = null; }
}

export function findEnemy(state, u, range, includeBuildings, neutralOnly = false) {
  let best = null, bestD = Infinity;
  for (const e of state.ents) {
    if (e.dead || e.owner === u.owner || e.owner === -1) continue;   // unclaimed buildings are nobody's enemy
    if (neutralOnly && e.owner !== NEUTRAL) continue;
    if (e.kind === 'b' && (!includeBuildings || e.type === 'farm' || e.owner < 0 || BUILDINGS[e.type].special || BUILDINGS[e.type].wall)) continue; // walls only when in the way
    const d = e.kind === 'u' ? hyp(e.x - u.x, e.y - u.y) : distToRect(u.x, u.y, rectOf(e)) + 3; // prefer units
    if (d < bestD && d <= range + (e.kind === 'b' ? 3 : 0)) { best = e; bestD = d; }
  }
  return best;
}

function doAttack(state, u, t, dt) {
  const def = UNITS[u.type];
  const target = get(state, t.id);
  if (!target || target.dead) {
    u.task = t.resume || null; u.path = null;
    if (!u.task && def.military) idleBehaviour(state, u, 1);
    return;
  }
  // leash: idle units that auto-engaged don't chase forever
  if (t.leash && t.resume && hyp(u.x - t.resume.x, u.y - t.resume.y) > (t.leashR || def.sight + 4)) { u.task = t.resume; u.path = null; return; }
  let inRange;
  if (target.kind === 'u') {
    const d = hyp(target.x - u.x, target.y - u.y) - def.radius - UNITS[target.type].radius;
    if (d <= def.range) { inRange = true; u.path = null; }
    else {
      const r = approach(state, u, { x: Math.floor(target.x), y: Math.floor(target.y), w: 1, h: 1 }, 0, dt, true);
      if (r === 'fail') { breach(state, u, { x: Math.floor(target.x), y: Math.floor(target.y), w: 1, h: 1 }, t.resume || null); return; }
      inRange = hyp(target.x - u.x, target.y - u.y) - def.radius - UNITS[target.type].radius <= def.range;
    }
  } else {
    const r = approach(state, u, rectOf(target), Math.max(def.range, INTERACT), dt);
    if (r === 'fail') { breach(state, u, rectOf(target), t.resume || null); return; }
    inRange = r === 'arrived';
  }
  if (inRange) {
    u.working = true;
    const [tx] = centerOf(target);
    u.face = tx >= u.x ? 1 : -1;
    if (u.cd <= 0) {
      u.cd = def.cooldown;
      u.swing = 0.25;
      if (def.projectile) shoot(state, u.x, u.y, target, def.attack, u.owner);
      else damage(state, target, def.attack, u);
    }
  }
}

// A military unit that can't reach its target attacks the rival wall or gate in its way; afterwards it
// carries on with `then` (its earlier order). Without a wall in the way it gives up.
function breach(state, u, rect, then) {
  const w = UNITS[u.type].military && breachTarget(state, u, rect);
  if (w) { u.task = { k: 'attack', id: w.id, resume: then || (u.task && u.task.k === 'attack' ? u.task : null) }; if (u.task.resume && u.task.resume.k === 'attack' && u.task.resume.id === w.id) u.task.resume = null; }
  else u.task = then && then !== u.task ? then : null;
  u.path = null;
}

export function shoot(state, x, y, target, dmg, owner) {
  state.projectiles.push({ x, y, sx: x, sy: y, tid: target.id, dmg, owner, life: 3 });
}

function updateProjectiles(state, dt) {
  for (const p of state.projectiles) {
    if (p.fire) { updateFireball(state, p, dt); continue; }
    const t = get(state, p.tid);
    p.life -= dt;
    if (!t || t.dead) { p.life = 0; continue; }
    const [tx, ty] = centerOf(t);
    const dx = tx - p.x, dy = ty - p.y, d = hyp(dx, dy);
    const s = 9 * dt;
    if (d <= s + (t.kind === 'b' ? t.size / 2 : 0.1)) { damage(state, t, p.dmg, { owner: p.owner }); p.life = 0; }
    else { p.x += dx / d * s; p.y += dy / d * s; }
  }
  state.projectiles = state.projectiles.filter(p => p.life > 0);
}

export function damage(state, target, amount, attacker) {
  if (target.dead) return;
  const def = target.kind === 'u' ? UNITS[target.type] : BUILDINGS[target.type];
  if (target.kind === 'b' && (def.special || target.owner < 0)) return;     // special and unclaimed sites can't be destroyed
  if (target.onWall) amount *= GATE.wallDamage;
  if (def.gate) {
    // the tiles of one gate share their hit points
    const g = gateGroup(state, target), dmg = Math.max(1, amount - (def.armor || 0)) / g.length;
    for (const t of g) { t.hp -= dmg; t.hitT = 0.15; }
    for (const t of g) if (t.hp <= 0) kill(state, t);
    return;
  }
  target.hp -= Math.max(1, amount - (def.armor || 0));
  target.hitT = 0.15;
  if (target.owner === 1 && attacker.owner === 0 && atPeace(state)) { state.provoked = true; state.events.push({ type: 'provoked' }); }
  const tp = state.players[target.owner];
  if (tp && !tp.isAI && attacker.owner !== target.owner && attacker.owner >= 0 && state.time - tp.lastAlert > 20) {
    tp.lastAlert = state.time;
    const [x, y] = centerOf(target);
    state.events.push({ type: 'attacked', owner: target.owner, x, y });
  }
  // retaliate
  if (target.kind === 'u' && attacker.id && !attacker.dead && attacker.kind === 'u' && UNITS[target.type].military && (!target.task || target.task.k === 'move' && target.owner === 1 || target.task.k === 'guard')) {
    const guard = target.task && target.task.k === 'guard';
    target.task = { k: 'attack', id: attacker.id, resume: target.task || { k: 'move', x: target.x, y: target.y }, leash: 1, leashR: guard ? GUARD.leash : undefined };
    target.path = null;
  }
  if (target.hp <= 0) kill(state, target);
}

// ---- economy behaviour ----

export function nearestDropoff(state, u, res) {
  let best = null, bestD = Infinity;
  for (const e of state.ents) {
    if (e.kind !== 'b' || e.owner !== u.owner || !e.done || e.dead || e.demolishing) continue;
    const dr = BUILDINGS[e.type].dropoff;
    if (!dr || !dr.includes(res)) continue;
    const d = distToRect(u.x, u.y, rectOf(e));
    if (d < bestD) { best = e; bestD = d; }
  }
  return best;
}

export function deposit(state, u, b) {
  if (u.carry.n > 0 && u.carry.res) {
    // difficulty: the computer opponent's villagers bring in more or less (whole units; the rest is kept for later)
    let n = u.carry.n;
    const pl = state.players[u.owner];
    if (pl.isAI && !(u.task && u.task.k === 'loot')) {
      const mul = (DIFFICULTY[state.difficulty] || DIFFICULTY.normal).gather;
      if (mul !== 1) { const x = n * mul + (pl.gAcc || 0); n = Math.floor(x); pl.gAcc = x - n; }
    }
    if (!(u.task && u.task.k === 'loot')) record(state, u.owner, 'made', u.carry.res, n, u.task && u.task.k === 'farm' ? 'Farms' : 'Villagers');
    if (b) receive(state, b, u.carry.res, n);
    else pl.res[u.carry.res] += n;
  }
  u.carry.n = 0; u.acc = 0;
}

function goDrop(state, u, t, dt) {
  const b = (t.drop && get(state, t.drop)) || nearestDropoff(state, u, u.carry.res);
  if (!b || b.dead) { t.drop = 0; return 'none'; }
  t.drop = b.id;
  const r = approach(state, u, rectOf(b), INTERACT, dt);
  if (r === 'arrived') {
    // a production building filled up meanwhile: take it on to a storehouse instead
    if (BUILDINGS[b.type].prod && ((b.inStock && b.inStock[u.carry.res]) || 0) + u.carry.n > IN_CAP) {
      const store = nearestDropoff(state, u, u.carry.res);
      if (store) { t.drop = store.id; u.path = null; return 'moving'; }
    }
    deposit(state, u, b); t.drop = 0; return 'done';
  }
  if (r === 'fail') { t.drop = 0; return 'none'; }
  return 'moving';
}

function doGather(state, u, t, dt) {
  const map = state.map;
  if (t.ph === 'drop') {
    const r = goDrop(state, u, t, dt);
    if (r === 'done') { t.ph = 'go'; u.path = null; }
    else if (r === 'none') u.task = null;
    return;
  }
  const i = idx(t.tx, t.ty);
  const tr = map.res[i];
  if (!tr || TILE_RES[tr].res !== t.res) {
    const next = findNearestResource(map, t.tx + 0.5, t.ty + 0.5, t.res, 10);
    if (next) { t.tx = next.tx; t.ty = next.ty; t.ph = 'go'; u.path = null; }
    else if (u.carry.n > 0) { t.ph = 'drop'; t.last = true; u.path = null; }
    else u.task = null;
    return;
  }
  if (t.ph === 'go') {
    const r = approach(state, u, { x: t.tx, y: t.ty, w: 1, h: 1 }, INTERACT, dt);
    if (r === 'arrived') t.ph = 'work';
    else if (r === 'fail') {
      // try another tile of the same kind
      const next = findNearestResource(map, u.x, u.y, t.res, 10, (x, y) => x === t.tx && y === t.ty);
      if (next && !t.retried) { t.tx = next.tx; t.ty = next.ty; t.retried = true; u.path = null; }
      else u.task = null;
    }
    return;
  }
  // work
  u.working = true;
  u.face = t.tx + 0.5 >= u.x ? 1 : -1;
  u.acc += TILE_RES[tr].rate * dt;
  while (u.acc >= 1 && map.amt[i] > 0 && u.carry.n < CARRY) {
    u.acc -= 1; map.amt[i]--; u.carry.n++;
  }
  if (map.amt[i] <= 0) { map.res[i] = R.NONE; map.amt[i] = 0; state.dirtyTiles.push(i); }
  if (u.carry.n >= CARRY) { t.ph = 'drop'; u.path = null; }
}

// villagers carrying goods out of a claimed castle (its stock was recorded as made when claimed)
function doLoot(state, u, t, dt) {
  const b = get(state, t.id);
  if (t.ph === 'drop') {
    const r = goDrop(state, u, t, dt);
    if (r === 'done') { t.ph = 'go'; u.path = null; } else if (r === 'none') u.task = null;
    return;
  }
  if (!b || b.dead || b.owner !== u.owner || !lootGood(b)) { if (u.carry.n) { t.ph = 'drop'; u.path = null; } else u.task = null; return; }
  const r = approach(state, u, rectOf(b), INTERACT, dt);
  if (r === 'fail') { u.task = null; return; }
  if (r !== 'arrived') return;
  const g = lootGood(b), n = Math.min(CARRY, b.stock[g]);
  b.stock[g] -= n; u.carry = { res: g, n };
  record(state, u.owner, 'made', g, n, 'Castle');
  t.ph = 'drop'; t.drop = 0; u.path = null;
}

function doWork(state, u, t, dt) {
  const b = get(state, t.id);
  if (!b || b.dead || !b.done || b.demolishing) { u.task = null; return; }
  const others = activeWorkers(state, b).filter(w => w !== u);
  if (others.length >= workerSlots(b) && others.every(w => w.id < u.id)) { u.task = null; return; } // over-staffed: newest leaves
  if (BUILDINGS[b.type].trade) return doTradeJob(state, u, t, b, dt);
  if (BUILDINGS[b.type].mason) return doMasonJob(state, u, t, b, dt);
  if (BUILDINGS[b.type].gather) return doGatherJob(state, u, t, b, dt);
  if (BUILDINGS[b.type].fish) return doFishJob(state, u, t, b, dt);
  if (t.ph === 'go') {
    const r = approach(state, u, rectOf(b), INTERACT, dt);
    if (r === 'arrived') t.ph = 'work'; else if (r === 'fail') u.task = null;
    return;
  }
  if (distToRect(u.x, u.y, rectOf(b)) > INTERACT + 0.3) { t.ph = 'go'; return; } // pushed away
  u.working = b.pt != null;
  u.face = b.tx + b.size / 2 >= u.x ? 1 : -1;
}

// ---- fishers: walk to the shore, row out to a spot with fish, fish it out, row back, bring the catch ----
const isWater = (map, x, y) => inBounds(x, y) && map.terrain[idx(x, y)] === 1;
// shore point for a hut: a water tile in reach next to walkable land, nearest to the hut
function landing(state, b) {
  const map = state.map, [cx, cy] = centerOf(b), R = BUILDINGS[b.type].fish.radius;
  let best = null, bd = Infinity;
  for (let y = Math.floor(cy - R); y <= cy + R; y++) for (let x = Math.floor(cx - R); x <= cx + R; x++) {
    if (!isWater(map, x, y)) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (!passable(map, x + dx, y + dy)) continue;
      const d = hyp(x + 0.5 - cx, y + 0.5 - cy);
      if (d < bd) { bd = d; best = { wx: x, wy: y, lx: x + dx, ly: y + dy }; }
    }
  }
  return best;
}
// breadth-first path over water tiles (lakes are small)
function waterPath(map, sx, sy, tx, ty) {
  const start = idx(sx, sy), goal = idx(tx, ty), prev = new Map([[start, -1]]), q = [start];
  for (let k = 0; k < q.length; k++) {
    const i = q[k];
    if (i === goal) break;
    const x = i % MAP_W, y = (i / MAP_W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (!isWater(map, nx, ny) || (dx && dy && (!isWater(map, x + dx, y) || !isWater(map, x, y + dy)))) continue;
      const j = idx(nx, ny);
      if (!prev.has(j)) { prev.set(j, i); q.push(j); }
    }
  }
  if (!prev.has(goal)) return null;
  const path = [];
  for (let i = goal; i !== start; i = prev.get(i)) path.push([(i % MAP_W) + 0.5, ((i / MAP_W) | 0) + 0.5]);
  return path.reverse();
}
// best fishing spot in reach and on the same lake as the landing: most fish around it
function fishingSpot(state, b, land) {
  const map = state.map, [cx, cy] = centerOf(b), R = BUILDINGS[b.type].fish.radius;
  let best = null, bv = 4;
  for (let y = Math.floor(cy - R); y <= cy + R; y++) for (let x = Math.floor(cx - R); x <= cx + R; x++) {
    if (!isWater(map, x, y) || hyp(x + 0.5 - cx, y + 0.5 - cy) > R) continue;
    let v = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (isWater(map, x + dx, y + dy)) v += map.fish[idx(x + dx, y + dy)];
    if (v > bv && waterPath(map, land.wx, land.wy, x, y)) { bv = v; best = { x, y }; }
  }
  return best;
}
function rowAlong(u, dt) {
  let budget = 1.4 * dt;
  while (u.path && u.path.length && budget > 0) {
    const [px, py] = u.path[0], d = hyp(px - u.x, py - u.y);
    if (d <= budget) { u.x = px; u.y = py; u.path.shift(); budget -= d; }
    else { if (Math.abs(px - u.x) > 0.01) u.face = px > u.x ? 1 : -1; u.x += (px - u.x) / d * budget; u.y += (py - u.y) / d * budget; budget = 0; }
  }
  u.moving = true;
  return !u.path || !u.path.length;
}
function doFishJob(state, u, t, b, dt) {
  const f = BUILDINGS[b.type].fish, map = state.map;
  if (u.carry.res !== 'fish') u.carry = { res: 'fish', n: 0 };
  const land = t.land || (t.land = landing(state, b));
  if (!land) { u.task = null; return; }
  switch (t.ph) {
    case 'go': case 'work': t.ph = u.carry.n >= f.carry ? 'home' : 'shore'; return;
    case 'shore': {   // walk to the landing and get into the boat
      const r = approach(state, u, { x: land.lx, y: land.ly, w: 1, h: 1 }, 0, dt);
      if (r === 'fail') { u.task = null; return; }
      if (r !== 'arrived') return;
      const spot = fishingSpot(state, b, land);
      if (!spot) { t.ph = 'wait'; return; }
      u.boat = true; u.x = land.wx + 0.5; u.y = land.wy + 0.5;
      t.spot = spot; u.path = waterPath(map, land.wx, land.wy, spot.x, spot.y) || [];
      t.ph = 'row';
      return;
    }
    case 'row': if (rowAlong(u, dt)) t.ph = 'fish'; return;
    case 'fish': {
      u.working = true;
      u.acc += f.rate * dt;
      while (u.acc >= 1 && u.carry.n < f.carry) {
        // take a fish from the richest water tile around the boat
        let bi = -1, bv = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const x = t.spot.x + dx, y = t.spot.y + dy;
          if (isWater(map, x, y) && map.fish[idx(x, y)] > bv) { bv = map.fish[idx(x, y)]; bi = idx(x, y); }
        }
        u.acc -= 1;
        if (bi < 0) break;
        map.fish[bi]--; u.carry.n++;
      }
      if (u.carry.n >= f.carry) { t.ph = 'rowback'; u.path = waterPath(map, t.spot.x, t.spot.y, land.wx, land.wy) || []; return; }
      // spot fished out: move the boat to a better one
      let left = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (isWater(map, t.spot.x + dx, t.spot.y + dy)) left += map.fish[idx(t.spot.x + dx, t.spot.y + dy)];
      if (left < 2) {
        const spot = fishingSpot(state, b, land);
        if (!spot) { t.ph = 'rowback'; u.path = waterPath(map, t.spot.x, t.spot.y, land.wx, land.wy) || []; return; }
        u.path = waterPath(map, t.spot.x, t.spot.y, spot.x, spot.y) || []; t.spot = spot; t.ph = 'row';
      }
      return;
    }
    case 'rowback': if (rowAlong(u, dt)) { u.boat = false; u.x = land.lx + 0.5; u.y = land.ly + 0.5; u.path = null; t.ph = 'home'; } return;
    case 'home': {
      const r = approach(state, u, rectOf(b), INTERACT, dt);
      if (r === 'fail') { u.task = null; return; }
      if (r !== 'arrived') return;
      if ((b.out || 0) >= HUT_BUFFER) { t.ph = 'wait'; return; }
      record(state, u.owner, 'made', 'fish', u.carry.n, 'Fishery');
      b.out = (b.out || 0) + u.carry.n; u.carry.n = 0; u.acc = 0;
      t.ph = 'shore';
      return;
    }
    case 'wait':
      approach(state, u, rectOf(b), INTERACT, dt);
      t.waitT = (t.waitT || 0) + dt;
      if (t.waitT > 4) { t.waitT = 0; t.ph = u.carry.n >= f.carry ? 'home' : 'shore'; }
      return;
  }
}

// Loggers / miners: work resource tiles within the hut's radius, carry the goods to the hut.
function doGatherJob(state, u, t, b, dt) {
  const g = BUILDINGS[b.type].gather;
  const code = digCode(state, b), res = DIG_GOOD[code];
  const map = state.map;
  const [hx, hy] = centerOf(b);
  if (u.carry.res !== res) {
    // the mine switched: bring what is already dug to the hut first, then carry the new kind
    if (u.carry.n > 0 && BUILDINGS[b.type].gather.codes.length > 1 && t.ph !== 'return') { t.ph = 'return'; u.path = null; }
    else if (!u.carry.n) u.carry = { res, n: 0 };
  }
  if (t.ph === 'go' || t.ph === 'work') t.ph = 'seek';
  if (t.ph === 'seek') {
    if (u.carry.n >= g.carry) { t.ph = 'return'; return; }
    const tree = findNearestResource(map, u.x, u.y, res, g.radius * 2, (x, y) => hyp(x + 0.5 - hx, y + 0.5 - hy) > g.radius);
    if (!tree) { t.ph = u.carry.n ? 'return' : 'wait'; return; }
    t.tx = tree.tx; t.ty = tree.ty; t.ph = 'walk'; u.path = null;
    return;
  }
  if (t.ph === 'wait') {
    // no trees left in reach: stand by the hut, look again now and then
    approach(state, u, rectOf(b), INTERACT, dt);
    t.waitT = (t.waitT || 0) + dt;
    if (t.waitT > 3) { t.waitT = 0; t.ph = 'seek'; }
    return;
  }
  if (t.ph === 'walk' || t.ph === 'chop') {
    const i = idx(t.tx, t.ty);
    if (map.res[i] !== code) { t.ph = 'seek'; return; }
    if (t.ph === 'walk') {
      const r = approach(state, u, { x: t.tx, y: t.ty, w: 1, h: 1 }, INTERACT, dt);
      if (r === 'arrived') t.ph = 'chop'; else if (r === 'fail') t.ph = 'seek';
      return;
    }
    u.working = true;
    u.face = t.tx + 0.5 >= u.x ? 1 : -1;
    u.acc += TILE_RES[code].rate * g.rateMul * dt;
    while (u.acc >= 1 && map.amt[i] > 0 && u.carry.n < g.carry) { u.acc -= 1; map.amt[i]--; u.carry.n++; }
    if (map.amt[i] <= 0) { map.res[i] = R.NONE; map.amt[i] = 0; state.dirtyTiles.push(i); t.ph = 'seek'; }
    if (u.carry.n >= g.carry) { t.ph = 'return'; u.path = null; }
    return;
  }
  if (t.ph === 'return') {
    const r = approach(state, u, rectOf(b), INTERACT, dt);
    if (r === 'fail') { t.ph = 'seek'; return; }
    if (r !== 'arrived') return;
    if ((b.out || 0) >= HUT_BUFFER) { t.ph = 'wait'; return; }   // hut full: wait for the cart
    record(state, u.owner, 'made', u.carry.res, u.carry.n, BUILDINGS[b.type].name);
    if (u.carry.res && u.carry.res !== outputOf(b)) state.players[u.owner].res[u.carry.res] = (state.players[u.owner].res[u.carry.res] || 0) + u.carry.n; // dug before the mine switched: keeps its kind
    else b.out = (b.out || 0) + u.carry.n;
    u.carry.n = 0; u.acc = 0;
    t.ph = 'seek';
  }
}

function doFarm(state, u, t, dt) {
  const f = get(state, t.id);
  if (!f || f.dead || f.demolishing) {
    if (u.carry.n > 0) { u.task = { k: 'gather', res: u.carry.res, tx: -1, ty: -1, ph: 'drop' }; return; }
    u.task = null; return;
  }
  // crop changed while carrying the other one: drop that off first
  if (u.carry.n > 0 && u.carry.res !== (f.crop || 'food') && t.ph !== 'drop') { t.ph = 'drop'; u.path = null; }
  else if (!u.carry.n && u.carry.res !== (f.crop || 'food')) u.carry.res = f.crop || 'food';
  if (f.farmer && f.farmer !== u.id) { const other = get(state, f.farmer); if (other && other.task && other.task.id === f.id) { u.task = null; return; } }
  f.farmer = u.id;
  if (t.ph === 'drop') {
    // wheat: to the linked mill while its input store has room, otherwise to a storehouse
    if (!t.drop && u.carry.n > 0) { const target = deliveryTarget(state, f, u.carry.res, u.carry.n); if (target && BUILDINGS[target.type].prod) t.drop = target.id; }
    const r = goDrop(state, u, t, dt);
    if (r === 'done') { if (t.thenIdle) u.task = null; else { t.ph = 'go'; u.path = null; } }
    else if (r === 'none') u.task = null;
    return;
  }
  if (t.ph === 'go') {
    const r = approach(state, u, rectOf(f), 0, dt);
    if (r === 'arrived') t.ph = 'work'; else if (r === 'fail') u.task = null;
    return;
  }
  // Empty field: the farmer resows it (costs wood), or gives up if there is no wood.
  if (f.food <= 0) {
    const def = BUILDINGS.farm;
    if (f.sow == null) {
      if (f.resow === false && !t.sowOrder) {
        // auto-resow is off for this field: leave it fallow
        f.fallow = true;
        if (u.carry.n > 0) { t.ph = 'drop'; t.thenIdle = true; u.path = null; } else u.task = null;
        return;
      }
      if (!canAfford(state, f.owner, def.resowCost)) {
        if (!f.fallow) state.events.push({ type: 'fallow', owner: f.owner });
        f.fallow = true;
        if (u.carry.n > 0) { t.ph = 'drop'; t.thenIdle = true; u.path = null; } else u.task = null;
        return;
      }
      pay(state, f.owner, def.resowCost, 1, 'Farms (resowing)');
      f.sow = 0; f.fallow = false;
    }
    u.working = true;
    f.sow += dt / def.sowTime;
    if (f.sow >= 1) { f.food = def.food; f.sow = null; t.sowOrder = false; }
    return;
  }
  u.working = true;
  u.acc += FARM_RATE * dt;
  while (u.acc >= 1 && f.food > 0 && u.carry.n < CARRY) { u.acc -= 1; f.food--; u.carry.n++; }
  if (f.food <= 0) { f.food = 0; return; } // resow next frame, keep what we carry
  if (u.carry.n >= CARRY) { t.ph = 'drop'; u.path = null; }
}

function doBuild(state, u, t, dt) {
  const b = get(state, t.id);
  if (t.wall && (!b || b.dead || b.done)) { const next = nextWallJob(state, u); if (next) { t.id = next.id; u.path = null; } else endJob(u); return; }
  if (!b || b.dead || b.done) { afterBuild(state, u, b); return; }
  const r = approach(state, u, rectOf(b), INTERACT, dt);
  if (r === 'fail') { if (t.wall) { b.skipT = state.time; const next = nextWallJob(state, u, b.id); if (next) { t.id = next.id; u.path = null; } else endJob(u); } else u.task = null; return; }
  if (r !== 'arrived') return;
  u.working = true;
  const def = BUILDINGS[b.type];
  b.progress += dt / def.buildTime;
  b.hp = Math.min(def.hp, b.hp + def.hp * dt / def.buildTime);
  if (b.progress >= 1) {
    b.progress = 1; b.done = true; state.territoryDirty = true;
    autoLink(state, b);
    recountPop(state);
    if (!def.wall) state.events.push({ type: 'built', owner: b.owner, building: b.type });
    if (!t.wall) afterBuild(state, u, b);
  }
}

function doRepair(state, u, t, dt) {
  const b = get(state, t.id);
  const def = b && BUILDINGS[b.type];
  if (!b || b.dead || !b.done || b.hp >= def.hp) { u.task = null; u.path = null; return; }
  const r = approach(state, u, rectOf(b), INTERACT, dt);
  if (r === 'fail') { u.task = null; return; }
  if (r !== 'arrived') return;
  // one villager repairs the whole building in 2x its build time
  const hp = Math.min(def.hp - b.hp, def.hp * dt / (def.buildTime * 2));
  const cost = {};
  for (const [k, v] of Object.entries(def.cost)) cost[k] = v * REPAIR_COST_FACTOR * hp / def.hp;
  if (!canAfford(state, b.owner, cost)) {
    u.task = null;
    state.events.push({ type: 'repairStopped', owner: b.owner, missing: missing(state, b.owner, cost) });
    return;
  }
  pay(state, b.owner, cost, 1, 'Repairs');
  u.working = true;
  b.hp += hp;
  if (b.hp >= def.hp) { b.hp = def.hp; b.repairRoll = null; b.lastThreat = null; u.task = null; state.events.push({ type: 'repaired', owner: b.owner, building: b.type }); }
}

function afterBuild(state, u, b) {
  u.task = null; u.path = null;
  // next foundation in this villager's build queue
  while (u.buildQueue && u.buildQueue.length) {
    const next = get(state, u.buildQueue.shift());
    if (next && !next.dead && !next.done) { u.task = { k: 'build', id: next.id }; return; }
  }
  // everyone who helped build a farm starts farming (this field or a free one nearby)
  if (b && !b.dead && b.done && b.type === 'farm') { cmdFarm(state, [u.id], b.id); if (u.task) return; }
  // builders of a production building become its worker (first one; others look for a free one nearby)
  if (b && !b.dead && b.done && BUILDINGS[b.type].prod) { cmdWork(state, [u.id], b.id); if (u.task) return; }
  // help with another unfinished building nearby
  for (const e of state.ents) {
    if (e.kind === 'b' && e.owner === u.owner && !e.done && !e.dead && !BUILDINGS[e.type].masonBuilt && distToRect(u.x, u.y, rectOf(e)) < 6) { u.task = { k: 'build', id: e.id }; return; }
  }
}

// ---- buildings ----

function updateBuilding(state, b, dt) {
  if (!b.done || b.owner < 0) return;   // unclaimed: does nothing until someone claims it
  const def = BUILDINGS[b.type];
  if (def.attack && !atPeace(state)) {
    b.cd -= dt;
    if (b.cd <= 0) {
      const [cx, cy] = centerOf(b);
      let best = null, bestD = Infinity;
      for (const e of state.ents) {
        if (e.kind !== 'u' || e.owner === b.owner || e.dead) continue;
        const d = hyp(e.x - cx, e.y - cy) - b.size / 2;
        if (d <= def.range && d < bestD) { best = e; bestD = d; }
      }
      if (best) { b.cd = def.cooldown; shoot(state, cx, cy - 0.4, best, def.attack, b.owner); }
    }
  }
  const q = b.queue[0];
  if (q) {
    const p = state.players[b.owner];
    q.t = Math.min(UNITS[q.type].time, q.t + dt);
    q.blocked = q.t >= UNITS[q.type].time && p.pop >= p.popCap;
    if (q.t >= UNITS[q.type].time && !q.blocked) {
      const spot = spawnSpot(state, b);
      const u = spawnUnit(state, q.type, b.owner, spot[0], spot[1]);
      p.pop++;
      b.queue.shift();
      if (b.rally) {
        if (b.rally.res && u.type === 'villager') cmdGather(state, [u.id], b.rally.tx, b.rally.ty);
        else cmdMove(state, [u.id], b.rally.x, b.rally.y);
      }
      state.events.push({ type: 'trained', owner: b.owner, unit: q.type, id: u.id });
    }
  }
}

function spawnSpot(state, b) {
  const target = b.rally ? [b.rally.x, b.rally.y] : [b.tx + b.size / 2, b.ty + b.size + 1];
  let best = null, bestD = Infinity;
  for (let y = b.ty - 1; y <= b.ty + b.size; y++) for (let x = b.tx - 1; x <= b.tx + b.size; x++) {
    if (inRect(x + 0.5, y + 0.5, rectOf(b)) || !passable(state.map, x, y)) continue;
    const d = hyp(x + 0.5 - target[0], y + 0.5 - target[1]);
    if (d < bestD) { best = [x + 0.5, y + 0.5]; bestD = d; }
  }
  if (best) return best;
  const t = nearestFreeTile(state.map, b.tx, b.ty + b.size);
  return t ? [t[0] + 0.5, t[1] + 0.5] : [b.tx + 0.5, b.ty + b.size + 0.5];
}

export { RES_TYPES };
