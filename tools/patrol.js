import { swSeed } from './seeds.js';
// Patrol corridor test: a watchman between two towers claims a corridor; it lapses 30 s after he leaves.
import { newGame, update, addBuilding, spawnUnit, cmdPatrol, cmdStop, jobOf, placeProblem } from '../js/sim.js';
const s = newGame(swSeed(21), { aiMode: 'friendly' }); s.explored.fill(1);
const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
const run = sec => { for (let t = 0; t < sec; t += 0.05) update(s, 0.05); };
run(0.1);
const count = () => s.territory.filter(x => x === 0).length;
// two towers: one at the border, one 16 tiles further out (towers may be built anywhere explored)
const t1 = addBuilding(s, 'tower', 0, tc.tx + 9, tc.ty - 6, true);
const t2 = addBuilding(s, 'tower', 0, tc.tx + 21, tc.ty - 16, true);
const t3 = addBuilding(s, 'tower', 0, tc.tx + 40, tc.ty - 40, true);
run(1);
const before = count();
const mid = [Math.round((t1.tx + t2.tx) / 2), Math.round((t1.ty + t2.ty) / 2)];
console.log('house between the towers before patrol ->', placeProblem(s, 'house', mid[0], mid[1], 0) || 'ok');
const w = spawnUnit(s, 'watchman', 0, t1.tx + 1.5, t1.ty + 1.5);
console.log('too far apart ->', cmdPatrol(s, [w.id], t1.id, t3.id));
console.log('villager ->', cmdPatrol(s, [s.ents.find(e => e.type === 'villager' && e.owner === 0).id], t1.id, t2.id));
console.log('watchman ->', cmdPatrol(s, [w.id], t1.id, t2.id) || 'patrolling', '| job', jobOf(s, w));
run(30);
console.log(`corridor: ${before} -> ${count()} tiles | house between the towers ->`, placeProblem(s, 'house', mid[0], mid[1], 0) || 'ok', '| watchman walked', Math.hypot(w.x - t1.tx, w.y - t1.ty).toFixed(1), 'tiles from tower 1');
cmdStop(s, [w.id]);
run(20); console.log('20 s after release: corridor still', count() > before + 10);
run(15); console.log('35 s after release: tiles', count(), '| lapsed', count() <= before);
