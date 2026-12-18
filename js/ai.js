// Simple scripted computer opponent. Uses the same commands as the player.
import { UNITS, BUILDINGS, POP_MAX, CLAIM, FANTASY_MAX, GATE, GUARD, MAP_W, MAP_H, DIFFICULTY } from './config.js';
import { basePos, findNearestResource } from './map.js';
import { aiPave } from './roads.js';
import { cmdDemolish, activeWorkers, workerSlots, cmdWork, cmdSetCrop, atPeace, cmdRepair, cmdTrain, cmdPlaceBuilding, cmdGather, cmdFarm, cmdMove, canPlace, canAfford, centerOf, distToRect, rectOf, fantasyCount } from './sim.js';
import { guardsOf, cmdTradeOrder } from './sites.js';
import { planWall, buildWall, wallProblem, cmdMakeGate, cmdPost, gateGroup, postedTo, cmdUpgradeWall, isGate } from './walls.js';
import { hyp, rand } from './det.js';

const SHARE = { food: 0.5, wood: 0.32, gold: 0.18 };
// difficulty settings of this game (army and villager caps, attack timing, ...)
export const diff = state => DIFFICULTY[state.difficulty] || DIFFICULTY.normal;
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
const PEACE_ARMY_MIN = 3;

export function armyCap(state, p) {
  const d = diff(state);
  if (!atPeace(state)) return d.army;
  let theirs = 0;
  for (const e of state.ents) {
    if (e.owner === p || e.owner < 0 || e.dead) continue;
    if (e.kind === 'u' && UNITS[e.type].military) theirs++;
    else if (e.kind === 'b') theirs += e.queue.filter(q => UNITS[q.type].military).length;
  }
  return Math.min(d.army, Math.max(PEACE_ARMY_MIN, Math.ceil(theirs * d.peaceRatio)) + 2 * castleGuardsNear(state, p));
}

// guards of unclaimed castles near this side's Town Center (the AI raises extra troops to clear them)
function castleGuardsNear(state, p) {
  const tc = state.ents.find(e => e.type === 'towncenter' && e.owner === p && !e.dead);
  if (!tc) return 0;
  return state.ents.filter(e => e.type === 'castle' && !e.dead && e.owner < 0 && hyp(centerOf(e)[0] - centerOf(tc)[0], centerOf(e)[1] - centerOf(tc)[1]) < CLAIM.aiSpecial)
    .reduce((n, c) => n + guardsOf(state, c).length, 0);
}

