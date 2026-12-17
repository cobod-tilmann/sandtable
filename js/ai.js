// Simple scripted computer opponent. Uses the same commands as the player.
import { UNITS, BUILDINGS, POP_MAX } from './config.js';
import { basePos, findNearestResource } from './map.js';
import { aiPave } from './roads.js';
import { activeWorkers, workerSlots, cmdWork, cmdSetCrop, atPeace, cmdRepair, cmdTrain, cmdPlaceBuilding, cmdGather, cmdFarm, cmdMove, canPlace, canAfford, centerOf, distToRect, rectOf } from './sim.js';

const SHARE = { food: 0.5, wood: 0.32, gold: 0.18 };
const ARMY_MAX = 30;
// AI repairs:
// - No enemy units near the building for REPAIR_CALM_TIME seconds -> always repair.
// - Enemies nearby -> repair anyway only if a roll (REPAIR_CHANCE) says so. The roll is made once when
//   the building gets damaged and kept until it is fully repaired; the next damage rolls again.
export const REPAIR_CHANCE = 1 / 3;
export const REPAIR_CALM_TIME = 30;  // seconds without enemies nearby
const THREAT_RADIUS = 8;             // tiles around the building centre
const MAX_REPAIRS = 2;          // buildings repaired at the same time
// Friendly mode, before the player attacks: the AI keeps its army at most this much
// bigger than the player's (military units, queued ones included), with a small minimum for defence.
const PEACE_ARMY_RATIO = 1.25;
const PEACE_ARMY_MIN = 3;

export function armyCap(state, p) {
  if (!atPeace(state)) return ARMY_MAX;
  let theirs = 0;
  for (const e of state.ents) {
    if (e.owner === p || e.dead) continue;
    if (e.kind === 'u' && UNITS[e.type].military) theirs++;
    else if (e.kind === 'b') theirs += e.queue.filter(q => UNITS[q.type].military).length;
  }
  return Math.min(ARMY_MAX, Math.max(PEACE_ARMY_MIN, Math.ceil(theirs * PEACE_ARMY_RATIO)));
}

export function aiUpdate(state, p, dt) {
  const ai = state.ai || (state.ai = { t: 0, nextAttack: 420, wave: 4, attacking: false, mil: 0 });
  ai.t -= dt;
  if (ai.t > 0 || state.winner >= 0) return;
  ai.t = 1;
  think(state, p, ai);
  ai.paveT = (ai.paveT || 0) + 1;
  if (ai.paveT >= 10) { ai.paveT = 0; aiPave(state, p); }
}

