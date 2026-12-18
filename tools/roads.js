// Roads: speed on/off road, path preference, trodden paths, save/load, AI paving.
import { newGame, update, spawnUnit, cmdMove, serialize, deserialize } from '../js/sim.js';
import { planRoad, buildRoad, removeRoad, wearLevel } from '../js/roads.js';
import { passable } from '../js/map.js';
import { aiUpdate } from '../js/ai.js';
const run = (s, sec, f) => { for (let t = 0; t < sec; t += 0.05) { update(s, 0.05); if (f && f(t)) return t; } return sec; };

// find a straight open row of `len` tiles
function openRow(s, len) {
  for (let y = 10; y < 54; y++) for (let x = 4; x < 60 - len; x++) {
    let ok = true;
    for (let k = -1; k <= len && ok; k++) for (let dy = -2; dy <= 2 && ok; dy++) if (!passable(s.map, x + k, y + dy) || s.map.occ[(y + dy) * 64 + x + k]) ok = false;
    if (ok) return [x, y];
  }
}
const walkTime = (s, u, x, y) => { cmdMove(s, [u.id], x, y); return run(s, 60, () => Math.hypot(u.x - x, u.y - y) < 0.05); };

{
  const s = newGame(3, { aiMode: 'friendly' }); s.explored.fill(1); s.noTerritory = true;
  const len = 14, [x0, y0] = openRow(s, len);
  const u = spawnUnit(s, 'villager', 0, x0 + 0.5, y0 + 0.5);
  const off = walkTime(s, u, x0 + len - 0.5, y0 + 0.5);
  s.players[0].res.stone = 1000;
  const plan = planRoad(s, 0, [x0, y0], [x0 + len - 1, y0]);
  const n = buildRoad(s, 0, plan.tiles);
  const laid = () => s.map.road.reduce((a, v) => a + (v ? 1 : 0), 0);
  console.log(`road plan ${plan.tiles.length} tiles (new ${plan.newTiles}), ordered ${n}, laid at once ${laid()}, stone left ${s.players[0].res.stone}`);
  const tPave = run(s, 120, () => !s.roadJobs.some(j => j.owner === 0));
  console.log(`a free villager paved ${laid()} tiles in ${tPave.toFixed(0)}s`);
  u.task = null; u.x = x0 + len - 0.5; u.y = y0 + 0.5;
  const on = walkTime(s, u, x0 + 0.5, y0 + 0.5);
  console.log(`${len - 1} tiles: open ground ${off.toFixed(1)}s, road ${on.toFixed(1)}s (ratio ${(on / off).toFixed(2)})`);
  // path preference: from 2 tiles below the start to 2 below the end – does the unit use the road?
  u.x = x0 + 0.5; u.y = y0 + 2.5;
  let onRoad = 0, steps = 0;
  run(s, 60, () => { steps++; if (s.map.road[Math.floor(u.y) * 64 + Math.floor(u.x)]) onRoad++; return Math.hypot(u.x - (x0 + len - 0.5), u.y - (y0 + 2.5)) < 0.05 || (cmdMoveOnce(), false); });
  function cmdMoveOnce() { if (!u.task) cmdMove(s, [u.id], x0 + len - 0.5, y0 + 2.5); }
  console.log(`parallel trip 2 tiles off the road: ${(100 * onRoad / steps).toFixed(0)}% of the time on the road`);
  // extending reuses the road
  const ext = planRoad(s, 0, [x0, y0], [x0 + len - 1, y0 + 2]);
  console.log(`extension to 2 tiles below the end: ${ext.tiles.length} tiles, only ${ext.newTiles} new`);
  // remove refunds
  const st = s.players[0].res.stone; removeRoad(s, 0, x0, y0);
  console.log(`remove one tile: road gone ${!s.map.road[y0 * 64 + x0]}, stone +${s.players[0].res.stone - st}`);
  // save/load
  const s2 = deserialize(serialize(s));
  console.log(`save/load keeps roads: ${s2.map.road.reduce((a, v) => a + (v ? 1 : 0), 0)} tiles`);
}
{
  // trodden path forms, then grows back
  const s = newGame(3, { aiMode: 'friendly' }); s.explored.fill(1); s.noTerritory = true;
  const [x0, y0] = openRow(s, 10);
  const u = spawnUnit(s, 'villager', 0, x0 + 0.5, y0 + 0.5);
  const mid = y0 * 64 + x0 + 5;
  const levels = [];
  for (let trip = 1; trip <= 24; trip++) { walkTime(s, u, trip % 2 ? x0 + 9.5 : x0 + 0.5, y0 + 0.5); if (trip % 6 === 0) levels.push(`${trip} trips: level ${wearLevel(s.map.wear[mid])}`); }
  console.log('wear: ' + levels.join(', '));
  run(s, 600);
  console.log(`after 10 min unused: level ${wearLevel(s.map.wear[mid])}`);
}
{
  // AI paves its busiest ground
  const s = newGame(9, { aiMode: 'friendly' });
  for (let t = 0; t < 15 * 60; t += 0.05) { update(s, 0.05); aiUpdate(s, 1, 0.05); }
  const roads = [0, 0]; for (const v of s.map.road) if (v) roads[v - 1]++;
  console.log(`AI after 15 min: ${roads[1]} road tiles, villagers ${s.ents.filter(e => e.owner === 1 && e.type === 'villager').length}, stone ${s.players[1].res.stone | 0}`);
}

