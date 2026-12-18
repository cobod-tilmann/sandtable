// Walls and gates: palisade line built by villagers, gate where it crosses a road, gates merge (max 3,
// straight), own units pass / rivals don't, gate mode, gate posts (archers on the wall, melee sally),
// Mason builds stone walls and upgrades palisades, shared gate HP, breaching. Usage: node tools/walls.js
import { BUILDINGS, GATE } from '../js/config.js';
import { newGame, update, spawnUnit, addBuilding, cmdWork, cmdBuild, cmdMove, cmdAttack, serialize, deserialize } from '../js/sim.js';
import { planWall, buildWall, cmdMakeGate, cmdPost, gateGroup, setGateMode, cmdUpgradeWall, isGate } from '../js/walls.js';
import { buildRoad, planRoad } from '../js/roads.js';
// (the test clears the middle of the map; the game must not end when a Town Center goes with it)
const run = (s, sec, f) => { for (let t = 0; t < sec; t += 0.05) { s.winner = -1; update(s, 0.05); if (f && f()) return t; } return sec; };
const ok = (c, msg) => { console.log((c ? '✓ ' : '✗ FAIL ') + msg); if (!c) process.exitCode = 1; };
const at = (s, x, y) => s.byId.get(s.map.occ[y * 64 + x]);

const s = newGame(11, { aiMode: 'friendly' });
s.noTerritory = true; s.explored.fill(1);
// clear a 30x20 field in the middle
for (let y = 20; y < 44; y++) for (let x = 16; x < 48; x++) { s.map.res[y * 64 + x] = 0; s.map.terrain[y * 64 + x] = 0; }
for (const e of [...s.ents]) if (e.kind === 'b' && e.type !== 'towncenter' && e.tx >= 14 && e.tx < 48 && e.ty >= 18 && e.ty < 44) { e.dead = true; }
s.ents = s.ents.filter(e => !e.dead);
const pl = s.players[0];
pl.res.wood = 2000; pl.res.stone = 2000; pl.res.gold = 1000;
addBuilding(s, 'storehouse', 0, 20, 34, true);
// a road crossing where the wall will go
pl.res.stone += 100;
buildRoad(s, 0, planRoad(s, 0, [30, 26], [30, 36]).tiles);
for (const j of [...(s.roadJobs || [])]) { s.map.road[j.i] = 1; } s.roadJobs = [];

// 1) palisade line y=30 from x=18 to x=44, crossing the road at x=30
const plan = planWall(s, 0, [18, 30], [44, 30], 'wood');
ok(!plan.problem && plan.fresh.length === 27 && plan.fresh.filter(f => f.gate).length === 1, `plan: ${plan.fresh.length} tiles, ${plan.fresh.filter(f => f.gate).length} gate at the road, cost ${JSON.stringify(plan.cost)}`);
ok(buildWall(s, 0, plan) === 27, 'ordered 27 tiles');
const vs = [0, 1, 2].map(k => spawnUnit(s, 'villager', 0, 22.5 + k, 33.5));
const tb = run(s, 200, () => s.ents.filter(e => e.kind === 'b' && BUILDINGS[e.type].wall && !e.done).length === 0);
ok(s.ents.filter(e => e.kind === 'b' && BUILDINGS[e.type].wall && e.done).length === 27, `free villagers built the wall in ${tb.toFixed(0)} s`);
const gate1 = at(s, 30, 30);
ok(isGate(gate1) && !s.map.road[30 * 64 + 30], 'gate stands where the road crossed');

// 2) gates merge: 2 more next to it ok, a 4th refused
ok(!cmdMakeGate(s, 0, at(s, 31, 30).id) && !cmdMakeGate(s, 0, at(s, 29, 30).id), 'two more gate tiles next to it');
const err4 = cmdMakeGate(s, 0, at(s, 32, 30).id);
ok(!!err4, '4th touching tile refused: ' + err4);
run(s, 60, () => gateGroup(s, gate1).every(g => g.done));
ok(gateGroup(s, gate1).length === 3, 'one gate, 3 tiles wide');

