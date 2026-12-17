// Production chain test with supply routes:
// wheat field -(farmer)-> mill -(cart)-> bakery -(cart)-> storehouse; iron mine -> toolmaker (+ wood fetched from the store).
import { newGame, update, addBuilding, spawnUnit, cmdFarm, cmdWork, cmdSetCrop, cmdGather, canPlace, placeProblem } from '../js/sim.js';
import { toggleRoute, linkedSuppliers, routesOf } from '../js/economy.js';
import { findNearestResource } from '../js/map.js';
import { R } from '../js/config.js';
const s = newGame(31, { aiMode: 'friendly' });
s.explored.fill(1);
const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 0);
const pl = s.players[0];
Object.assign(pl.res, { wood: 1000, stone: 500 });
const run = sec => { for (let t = 0; t < sec; t += 0.05) update(s, 0.05); };
const spot = (type, near, gap = 1) => { for (let r = 1; r < 14; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const x = near[0] + dx, y = near[1] + dy; if (canPlace(s, type, x, y, 0, { gap })) return [x, y]; } };
const mk = (t, near = [tc.tx + 1, tc.ty + 1], gap = 1) => { const [x, y] = spot(t, near, gap); return addBuilding(s, t, 0, x, y, true); };
const v = k => spawnUnit(s, 'villager', 0, tc.tx + 4.5 + k * 0.3, tc.ty + 1.5);

const mill = mk('mill');
const field = mk('farm', [mill.tx, mill.ty]); cmdSetCrop(s, field.id, 'wheat');   // wheat field links itself to the mill
const bakery = mk('bakery');                                                   // links the mill as supplier
const iron = findNearestResource(s.map, tc.tx, tc.ty, 'iron', 20);
console.log('mine near base deposits ->', placeProblem(s, 'ironmine', tc.tx + 4, tc.ty - 6, 0), '| villager sent to iron ->', cmdGather(s, [v(9).id], iron.tx, iron.ty));
const mine = mk('ironmine', [iron.tx, iron.ty], 0);
const tools = mk('toolmaker', [mine.tx, mine.ty]);
console.log('auto links: field→mill', routesOf(field).includes(mill.id), '| mill→bakery', routesOf(mill).includes(bakery.id), '| mine→toolmaker', routesOf(mine).includes(tools.id));

cmdFarm(s, [v(0).id], field.id);
cmdWork(s, [v(1).id], mill.id); cmdWork(s, [v(2).id], bakery.id); cmdWork(s, [v(3).id], mine.id); cmdWork(s, [v(4).id], tools.id);
run(240);
console.log(`after 4 min: bread ${pl.res.bread | 0} tools ${pl.res.tools | 0} | wheat in stock ${pl.res.wheat | 0} (mill store ${mill.inStock.wheat | 0}) | flour in stock ${pl.res.flour | 0} (bakery store ${bakery.inStock.flour | 0}) | iron in stock ${pl.res.iron | 0}`);
console.log('statuses: mill', mill.status, '| bakery', bakery.status, '| mine', mine.status, '| toolmaker', tools.status);

// unlink the mill from the bakery: flour now goes to the storehouse, bakery fetches it from there
toggleRoute(s, mill.id, bakery.id);
const flour0 = pl.res.flour;
run(60);
console.log('mill unlinked: bakery suppliers', linkedSuppliers(s, bakery).length, '| bakery still working', bakery.status, '| bread', pl.res.bread | 0);

// a mill with no fields fetches wheat from the storehouse
const mill2 = mk('mill', [tc.tx - 4, tc.ty - 4]); cmdWork(s, [v(5).id], mill2.id);
pl.res.wheat = 20;
run(40);
console.log('mill without fields: fetched wheat, made flour ->', mill2.status, 'store wheat left', pl.res.wheat | 0);