function think(state, p, ai) {
  const me = state.players[p];
  const mine = state.ents.filter(e => e.owner === p && !e.dead);
  const bs = mine.filter(e => e.kind === 'b');
  const vills = mine.filter(e => e.type === 'villager');
  const army = mine.filter(e => e.kind === 'u' && UNITS[e.type].military);
  const tc = bs.find(b => b.type === 'towncenter' && b.done);
  const base = tc ? centerOf(tc) : [basePos(state.map)[p].tx + 1.5, basePos(state.map)[p].ty + 1.5];
  const has = type => bs.filter(b => b.type === type);
  const res = me.res;

  // --- unclaimed buildings (custom maps): send someone to claim the ones near home ---
  ai.claimT = (ai.claimT || 0) - 1;
  if (ai.claimT <= 0) {
    ai.claimT = 8;
    const target = state.ents.filter(e => e.kind === 'b' && !e.dead && e.owner < 0 && Math.hypot(centerOf(e)[0] - base[0], centerOf(e)[1] - base[1]) < 22)
      .sort((a, b) => Math.hypot(centerOf(a)[0] - base[0], centerOf(a)[1] - base[1]) - Math.hypot(centerOf(b)[0] - base[0], centerOf(b)[1] - base[1]))[0];
    const going = target && mine.some(u => u.kind === 'u' && u.task && u.task.k === 'move' && Math.hypot(u.task.x - centerOf(target)[0], u.task.y - centerOf(target)[1]) < 3);
    if (target && !going) {
      const pool = [...army.filter(u => !u.task), ...vills.filter(u => !u.task || u.task.k === 'gather')];
      const [cx, cy] = centerOf(target);
      const u = pool.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
      if (u) cmdMove(state, [u.id], cx, cy);
    }
  }

  // --- villagers ---
  if (tc && tc.queue.length === 0 && vills.length < 28 && me.pop < me.popCap) cmdTrain(state, tc.id, 'villager');

  // --- buildings ---
  const building = bs.filter(b => !b.done);
  const room = me.popCap - me.pop;
  if (room <= 3 && me.popCap < POP_MAX && !building.some(b => b.type === 'house') && res.wood >= 30) build(state, p, 'house', base, vills, 4);
  else if (vills.length >= 8 && !has('storehouse').length && res.wood >= 100) {
    const tree = findNearestResource(state.map, base[0], base[1], 'wood', 30);
    if (tree) build(state, p, 'storehouse', [tree.tx, tree.ty], vills, 2);
  } else if (vills.length >= 10 && !has('barracks').length && res.wood >= 150) build(state, p, 'barracks', base, vills, 5);
  else if (has('barracks').some(b => b.done) && !has('tower').length && res.stone >= 100 && res.wood >= 25) build(state, p, 'tower', [base[0] - 5, base[1] + 5], vills, 0);
  // production chains once the basics stand: tools first (army), then bread (house upgrades)
  else if (vills.length >= 14 && has('barracks').length && !building.length) {
    // tools first (army), then bread (citizens); cloth + chapel once citizens live here (townhouses)
    const citizens = bs.some(b => b.type === 'house' && b.tier >= 1);
    const plan = [['lumberjack', 1], ['ironmine', 1], ['toolmaker', 1], ['mill', 1], ['bakery', 1], ['sheepfarm', 1], ['butcher', 1], ...(citizens ? [['chapel', 1], ['mill', 2], ['bakery', 2], ['sheepfarm', 3], ['weaver', 1]] : [])];
    for (const [t, n] of plan) {
      if (has(t).length >= n) continue;
      if (!canAfford(state, p, BUILDINGS[t].cost)) break;
      if (t === 'ironmine' || t === 'lumberjack') {
        // next to the nearest iron deposit / forest (inside our territory)
        const r = findNearestResource(state.map, base[0], base[1], t === 'ironmine' ? 'iron' : 'wood', 20);
        if (r) build(state, p, t, [r.tx + 0.5, r.ty + 0.5], vills, t === 'ironmine' ? 0 : 2, t === 'ironmine' ? 0 : 1);
      } else build(state, p, t, base, vills, 4);
      break;
    }
  }

  // --- production: workers and wheat fields ---
  for (const b of bs) {
    if (!b.done || !BUILDINGS[b.type].prod || activeWorkers(state, b).length >= workerSlots(b)) continue;
    const cand = vills.filter(v => !v.task || v.task.k === 'gather' && v.task.res === 'wood');
    if (!cand.length) break;
    const [cx, cy] = centerOf(b);
    cand.sort((a, c) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(c.x - cx, c.y - cy));
    cmdWork(state, [cand[0].id], b.id);
  }
  // more fields when food runs low and wood piles up: a wood gatherer builds it and becomes its farmer
  const farmsBuilding = has('farm').filter(f => !f.done).length;
  if (res.food < 150 && res.wood > 250 && farmsBuilding < 2) {
    const v = vills.find(x => x.task && x.task.k === 'gather' && x.task.res === 'wood');
    const spot = v && findSpot(state, p, 'farm', base, 0, 3);
    if (spot) cmdPlaceBuilding(state, p, 'farm', spot[0], spot[1], [v.id]);
  }
  // wheat for the mill: 1 field in 3 (at least 1)
  if (has('mill').some(b => b.done)) {
    const farms = has('farm').filter(f => f.done);
    const wheat = farms.filter(f => f.crop === 'wheat').length;
    const mills = has('mill').filter(b => b.done).length;
    if (wheat < Math.max(2 * mills, Math.floor(farms.length / 3)) && farms.length > wheat + 1) { const f = farms.find(x => x.crop !== 'wheat'); if (f) cmdSetCrop(state, f.id, 'wheat'); }
  }

  // --- economy: give idle villagers work ---
  const counts = { food: 0, wood: 0, gold: 0, stone: 0, iron: 0 };
  for (const v of vills) {
    const t = v.task;
    if (!t) continue;
    if (t.k === 'gather') counts[t.res]++;
    else if (t.k === 'farm') counts.food++;
  }
  const wantStone = res.stone < 150 && vills.length >= 12 && counts.stone < 2;
  for (const v of vills) {
    if (v.task) continue;
    let pick = 'food', worst = Infinity;
    for (const [r, share] of Object.entries(SHARE)) {
      const ratio = counts[r] / Math.max(1, vills.length * share);
      if (ratio < worst) { worst = ratio; pick = r; }
    }
    if (wantStone && counts.stone < 2) pick = 'stone';
    if (pick === 'food' && assignFood(state, p, v, base, bs, res)) { counts.food++; continue; }
    if (pick === 'food') pick = 'wood';
    const from = pick === 'wood' && has('storehouse').find(b => b.done) ? centerOf(has('storehouse').find(b => b.done)) : base;
    const t = findNearestResource(state.map, from[0], from[1], pick, 40);
    if (t) { cmdGather(state, [v.id], t.tx, t.ty); counts[pick]++; }
  }

  // --- repairs ---
  repairs(state, p, bs, vills);

  // --- military ---
  const barracks = has('barracks').filter(b => b.done);
  const cap = armyCap(state, p);
  let inTraining = barracks.reduce((n, b) => n + b.queue.length, 0);
  for (const b of barracks) {
    if (b.queue.length >= 2 || army.length + inTraining >= cap || me.pop >= me.popCap) continue;
    inTraining++;
    // elite units when tools are in stock, basic ones otherwise
    const k = ai.mil++ % 3;
    const elite = k === 2 ? 'crossbow' : 'manatarms', basic = k === 2 ? 'archer' : 'swordsman';
    const type = canAfford(state, p, UNITS[elite].cost) ? elite : basic;
    if (canAfford(state, p, UNITS[type].cost)) cmdTrain(state, b.id, type);
  }

  // --- defence: enemies near base ---
  const threat = !atPeace(state) && state.ents.find(e => e.owner !== p && !e.dead && e.kind === 'u' && Math.hypot(e.x - base[0], e.y - base[1]) < 14);
  if (threat) {
    const idle = army.filter(a => !a.task || a.task.k === 'move');
    if (idle.length) cmdMove(state, idle.map(a => a.id), threat.x, threat.y, true);
  }

  // --- attack waves ---
  if (atPeace(state)) {
    // friendly and not attacked yet: keep the army at home
  } else if (state.time >= ai.nextAttack && army.length >= ai.wave) {
    const target = enemyTarget(state, p);
    if (target) {
      const [x, y] = centerOf(target);
      cmdMove(state, army.map(a => a.id), x, y, true);
      ai.nextAttack = state.time + 150;
      ai.wave += 2;
    }
  } else if (army.length) {
    // keep attacking units moving once a wave is out
    const idle = army.filter(a => !a.task);
    const sent = army.some(a => a.task && a.task.k === 'amove');
    if (sent && idle.length) {
      const target = enemyTarget(state, p);
      if (target) cmdMove(state, idle.map(a => a.id), ...centerOf(target), true);
    }
  }
}