// 3) own units pass through the gate, rivals don't
const walker = spawnUnit(s, 'villager', 0, 30.5, 34.5);
cmdMove(s, [walker.id], 30.5, 24.5);
run(s, 15);
ok(walker.y < 28, `own villager walked through the gate (y ${walker.y.toFixed(1)})`);
s.provoked = true;
const raider = spawnUnit(s, 'villager', 1, 26.5, 24.5);
cmdMove(s, [raider.id], 26.5, 34.5);
let crossed = false;
run(s, 40, () => { const tx = Math.floor(raider.x), ty = Math.floor(raider.y); if (ty === 30 && tx >= 18 && tx <= 44) crossed = true; return false; });
ok(!crossed, `enemy villager never steps on the wall or gate – it walks round the end (now at ${raider.x.toFixed(1)},${raider.y.toFixed(1)})`);
raider.dead = true; raider.hp = 0;

// 4) gate mode: shut while enemies are near; own units wait; 'open' lets them through
const foe = spawnUnit(s, 'villager', 1, 30.5, 27.5); foe.task = null;
run(s, 1);
ok(gate1.shut, 'gate shuts with an enemy within 3 tiles');
const w2 = spawnUnit(s, 'villager', 0, 30.5, 33.5);
cmdMove(s, [w2.id], 30.5, 22.5);
run(s, 8);
ok(w2.y > 30, `own villager waits at the shut gate (y ${w2.y.toFixed(1)})`);
setGateMode(s, gate1.id, 'open');
run(s, 10);
ok(!gate1.shut && w2.y < 29, `mode 'open': it goes through (y ${w2.y.toFixed(1)})`);
setGateMode(s, gate1.id, 'close');
foe.hp = 0; foe.dead = true;

// 5) gate post: 2 archers onto the wall, 2 swordsmen inside; a 5th doesn't fit
const arch = [0, 1].map(k => spawnUnit(s, 'archer', 0, 26.5 + k, 33.5));
const swd = [0, 1, 2].map(k => spawnUnit(s, 'swordsman', 0, 33.5 + k, 33.5));
const left = cmdPost(s, [...arch, ...swd].map(u => u.id), gate1.id);
ok(left === 1, `post holds ${GATE.posts}, 1 left over`);
run(s, 12);
ok(arch.every(a => a.onWall), `archers on the wall at ${arch.map(a => a.x.toFixed(1) + ',' + a.y.toFixed(1)).join(' ')}`);
ok(swd.slice(0, 2).every(u => u.y > 30 && u.y < 33.5), 'swordsmen hold inside the gate');
// an enemy comes close: archers shoot (range +1), swordsmen sally out and come back
const e1 = spawnUnit(s, 'swordsman', 1, 30.5, 25.5); e1.task = { k: 'move', x: 30.5, y: 25.5 };
const te = run(s, 30, () => e1.dead);
ok(e1.dead, `enemy at the gate killed in ${te.toFixed(0)} s`);
run(s, 8);
ok(swd.slice(0, 2).every(u => !u.dead && u.task && u.task.k === 'post' && u.y > 30), 'swordsmen back at their post');
const archer0 = arch[0], hp0 = archer0.hp;
// half damage on the wall
const e2 = spawnUnit(s, 'archer', 1, archer0.x, archer0.y - 4); e2.task = { k: 'attack', id: archer0.id };
run(s, 2.5);
ok(hp0 - archer0.hp > 0 && (hp0 - archer0.hp) % 2.5 === 0 && (hp0 - archer0.hp) % 5 !== 0 || hp0 - archer0.hp === 5, `archer on the wall takes half damage: 2.5 a hit instead of 5 (hp ${hp0} → ${archer0.hp})`);
e2.hp = 0; e2.dead = true;

