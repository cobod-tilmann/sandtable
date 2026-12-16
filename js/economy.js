// Anno-style economy: territory, residents in houses, consumption, taxes, house upgrades.
// Runs inside sim.update(); no DOM access.
import { MAP_W, MAP_H, BUILDINGS, TERRITORY, TERRITORY_DEFAULT, FREE_PLACE, HOUSE_TIERS, CONSUME, GROW_TIME, LEAVE_TIME, UPGRADE_TIME, PROD_BUFFER, CART_SPEED, CART_RANGE } from './config.js';
import { findPath } from './path.js';

const N = MAP_W * MAP_H;

// ---------- territory ----------

// state.territory[i] = owning player (0/1) or -1. First claim wins where two overlap.
export function computeTerritory(state) {
  const t = state.territory || (state.territory = new Int8Array(N));
  t.fill(-1);
  const claimers = state.ents.filter(e => e.kind === 'b' && !e.dead && e.done).sort((a, b) => a.id - b.id);
  for (const b of claimers) {
    const r = TERRITORY[b.type] ?? TERRITORY_DEFAULT;
    const cx = b.tx + b.size / 2, cy = b.ty + b.size / 2;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(MAP_W - 1, Math.floor(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(MAP_H - 1, Math.floor(cy + r));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * MAP_W + x;
      if (t[i] === -1 && Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) t[i] = b.owner;
    }
  }
  state.territoryDirty = false;
  state.territoryVersion = (state.territoryVersion || 0) + 1;
}

export function inTerritory(state, type, tx, ty, owner) {
  if (FREE_PLACE.includes(type) || state.noTerritory) return true; // noTerritory: test/sandbox switch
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
  for (let p = 0; p < state.players.length; p++) tickPlayer(state, p, ECON_STEP);
}

export function chapelNear(state, b) {
  const R = BUILDINGS.chapel ? BUILDINGS.chapel.service : 0;
  if (!R) return false;
  const cx = b.tx + b.size / 2, cy = b.ty + b.size / 2;
  return state.ents.some(e => e.type === 'chapel' && e.owner === b.owner && e.done && !e.dead && Math.hypot(e.tx + e.size / 2 - cx, e.ty + e.size / 2 - cy) <= R);
}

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
    const have = pl.res[g] || 0;
    if (d <= 0) { supply[g] = have > 0 ? 1 : 0; continue; }
    const used = Math.min(have, d);
    pl.res[g] = have - used;
    supply[g] = used / d;
  }
  const supplied = g => (g in supply ? supply[g] : (pl.res[g] || 0) > 0 ? 1 : 0);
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
        const missingNeed = next.needs.find(n => n === 'chapel' ? !chapelNear(state, h) : !((pl.res[n] || 0) > 0));
        const missingMat = Object.entries(next.up || {}).find(([k, v]) => (pl.res[k] || 0) < v);
        if (missingNeed) h.upBlock = missingNeed;
        else if (missingMat) h.upBlock = missingMat[0];
      }
      if (!h.upBlock) {
        h.upT += dt;
        if (h.upT >= UPGRADE_TIME) {
          for (const [k, v] of Object.entries(next.up || {})) pl.res[k] -= v;
          h.tier++; h.upT = 0; h.happy = 1;
          state.events.push({ type: 'houseUp', owner: p, tier: h.tier, id: h.id });
        }
      } else h.upT = 0;
    }
    residents += h.residents;
  }
  pl.residents = residents;
  pl.taxPerMin = taxPerMin;
  pl.short = [...short];
}

// ---------- production chains ----------
// A production building with a worker on site takes its inputs from the owner's stock, works for
// prod.time seconds and puts the output into a small buffer. A cart then carries the buffer to the
// nearest Storehouse / Town Center (within CART_RANGE) and comes back.
// b.status: 'working' | 'noworker' | 'noinput' | 'full' | 'nostore'

function workerOnSite(state, b) {
  const w = b.worker && state.byId.get(b.worker);
  return !!(w && !w.dead && w.task && w.task.k === 'work' && w.task.id === b.id && w.task.ph === 'work');
}

function nearestStore(state, b) {
  const cx = b.tx + b.size / 2, cy = b.ty + b.size / 2;
  let best = null, bd = Infinity;
  for (const e of state.ents) {
    if (e.kind !== 'b' || e.owner !== b.owner || !e.done || e.dead || !(e.type === 'storehouse' || e.type === 'towncenter')) continue;
    const d = Math.hypot(e.tx + e.size / 2 - cx, e.ty + e.size / 2 - cy);
    if (d < bd) { bd = d; best = e; }
  }
  return bd <= CART_RANGE ? best : null;
}

export function updateProduction(state, dt) {
  if (!state.carts) state.carts = [];
  for (const b of state.ents) {
    const prod = BUILDINGS[b.type] && BUILDINGS[b.type].prod;
    if (!prod || !b.done || b.dead) continue;
    if (b.out == null) { b.out = 0; b.pt = null; }
    const pl = state.players[b.owner];
    const store = nearestStore(state, b);
    // ship the buffer
    if (b.out > 0 && !b.cart && store) {
      const from = [b.tx + b.size / 2, b.ty + b.size / 2];
      const { path } = findPath(state.map, from[0], from[1], { x: store.tx, y: store.ty, w: store.size, h: store.size, adjacent: true });
      const good = Object.keys(prod.out)[0];
      const cart = { id: state.nextId++, owner: b.owner, from: b.id, to: store.id, x: from[0], y: from[1] + b.size / 2 - 0.2, path, back: false, good, n: b.out };
      b.out = 0; b.cart = cart.id;
      state.carts.push(cart);
    }
    if (!workerOnSite(state, b)) { b.status = 'noworker'; continue; }
    if (!store) { b.status = 'nostore'; continue; }
    if (b.pt == null) {
      if (b.out >= PROD_BUFFER) { b.status = 'full'; continue; }
      const missing = Object.entries(prod.in).filter(([k, v]) => (pl.res[k] || 0) < v).map(([k]) => k);
      if (missing.length) { b.status = 'noinput'; b.missing = missing; continue; }
      for (const [k, v] of Object.entries(prod.in)) pl.res[k] -= v;
      b.pt = 0;
    }
    b.status = 'working'; b.missing = null;
    b.pt += dt / prod.time;
    if (b.pt >= 1) { b.pt = null; for (const v of Object.values(prod.out)) b.out += v; }
  }
  // carts
  for (const c of state.carts) {
    let budget = CART_SPEED * dt;
    while (c.path.length && budget > 0) {
      const [px, py] = c.path[0];
      const d = Math.hypot(px - c.x, py - c.y);
      if (d <= budget) { c.x = px; c.y = py; c.path.shift(); budget -= d; }
      else { c.x += (px - c.x) / d * budget; c.y += (py - c.y) / d * budget; c.face = px >= c.x ? 1 : -1; budget = 0; }
    }
    if (c.path.length) continue;
    if (!c.back) {
      state.players[c.owner].res[c.good] = (state.players[c.owner].res[c.good] || 0) + c.n;
      c.n = 0; c.back = true;
      const home = state.byId.get(c.from);
      if (!home || home.dead) { c.done = true; continue; }
      c.path = findPath(state.map, c.x, c.y, { x: home.tx, y: home.ty, w: home.size, h: home.size, adjacent: true }).path;
    } else {
      c.done = true;
      const home = state.byId.get(c.from);
      if (home) home.cart = null;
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
