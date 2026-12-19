// Anno-style economy: territory, residents in houses, consumption, taxes, house upgrades.
// Runs inside sim.update(); no DOM access.
import { NEED_GOODS, PATROL, HOUSE_TERRITORY, TC_GROWTH, HUT_BUFFER, MAP_W, MAP_H, BUILDINGS, TERRITORY, TERRITORY_DEFAULT, FREE_PLACE, HOUSE_TIERS, CONSUME, GROW_TIME, LEAVE_TIME, UPGRADE_TIME, PROD_BUFFER, CART_SPEED, CART_RANGE, IN_CAP, ROUTE_RANGE, FETCH_MAX, ROAD } from './config.js';
import { passable, passFor, GATE_SHUT } from './map.js';
import { findPath } from './path.js';
import { record } from './stats.js';
import { speedAt, tread } from './roads.js';
import { hyp, rand } from './det.js';

const N = MAP_W * MAP_H;
const HOLE_MAX = 60; // unclaimed pockets up to this many tiles inside one player's land are absorbed

// ---------- territory ----------

// state.territory[i] = owning player (0/1) or -1. First claim wins where two overlap.
// Land a finished building claims: houses by tier, Town Centers grow with the owner's residents.
export function territoryRadius(state, b) {
  if (b.type === 'house') return HOUSE_TERRITORY[b.tier || 0];
  if (b.type === 'towncenter') return TERRITORY.towncenter + tcBonus(state, b.owner);
  return TERRITORY[b.type] ?? TERRITORY_DEFAULT;
}
export const tcBonus = (state, p) => Math.min(TC_GROWTH.max, Math.floor((state.players[p].residents || 0) / TC_GROWTH.per));

export function computeTerritory(state) {
  const t = state.territory || (state.territory = new Int8Array(N));
  t.fill(-1);
  const claimers = state.ents.filter(e => e.kind === 'b' && !e.dead && e.done && e.owner >= 0).sort((a, b) => a.id - b.id);
  for (const b of claimers) {
    const r = territoryRadius(state, b);
    const cx = b.tx + b.size / 2, cy = b.ty + b.size / 2;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(MAP_W - 1, Math.floor(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(MAP_H - 1, Math.floor(cy + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * MAP_W + x;
      if (t[i] === -1 && hyp(x + 0.5 - cx, y + 0.5 - cy) <= r) t[i] = b.owner;
    }
  }
  // patrol corridors (after buildings: first claim wins)
  for (const c of Object.values(state.corridors || {})) {
    const a = state.byId.get(c.a), b = state.byId.get(c.b);
    if (!a || !b) continue;
    const r = TERRITORY.tower;
    const [ax, ay] = [a.tx + a.size / 2, a.ty + a.size / 2], [bx, by] = [b.tx + b.size / 2, b.ty + b.size / 2];
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r)), x1 = Math.min(MAP_W - 1, Math.floor(Math.max(ax, bx) + r));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r)), y1 = Math.min(MAP_H - 1, Math.floor(Math.max(ay, by) + r));
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const k = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
      const i = y * MAP_W + x;
      if (t[i] === -1 && hyp(px - (ax + k * dx), py - (ay + k * dy)) <= r) t[i] = c.owner;
    }
  }
  // absorb small unclaimed pockets completely surrounded by one player's land
  const seen = new Uint8Array(N);
  for (let s = 0; s < N; s++) {
    if (t[s] !== -1 || seen[s]) continue;
    const comp = [s]; seen[s] = 1;
    let edge = false; const owners = new Set();
    for (let k = 0; k < comp.length; k++) {
      const i = comp[k], x = i % MAP_W, y = (i / MAP_W) | 0;
      if (x === 0 || y === 0 || x === MAP_W - 1 || y === MAP_H - 1) edge = true;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= MAP_W || ny >= MAP_H) continue;
        const j = ny * MAP_W + nx;
        if (t[j] === -1) { if (!seen[j]) { seen[j] = 1; comp.push(j); } }
        else owners.add(t[j]);
      }
    }
    if (!edge && comp.length <= HOLE_MAX && owners.size === 1) { const o = [...owners][0]; for (const i of comp) t[i] = o; }
  }
  state.territoryDirty = false;
  state.territoryVersion = (state.territoryVersion || 0) + 1;
}