// 6) shared gate HP
const before = gateGroup(s, gate1).map(g => g.hp);
const ram = spawnUnit(s, 'manatarms', 1, 30.5, 28.6);
cmdAttack(s, [ram.id], gate1.id);
for (const u of [...arch, ...swd]) u.task = null;
run(s, 3);
const after = gateGroup(s, gate1).map(g => g.hp);
ok(after.every((h, k) => h < before[k]) && Math.max(...after) - Math.min(...after) < 1, `all 3 gate tiles lose the same HP: ${after.map(h => h.toFixed(1)).join(', ')}`);
ram.hp = 0; ram.dead = true;

// 7) Mason: stone wall only by Masons; upgrade palisade to stone
const sp = planWall(s, 0, [18, 38], [28, 38], 'stone');
ok(buildWall(s, 0, sp) === 11, 'ordered 11 stone wall tiles');
ok(cmdBuild(s, [vs[0].id], at(s, 18, 38).id) === 'mason', 'a villager can\'t build stone walls');
run(s, 20);
ok(s.ents.filter(e => e.type === 'stonewall' && e.done).length === 0, 'no Mason yet: stone wall waits');
const yard = addBuilding(s, 'masonyard', 0, 22, 40, true);
const mason = spawnUnit(s, 'villager', 0, 22.5, 42.5);
cmdWork(s, [mason.id], yard.id);
const tm = run(s, 200, () => s.ents.filter(e => e.type === 'stonewall' && e.done).length === 11);
ok(s.ents.filter(e => e.type === 'stonewall' && e.done).length === 11, `the Mason built 11 stone tiles in ${tm.toFixed(0)} s`);
const st0 = pl.res.stone;
const r = cmdUpgradeWall(s, 0, at(s, 20, 30).id, 6);
ok(r.n === 6 && Math.round(st0 - pl.res.stone) === 18, `upgrade ordered for 6 palisade tiles, ${Math.round(st0 - pl.res.stone)} stone paid`);
const tu = run(s, 200, () => s.ents.filter(e => e.upgrade).length === 0);
ok(s.ents.filter(e => e.type === 'stonewall').length === 17, `palisades turned to stone in ${tu.toFixed(0)} s`);

// 8) breaching: an enemy that can't get round attacks the wall
const wallBefore = s.ents.filter(e => e.kind === 'b' && BUILDINGS[e.type].wall).length;
// close the ends so there is no way round: wall from map edge to edge would be needed – instead
// target a building fully enclosed by a ring of palisade
const ring = [[[36, 36], [44, 36]], [[44, 36], [44, 42]], [[44, 42], [36, 42]], [[36, 42], [36, 36]]];
for (const [a, b] of ring) buildWall(s, 0, planWall(s, 0, a, b, 'wood'));
const inner = addBuilding(s, 'house', 0, 39, 38, true);
const helpers = [0, 1, 2].map(k => spawnUnit(s, 'villager', 0, 38.5 + k, 40.5));
run(s, 150, () => s.ents.filter(e => e.kind === 'b' && BUILDINGS[e.type].wall && !e.done).length === 0);
for (const h of helpers) { h.hp = 0; h.dead = true; }
for (const u of s.ents) if (u.kind === 'u' && u.owner === 0 && u.type !== 'villager') { u.hp = 0; u.dead = true; }   // nobody defends
const atk = spawnUnit(s, 'swordsman', 1, 40.5, 46.5);
cmdAttack(s, [atk.id], inner.id);
const tbr = run(s, 120, () => inner.hp < BUILDINGS.house.hp);
ok(inner.hp < BUILDINGS.house.hp, `enemy broke through the ring (${s.ents.filter(e => e.kind === 'b' && BUILDINGS[e.type].wall).length < wallBefore + 32 ? 'a wall tile is down' : '?'}) and reached the house in ${tbr.toFixed(0)} s`);

// 9) save / load
const s2 = deserialize(serialize(s));
const g2 = s2.byId.get(gate1.id);
ok(g2 && isGate(g2) && s2.map.gate[30 * 64 + 30] && s2.map.wall[30 * 64 + 20], 'save/load keeps walls and gates');
run(s2, 3);
