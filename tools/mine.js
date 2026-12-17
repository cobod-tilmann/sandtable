// Mine test: digs gold/stone/iron it in reach, faster than hand mining; switching between deposits.
import { newGame, update, addBuilding, spawnUnit, cmdWork, cmdGather, canPlace, placeProblem } from '../js/sim.js';
import { computeTerritory } from '../js/economy.js';
import { findNearestResource } from '../js/map.js';
import { depositsInRadius, setDig, outputOf, DIG_GOOD } from '../js/economy.js';
import { R } from '../js/config.js';
const setup = () => { const s = newGame(31, { aiMode: 'friendly' }); s.explored.fill(1); s.noTerritory = true; return s; };
const run = (s, sec) => { for (let t = 0; t < sec; t += 0.05) update(s, 0.05); };
const spot = (s, type, near) => { for (let r = 0; r < 8; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const x = near[0] + dx, y = near[1] + dy; if (canPlace(s, type, x, y, 0, { gap: 0 })) return [x, y]; } };
for (const res of ['gold', 'stone']) {
  // mine + 1 worker
  let s = setup(); const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
  const dep = findNearestResource(s.map, tc.tx, tc.ty, res, 30);
  const [mx, my] = spot(s, 'ironmine', [dep.tx, dep.ty]);
  const mine = addBuilding(s, 'ironmine', 0, mx, my, true);
  const code = { gold: R.GOLD, stone: R.STONE }[res];
  if (mine.dig !== code) setDig(s, mine, code);
  const w = spawnUnit(s, 'villager', 0, mx + 2.5, my + 2.5), w2 = spawnUnit(s, 'villager', 0, mx + 2.8, my + 2.5);
  cmdWork(s, [w.id, w2.id], mine.id);
  const r0 = s.players[0].res[res]; run(s, 180);
  const byMine = s.players[0].res[res] - r0;
  // same deposit by hand, 1 villager, storehouse where the mine was
  s = setup();
  const st = addBuilding(s, 'storehouse', 0, mx, my, true);
  const v = spawnUnit(s, 'villager', 0, mx + 2.5, my + 2.5), v2 = spawnUnit(s, 'villager', 0, mx + 2.8, my + 2.5); cmdGather(s, [v.id, v2.id], dep.tx, dep.ty);
  const h0 = s.players[0].res[res]; run(s, 180);
  console.log(`${res} in 3 min: mine with 2 miners ${byMine | 0} vs 2 villagers by hand ${(s.players[0].res[res] - h0) | 0} | mine digs ${outputOf(mine)}, in reach ${depositsInRadius(s, mine).map(c => DIG_GOOD[c]).join('+') || '(other game)'}`);
}
const s = setup(); const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
let g = null; for (let y = 20; y < 44 && !g; y++) for (let x = 20; x < 44 && !g; x++) if (canPlace(s, 'house', x, y, 0, { gap: 2 })) g = [x, y];
console.log('mine on bare grass ->', placeProblem(s, 'ironmine', g[0], g[1], 0));
// switching: a mine with gold and stone in reach (deposits placed by hand next to it)
{
  const s2 = setup();
  const [x, y] = g;
  s2.map.res[y * 64 + x - 1] = R.GOLD; s2.map.amt[y * 64 + x - 1] = 50;
  s2.map.res[y * 64 + x + 2] = R.STONE; s2.map.amt[y * 64 + x + 2] = 50;
  const m = addBuilding(s2, 'ironmine', 0, x, y, true);
  const near = (() => { for (let r = 3; r < 10; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (canPlace(s2, 'storehouse', x + dx, y + dy, 0, { gap: 1 })) return [x + dx, y + dy]; })();
  addBuilding(s2, 'storehouse', 0, near[0], near[1], true);
  const w = spawnUnit(s2, 'villager', 0, x + 0.5, y + 2.5); cmdWork(s2, [w.id], m.id);
  run(s2, 1);
  console.log('in reach', depositsInRadius(s2, m).map(c => DIG_GOOD[c]).join(' + '), '| digs', outputOf(m));
  setDig(s2, m, R.STONE); const st0 = s2.players[0].res.stone; run(s2, 30);
  console.log('switched to stone: +', (s2.players[0].res.stone - st0) | 0, 'stone in 30 s');
}
// deposit used up: the mine moves on to the other kind in reach by itself
{
  const s3 = setup();
  const [x, y] = g;
  for (let yy = y - 7; yy < y + 9; yy++) for (let xx = x - 7; xx < x + 9; xx++) if ([R.IRON, R.GOLD, R.STONE].includes(s3.map.res[yy * 64 + xx])) s3.map.res[yy * 64 + xx] = 0; // only the hand-placed deposits
  s3.map.res[y * 64 + x - 1] = R.IRON; s3.map.amt[y * 64 + x - 1] = 6;
  s3.map.res[y * 64 + x + 2] = R.GOLD; s3.map.amt[y * 64 + x + 2] = 200;
  const m = addBuilding(s3, 'ironmine', 0, x, y, true);
  setDig(s3, m, R.IRON);
  const near = (() => { for (let r = 3; r < 10; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (canPlace(s3, 'storehouse', x + dx, y + dy, 0, { gap: 1 })) return [x + dx, y + dy]; })();
  addBuilding(s3, 'storehouse', 0, near[0], near[1], true);
  const w = spawnUnit(s3, 'villager', 0, x + 0.5, y + 2.5); cmdWork(s3, [w.id], m.id);
  const events = []; const i0 = s3.players[0].res.iron, g0 = s3.players[0].res.gold;
  for (let t = 0; t < 90; t += 0.05) { update(s3, 0.05); events.push(...s3.events.filter(e => e.type === 'digSwitch')); s3.events.length = 0; }
  console.log(`iron ran out -> mine digs ${outputOf(m)} (event: ${events.map(e => e.from + '→' + e.to).join(', ')}), iron +${(s3.players[0].res.iron - i0) | 0}, gold +${(s3.players[0].res.gold - g0) | 0}, status ${m.status}`);
}
