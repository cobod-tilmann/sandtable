// Demolish: refunds, stored goods, workers released, last Town Center protected, game keeps running.
import { newGame, update, addBuilding, spawnUnit, cmdWork, cmdPlaceBuilding, cmdDemolish, canPlace, serialize, deserialize } from '../js/sim.js';
const run = (s, sec) => { for (let t = 0; t < sec; t += 0.05) update(s, 0.05); };
const s = newGame(4, { aiMode: 'friendly' }); s.explored.fill(1);
const pl = s.players[0], tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
const spot = type => { for (let r = 3; r < 14; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (canPlace(s, type, tc.tx + dx, tc.ty + dy, 0, { gap: 1 })) return [tc.tx + dx, tc.ty + dy]; };
// 1) foundation -> full refund, builder freed
pl.res.wood = 500; pl.res.stone = 500;
const v = s.ents.find(e => e.type === 'villager' && e.owner === 0);
const r = cmdPlaceBuilding(s, 0, 'mill', ...spot('mill'), [v.id]);
const found = s.byId.get(r.id) || s.ents.filter(e => e.type === 'mill').pop();
const w0 = pl.res.wood; run(s, 2);
console.log('foundation:', cmdDemolish(s, 0, found.id) || 'ok', `wood back +${pl.res.wood - w0}`, `builder free ${!v.task}`);
// 2) finished bakery with a worker and stored goods -> half refund + goods
const bk = addBuilding(s, 'bakery', 0, ...spot('bakery'), true);
const v2 = spawnUnit(s, 'villager', 0, bk.tx + 2.5, bk.ty + 2.5); cmdWork(s, [v2.id], bk.id);
bk.inStock = { flour: 5 }; bk.out = 3; run(s, 1);
const before = { wood: pl.res.wood, flour: pl.res.flour, bread: pl.res.bread };
console.log('bakery:', cmdDemolish(s, 0, bk.id) || 'ok', `wood +${pl.res.wood - before.wood}, flour +${pl.res.flour - before.flour}, bread +${pl.res.bread - before.bread}, baker free ${!v2.task}`);
// 3) last Town Center refused; enemy building refused
const enemy = s.ents.find(e => e.kind === 'b' && e.owner === 1);
console.log('last TC:', cmdDemolish(s, 0, tc.id), '| enemy building:', cmdDemolish(s, 0, enemy.id));
// 4) house -> pop cap drops
const h = addBuilding(s, 'house', 0, ...spot('house'), true); run(s, 1);
const cap = pl.popCap; cmdDemolish(s, 0, h.id); run(s, 1);
console.log(`house: pop cap ${cap} -> ${pl.popCap}`);
run(s, 60); const s2 = deserialize(serialize(s)); run(s2, 10);
console.log('game runs on and saves fine:', s2.ents.filter(e => e.dead).length === 0);