// footprint within 2 tiles of own territory
function nearOwnTerritory(state, tx, ty, s, owner) {
  if (state.territoryDirty || !state.territory) computeTerritory(state);
  for (let y = ty - 2; y < ty + s + 2; y++) for (let x = tx - 2; x < tx + s + 2; x++)
    if (x >= 0 && y >= 0 && x < MAP_W && y < MAP_H && state.territory[y * MAP_W + x] === owner) return true;
  return false;
}

export function inTerritory(state, type, tx, ty, owner) {
  if (FREE_PLACE.includes(type) || state.noTerritory) return true; // noTerritory: test/sandbox switch
  if (BUILDINGS[type].nearTerritory) return nearOwnTerritory(state, tx, ty, BUILDINGS[type].size, owner);
  if (state.territoryDirty || !state.territory) computeTerritory(state);
  const s = BUILDINGS[type].size;
  for (let y = ty; y < ty + s; y++) for (let x = tx; x < tx + s; x++) {
    if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H || state.territory[y * MAP_W + x] !== owner) return false;
  }
  return true;
}

// ---------- houses ----------

export function initHouse(b) { b.tier = 0; b.residents = 0; b.happy = 1; b.growT = 0; b.leaveT = 0; b.upT = 0; }

const ECON_STEP = 1; // seconds between economy ticks

export function updateEconomy(state, dt) {
  if (state.territoryDirty || !state.territory) computeTerritory(state);
  state.econT = (state.econT || 0) - dt;
  if (state.econT > 0) return;
  state.econT += ECON_STEP;
  // goods each town has ever had (the HUD's goods row shows only those); kept here, not in the UI, so it is
  // the same on every device in an online game
  for (const pl of state.players) {
    pl.seen = pl.seen || {};
    for (const g in pl.res) if (pl.res[g] >= 1) pl.seen[g] = 1;
  }
  for (let p = 0; p < state.players.length; p++) tickPlayer(state, p, ECON_STEP);
  updateCorridors(state);
  regrowFish(state);
}

// Corridors exist while watchmen patrol them; they lapse PATROL.lapse seconds after the last one.
function updateCorridors(state) {
  const cs = state.corridors || (state.corridors = {});
  for (const u of state.ents) {
    if (u.type !== 'watchman' || u.dead || !u.task) continue;
    const t = u.task.k === 'patrol' ? u.task : u.task.resume && u.task.resume.k === 'patrol' ? u.task.resume : null;
    if (!t) continue;
    const key = t.a < t.b ? t.a + '-' + t.b : t.b + '-' + t.a;
    if (!cs[key]) { cs[key] = { a: Math.min(t.a, t.b), b: Math.max(t.a, t.b), owner: u.owner }; state.territoryDirty = true; }
    cs[key].seen = state.time;
  }
  for (const [key, c] of Object.entries(cs)) {
    const a = state.byId.get(c.a), b = state.byId.get(c.b);
    if (!a || !b || a.dead || b.dead || state.time - (c.seen || 0) > PATROL.lapse) {
      delete cs[key]; state.territoryDirty = true;
      state.events.push({ type: 'corridorLost', owner: c.owner });
    }
  }
}
export const corridorsOf = (state, towerId) => Object.values(state.corridors || {}).filter(c => c.a === towerId || c.b === towerId);

export function chapelNear(state, b) {
  const R = BUILDINGS.chapel ? BUILDINGS.chapel.service : 0;
  if (!R) return false;
  const cx = b.tx + b.size / 2, cy = b.ty + b.size / 2;
  return state.ents.some(e => e.type === 'chapel' && e.owner === b.owner && e.done && !e.dead && hyp(e.tx + e.size / 2 - cx, e.ty + e.size / 2 - cy) <= R);
}

export const needStock = (pl, need) => (NEED_GOODS[need] || [need]).reduce((a, k) => a + (pl.res[k] || 0), 0);

