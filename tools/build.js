// Construction test: build queue, idle helpers, farm builders start farming.
import { newGame, update, spawnUnit, addBuilding, cmdPlaceBuilding, activeFarmer, canPlace } from '../js/sim.js';
function fresh() {
  const s = newGame(11);
  s.ents = s.ents.filter(e => e.type === 'towncenter'); s.byId = new Map(s.ents.map(e => [e.id, e]));
  for (let y = 20; y < 44; y++) for (let x = 16; x < 44; x++) { s.map.res[y * 64 + x] = 0; s.map.terrain[y * 64 + x] = 0; }
  Object.assign(s.players[0].res, { food: 1000, wood: 2000, gold: 1000, stone: 1000 });
  s.explored.fill(1); s.noTerritory = true;
  return s;
}
const run = (s, sec) => { for (let t = 0; t < sec; t += 0.05) update(s, 0.05); };

// 1) one villager places 3 houses in a row -> builds them one after another
let s = fresh();
const v = spawnUnit(s, 'villager', 0, 20.5, 30.5);
const ids = [];
for (let k = 0; k < 3; k++) ids.push(cmdPlaceBuilding(s, 0, 'house', 22 + k * 3, 30, [v.id], { queue: k > 0 }).building.id);
const doneAt = [];
for (let t = 0; t < 70; t += 0.05) { update(s, 0.05); ids.forEach((id, i) => { if (doneAt[i] === undefined && s.byId.get(id).done) doneAt[i] = t.toFixed(0); }); }
console.log('queue: houses done at', doneAt.join('s, ') + 's (15s each) | villager now', v.task ? v.task.k : 'idle');

// 2) idle helpers within 8 tiles come, farther ones don't
s = fresh();
const b = spawnUnit(s, 'villager', 0, 30.5, 30.5);
const near = spawnUnit(s, 'villager', 0, 36.5, 30.5), far = spawnUnit(s, 'villager', 0, 42.5, 40.5), busy = spawnUnit(s, 'villager', 0, 33.5, 33.5);
busy.task = { k: 'move', x: 33.5, y: 20.5 };
const r = cmdPlaceBuilding(s, 0, 'barracks', 30, 27, [b.id]);
console.log('helpers: reported', r.helpers, '| near (6 tiles) task', near.task && near.task.k, '| far (14 tiles)', far.task ? far.task.k : 'idle', '| busy villager kept', busy.task.k);

// 3) farm: 3 builders, 1 other free field nearby -> new field + free field get farmers, 3rd waits
s = fresh();
const other = addBuilding(s, 'farm', 0, 26, 32, true);
const fb = [0, 1, 2].map(k => spawnUnit(s, 'villager', 0, 22.5 + k * 0.4, 30.5));
const farm = cmdPlaceBuilding(s, 0, 'farm', 23, 32, fb.map(u => u.id)).building;
run(s, 20);
console.log('farm builders: new field farmer', !!activeFarmer(s, farm), '| other field farmer', !!activeFarmer(s, other), '| tasks', fb.map(u => u.task ? u.task.k : 'idle').join(','));

// 4) one villager places 2 farms -> builds both, then farms
s = fresh();
const f1v = spawnUnit(s, 'villager', 0, 20.5, 26.5);
const fa = cmdPlaceBuilding(s, 0, 'farm', 22, 25, [f1v.id]).building;
const fbb = cmdPlaceBuilding(s, 0, 'farm', 24, 25, [f1v.id], { queue: true }).building;
run(s, 30);
console.log('2 farms queued: both done', fa.done && fbb.done, '| villager', f1v.task && f1v.task.k, 'on', activeFarmer(s, fbb) === f1v ? 'second field' : activeFarmer(s, fa) === f1v ? 'first field' : '?');
