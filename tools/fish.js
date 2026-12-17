import { swSeed } from './seeds.js';
// Fishery, butcher, protein need and territory hole test.
import { newGame, update, addBuilding, spawnUnit, cmdWork, canPlace, placeProblem } from '../js/sim.js';
import { routesOf, computeTerritory, FISH_MAX } from '../js/economy.js';
const run = (s, sec, f) => { for (let t = 0; t < sec; t += 0.05) { update(s, 0.05); if (f) f(t); } };
// --- fishery on the first lake found ---
{
  const s = newGame(5, { aiMode: 'friendly' }); s.explored.fill(1); s.noTerritory = true;
  let spot = null;
  for (let y = 2; y < 60 && !spot; y++) for (let x = 2; x < 60 && !spot; x++) if (!placeProblem(s, 'fishery', x, y, 0) && canPlace(s, 'fishery', x, y, 0, { gap: 1 })) spot = [x, y];
  console.log('fishery in the middle of grass ->', placeProblem(s, 'fishery', 30, 30, 0) || '(happens to be near water)');
  const fy = addBuilding(s, 'fishery', 0, spot[0], spot[1], true);
  const st = addBuilding(s, 'storehouse', 0, ...(() => { for (let r = 3; r < 12; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (canPlace(s, 'storehouse', spot[0] + dx, spot[1] + dy, 0, { gap: 1 })) return [spot[0] + dx, spot[1] + dy]; })(), true);
  const w = spawnUnit(s, 'villager', 0, spot[0] + 2.5, spot[1] + 2.5); cmdWork(s, [w.id], fy.id);
  let onWater = 0, moves = 0, lastSpot = null;
  const totalFish = () => s.map.fish.reduce((a, v) => a + v, 0);
  const f0 = totalFish();
  run(s, 300, () => { if (w.boat) onWater++; const sp = w.task && w.task.spot && w.task.spot.x + ',' + w.task.spot.y; if (sp && sp !== lastSpot) { moves++; lastSpot = sp; } });
  console.log(`fishery 5 min: fish in stock ${s.players[0].res.fish | 0}, fisher in boat ${(onWater * 0.05).toFixed(0)}s, fishing spots used ${moves}, lake fish ${f0} -> ${totalFish()}, status ${fy.status}`);
  // recovery
  const before = totalFish(); w.task = null; run(s, 300);
  console.log(`5 min without fishing: lake fish ${before} -> ${totalFish()} (max ${FISH_MAX}/tile), fisher back on land: ${!w.boat}`);
}
// --- butcher chain + protein need ---
{
  const s = newGame(31, { aiMode: 'friendly' }); s.explored.fill(1); s.noTerritory = true;
  const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
  const sp = (type, near) => { for (let r = 1; r < 14; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (canPlace(s, type, near[0] + dx, near[1] + dy, 0, { gap: 1 })) return [near[0] + dx, near[1] + dy]; };
  const sheep = addBuilding(s, 'sheepfarm', 0, ...sp('sheepfarm', [tc.tx + 4, tc.ty - 5]), true);
  const butcher = addBuilding(s, 'butcher', 0, ...sp('butcher', [tc.tx + 6, tc.ty - 5]), true);
  const weaver = addBuilding(s, 'weaver', 0, ...sp('weaver', [tc.tx + 2, tc.ty - 8]), true);
  console.log('sheep farm linked to butcher', routesOf(sheep).includes(butcher.id), '| to weaver', routesOf(sheep).includes(weaver.id));
  const [a, b] = [0, 1].map(k => spawnUnit(s, 'villager', 0, tc.tx + 4.5 + k * 0.3, tc.ty - 1));
  const c = spawnUnit(s, 'villager', 0, tc.tx + 5, tc.ty - 1);
  cmdWork(s, [a.id], sheep.id); cmdWork(s, [b.id], butcher.id); cmdWork(s, [c.id], weaver.id);
  run(s, 300);
  console.log(`5 min, one sheep farm: meat ${s.players[0].res.meat | 0}, cloth ${s.players[0].res.cloth | 0}, wool in stock ${s.players[0].res.wool | 0}, sheep at butcher ${butcher.inStock.sheep | 0}, wool at weaver ${(weaver.inStock || {}).wool | 0}`);
  // citizens need protein
  const h = addBuilding(s, 'house', 0, ...sp('house', [tc.tx - 4, tc.ty - 4]), true); h.tier = 1; h.residents = 8;
  b.task = null; a.task = null; run(s, 15); s.players[0].res.bread = 50; s.players[0].res.food = 500; s.players[0].res.meat = 0; s.players[0].res.fish = 0;
  run(s, 5);
  console.log('citizens without fish/meat: short', s.players[0].short.join(','), 'happy', h.happy.toFixed(2));
  s.players[0].res.fish = 20; run(s, 8);
  console.log('with fish: short', s.players[0].short.join(',') || 'nothing', 'happy', h.happy.toFixed(2));
}
// --- territory hole ---
{
  const s = newGame(swSeed(21), { aiMode: 'friendly' }); s.explored.fill(1);
  run(s, 0.1);
  const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
  // a ring of boundary posts around an area outside the town leaves a hole in the middle
  const cx = tc.tx + 15, cy = tc.ty - 8;
  for (const [dx, dy] of [[-5, -5], [0, -6], [5, -5], [6, 0], [5, 5], [0, 6], [-5, 5], [-6, 0]]) addBuilding(s, 'marker', 0, cx + dx, cy + dy, true);
  s.territoryDirty = true; run(s, 0.1);
  console.log('centre of a ring of posts:', s.territory[cy * 64 + cx] === 0 ? 'absorbed into your land' : 'unclaimed');
}
