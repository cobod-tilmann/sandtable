// Lumberjack test: 2 loggers vs 2 villagers cutting wood; round-robin deliveries to two mills.
import { newGame, update, addBuilding, spawnUnit, cmdWork, cmdGather, activeWorkers, canPlace, placeProblem, jobOf, cmdFarm, cmdSetCrop } from '../js/sim.js';
import { findNearestResource } from '../js/map.js';
import { routesOf, toggleRoute } from '../js/economy.js';
const s = newGame(31, { aiMode: 'friendly' }); s.explored.fill(1);
const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0), pl = s.players[0];
const run = sec => { for (let t = 0; t < sec; t += 0.05) update(s, 0.05); };
const spot = (type, near, gap = 1) => { for (let r = 1; r < 14; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const x = near[0] + dx, y = near[1] + dy; if (canPlace(s, type, x, y, 0, { gap })) return [x, y]; } };
const tree = findNearestResource(s.map, tc.tx, tc.ty, 'wood', 30);
console.log('hut in an open field ->', placeProblem(s, 'lumberjack', tc.tx + 4, tc.ty + 4, 0) || 'ok?');
const [hx, hy] = spot('lumberjack', [tree.tx, tree.ty]);
const hut = addBuilding(s, 'lumberjack', 0, hx, hy, true);
const vs = [0, 1, 2].map(k => spawnUnit(s, 'villager', 0, hx + 2.5 + k * 0.3, hy + 2.5));
const waiting = cmdWork(s, vs.map(v => v.id), hut.id);
console.log('3 villagers sent to the hut: workers', activeWorkers(s, hut).length, 'waiting', waiting, '| jobs', vs.map(v => jobOf(s, v)).join(','));
const w0 = pl.res.wood; run(120);
const byLoggers = pl.res.wood - w0;
// compare: 2 plain villagers from the same spot
const s2 = newGame(31, { aiMode: 'friendly' });
const tc2 = s2.ents.find(e => e.type === 'towncenter' && e.owner === 0);
const g = [0, 1].map(k => spawnUnit(s2, 'villager', 0, hx + 2.5 + k * 0.3, hy + 2.5));
const st = addBuilding(s2, 'storehouse', 0, hx, hy, true);
const t2 = findNearestResource(s2.map, hx, hy, 'wood', 10); cmdGather(s2, g.map(v => v.id), t2.tx, t2.ty);
const w2 = s2.players[0].res.wood; for (let t = 0; t < 120; t += 0.05) update(s2, 0.05);
console.log(`wood in 2 min: 2 loggers (hut + cart) ${byLoggers | 0} vs 2 villagers at a storehouse ${(s2.players[0].res.wood - w2) | 0} | hut status ${hut.status}`);
// round robin: one wheat field, two mills
const m1 = addBuilding(s, 'mill', 0, ...spot('mill', [tc.tx + 4, tc.ty - 6]), true), m2 = addBuilding(s, 'mill', 0, ...spot('mill', [tc.tx + 8, tc.ty - 6]), true);
const f = addBuilding(s, 'farm', 0, ...spot('farm', [tc.tx + 6, tc.ty - 3]), true);
cmdSetCrop(s, f.id, 'wheat'); if (!routesOf(f).includes(m2.id)) toggleRoute(s, f.id, m2.id); if (!routesOf(f).includes(m1.id)) toggleRoute(s, f.id, m1.id);
const farmer = spawnUnit(s, 'villager', 0, tc.tx + 6, tc.ty - 1); cmdFarm(s, [farmer.id], f.id);
run(150);
console.log('field routes', routesOf(f).length, '| wheat at mill 1', m1.inStock?.wheat | 0, '| mill 2', m2.inStock?.wheat | 0, '| storehouse', pl.res.wheat | 0);
