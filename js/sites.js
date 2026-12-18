// Special sites (placed in the map builder, claimed – never built): Trade Port, Abandoned Castle,
// School of Magic – plus the castle's neutral guards and the spells of Mages and Wizards.
// Runs inside sim.update(); no DOM access.
import { BUILDINGS, UNITS, TRADE, CASTLE, GUARD, NEUTRAL, INTERACT, MAP_W } from './config.js';
import { passable } from './map.js';
import { get, approach, centerOf, rectOf, distToRect, spawnUnit, nearestDropoff, damage, atPeace, cmdCancelTrain, stepTowards } from './sim.js';
import { record } from './stats.js';
import { sendCart, receive } from './economy.js';

const alive = (state, id) => { const e = id && state.byId.get(id); return e && !e.dead ? e : null; };

// ---------- setup ----------
// opts (from the map builder): castle { guards: 0..6, stock: 'small' | 'normal' | 'large' }
export function initSite(state, b, opts = {}) {
  if (b.type === 'tradeport') { b.prices = b.prices || {}; b.orders = b.orders || {}; }
  if (b.type === 'castle') {
    const k = CASTLE.stockSizes[opts.stock] ?? 1;
    b.stock = Object.fromEntries(Object.entries(CASTLE.stock).map(([g, v]) => [g, Math.round(v * k)]));
    b.stockTotal = Object.values(b.stock).reduce((a, v) => a + v, 0);
    const n = b.owner < 0 ? Math.max(0, Math.min(6, opts.guards ?? CASTLE.guards)) : 0;
    const spots = ringTiles(state, b, 1);
    for (let k = 0; k < n && spots.length; k++) {
      const [x, y] = spots[Math.floor(k * spots.length / n)];
      const u = spawnUnit(state, k % 2 ? 'archer' : 'swordsman', NEUTRAL, x + 0.5, y + 0.5);
      u.guardOf = b.id; u.task = { k: 'guard', x: x + 0.5, y: y + 0.5 };
    }
  }
}
// free tiles `d` tiles away from a building's footprint, in order around it
function ringTiles(state, b, d) {
  const out = [];
  const x0 = b.tx - d, y0 = b.ty - d, x1 = b.tx + b.size - 1 + d, y1 = b.ty + b.size - 1 + d;
  for (let x = x0; x <= x1; x++) out.push([x, y0]);
  for (let y = y0 + 1; y <= y1; y++) out.push([x1, y]);
  for (let x = x1 - 1; x >= x0; x--) out.push([x, y1]);
  for (let y = y1 - 1; y > y0; y--) out.push([x0, y]);
  return out.filter(([x, y]) => passable(state.map, x, y));
}

export const guardsOf = (state, b) => state.ents.filter(u => u.kind === 'u' && !u.dead && u.guardOf === b.id);

// a site changes hands: workers go home, training is refunded to the old owner, orders are dropped
export function onSiteFlip(state, b) {
  for (const u of state.ents) if (u.kind === 'u' && !u.dead && u.task && u.task.id === b.id && (u.task.k === 'work' || u.task.k === 'loot')) { u.task = null; u.path = null; }
  while (b.queue && b.queue.length) cmdCancelTrain(state, b.id, b.queue.length - 1);
  if (b.orders) b.orders = {};
  b.rally = null;
}

// ---------- neutral guards ----------
// They stand at their post, attack any unit that comes within GUARD.aggro tiles of it and never
// chase further than GUARD.leash tiles from it.
export function doGuard(state, u, t, dt) {
  u.scan -= dt;
  if (u.scan <= 0) {
    u.scan = 0.4;
    let best = null, bd = Infinity;
    for (const e of state.ents) {
      if (e.kind !== 'u' || e.dead || e.owner === u.owner) continue;
      const dp = Math.hypot(e.x - t.x, e.y - t.y);
      if (dp > GUARD.aggro) continue;
      const d = Math.hypot(e.x - u.x, e.y - u.y);
      if (d < bd) { bd = d; best = e; }
    }
    if (best) { u.task = { k: 'attack', id: best.id, resume: t, leash: 1, leashR: GUARD.leash }; u.path = null; return; }
  }
  if (Math.hypot(u.x - t.x, u.y - t.y) > 0.15) {
    const r = approach(state, u, { x: Math.floor(t.x), y: Math.floor(t.y), w: 1, h: 1 }, 0, dt);
    if (r === 'arrived') stepTowards(u, t.x, t.y, dt);
  }
}

