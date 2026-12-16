// Production chain test: wheat field -> mill -> bakery -> bread; iron + wood -> toolmaker -> tools.
import { newGame, update, addBuilding, spawnUnit, cmdFarm, cmdWork, cmdSetCrop, cmdGather, cmdPlaceBuilding, activeWorker } from '../js/sim.js';
import { findNearestResource } from '../js/map.js';
const s = newGame(31, { aiMode: 'friendly' });
s.explored.fill(1);
const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
const pl = s.players[0];
Object.assign(pl.res, { wood: 1000, stone: 500 });
const spot = (type, near) => { for (let r = 2; r < 12; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const x = near[0] + dx, y = near[1] + dy; if (cmdPlaceBuilding.length && canPlace(type, x, y)) return [x, y]; } };
import { canPlace as cp } from '../js/sim.js';
const canPlace = (t, x, y) => cp(s, t, x, y, 0, { gap: 1 });
const at = [tc.tx + 1, tc.ty + 1];
const mk = t => { const [x, y] = spot(t, at); return addBuilding(s, t, 0, x, y, true); };
const field = mk('farm'); cmdSetCrop(s, field.id, 'wheat');
const mill = mk('mill'), bakery = mk('bakery'), tools = mk('toolmaker');
const v = (k) => spawnUnit(s, 'villager', 0, tc.tx + 4.5 + k * 0.3, tc.ty + 1.5);
const farmer = v(0), w1 = v(1), w2 = v(2), w3 = v(3), miner = v(4);
cmdFarm(s, [farmer.id], field.id);
cmdWork(s, [w1.id], mill.id); cmdWork(s, [w2.id], bakery.id); cmdWork(s, [w3.id], tools.id);
const iron = findNearestResource(s.map, tc.tx, tc.ty, 'iron', 20);
cmdGather(s, [miner.id], iron.tx, iron.ty);
// a second villager sent to the busy mill gets nothing (only one mill)
const extra = v(5);
const waiting = cmdWork(s, [extra.id], mill.id);
const log = [];
for (let t = 0; t <= 240; t += 0.05) {
  update(s, 0.05);
  if (Math.abs(t % 60) < 0.025 && t > 1) log.push(`${t.toFixed(0)}s wheat ${pl.res.wheat|0} flour ${pl.res.flour|0} bread ${pl.res.bread|0} iron ${pl.res.iron|0} tools ${pl.res.tools|0} | mill ${mill.status} bakery ${bakery.status} tools ${tools.status} | carts ${s.carts.length}`);
}
console.log(log.join('\n'));
console.log('extra villager at busy mill: waiting', waiting, '| mill worker', activeWorker(s, mill) === w1);
// no store nearby -> nostore
const far = addBuilding(s, 'mill', 0, 34, 20, true); const w4 = spawnUnit(s, 'villager', 0, 33.5, 22.5); cmdWork(s, [w4.id], far.id);
for (let t = 0; t < 20; t += 0.05) update(s, 0.05);
console.log('mill far from any storehouse:', far.status);