{
  // an L-shaped road: does a walker follow the bend instead of cutting the corner?
  const s = newGame(3, { aiMode: 'friendly' }); s.explored.fill(1); s.noTerritory = true;
  let x0, y0;
  outer: for (let y = 10; y < 50; y++) for (let x = 4; x < 50; x++) {
    for (let dy = -1; dy <= 9; dy++) for (let dx = -1; dx <= 9; dx++) if (!passable(s.map, x + dx, y + dy) || s.map.occ[(y + dy) * 64 + x + dx]) continue;
    let ok = true; for (let dy = -1; dy <= 9 && ok; dy++) for (let dx = -1; dx <= 9 && ok; dx++) if (!passable(s.map, x + dx, y + dy) || s.map.occ[(y + dy) * 64 + x + dx]) ok = false;
    if (ok) { x0 = x; y0 = y; break outer; }
  }
  for (let k = 0; k <= 8; k++) { s.map.road[y0 * 64 + x0 + k] = 1; s.map.road[(y0 + k) * 64 + x0 + 8] = 1; }
  const u = spawnUnit(s, 'villager', 0, x0 + 0.5, y0 + 0.5);
  let off = 0, n = 0;
  cmdMove(s, [u.id], x0 + 8.5, y0 + 8.5);
  run(s, 30, () => { n++; if (!s.map.road[Math.floor(u.y) * 64 + Math.floor(u.x)]) off++; return Math.hypot(u.x - x0 - 8.5, u.y - y0 - 8.5) < 0.05; });
  console.log(`L-shaped road: walker off the road ${(100 * off / n).toFixed(0)}% of the trip`);
}
{
  // carts leave from the side where a road touches the building
  const { exitRoute } = await import('../js/economy.js');
  const { addBuilding, canPlace } = await import('../js/sim.js');
  const s = newGame(3, { aiMode: 'friendly' }); s.explored.fill(1); s.noTerritory = true;
  let spot = null;
  for (let y = 12; y < 45 && !spot; y++) for (let x = 6; x < 40 && !spot; x++) {
    if (!canPlace(s, 'mill', x, y, 0, { gap: 2 }) || !canPlace(s, 'storehouse', x + 16, y, 0, { gap: 1 })) continue;
    let ok = true; for (let k = 0; k <= 18 && ok; k++) for (let dy = -1; dy <= 3 && ok; dy++) if (!passable(s.map, x + k, y + dy) && !(k >= 16)) ok = false;
    if (ok) spot = [x, y];
  }
  const mill = addBuilding(s, 'mill', 0, spot[0], spot[1], true);
  const store = addBuilding(s, 'storehouse', 0, spot[0] + 16, spot[1], true);
  const before = exitRoute(s, mill, store);
  const ms = mill.size;
  for (let x = mill.tx; x < store.tx; x++) s.map.road[(mill.ty + ms) * 64 + x] = 1;   // road along the bottom, to the storehouse
  const after = exitRoute(s, mill, store);
  const side = r => r.y > mill.ty + ms ? 'bottom' : r.y < mill.ty ? 'top' : r.x < mill.tx ? 'left' : 'right';
  console.log(`cart exit without road: ${side(before)} side | with a road along the bottom: ${side(after)} side, starts on road ${!!s.map.road[Math.floor(after.y) * 64 + Math.floor(after.x)]}`);
}

// detour limit: a U-shaped road between two points 10 tiles apart, d tiles deep (road = 10 + 2d).
// Units should use it up to about ROAD.prefer × the direct way, and cut across beyond that.
{
  const { findPath } = await import('../js/path.js');
  const { ROAD } = await import('../js/config.js');
  const s = newGame(3, { aiMode: 'friendly' });
  const W = 10, D = 8;
  let x0, y0;
  find: for (let y = 4; y < 60 - D; y++) for (let x = 4; x < 60 - W; x++) {
    for (let yy = y - 1; yy <= y + D + 1; yy++) for (let xx = x - 1; xx <= x + W + 1; xx++) if (!passable(s.map, xx, yy) || s.map.occ[yy * 64 + xx]) continue find;
    x0 = x; y0 = y; break find;
  }
  const res = [];
  for (const d of [2, 3, 4, 6, 7]) {
    s.map.road.fill(0);
    for (let k = 0; k <= d; k++) { s.map.road[(y0 + k) * 64 + x0] = 1; s.map.road[(y0 + k) * 64 + x0 + W] = 1; }
    for (let x = x0; x <= x0 + W; x++) s.map.road[(y0 + d) * 64 + x] = 1;
    const { path } = findPath(s.map, x0 + 0.5, y0 + 0.5, { x: x0 + W, y: y0, w: 1, h: 1 });
    const used = path.filter(([px, py]) => s.map.road[Math.floor(py) * 64 + Math.floor(px)]).length / path.length;
    res.push(`${((W + 2 * d) / W).toFixed(1)}× → ${used > 0.9 ? 'road' : 'own way'}`);
  }
  console.log(`detour limit (ROAD.prefer ${ROAD.prefer}): ${res.join(', ')}`);
}