// ---------- trade port ----------
// price of the next unit of `good` at this port
export const tradePrice = (b, good) => TRADE.goods[good] * (1 + ((b.prices && b.prices[good]) || 0));
// gold for n units bought one after another (the price rises with each)
export function tradeCost(b, good, n) {
  let c = 0, m = (b.prices && b.prices[good]) || 0;
  for (let k = 0; k < n; k++) { c += TRADE.goods[good] * (1 + m); m = (1 + m) * (1 + TRADE.rise) - 1; }
  return c;
}
// add n units of a good to the port's shopping list (n < 0 clears it)
export function cmdTradeOrder(state, bid, good, n) {
  const b = get(state, bid);
  if (!b || b.type !== 'tradeport' || !TRADE.goods[good]) return;
  b.orders = b.orders || {};
  b.orders[good] = n < 0 ? 0 : (b.orders[good] || 0) + n;
}
export const traders = (state, b) => state.ents.filter(u => u.kind === 'u' && !u.dead && u.task && u.task.k === 'work' && u.task.id === b.id);
// units of a good other traders of this port are already on the way to buy
const reserved = (state, b, good, self) => traders(state, b).filter(u => u !== self && u.task.good === good && u.task.n && (u.task.ph === 'fetch' || u.task.ph === 'toport' || u.task.ph === 'buy')).reduce((a, u) => a + u.task.n, 0);