function tickPlayer(state, p, dt) {
  const pl = state.players[p];
  const houses = state.ents.filter(e => e.type === 'house' && e.owner === p && e.done && !e.dead);
  // 1) demand per good
  const demand = {};
  for (const h of houses) for (const need of HOUSE_TIERS[h.tier].needs) {
    if (CONSUME[need]) demand[need] = (demand[need] || 0) + h.residents * CONSUME[need] / 60 * dt;
  }
  // 2) consume what is in stock; supply ratio per good (1 = fully supplied)
  const supply = {};
  for (const [g, d] of Object.entries(demand)) {
    const goods = NEED_GOODS[g] || [g];              // e.g. protein: fish first, then meat
    const have = goods.reduce((a, k) => a + (pl.res[k] || 0), 0);
    if (d <= 0) { supply[g] = have > 0 ? 1 : 0; continue; }
    let left = Math.min(have, d);
    const used = left;
    for (const k of goods) { const take = Math.min(left, pl.res[k] || 0); pl.res[k] = (pl.res[k] || 0) - take; left -= take; record(state, p, 'used', k, take, 'Residents'); }
    supply[g] = used / d;
  }
  const supplied = g => (g in supply ? supply[g] : needStock(pl, g) > 0 ? 1 : 0);
  // 3) each house: satisfaction, taxes, growth, leaving, upgrade
  let residents = 0, taxPerMin = 0;
  const short = new Set();
  for (const h of houses) {
    const tier = HOUSE_TIERS[h.tier];
    let sat = 0;
    for (const need of tier.needs) {
      const s = need === 'chapel' ? (chapelNear(state, h) ? 1 : 0) : supplied(need);
      if (s < 0.99) short.add(need);
      sat += s;
    }
    sat /= tier.needs.length;
    h.happy += (sat - h.happy) * 0.15;
    const tax = h.residents * tier.tax * h.happy;
    pl.res.gold += tax / 60 * dt;
    record(state, p, 'made', 'gold', tax / 60 * dt, 'Taxes');
    taxPerMin += tax;

    const foodOk = supplied('food') > 0.99;
    if (sat > 0.99 && h.residents < tier.cap) {
      h.growT += dt; h.leaveT = 0;
      if (h.growT >= GROW_TIME) { h.residents++; h.growT = 0; }
    } else if (!foodOk && h.residents > 0) {
      h.leaveT += dt; h.growT = 0;
      if (h.leaveT >= LEAVE_TIME) { h.residents--; h.leaveT = 0; }
    } else { h.growT = 0; h.leaveT = 0; }
    if (h.residents > tier.cap) h.residents = tier.cap;

    // upgrade: house full, next tier's needs available, materials in stock
    const next = HOUSE_TIERS[h.tier + 1];
    h.upBlock = null;
    if (next && h.autoUp !== false) {
      if (h.residents < tier.cap) h.upBlock = 'full';
      else {
        const missingNeed = next.needs.find(n => n === 'chapel' ? !chapelNear(state, h) : !(needStock(pl, n) > 0));
        const missingMat = Object.entries(next.up || {}).find(([k, v]) => (pl.res[k] || 0) < v);
        if (missingNeed) h.upBlock = missingNeed;
        else if (missingMat) h.upBlock = missingMat[0];
      }
      if (!h.upBlock) {
        h.upT += dt;
        if (h.upT >= UPGRADE_TIME) {
          for (const [k, v] of Object.entries(next.up || {})) { pl.res[k] -= v; record(state, p, 'used', k, v, 'House upgrades'); }
          h.tier++; h.upT = 0; h.happy = 1; state.territoryDirty = true;
          state.events.push({ type: 'houseUp', owner: p, tier: h.tier, id: h.id });
        }
      } else h.upT = 0;
    }
    residents += h.residents;
  }
  const bonusBefore = tcBonus(state, p);
  pl.residents = residents;
  if (tcBonus(state, p) !== bonusBefore) { state.territoryDirty = true; if (tcBonus(state, p) > bonusBefore) state.events.push({ type: 'townGrew', owner: p, radius: TERRITORY.towncenter + tcBonus(state, p) }); }
  pl.taxPerMin = taxPerMin;
  pl.short = [...short];
}

