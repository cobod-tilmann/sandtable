// Economy test: territory, residents growing in houses, taxes, food shortage, goal win.
import { newGame, update, addBuilding, cmdPlaceBuilding, spawnUnit } from '../js/sim.js';
import { computeTerritory } from '../js/economy.js';
const s = newGame(21, { aiMode: 'friendly', goal: 'res100' });
const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
s.explored.fill(1);
computeTerritory(s);
const own = s.territory.filter(t => t === 0).length;
console.log('territory tiles: player', own, '| enemy', s.territory.filter(t => t === 1).length);
const v = s.ents.find(e => e.type === 'villager' && e.owner === 0);
console.log('house far away ->', cmdPlaceBuilding(s, 0, 'house', 32, 32, [v.id]).reason, '| storehouse far away ->', cmdPlaceBuilding(s, 0, 'storehouse', 32, 32, [v.id]).ok ? 'ok' : 'refused');
// 5 ready-built huts near the TC
const hs = [];
for (let k = 0; k < 5; k++) hs.push(addBuilding(s, 'house', 0, tc.tx - 4 + k * 2, tc.ty - 3, true));
s.players[0].res.food = 500; const gold0 = s.players[0].res.gold;
for (let t = 0; t < 90; t += 0.05) update(s, 0.05);
console.log('after 90 s: residents', s.players[0].residents, '(5 huts x 4)', '| taxes', s.players[0].taxPerMin.toFixed(1), 'gold/min | gold gained', (s.players[0].res.gold - gold0).toFixed(1), '| food left', s.players[0].res.food.toFixed(0));
s.players[0].res.food = 0;
for (let t = 0; t < 70; t += 0.05) { s.players[0].res.food = 0; update(s, 0.05); }
console.log('70 s without food: residents', s.players[0].residents, '| short', s.players[0].short.join(','), '| happiness', hs[0].happy.toFixed(2));
// upgrade blocked by bread
s.players[0].res.food = 500;
for (let t = 0; t < 120; t += 0.05) update(s, 0.05);
console.log('upgrade check: hut tier', hs[0].tier, 'blocked by', hs[0].upBlock);
s.players[0].res.bread = 50; s.players[0].res.fish = 50; s.players[0].res.wood = 500;
for (let t = 0; t < 30; t += 0.05) update(s, 0.05);
console.log('with bread + fish: tiers', hs.map(h => h.tier).join(','), '| wood', s.players[0].res.wood.toFixed(0), '| events', s.events.filter(e => e.type === 'houseUp').length);
// goal: force residents
for (let k = 0; k < 12; k++) { const h = addBuilding(s, 'house', 0, tc.tx - 6 + (k % 6) * 2, tc.ty + 4 + Math.floor(k / 6) * 2, true); h.tier = 1; h.residents = 8; }
s.players[0].res.bread = 999; s.players[0].res.food = 999;
for (let t = 0; t < 3; t += 0.05) update(s, 0.05);
console.log('goal 100: residents', s.players[0].residents, '| winner', s.winner);
