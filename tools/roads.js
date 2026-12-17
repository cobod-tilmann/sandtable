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
  console.log(`road plan ${plan.tiles.length} tiles (new ${plan.newTiles}), built ${n}, stone left ${s.players[0].res.stone}`);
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