// ---------- production chains ----------
// Every good moves physically:
// - Suppliers (wheat fields, mills, sheep farms, iron mines) deliver to the consumer they are linked to
//   (b.routes, a list), taking turns (round-robin): they don't know who needs what. If the receiver turns
//   out to be full on arrival, the load goes on to the nearest Storehouse / Town Center.
//   Field workers carry wheat themselves; buildings use their cart.
// - A consumer's cart also fetches missing inputs from the storehouse.
// - A building with a worker on site works for prod.time seconds once its input store holds a full
//   recipe, and puts the output into a small buffer (PROD_BUFFER) for its cart.
// b.status: 'working' | 'noworker' | 'noinput' | 'full' | 'nostore' | 'nores'

const center = b => [b.tx + b.size / 2, b.ty + b.size / 2];
const dist = (a, b) => { const [ax, ay] = center(a), [bx, by] = center(b); return hyp(ax - bx, ay - by); };
const alive = (state, id) => { const e = id && state.byId.get(id); return e && !e.dead ? e : null; };

export const inputsOf = type => Object.keys((BUILDINGS[type] && BUILDINGS[type].prod && BUILDINGS[type].prod.in) || {});
// the good a building supplies to others (fields: their crop, if it is an input somewhere)
export const DIG_GOOD = { 1: 'wood', 5: 'iron', 2: 'gold', 3: 'stone' };
// Gathering huts (lumberjack, mine): which resource kinds lie within their radius
export function depositsInRadius(state, b) {
  const g = BUILDINGS[b.type].gather;
  return g ? g.codes.filter(code => resourceInRadius(state, b, code, g.radius)) : [];
}
// the resource kind a gathering hut works (mines can switch between kinds in reach)
export function digCode(state, b) {
  const g = BUILDINGS[b.type].gather;
  if (g.codes.length === 1) return g.codes[0];
  if (b.dig == null) b.dig = depositsInRadius(state, b)[0] ?? g.codes[0];
  return b.dig;
}
export function outputOf(b) {
  if (b.type === 'farm') return b.crop === 'wheat' ? 'wheat' : null;
  const gather = BUILDINGS[b.type].gather;
  if (gather) return DIG_GOOD[b.dig ?? gather.codes[0]];
  const p = BUILDINGS[b.type].prod;
  return p ? Object.keys(p.out)[0] : null;
}
// every good a building ships: its main output plus a side product (sheep farm: old sheep)
export function outputsOf(b) {
  const main = outputOf(b), side = BUILDINGS[b.type].prod && BUILDINGS[b.type].prod.side;
  return [main, side && side.good].filter(Boolean);
}
const consumesSomething = type => inputsOf(type).length > 0;

// Buildings that could supply `consumer` (right good, same owner, in range, finished)
export function supplierCandidates(state, consumer) {
  const ins = inputsOf(consumer.type);
  return state.ents.filter(e => e.kind === 'b' && e.owner === consumer.owner && e.done && !e.dead && e !== consumer
    && (e.type === 'farm' ? ins.includes('wheat') : outputsOf(e).some(g => ins.includes(g))) && dist(e, consumer) <= ROUTE_RANGE);
}
// A supplier's receivers (ids). Older saves stored a single b.deliverTo.
// Read-only (the UI calls it too, and in an online game the UI must not change the game state); changes always
// assign a new array to b.routes.
const NO_ROUTES = Object.freeze([]);
export function routesOf(b) {
  return b.routes || (b.deliverTo ? [b.deliverTo] : NO_ROUTES);
}
export const linkedSuppliers = (state, consumer) => state.ents.filter(e => e.kind === 'b' && !e.dead && e.done && routesOf(e).includes(consumer.id));
const liveRoutes = (state, b) => routesOf(b).filter(id => { const e = alive(state, id); return e && !e.demolishing; });

// Toggle a route supplier -> consumer (used by the Routes mode). Returns true if now linked.
export function toggleRoute(state, supplierId, consumerId) {
  const s = alive(state, supplierId), c = alive(state, consumerId);
  if (!s || !c || !supplierCandidates(state, c).includes(s)) return null;
  const r = routesOf(s);
  if (r.includes(c.id)) { s.routes = r.filter(id => id !== c.id); return false; }
  if (s.type === 'farm' && s.crop !== 'wheat') s.crop = 'wheat'; // linking a field to a mill makes it grow wheat
  s.routes = [...liveRoutes(state, s), c.id]; return true;
}