function repairs(state, p, bs, vills) {
  const damaged = bs.filter(b => b.done && b.type !== 'farm' && b.hp < BUILDINGS[b.type].hp);
  const repairers = id => vills.filter(v => v.task && v.task.k === 'repair' && v.task.id === id);
  let active = damaged.filter(b => repairers(b.id).length).length;
  for (const b of damaged) {
    const [cx, cy] = centerOf(b);
    const threat = state.ents.some(e => e.owner !== p && !e.dead && e.kind === 'u' && Math.hypot(e.x - cx, e.y - cy) < THREAT_RADIUS);
    if (b.repairRoll == null) { b.repairRoll = Math.random() < REPAIR_CHANCE; b.lastThreat = state.time; }
    if (threat) b.lastThreat = state.time;
    const calm = state.time - (b.lastThreat ?? -Infinity) >= REPAIR_CALM_TIME;
    const allowed = calm || (threat && b.repairRoll);
    const current = repairers(b.id);
    if (!allowed) {
      // enemies showed up and this building didn't roll a brave repair: call the villagers off
      for (const v of current) { v.task = null; v.path = null; }
      if (current.length) active--;
      continue;
    }
    if (current.length || active >= MAX_REPAIRS) continue;
    // need at least a fifth of the building's price on hand
    const cost = BUILDINGS[b.type].cost, need = {};
    for (const [k, v] of Object.entries(cost)) need[k] = v * 0.2;
    if (!canAfford(state, p, need)) continue;
    const cand = vills.filter(v => !v.task || v.task.k === 'gather');
    if (!cand.length) break;
    cand.sort((a, c) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(c.x - cx, c.y - cy));
    cmdRepair(state, [cand[0].id], b.id);
    active++;
  }
}

