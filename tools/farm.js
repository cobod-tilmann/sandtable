// Farm test: a farmer empties a field and resows it; without wood the field goes fallow and the farmer stops.
import { newGame, update, spawnUnit, addBuilding, cmdFarm } from '../js/sim.js';
const s = newGame(7);
const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
s.ents = s.ents.filter(e => e.owner === 0 && e.kind === 'b' || e.owner === 1 && e.type === 'towncenter'); s.byId = new Map(s.ents.map(e => [e.id, e]));
const f = addBuilding(s, 'farm', 0, tc.tx + 4, tc.ty, true);
f.food = 15;
const u = spawnUnit(s, 'villager', 0, tc.tx + 4.5, tc.ty - 0.5);
cmdFarm(s, [u.id], f.id);
s.players[0].res.wood = 60; s.players[0].res.food = 0;
let sowSeen = false, t = 0;
for (; t < 120; t += 0.05) { update(s, 0.05); if (f.sow != null) sowSeen = true; }
console.log('with wood: sowed', sowSeen, '| field food', f.food, '| wood left', s.players[0].res.wood, '| food banked', s.players[0].res.food, '| farmer', u.task && u.task.k);
f.food = 5; s.players[0].res.wood = 0;
const ev = [];
for (t = 0; t < 60; t += 0.05) { update(s, 0.05); ev.push(...s.events.map(e => e.type)); s.events.length = 0; }
console.log('no wood: fallow', f.fallow, '| field exists', !f.dead, '| farmer task', u.task, '| carry', u.carry.n, '| events', [...new Set(ev)].join(','));
s.players[0].res.wood = 100; cmdFarm(s, [u.id], f.id);
for (t = 0; t < 15; t += 0.05) update(s, 0.05);
console.log('manual resow: field food', f.food, '| wood', s.players[0].res.wood, '| farmer', u.task && u.task.k);
// toggle propagation: 3 farms in a row + 1 separate; switching one off affects the touching ones only
import { cmdSetResow } from '../js/sim.js';
const a = addBuilding(s, 'farm', 0, 20, 20, true), b2 = addBuilding(s, 'farm', 0, 22, 20, true), c = addBuilding(s, 'farm', 0, 22, 22, true), d = addBuilding(s, 'farm', 0, 26, 20, true);
const n = cmdSetResow(s, b2.id, false);
console.log('toggle group size', n, '| a,b,c,d resow', [a, b2, c, d].map(x => x.resow).join(','));
const e = addBuilding(s, 'farm', 0, 18, 20, true);
console.log('new farm next to group inherits', e.resow);
c.food = 3; const v = spawnUnit(s, 'villager', 0, 23, 23); s.players[0].res.wood = 500; cmdFarm(s, [v.id], c.id);
for (let t = 0; t < 30; t += 0.05) update(s, 0.05);
console.log('auto-resow off: field fallow', c.fallow, 'wood', s.players[0].res.wood, 'farmer', v.task && v.task.k);
cmdFarm(s, [v.id], c.id); for (let t = 0; t < 45; t += 0.05) update(s, 0.05);
console.log('manual order on off-field: food', c.food, 'wood', s.players[0].res.wood);
