import { swSeed } from './seeds.js';
// Crowd test: two groups of villagers swap places through each other, plus a crowd going to one tree.
// Reports how many arrive and how long it takes. Usage: node tools/crowd.js
import { newGame, update, spawnUnit, cmdMove, cmdGather } from '../js/sim.js';
import { findNearestResource } from '../js/map.js';
const s = newGame(swSeed(5));
s.ents = s.ents.filter(e => e.kind === 'b'); s.byId = new Map(s.ents.map(e => [e.id, e]));
for (let y = 26; y < 36; y++) for (let x = 16; x < 36; x++) { s.map.res[y * 64 + x] = 0; s.map.terrain[y * 64 + x] = 0; }
const A = [], B = [];
for (let i = 0; i < 8; i++) { A.push(spawnUnit(s, 'villager', 0, 20.5 + (i % 2) * 0.4, 30.5 + i * 0.3)); B.push(spawnUnit(s, 'villager', 0, 30.5 + (i % 2) * 0.4, 30.5 + i * 0.3)); }
cmdMove(s, A.map(u => u.id), 31, 31.5); cmdMove(s, B.map(u => u.id), 21, 31.5);
const C = []; for (let i = 0; i < 10; i++) C.push(spawnUnit(s, 'villager', 0, 12 + i * 0.3, 36.5));
const tree = findNearestResource(s.map, 12, 40, 'wood', 30);
cmdGather(s, C.map(u => u.id), tree.tx, tree.ty);
let t = 0, swapDone = null; const worked = new Set();
for (; t < 60; t += 0.05) {
  update(s, 0.05);
  if (swapDone === null && [...A, ...B].every(u => !u.task)) swapDone = t;
  for (const u of C) if (u.carry.n > 0) worked.add(u.id);
}
const working = worked.size;
console.log('swap finished in', swapDone === null ? 'NEVER (' + [...A, ...B].filter(u => u.task).length + ' stuck)' : swapDone.toFixed(1) + 's');
console.log('tree crowd: ', working, '/ 10 got to work within 60s');