function enemyTarget(state, p) {
  const enemy = state.ents.filter(e => e.owner === 1 - p && !e.dead && e.kind === 'b');
  return enemy.find(e => e.type === 'towncenter') || enemy[0] || state.ents.find(e => e.owner === 1 - p && !e.dead);
}

function assignFood(state, p, v, base, bs, res) {
  const berry = findNearestResource(state.map, base[0], base[1], 'food', 14);
  if (berry) { cmdGather(state, [v.id], berry.tx, berry.ty); return true; }
  const free = bs.find(b => b.type === 'farm' && b.done && (b.food > 0 || res.wood >= 60) && (!b.farmer || !state.byId.get(b.farmer) || state.byId.get(b.farmer).task?.id !== b.id));
  if (free) { cmdFarm(state, [v.id], free.id); return true; }
  if (res.wood >= 60 && bs.filter(b => b.type === 'farm' && !b.done).length < 2) {
    const spot = findSpot(state, p, 'farm', base, 0, 3);
    if (spot) return cmdPlaceBuilding(state, p, 'farm', spot[0], spot[1], [v.id]).ok;
  }
  return false;
}

function build(state, p, type, near, vills, minR, gap = 1) {
  let spot = findSpot(state, p, type, near, gap, minR);
  if (!spot && type !== 'storehouse' && type !== 'marker' && canAfford(state, p, BUILDINGS.marker.cost)) {
    // territory is full: push the border out with a boundary post towards the middle of the map
    const posts = state.ents.filter(e => e.type === 'marker' && e.owner === p && !e.dead).length;
    if (posts < 8) {
      const dir = p === 0 ? [1, -1] : [-1, 1], k = 9 + (posts % 4) * 2, side = posts % 2;
      const pspot = findSpot(state, p, 'marker', [near[0] + dir[0] * k * (side ? 1 : 0.4), near[1] + dir[1] * k * (side ? 0.4 : 1)], 0, 0);
      if (pspot) { type = 'marker'; spot = pspot; }
    }
  }
  if (!spot && type !== 'storehouse' && type !== 'marker') {
    // territory is full: expand with a Storehouse towards the middle of the map, then try again later
    const stores = state.ents.filter(e => e.type === 'storehouse' && e.owner === p && !e.dead).length;
    if (stores >= 4 || !canAfford(state, p, BUILDINGS.storehouse.cost)) return;
    const k = 7 + stores * 4, dir = p === 0 ? [1, -1] : [-1, 1], side = stores % 2 ? [1, 0] : [0, 1];
    const at = [near[0] + dir[0] * k * (side[0] ? 1 : 0.6), near[1] + dir[1] * k * (side[1] ? 1 : 0.6)];
    type = 'storehouse';
    spot = findSpot(state, p, type, at, 1, 0);
    if (!spot) return;
  }
  if (!spot) return;
  // nearest villager that is not already building
  const cand = vills.filter(v => !v.task || v.task.k === 'gather');
  if (!cand.length) return;
  cand.sort((a, b) => Math.hypot(a.x - spot[0], a.y - spot[1]) - Math.hypot(b.x - spot[0], b.y - spot[1]));
  cmdPlaceBuilding(state, p, type, spot[0], spot[1], [cand[0].id]);
}

function findSpot(state, p, type, near, gap, minR = 0) {
  const s = BUILDINGS[type].size;
  const cx = Math.floor(near[0] - s / 2), cy = Math.floor(near[1] - s / 2);
  for (let r = minR; r < 18; r++) {
    const ring = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r) ring.push([cx + dx, cy + dy]);
    ring.sort(() => Math.random() - 0.5);
    for (const [x, y] of ring) if (canPlace(state, type, x, y, p, { gap })) return [x, y];
  }
  return null;
}

export { distToRect, rectOf };