export function aiUpdate(state, p, dt) {
  const d = diff(state);
  const ai = state.ai || (state.ai = { t: 0, nextAttack: d.firstAttack, wave: d.wave, attacking: false, mil: 0 });
  ai.t -= dt;
  if (ai.t > 0 || state.winner >= 0) return;
  ai.t = d.think;
  think(state, p, ai);
  ai.paveT = (ai.paveT || 0) + d.think;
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
    // unclaimed buildings near home; special sites a bit further out (and the rival's ones once at war);
    // a castle only once its guards are gone
    const range = e => BUILDINGS[e.type].special ? CLAIM.aiSpecial : CLAIM.aiRange;
    const danger = unsafe(state);   // not into the reach of castle guards
    const target = state.ents.filter(e => e.kind === 'b' && !e.dead && (e.owner < 0 || (BUILDINGS[e.type].special && e.owner !== p && !atPeace(state)))
        && !(e.type === 'castle' && guardsOf(state, e).length) && !(danger && danger(...centerOf(e).map(Math.floor))) && hyp(centerOf(e)[0] - base[0], centerOf(e)[1] - base[1]) < range(e))
      .sort((a, b) => hyp(centerOf(a)[0] - base[0], centerOf(a)[1] - base[1]) - hyp(centerOf(b)[0] - base[0], centerOf(b)[1] - base[1]))[0];
    const going = target && mine.some(u => u.kind === 'u' && u.task && u.task.k === 'move' && hyp(u.task.x - centerOf(target)[0], u.task.y - centerOf(target)[1]) < 3);
    if (target && !going) {
      const pool = [...army.filter(u => !u.task), ...vills.filter(u => !u.task || u.task.k === 'gather')];
      const [cx, cy] = centerOf(target);
      const u = pool.sort((a, b) => hyp(a.x - cx, a.y - cy) - hyp(b.x - cx, b.y - cy))[0];
      if (u) cmdMove(state, [u.id], cx, cy);
    }
  }

  // --- castle guards: clear them with the army when it is clearly stronger ---
  ai.castleT = (ai.castleT || 0) - 1;
  if (ai.castleT <= 0) {
    ai.castleT = 10;
    const c = state.ents.find(e => e.type === 'castle' && !e.dead && e.owner < 0 && guardsOf(state, e).length && hyp(centerOf(e)[0] - base[0], centerOf(e)[1] - base[1]) < CLAIM.aiSpecial);
    const home = army.filter(a => !a.task || a.task.k === 'move');
    if (c && home.length >= Math.max(4, guardsOf(state, c).length * 2)) cmdMove(state, home.map(a => a.id), ...centerOf(c), true);
  }

  // --- trade port: buy what runs short ---
  for (const port of bs.filter(b => b.type === 'tradeport')) {
    ai.tradeT = (ai.tradeT || 0) - 1;
    if (ai.tradeT > 0) break;
    ai.tradeT = 10;
    const open = Object.values(port.orders || {}).reduce((a, v) => a + v, 0);
    if (open >= 30 || res.gold < 150) continue;
    const need = [['food', 100], ['wood', 100], ['stone', 80], ...(has('toolmaker').length ? [['iron', 20]] : [])].filter(([g, n]) => (res[g] || 0) < n).sort((a, c) => (res[a[0]] || 0) / a[1] - (res[c[0]] || 0) / c[1])[0];
    if (need) cmdTradeOrder(state, port.id, need[0], 15);
  }
  // --- school of magic: a Wizard, then Mages, up to the limit ---
  for (const sc of bs.filter(b => b.type === 'magicschool')) {
    if (sc.queue.length || fantasyCount(state, p) >= FANTASY_MAX || me.pop >= me.popCap) continue;
    const wiz = mine.filter(u => u.type === 'wizard').length, mag = mine.filter(u => u.type === 'mage').length;
    const type = wiz <= mag ? 'wizard' : 'mage';
    if (canAfford(state, p, UNITS[type].cost)) cmdTrain(state, sc.id, type);
  }

  // --- walls: a palisade ring with two gates once there is an army; a Mason later turns it to stone ---
  walls(state, p, ai, base, bs, army, vills, res);

  // --- villagers ---
  if (tc && tc.queue.length === 0 && vills.length < diff(state).vills && me.pop < me.popCap) cmdTrain(state, tc.id, 'villager');

  // --- buildings ---
  const building = bs.filter(b => !b.done);
  const room = me.popCap - me.pop;
  if (room <= 3 && me.popCap < POP_MAX && !building.some(b => b.type === 'house') && res.wood >= 30) build(state, p, 'house', base, vills, 4);
  else if (vills.length >= 8 && !has('storehouse').length && res.wood >= 100) {
    const tree = findNearestResource(state.map, base[0], base[1], 'wood', 30, unsafe(state));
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
        const r = findNearestResource(state.map, base[0], base[1], t === 'ironmine' ? 'iron' : 'wood', 20, unsafe(state));
        if (r) build(state, p, t, [r.tx + 0.5, r.ty + 0.5], vills, t === 'ironmine' ? 0 : 2, t === 'ironmine' ? 0 : 1);
      } else build(state, p, t, base, vills, 4);
      break;
    }
  }

  // --- production: workers and wheat fields ---
  for (const b of bs) {
    if (!b.done || !(BUILDINGS[b.type].prod || BUILDINGS[b.type].trade || BUILDINGS[b.type].mason) || activeWorkers(state, b).length >= workerSlots(b)) continue;
    if (BUILDINGS[b.type].trade && activeWorkers(state, b).length >= 1) continue;   // one trader is enough for the AI
    const cand = vills.filter(v => !v.task || v.task.k === 'gather' && v.task.res === 'wood');
    if (!cand.length) break;
    const [cx, cy] = centerOf(b);
    cand.sort((a, c) => hyp(a.x - cx, a.y - cy) - hyp(c.x - cx, c.y - cy));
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
    const t = findNearestResource(state.map, from[0], from[1], pick, 40, unsafe(state));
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
  const threat = !atPeace(state) && state.ents.find(e => e.owner !== p && !e.dead && e.kind === 'u' && hyp(e.x - base[0], e.y - base[1]) < 14);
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
      ai.nextAttack = state.time + diff(state).waveGap;
      ai.wave += diff(state).waveGrow;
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

// resource tiles near neutral castle guards are off limits for gatherers
function unsafe(state) {
  const posts = state.ents.filter(u => u.kind === 'u' && !u.dead && u.guardOf && u.task).map(u => u.task.k === 'guard' ? [u.task.x, u.task.y] : u.task.resume ? [u.task.resume.x, u.task.resume.y] : [u.x, u.y]);
  if (!posts.length) return undefined;
  const r = GUARD.aggro + 2;
  return (x, y) => posts.some(([px, py]) => hyp(x + 0.5 - px, y + 0.5 - py) < r);
}

function walls(state, p, ai, base, bs, army, vills, res) {
  if (!ai.wall && army.length >= 3 && bs.some(b => b.type === 'barracks' && b.done) && res.wood >= 220) {
    ai.wall = { gates: [] };
    const R = 9, [cx, cy] = [Math.floor(base[0]), Math.floor(base[1])];
    const clamp = (x, y) => [Math.max(1, Math.min(MAP_W - 2, x)), Math.max(1, Math.min(MAP_H - 2, y))];
    // a free tile near a corner of the ring
    const corner = (x, y) => { [x, y] = clamp(x, y); for (let r = 0; r < 4; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (!wallProblem(state, p, x + dx, y + dy)) return [x + dx, y + dy]; return null; };
    const cs = [corner(cx - R, cy - R), corner(cx + R, cy - R), corner(cx + R, cy + R), corner(cx - R, cy + R)];
    if (cs.some(c => !c)) return;
    for (let k = 0; k < 4; k++) {
      const plan = planWall(state, p, cs[k], cs[(k + 1) % 4], 'wood');
      if (plan.tiles) buildWall(state, p, plan);
    }
    // two gates, 2 tiles wide: on the side facing the middle of the map and on the opposite side
    const toMid = [MAP_W / 2 - cx, MAP_H / 2 - cy], horiz = Math.abs(toMid[0]) < Math.abs(toMid[1]);
    for (const s of [1, -1]) {
      const sgn = s * Math.sign(horiz ? toMid[1] : toMid[0]) || s;
      const [gx, gy] = horiz ? [cx, cy + sgn * R] : [cx + sgn * R, cy];
      // the wall tile nearest that spot, and its neighbour along the wall
      const w = state.ents.filter(e => e.kind === 'b' && e.owner === p && !e.dead && BUILDINGS[e.type].wall).sort((a, c) => hyp(a.tx - gx, a.ty - gy) - hyp(c.tx - gx, c.ty - gy))[0];
      if (!w) continue;
      if (!isGate(w)) cmdMakeGate(state, p, w.id);
      const g = state.byId.get(state.map.occ[w.ty * MAP_W + w.tx]);
      const nb = g && [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => state.byId.get(state.map.occ[(g.ty + dy) * MAP_W + g.tx + dx])).find(o => o && o.owner === p && BUILDINGS[o.type].wall && !BUILDINGS[o.type].gate);
      if (nb) cmdMakeGate(state, p, nb.id);
      if (g) ai.wall.gates.push(g.id);
    }
  }
  if (!ai.wall) return;
  // wall foundations nobody can reach (e.g. a pocket by the map edge): cancel them
  for (const b of state.ents) if (b.kind === 'b' && b.owner === p && !b.dead && !b.done && BUILDINGS[b.type].wall && b.skipT) cmdDemolish(state, p, b.id);
  // a couple of soldiers on each gate once the army is big enough
  ai.postT = (ai.postT || 0) - 1;
  if (ai.postT <= 0 && army.length >= 5) {
    ai.postT = 15;
    for (const gid of ai.wall.gates) {
      const g = state.byId.get(gid);
      if (!g || g.dead || !g.done) continue;
      const group = gateGroup(state, g), have = postedTo(state, group).length;
      if (have >= 2) continue;
      const idle = army.filter(a => !a.task && !UNITS[a.type].fantasy).slice(0, 2 - have);
      if (idle.length) cmdPost(state, idle.map(a => a.id), g.id);
    }
  }
  // Mason's Yard once there is stone, then upgrade the wall bit by bit
  const yard = bs.find(b => b.type === 'masonyard');
  if (!yard && res.stone >= 120 && res.wood >= 120 && !bs.some(b => !b.done && b.type === 'masonyard')) build(state, p, 'masonyard', base, vills, 3);
  ai.upT = (ai.upT || 0) - 1;
  if (yard && yard.done && ai.upT <= 0 && res.stone >= 200) {
    ai.upT = 20;
    const wood = state.ents.find(e => e.kind === 'b' && e.owner === p && !e.dead && e.done && BUILDINGS[e.type].wall === 'wood' && !e.upgrade);
    if (wood) cmdUpgradeWall(state, p, wood.id, Math.floor((res.stone - 150) / 3));
  }
}

function repairs(state, p, bs, vills) {
  const damaged = bs.filter(b => b.done && b.type !== 'farm' && b.hp < BUILDINGS[b.type].hp);
  const repairers = id => vills.filter(v => v.task && v.task.k === 'repair' && v.task.id === id);
  let active = damaged.filter(b => repairers(b.id).length).length;
  for (const b of damaged) {
    const [cx, cy] = centerOf(b);
    const threat = state.ents.some(e => e.owner !== p && !e.dead && e.kind === 'u' && hyp(e.x - cx, e.y - cy) < THREAT_RADIUS);
    if (b.repairRoll == null) { b.repairRoll = rand(state) < REPAIR_CHANCE; b.lastThreat = state.time; }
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
    cand.sort((a, c) => hyp(a.x - cx, a.y - cy) - hyp(c.x - cx, c.y - cy));
    cmdRepair(state, [cand[0].id], b.id);
    active++;
  }
}

function enemyTarget(state, p) {
  const enemy = state.ents.filter(e => e.owner === 1 - p && !e.dead && e.kind === 'b' && !BUILDINGS[e.type].special && !BUILDINGS[e.type].wall);
  return enemy.find(e => e.type === 'towncenter') || enemy[0] || state.ents.find(e => e.owner === 1 - p && !e.dead);
}

function assignFood(state, p, v, base, bs, res) {
  const berry = findNearestResource(state.map, base[0], base[1], 'food', 14, unsafe(state));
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
  cand.sort((a, b) => hyp(a.x - spot[0], a.y - spot[1]) - hyp(b.x - spot[0], b.y - spot[1]));
  cmdPlaceBuilding(state, p, type, spot[0], spot[1], [cand[0].id]);
}

// Fisher–Yates with the game's seeded generator (a random sort comparator depends on the engine's sort)
function shuffle(state, a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand(state) * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function findSpot(state, p, type, near, gap, minR = 0) {
  const s = BUILDINGS[type].size;
  const cx = Math.floor(near[0] - s / 2), cy = Math.floor(near[1] - s / 2);
  for (let r = minR; r < 18; r++) {
    const ring = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (Math.max(Math.abs(dx), Math.abs(dy)) === r) ring.push([cx + dx, cy + dy]);
    shuffle(state, ring);
    for (const [x, y] of ring) if (canPlace(state, type, x, y, p, { gap })) return [x, y];
  }
  return null;
}

export { distToRect, rectOf };