// Trader: fetch gold from the storehouse, walk to the port, buy, bring the goods (and change) back.
export function doTradeJob(state, u, t, b, dt) {
  const pl = state.players[u.owner];
  if (t.ph === 'go' || t.ph === 'work') t.ph = u.carry.n ? 'home' : 'pick';
  if (t.ph === 'pick') {
    t.good = null; t.n = 0;
    const want = Object.entries(b.orders || {}).map(([g, n]) => [g, n - reserved(state, b, g, u)]).filter(([, n]) => n > 0).sort((a, c) => c[1] - a[1])[0];
    if (!want) { t.why = 'noorder'; return idleAt(state, u, b, dt); }
    const [good, left] = want;
    let n = Math.min(TRADE.load, left);
    while (n > 0 && tradeCost(b, good, n) > (pl.res.gold || 0)) n--;
    if (!n) { t.why = 'nogold'; return idleAt(state, u, b, dt); }
    t.good = good; t.n = n; t.gold = Math.min(Math.ceil(tradeCost(b, good, n) * 1.1), Math.floor(pl.res.gold)); t.why = null;
    t.ph = 'fetch'; u.path = null;
  }
  if (t.ph === 'fetch') {
    const store = nearestDropoff(state, u, 'gold');
    if (!store) { t.why = 'nostore'; t.ph = 'pick'; return; }
    const r = approach(state, u, rectOf(store), INTERACT, dt);
    if (r === 'fail') { t.ph = 'pick'; return; }
    if (r !== 'arrived') return;
    const g = Math.min(t.gold, Math.floor(pl.res.gold || 0));
    if (g < TRADE.goods[t.good]) { t.ph = 'pick'; return; }
    pl.res.gold -= g;
    record(state, u.owner, 'used', 'gold', g, 'Trade');
    u.carry = { res: 'gold', n: g };
    t.ph = 'toport'; u.path = null;
    return;
  }
  if (t.ph === 'toport') {
    const r = approach(state, u, rectOf(b), INTERACT, dt);
    if (r === 'fail') { t.ph = 'home'; return; }
    if (r === 'arrived') { t.ph = 'buy'; t.wt = 0; }
    return;
  }
  if (t.ph === 'buy') {
    u.working = true;
    t.wt += dt;
    if (t.wt < TRADE.wait) return;
    const good = t.good;
    let gold = u.carry.res === 'gold' ? u.carry.n : 0, bought = 0;
    b.prices = b.prices || {};
    while (bought < t.n && (b.orders[good] || 0) > 0) {
      const p = tradePrice(b, good);
      if (p > gold + 1e-9) break;
      gold -= p; bought++; b.orders[good]--;
      b.prices[good] = (1 + (b.prices[good] || 0)) * (1 + TRADE.rise) - 1;
    }
    u.carry = bought ? { res: good, n: bought } : { res: 'gold', n: gold };
    t.change = bought ? gold : 0;
    t.n = 0;
    t.ph = 'home'; u.path = null;
    return;
  }
  if (t.ph === 'home') {
    const store = nearestDropoff(state, u, 'gold');
    if (!store) { t.why = 'nostore'; return; }
    const r = approach(state, u, rectOf(store), INTERACT, dt);
    if (r === 'fail') { t.ph = 'pick'; return; }
    if (r !== 'arrived') return;
    if (u.carry.n) {
      if (u.carry.res === 'gold') { pl.res.gold += u.carry.n; record(state, u.owner, 'used', 'gold', -u.carry.n, 'Trade'); }
      else { receive(state, store, u.carry.res, u.carry.n); record(state, u.owner, 'made', u.carry.res, u.carry.n, 'Trade'); }
    }
    if (t.change) { pl.res.gold += t.change; record(state, u.owner, 'used', 'gold', -t.change, 'Trade'); t.change = 0; }
    u.carry = { res: null, n: 0 };
    t.ph = 'pick';
  }
}
function idleAt(state, u, b, dt) {
  if (distToRect(u.x, u.y, rectOf(b)) > 1.5) approach(state, u, rectOf(b), INTERACT, dt);
}
export function portStatus(state, b) {
  const ts = traders(state, b);
  if (!ts.length) return 'notrader';
  if (!Object.values(b.orders || {}).some(n => n > 0)) return ts.some(u => u.carry.n) ? 'trading' : 'noorder';
  if (ts.some(u => u.task.ph !== 'pick')) return 'trading';
  return ts[0].task.why || 'trading';
}