// Switch a mine to another deposit kind it touches; its routes are rebuilt for the new good.
export function setDig(state, b, code) {
  if (!depositsInRadius(state, b).includes(code)) return false;
  const old = outputOf(b);
  if (b.out && old) state.players[b.owner].res[old] = (state.players[b.owner].res[old] || 0) + Math.floor(b.out); // already dug: to stock
  b.dig = code; b.routes = []; b.pt = null; b.out = 0;
  autoLink(state, b);
  return true;
}


// Called when a building is finished or a field switches to wheat.
export function autoLink(state, b) {
  if (!b || b.dead || !b.done) return;
  for (const good of outputsOf(b)) {
    // supplier: deliver each good it ships to the nearest consumer of that good in range
    if (liveRoutes(state, b).some(id => inputsOf(state.byId.get(id).type).includes(good))) continue;
    let best = null, bd = Infinity;
    for (const e of state.ents) {
      if (e.kind !== 'b' || e.owner !== b.owner || !e.done || e.dead || !inputsOf(e.type).includes(good)) continue;
      const d = dist(e, b);
      if (d <= ROUTE_RANGE && d < bd) { bd = d; best = e; }
    }
    if (best) b.routes = [...liveRoutes(state, b), best.id];
  }
  if (consumesSomething(b.type)) {
    // consumer: take unlinked suppliers in range
    const ins = inputsOf(b.type);
    for (const s of supplierCandidates(state, b)) {
      if (s.type === 'farm' && s.crop !== 'wheat') continue;
      // only if the supplier has no receiver yet for the good(s) this building takes
      const goods = outputsOf(s).filter(g => ins.includes(g));
      if (goods.some(g => liveRoutes(state, s).some(id => inputsOf(state.byId.get(id).type).includes(g)))) continue;
      s.routes = [...liveRoutes(state, s), b.id];
    }
  }
}

// Where a supplier should bring `n` of `good` now: its linked consumer if that has room, else a store.
export const isFull = (b, good, n) => ((b.inStock && b.inStock[good]) || 0) + n > IN_CAP;
export function deliveryTarget(state, from, good, n) {
  const list = liveRoutes(state, from).map(id => state.byId.get(id)).filter(c => c.done && inputsOf(c.type).includes(good));
  if (!list.length) return nearestStore(state, from);
  const i = (from.rr || 0) % list.length;
  from.rr = i + 1;
  return list[i];
}

// Hand goods to a building: into its input store if it uses them, otherwise into the player's stock.
export function receive(state, b, good, n) {
  if (inputsOf(b.type).includes(good)) { b.inStock = b.inStock || {}; b.inStock[good] = (b.inStock[good] || 0) + n; }
  else state.players[b.owner].res[good] = (state.players[b.owner].res[good] || 0) + n;
}

// number of workers standing at the building (buildings with several worker slots work faster with more)
function workersOnSite(state, b) {
  let n = 0;
  for (const w of state.ents) if (w.kind === 'u' && !w.dead && w.task && w.task.k === 'work' && w.task.id === b.id && w.task.ph === 'work') n++;
  return n;
}
const workerOnSite = (state, b) => workersOnSite(state, b) > 0;
const hasWorkers = (state, b) => state.ents.some(w => w.kind === 'u' && !w.dead && w.task && w.task.k === 'work' && w.task.id === b.id);

// ---------- fish ----------
// map.fish[i] = fish in a water tile (0..FISH_MAX); fished water recovers slowly.
export const FISH_MAX = 20;
export function fishInReach(state, b, min = 3) {
  const R = BUILDINGS[b.type].fish.radius, m = state.map;
  const [cx, cy] = center(b);
  for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(MAP_H - 1, Math.floor(cy + R)); y++)
    for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(MAP_W - 1, Math.floor(cx + R)); x++) {
      const i = y * MAP_W + x;
      if (m.terrain[i] === 1 && m.fish[i] >= min && hyp(x + 0.5 - cx, y + 0.5 - cy) <= R) return true;
    }
  return false;
}
function regrowFish(state) {
  const m = state.map;
  if (!m.fish) return;
  for (let i = 0; i < m.fish.length; i++) if (m.terrain[i] === 1 && m.fish[i] < FISH_MAX && rand(state) < 1 / 150) m.fish[i]++; // ~1 fish per tile every 2.5 min
}

