// Friendly AI test: no attacks for 15 min while unprovoked; attacking provokes it. Also tests farm handover.
import { newGame, update, cmdFarm, addBuilding, spawnUnit, cmdAttack, activeFarmer } from '../js/sim.js';
import { aiUpdate, armyCap } from '../js/ai.js';
const s = newGame(3, { aiMode: 'friendly' });
let hurt = 0;
for (let t = 0; t < 15 * 60; t += 0.05) {
  aiUpdate(s, 1, 0.05);
  const before = s.ents.filter(e => e.owner === 0).reduce((a, e) => a + e.hp, 0);
  update(s, 0.05);
  const after = s.ents.filter(e => e.owner === 0).reduce((a, e) => a + e.hp, 0);
  if (after < before - 0.01) hurt++;
}
const army = s.ents.filter(e => e.owner === 1 && (e.type === 'swordsman' || e.type === 'archer'));
console.log('peaceful AI army with player army 0:', army.length, '(cap', armyCap(s, 1) + ')');
for (let k = 0; k < 8; k++) spawnUnit(s, 'swordsman', 0, 12 + k * 0.5, 50);
for (let t = 0; t < 5 * 60; t += 0.05) { aiUpdate(s, 1, 0.05); update(s, 0.05); }
const army2 = s.ents.filter(e => e.owner === 1 && (e.type === 'swordsman' || e.type === 'archer'));
console.log('after player has 8 swordsmen, 5 more min: AI army', army2.length, '(cap', armyCap(s, 1) + ')');
console.log('friendly 15 min: player damaged in', hurt, 'frames | AI army', army.length, '| provoked', s.provoked);
// provoke: spawn our swordsman next to an AI villager and attack it
const v = s.ents.find(e => e.owner === 1 && e.type === 'villager');
const sw = spawnUnit(s, 'swordsman', 0, v.x + 0.5, v.y);
cmdAttack(s, [sw.id], v.id);
for (let t = 0; t < 120; t += 0.05) { aiUpdate(s, 1, 0.05); update(s, 0.05); }
const out = s.ents.filter(e => e.owner === 1 && e.kind === 'u' && e.task && (e.task.k === 'amove' || e.task.k === 'attack')).length;
console.log('after attacking: provoked', s.provoked, '| AI units attacking', out);

// farm handover
const g = newGame(4);
const tc = g.ents.find(e => e.type === 'towncenter' && e.owner === 0);
const A = addBuilding(g, 'farm', 0, tc.tx + 4, tc.ty, true), B = addBuilding(g, 'farm', 0, tc.tx + 4, tc.ty + 2, true);
const [v1, v2, v3] = g.ents.filter(e => e.type === 'villager' && e.owner === 0);
cmdFarm(g, [v1.id], A.id);
for (let t = 0; t < 10; t += 0.05) update(g, 0.05);
const w = cmdFarm(g, [v2.id], A.id);
for (let t = 0; t < 10; t += 0.05) update(g, 0.05);
console.log('second villager to occupied field: v1 on', activeFarmer(g, A) === v1 ? 'A' : '?', '| v2 on', activeFarmer(g, B) === v2 ? 'B' : JSON.stringify(v2.task), '| waiting', w);
const w2 = cmdFarm(g, [v3.id], A.id);
console.log('third villager, no free field: waiting', w2, '| v1 still farming A', activeFarmer(g, A) === v1);