// ---------- castle ----------
export const lootGood = b => b.stock && Object.keys(b.stock).find(g => b.stock[g] > 0);
export const stockLeft = b => b.stock ? Object.values(b.stock).reduce((a, v) => a + v, 0) : 0;
// nearest own Storehouse / Town Center, any distance (the castle may stand far from town)
function nearestStoreAny(state, b) {
  const [cx, cy] = centerOf(b);
  let best = null, bd = Infinity;
  for (const e of state.ents) {
    if (e.kind !== 'b' || e.owner !== b.owner || !e.done || e.dead || e.demolishing || !(e.type === 'storehouse' || e.type === 'towncenter')) continue;
    const d = Math.hypot(centerOf(e)[0] - cx, centerOf(e)[1] - cy);
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}

// ---------- per-frame ----------
export function updateSites(state, dt) {
  state.siteT = (state.siteT || 0) + dt;
  const recover = state.siteT >= TRADE.recoverEvery;
  if (recover) state.siteT -= TRADE.recoverEvery;
  for (const b of state.ents) {
    if (b.kind !== 'b' || b.dead || !BUILDINGS[b.type].special) continue;
    if (b.type === 'tradeport' && recover && b.prices) for (const g of Object.keys(b.prices)) b.prices[g] = Math.max(0, b.prices[g] - TRADE.recover);
    if (b.type === 'castle') {
      if (b.owner < 0) { b.status = guardsOf(state, b).length ? 'guarded' : 'free'; continue; }
      const g = lootGood(b);
      if (!g) { b.status = 'empty'; continue; }
      if (b.cart && state.carts.some(c => c.id === b.cart && !c.done)) { b.status = 'hauling'; continue; }
      b.cart = null;
      const store = nearestStoreAny(state, b);
      if (!store) { b.status = 'nostore'; continue; }
      const n = Math.min(CASTLE.cartLoad, b.stock[g]);
      b.stock[g] -= n;
      record(state, b.owner, 'made', g, n, 'Castle');
      sendCart(state, b, 'deliver', store, g, n);
      b.status = 'hauling';
    }
  }
}

// ---------- magic ----------
// hostile for spells: rival units; the friendly AI's units only once it has been provoked or when the
// caster is ordered to attack
function hostile(state, u, e) {
  if (e.kind !== 'u' || e.dead || e.owner === u.owner) return false;
  if (e.owner === NEUTRAL || u.owner === NEUTRAL) return true;
  return !atPeace(state) || (u.task && u.task.k === 'attack');
}
export function castSpells(state, u, dt) {
  const def = UNITS[u.type];
  u.spell = (u.spell || 0) - dt;
  if (u.castT > 0) u.castT -= dt;
  if (u.spell > 0) return;
  if (def.heal) {
    let best = null, most = 0;
    for (const e of state.ents) {
      if (e.kind !== 'u' || e.dead || e.owner !== u.owner || e === u) continue;
      const miss = UNITS[e.type].hp - e.hp;
      if (miss < 1 || Math.hypot(e.x - u.x, e.y - u.y) > def.heal.range) continue;
      if (miss > most) { most = miss; best = e; }
    }
    if (best) {
      best.hp = Math.min(UNITS[best.type].hp, best.hp + def.heal.hp);
      state.fx.push({ k: 'heal', x: best.x, y: best.y, from: [u.x, u.y], t: 0, life: 0.9 });
      u.spell = def.heal.cooldown; u.castT = 0.5;
    } else u.spell = 0.5;
  }
  if (def.fireball) {
    const f = def.fireball;
    const foes = state.ents.filter(e => hostile(state, u, e) && Math.hypot(e.x - u.x, e.y - u.y) <= f.range);
    let best = null, bn = 0;
    for (const c of foes) {
      const n = foes.filter(e => Math.hypot(e.x - c.x, e.y - c.y) <= f.radius).length;
      if (n > bn || (n === bn && best && Math.hypot(c.x - u.x, c.y - u.y) < Math.hypot(best.x - u.x, best.y - u.y))) { bn = n; best = c; }
    }
    if (best) {
      state.projectiles.push({ fire: true, x: u.x, y: u.y - 0.4, sx: u.x, sy: u.y, tx: best.x, ty: best.y, dmg: f.dmg, r: f.radius, owner: u.owner, src: u.id, life: 3 });
      u.spell = f.cooldown; u.castT = 0.5;
      u.face = best.x >= u.x ? 1 : -1;
    } else u.spell = 0.5;
  }
}
export function updateFireball(state, p, dt) {
  const dx = p.tx - p.x, dy = p.ty - p.y, d = Math.hypot(dx, dy), s = 7 * dt;
  p.life -= dt;
  if (d > s) { p.x += dx / d * s; p.y += dy / d * s; return; }
  p.life = 0;
  const src = alive(state, p.src) || { owner: p.owner };
  for (const e of state.ents) {
    if (e.dead || e.owner === p.owner || e.owner === -1) continue;
    if (e.kind === 'u') { if (Math.hypot(e.x - p.tx, e.y - p.ty) <= p.r && hostile(state, { owner: p.owner, task: src.task }, e)) damage(state, e, p.dmg, src); }
    else if (e.owner >= 0 && distToRect(p.tx, p.ty, rectOf(e)) <= p.r && (!atPeace(state) || (src.task && src.task.k === 'attack'))) damage(state, e, p.dmg / 2, src);
  }
  state.fx.push({ k: 'boom', x: p.tx, y: p.ty, r: p.r, t: 0, life: 0.6 });
  state.fx.push({ k: 'scorch', x: p.tx, y: p.ty, r: p.r, t: 0, life: 8 });
}

export { MAP_W };