// any resource tile of `code` within `radius` of the building centre
export function resourceInRadius(state, b, code, radius) {
  const [cx, cy] = center(b);
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(MAP_H - 1, Math.floor(cy + radius)); y++)
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(MAP_W - 1, Math.floor(cx + radius)); x++)
      if (state.map.res[y * MAP_W + x] === code && hyp(x + 0.5 - cx, y + 0.5 - cy) <= radius) return true;
  return false;
}

export function nearestStore(state, b) {
  let best = null, bd = Infinity;
  for (const e of state.ents) {
    if (e.kind !== 'b' || e.owner !== b.owner || !e.done || e.dead || e.demolishing || !(e.type === 'storehouse' || e.type === 'towncenter')) continue;
    const d = dist(e, b);
    if (d < bd) { bd = d; best = e; }
  }
  return bd <= CART_RANGE ? best : null;
}

// Carts leave from the side of the building that gives the quickest trip (usually where a road
// touches it), not from its middle.
export function exitRoute(state, b, target) {
  const goal = { x: target.tx, y: target.ty, w: target.size, h: target.size, adjacent: true, owner: b.owner };
  const m = state.map;
  let best = null;
  for (let y = b.ty - 1; y <= b.ty + b.size; y++) for (let x = b.tx - 1; x <= b.tx + b.size; x++) {
    const edge = x === b.tx - 1 || x === b.tx + b.size || y === b.ty - 1 || y === b.ty + b.size;
    const corner = (x === b.tx - 1 || x === b.tx + b.size) && (y === b.ty - 1 || y === b.ty + b.size);
    if (!edge || corner || !passFor(m, x, y, b.owner)) continue;
    const { path } = findPath(m, x + 0.5, y + 0.5, goal);
    let t = 0, px = x + 0.5, py = y + 0.5;
    for (const [qx, qy] of path) { t += hyp(qx - px, qy - py) * (m.road[Math.floor(qy) * MAP_W + Math.floor(qx)] ? 1 : 1 / ROAD.offroad); px = qx; py = qy; }
    if (m.road[y * MAP_W + x]) t -= 1.5;            // a cart loads at the road if there is one
    if (!best || t < best.t) best = { t, x: x + 0.5, y: y + 0.5, path };
  }
  if (best) return best;
  const [fx, fy] = center(b);
  return { x: fx, y: fy + b.size / 2 - 0.2, path: findPath(m, fx, fy, goal).path };
}

// the building's cart is still on the road (it is in state.carts until it is back home)
export const cartOut = (state, b) => !!b.cart && state.carts.some(c => c.id === b.cart && !c.done);

export const CORNER = 0.3; // tiles: how early movers turn towards the next waypoint

export function sendCart(state, b, kind, target, good, n) {
  const { x, y, path } = exitRoute(state, b, target);
  const cart = { id: state.nextId++, kind, owner: b.owner, from: b.id, to: target.id, x, y, path, back: false, good, n };
  b.cart = cart.id;
  if (kind === 'fetch') { b.incoming = b.incoming || {}; b.incoming[good] = (b.incoming[good] || 0) + n; }
  state.carts.push(cart);
}

