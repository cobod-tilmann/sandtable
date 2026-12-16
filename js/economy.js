// Anno-style economy: territory, residents in houses, consumption, taxes, house upgrades.
// Runs inside sim.update(); no DOM access.
import { MAP_W, MAP_H, BUILDINGS, TERRITORY, FREE_PLACE, HOUSE_TIERS, CONSUME, GROW_TIME, LEAVE_TIME, UPGRADE_TIME } from './config.js';

const N = MAP_W * MAP_H;

// ---------- territory ----------

// state.territory[i] = owning player (0/1) or -1. First claim wins where two overlap.
export function computeTerritory(state) {
  const t = state.territory || (state.territory = new Int8Array(N));
  t.fill(-1);
  const claimers = state.ents.filter(e => e.kind === 'b' && !e.dead && e.done && TERRITORY[e.type]).sort((a, b) => a.id - b.id);
  for (const b of claimers) {
    const r = TERRITORY[b.type];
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

// Text-friendly summary for the UI.
export function houseInfo(state, h) {
  const tier = HOUSE_TIERS[h.tier];
  const pl = state.players[h.owner];
  const needs = tier.needs.map(n => ({ need: n, ok: n === 'chapel' ? chapelNear(state, h) : !(pl.short || []).includes(n) }));
  const next = HOUSE_TIERS[h.tier + 1];
  return { tier, needs, next, residents: h.residents, cap: tier.cap, tax: h.residents * tier.tax * h.happy, happy: h.happy, upT: h.upT, upBlock: h.upBlock };
}
