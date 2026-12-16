// Simple scripted computer opponent. Uses the same commands as the player.
import { UNITS, BUILDINGS, POP_MAX } from './config.js';
import { TC_POS, findNearestResource } from './map.js';
import { atPeace, cmdRepair, cmdTrain, cmdPlaceBuilding, cmdGather, cmdFarm, cmdMove, canPlace, canAfford, centerOf, distToRect, rectOf } from './sim.js';

const SHARE = { food: 0.5, wood: 0.32, gold: 0.18 };
const ARMY_MAX = 30;
// Each time a building gets damaged (after being at full health) the AI rolls once whether it
// will repair it. The roll is kept until the building is fully repaired again.
export const REPAIR_CHANCE = 1 / 3;
const REPAIR_SAFE_RADIUS = 8;   // don't send villagers while enemy units are this close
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
}

function think(state, p, ai) {
  const me = state.players[p];
  const mine = state.ents.filter(e => e.owner === p && !e.dead);
  const bs = mine.filter(e => e.kind === 'b');
  const vills = mine.filter(e => e.type === 'villager');
  const army = mine.filter(e => e.kind === 'u' && UNITS[e.type].military);
  const tc = bs.find(b => b.type === 'towncenter' && b.done);
  const base = tc ? centerOf(tc) : [TC_POS[p].tx + 1.5, TC_POS[p].ty + 1.5];
  const has = type => bs.filter(b => b.type === type);
  const res = me.res;

  // --- villagers ---
  if (tc && tc.queue.length === 0 && vills.length < 22 && me.pop < me.popCap) cmdTrain(state, tc.id, 'villager');

  // --- buildings ---
  const building = bs.filter(b => !b.done);
  const room = me.popCap - me.pop;
  if (room <= 3 && me.popCap < POP_MAX && !building.some(b => b.type === 'house') && res.wood >= 30) build(state, p, 'house', base, vills, 4);
  else if (vills.length >= 8 && !has('storehouse').length && res.wood >= 100) {
    const tree = findNearestResource(state.map, base[0], base[1], 'wood', 30);
    if (tree) build(state, p, 'storehouse', [tree.tx, tree.ty], vills, 2);
  } else if (vills.length >= 10 && !has('barracks').length && res.wood >= 150) build(state, p, 'barracks', base, vills, 5);
  else if (has('barracks').some(b => b.done) && !has('tower').length && res.stone >= 100 && res.wood >= 25) build(state, p, 'tower', [base[0] - 5, base[1] + 5], vills, 0);

  // --- economy: give idle villagers work ---
  const counts = { food: 0, wood: 0, gold: 0, stone: 0 };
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
    const type = ai.mil++ % 3 === 2 ? 'archer' : 'swordsman';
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
  for (const b of damaged) if (b.repairRoll == null) b.repairRoll = Math.random() < REPAIR_CHANCE;
  const repairing = id => vills.some(v => v.task && v.task.k === 'repair' && v.task.id === id);
  let active = damaged.filter(b => repairing(b.id)).length;
  for (const b of damaged) {
    if (active >= MAX_REPAIRS) break;
    if (!b.repairRoll || repairing(b.id)) continue;
    const [cx, cy] = centerOf(b);
    if (state.ents.some(e => e.owner !== p && !e.dead && e.kind === 'u' && Math.hypot(e.x - cx, e.y - cy) < REPAIR_SAFE_RADIUS)) continue;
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
  const enemy = state.ents.filter(e => e.owner !== p && !e.dead && e.kind === 'b');
  return enemy.find(e => e.type === 'towncenter') || enemy[0] || state.ents.find(e => e.owner !== p && !e.dead);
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

function build(state, p, type, near, vills, minR) {
  const spot = findSpot(state, p, type, near, 1, minR);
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