export function updateProduction(state, dt) {
  if (!state.carts) state.carts = [];
  for (const b of state.ents) {
    const prod = BUILDINGS[b.type] && BUILDINGS[b.type].prod;
    if (!prod || !b.done || b.dead || b.owner < 0) continue;
    if (b.demolishing) { b.status = 'demolish'; continue; }
    if (b.out == null) { b.out = 0; b.pt = null; }
    b.inStock = b.inStock || {};
    const pl = state.players[b.owner];
    if (BUILDINGS[b.type].gather) digCode(state, b);
    const good = outputOf(b);
    // --- cart: deliver output, or fetch a missing input from the storehouse ---
    // carts live in state.carts, not in the entity index: one cart per building on the road at a time
    if (!cartOut(state, b)) {
      b.cart = null;
      // the cart leaves with a full load, or with what there is when the building can't make more
      const batch = prod.batch || PROD_BUFFER;
      const stalled = b.status && b.status !== 'working' && b.status !== 'full';
      const side = prod.side, sn = side && b.side ? b.side[side.good] || 0 : 0;
      if (side && (sn >= side.batch || (sn > 0 && stalled))) {
        const n = Math.min(sn, side.batch);
        const target = deliveryTarget(state, b, side.good, n);
        if (target) { sendCart(state, b, 'deliver', target, side.good, n); b.side[side.good] -= n; }
      } else if (b.out >= batch || (b.out > 0 && stalled)) {
        const n = Math.min(b.out, batch);
        const target = deliveryTarget(state, b, good, n);
        if (target) { sendCart(state, b, 'deliver', target, good, n); b.out -= n; }
      } else if (b.out <= 0) {
        const store = nearestStore(state, b);
        const need = store && Object.entries(prod.in).find(([g, v]) => (b.inStock[g] || 0) + ((b.incoming && b.incoming[g]) || 0) < v * 2 && (pl.res[g] || 0) >= 1);
        if (need) sendCart(state, b, 'fetch', store, need[0], Math.min(FETCH_MAX, IN_CAP - (b.inStock[need[0]] || 0)));
      }
    }
    // --- gathering huts: their workers do the work, the hut only stores and ships ---
    const fishDef = BUILDINGS[b.type].fish;
    if (fishDef) {
      b.status = !hasWorkers(state, b) ? 'noworker' : (b.out || 0) >= HUT_BUFFER ? 'full' : !fishInReach(state, b) ? 'nofish' : 'working';
      continue;
    }
    const gather = BUILDINGS[b.type].gather;
    if (gather) {
      if (gather.codes.length > 1 && !resourceInRadius(state, b, digCode(state, b), gather.radius)) {
        // deposit used up: a mine moves on to another kind in reach by itself
        const next = depositsInRadius(state, b)[0];
        if (next != null) { const was = DIG_GOOD[b.dig]; setDig(state, b, next); state.events.push({ type: 'digSwitch', owner: b.owner, from: was, to: DIG_GOOD[next] }); }
      }
      b.status = !hasWorkers(state, b) ? 'noworker' : (b.out || 0) >= HUT_BUFFER ? 'full' : !resourceInRadius(state, b, digCode(state, b), gather.radius) ? 'nores' : 'working';
      continue;
    }
    // --- production ---
    if (!workerOnSite(state, b)) { b.status = 'noworker'; continue; }
    if (!nearestStore(state, b) && !liveRoutes(state, b).length) { b.status = 'nostore'; continue; }
    if (b.pt == null) {
      if (b.out >= 2 * (prod.batch || PROD_BUFFER)) { b.status = 'full'; continue; }
      const missing = Object.entries(prod.in).filter(([k, v]) => (b.inStock[k] || 0) < v).map(([k]) => k);
      if (missing.length) { b.status = 'noinput'; b.missing = missing; continue; }
      for (const [k, v] of Object.entries(prod.in)) { b.inStock[k] -= v; record(state, b.owner, 'used', k, v, BUILDINGS[b.type].name); }
      b.pt = 0;
    }
    b.status = 'working'; b.missing = null;
    b.pt += dt / prod.time * Math.max(1, workersOnSite(state, b));
    if (b.pt >= 1) {
      b.pt = null;
      b.out += Object.values(prod.out).reduce((a, v) => a + v, 0);
      for (const [k, v] of Object.entries(prod.out)) record(state, b.owner, 'made', k, v, BUILDINGS[b.type].name);
      if (prod.side) {
        b.cycles = (b.cycles || 0) + 1;
        if (b.cycles % prod.side.every === 0) { b.side = b.side || {}; b.side[prod.side.good] = (b.side[prod.side.good] || 0) + prod.side.n; record(state, b.owner, 'made', prod.side.good, prod.side.n, BUILDINGS[b.type].name); }
      }
    }
  }
  // --- carts ---
  for (const c of state.carts) {
    let budget = dt;
    while (c.path.length && budget > 0) {
      const [px, py] = c.path[0];
      const ptx = Math.floor(px), pty = Math.floor(py);
      if (ptx !== Math.floor(c.x) || pty !== Math.floor(c.y)) {
        if (!passFor(state.map, ptx, pty, c.owner)) {
          // a wall went up on the way: plan again to where it is going
          const to = alive(state, c.back ? c.from : c.to);
          c.path = to ? findPath(state.map, c.x, c.y, { x: to.tx, y: to.ty, w: to.size, h: to.size, adjacent: true, owner: c.owner }).path : [];
          if (!c.path.length || !passFor(state.map, Math.floor(c.path[0][0]), Math.floor(c.path[0][1]), c.owner)) { c.path = []; }
          break;
        }
        if (state.map.gate[pty * MAP_W + ptx] & GATE_SHUT) break;       // own gate shut: wait
      }
      const d = hyp(px - c.x, py - c.y), v = CART_SPEED * speedAt(state.map, c.x, c.y);
      if (d < CORNER && c.path.length > 1) { c.path.shift(); continue; }   // start the turn a bit early: rounded bends
      if (d <= v * budget) { c.x = px; c.y = py; c.path.shift(); budget -= d / v; tread(state, c); }
      else { c.face = px >= c.x ? 1 : -1; c.x += (px - c.x) / d * v * budget; c.y += (py - c.y) / d * v * budget; budget = 0; tread(state, c); }
    }
    if (c.path.length) continue;
    const home = alive(state, c.from);
    if (!c.back) {
      const target = alive(state, c.to);
      if ((c.kind || 'deliver') === 'deliver') {
        if (target && inputsOf(target.type).includes(c.good) && isFull(target, c.good, c.n)) {
          // receiver is full: take the load on to the storehouse
          const store = nearestStore(state, target) || nearestStore(state, home || target);
          if (store) { c.to = store.id; c.path = findPath(state.map, c.x, c.y, { x: store.tx, y: store.ty, w: store.size, h: store.size, adjacent: true, owner: c.owner }).path; continue; }
        }
        if (target) receive(state, target, c.good, c.n);
        else state.players[c.owner].res[c.good] = (state.players[c.owner].res[c.good] || 0) + c.n; // target gone: still counts
        c.n = 0;
      } else {
        // fetch: load what the store has
        const pl = state.players[c.owner];
        const take = target ? Math.min(c.n, Math.floor(pl.res[c.good] || 0)) : 0;
        pl.res[c.good] = (pl.res[c.good] || 0) - take;
        if (home && home.incoming) home.incoming[c.good] = Math.max(0, (home.incoming[c.good] || 0) - c.n);
        c.n = take;
      }
      c.back = true;
      if (!home) { if (c.n) state.players[c.owner].res[c.good] += c.n; c.done = true; continue; }
      c.path = findPath(state.map, c.x, c.y, { x: home.tx, y: home.ty, w: home.size, h: home.size, adjacent: true, owner: c.owner }).path;
    } else {
      c.done = true;
      if (home) { if (c.kind === 'fetch' && c.n) receive(state, home, c.good, c.n); home.cart = null; }
      else if (c.n) state.players[c.owner].res[c.good] += c.n;
    }
  }
  if (state.carts.some(c => c.done)) state.carts = state.carts.filter(c => !c.done);
}

// Text-friendly summary for the UI.
export function houseInfo(state, h) {
  const tier = HOUSE_TIERS[h.tier];
  const pl = state.players[h.owner];
  const needs = tier.needs.map(n => ({ need: n, ok: n === 'chapel' ? chapelNear(state, h) : !(pl.short || []).includes(n) }));
  const next = HOUSE_TIERS[h.tier + 1];
  return { tier, needs, next, residents: h.residents, cap: tier.cap, tax: h.residents * tier.tax * h.happy, happy: h.happy, upT: h.upT, upBlock: h.upBlock };
}
