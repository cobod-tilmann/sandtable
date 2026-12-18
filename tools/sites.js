// Special sites: trade port (traders, prices), castle (guards, claim, hauling, looting), school of magic
// (cap, heal, fireball), re-claiming, invulnerability. Usage: node tools/sites.js
import { BUILDINGS, UNITS, TRADE } from '../js/config.js';
import * as MF from '../js/mapfile.js';
import { newGame, update, spawnUnit, addBuilding, cmdWork, cmdTrain, cmdMove, cmdAttack, cmdLoot, cmdDemolish, serialize, deserialize } from '../js/sim.js';
import { cmdTradeOrder, tradePrice, guardsOf, portStatus } from '../js/sites.js';
import { aiUpdate } from '../js/ai.js';
const run = (s, sec, f) => { for (let t = 0; t < sec; t += 0.05) { update(s, 0.05); if (f && f()) return t; } return sec; };
const ok = (c, msg) => { console.log((c ? '✓ ' : '✗ FAIL ') + msg); if (!c) process.exitCode = 1; };

// a map with a lake near the middle, a port at its shore, a castle and a school
const m = MF.blank();
for (let y = 30; y < 36; y++) for (let x = 26; x < 32; x++) m.terrain[y * 64 + x] = 1;
m.buildings.push({ type: 'tradeport', owner: -1, tx: 24, ty: 31 });
m.buildings.push({ type: 'castle', owner: -1, tx: 40, ty: 20, opts: { guards: 4, stock: 'small' } });
m.buildings.push({ type: 'magicschool', owner: -1, tx: 20, ty: 44 });
console.log('map problems:', MF.problems(m).join('; ') || 'none');
const bad = MF.blank(); bad.buildings.push({ type: 'tradeport', owner: -1, tx: 20, ty: 20 });
ok(MF.problems(bad).some(p => /shore/.test(p)), 'port away from water is refused by the map check');
const back = MF.fromFile(JSON.parse(JSON.stringify(MF.toFile(m))));
ok(back.buildings.find(b => b.type === 'castle').opts.guards === 4, 'castle options survive the map file');
ok(/^My-map-[0-9a-f]{6}\.sandtable-map\.json$/.test(MF.fileName('My map', JSON.stringify(MF.toFile(m)))) && MF.fileName('x', '{"a":1}') !== MF.fileName('x', '{"a":2}'), 'saved file name carries a fingerprint of the contents');

const s = newGame(undefined, { aiMode: 'friendly', mapData: back });
s.explored.fill(1);
const pl = s.players[0];
const port = s.ents.find(e => e.type === 'tradeport'), castle = s.ents.find(e => e.type === 'castle'), school = s.ents.find(e => e.type === 'magicschool');
ok(guardsOf(s, castle).length === 4, `castle has 4 neutral guards (stock ${JSON.stringify(castle.stock)})`);

// --- trade port: claim, traders, buying ---
const v1 = spawnUnit(s, 'villager', 0, 23.5, 33.5);
run(s, 6);
ok(port.owner === 0, 'port claimed by standing next to it');
const st = addBuilding(s, 'storehouse', 0, 18, 30, true);
const t1 = spawnUnit(s, 'villager', 0, 21.5, 31.5), t2 = spawnUnit(s, 'villager', 0, 21.5, 32.5);
cmdWork(s, [t1.id, t2.id], port.id);
ok(portStatus(s, port) === 'noorder', 'two traders, no order yet');
pl.res.gold = 200; pl.res.iron = 0;
const p0 = tradePrice(port, 'iron');
cmdTradeOrder(s, port.id, 'iron', 30);
const gold0 = pl.res.gold;
const tt = run(s, 120, () => pl.res.iron >= 30);
ok(pl.res.iron === 30, `bought 30 iron in ${tt.toFixed(0)} s for ${(gold0 - pl.res.gold).toFixed(1)} gold (base ${30 * TRADE.goods.iron})`);
ok(tradePrice(port, 'iron') > p0 * 1.5, `iron price rose ${p0.toFixed(2)} → ${tradePrice(port, 'iron').toFixed(2)}`);
const pr = tradePrice(port, 'iron'); run(s, 60);
ok(tradePrice(port, 'iron') < pr, `price drifts back: ${tradePrice(port, 'iron').toFixed(2)} after a minute`);
pl.res.gold = 5; cmdTradeOrder(s, port.id, 'iron', 15); run(s, 10);
ok(portStatus(s, port) === 'nogold' && pl.res.iron === 30, 'no gold: traders wait (status nogold)');
cmdTradeOrder(s, port.id, 'iron', -1);

// --- castle: guards fight, claim blocked while they live ---
const camp = spawnUnit(s, 'villager', 0, 39.5, 19.5);
run(s, 6);
ok(castle.owner === -1, `villager next to the guarded castle: still unclaimed (villager ${camp.dead ? 'killed by the guards' : 'alive'})`);
const army = [];
for (let k = 0; k < 8; k++) army.push(spawnUnit(s, k % 2 ? 'manatarms' : 'crossbow', 0, 34.5 + (k % 4), 14.5 + (k >> 2)));
cmdMove(s, army.map(a => a.id), 41.5, 21.5, true);
const tg = run(s, 90, () => guardsOf(s, castle).length === 0);
ok(guardsOf(s, castle).length === 0, `army beat the guards in ${tg.toFixed(0)} s (${army.filter(a => !a.dead).length}/8 left)`);
cmdMove(s, army.filter(a => !a.dead).slice(0, 1).map(a => a.id), 41.5, 23.6);
run(s, 15, () => castle.owner === 0);
ok(castle.owner === 0, 'castle claimed once the guards are gone');
const st2 = addBuilding(s, 'storehouse', 0, 36, 26, true);
const g0 = { wood: pl.res.wood, stone: pl.res.stone, gold: pl.res.gold, iron: pl.res.iron };
const looters = [spawnUnit(s, 'villager', 0, 38.5, 24.5), spawnUnit(s, 'villager', 0, 38.5, 25.5)];
ok(cmdLoot(s, looters.map(l => l.id), castle.id) === 2, 'two villagers sent to carry goods out');
const te = run(s, 300, () => castle.status === 'empty' && !s.carts.some(c => c.from === castle.id) && looters.every(l => !l.carry.n));
const got = Object.fromEntries(Object.keys(g0).map(k => [k, Math.round(pl.res[k] - g0[k])]));
ok(castle.status === 'empty' && got.wood === 150 && got.stone === 100 && got.iron === 25, `castle emptied in ${te.toFixed(0)} s: ${JSON.stringify(got)} (small stock = half)`);

// --- invulnerable, can't be demolished ---
ok(!!cmdDemolish(s, 0, castle.id), 'special site can\'t be demolished: ' + cmdDemolish(s, 0, castle.id));
const hp = port.hp;
const raider = spawnUnit(s, 'swordsman', 1, 26.5, 33.5);
ok(cmdAttack(s, [raider.id], port.id) === 'claim', 'attacking a special site means walking up to claim it');

// --- re-claim by the enemy ---
for (const u of s.ents) if (u.kind === 'u' && u.owner === 0 && Math.hypot(u.x - 25, u.y - 32) < 7) { u.x = 10.5; u.y = 10.5; u.task = null; u.path = null; }
const te2 = run(s, 30, () => port.owner === 1);
ok(port.owner === 1 && port.hp === hp, `enemy took the port back after ${te2.toFixed(0)} s (10 s next to it), no damage`);
ok(!s.ents.some(u => u.kind === 'u' && u.owner === 0 && u.task && u.task.id === port.id), 'your traders were released');

// --- school of magic ---
const mage0 = spawnUnit(s, 'villager', 0, 19.5, 43.5);
run(s, 6);
ok(school.owner === 0, 'school claimed');
pl.res.gold = 1000; pl.res.cloth = 200; pl.res.food = 500; pl.popCap = 50;
for (let k = 0; k < 3; k++) addBuilding(s, 'house', 0, 4 + k * 3, 50, true);
const r = [cmdTrain(s, school.id, 'wizard'), cmdTrain(s, school.id, 'mage'), cmdTrain(s, school.id, 'mage'), cmdTrain(s, school.id, 'wizard')];
ok(r[0].ok && r[1].ok && r[2].ok && !r[3].ok, '3 magic units at most: 4th refused – ' + r[3].reason);
run(s, 100, () => s.ents.filter(u => u.kind === 'u' && u.owner === 0 && UNITS[u.type].fantasy).length === 3);
const wiz = s.ents.find(u => u.owner === 0 && u.type === 'wizard'), mages = s.ents.filter(u => u.owner === 0 && u.type === 'mage');
ok(!!wiz && mages.length === 2, 'trained 1 wizard + 2 mages');
// heal
const hurt = spawnUnit(s, 'swordsman', 0, mages[0].x + 1, mages[0].y); hurt.hp = 10;
run(s, 8);
ok(hurt.hp >= 35, `mage healed a wounded swordsman 10 → ${hurt.hp}`);
// fireball on a cluster of (provoked) enemies
s.provoked = true;
wiz.x = 30.5; wiz.y = 50.5; wiz.task = null; wiz.spell = 0;
const foes = [0, 1, 2].map(k => { const f = spawnUnit(s, 'archer', 1, 34.5 + k * 0.5, 50.5); f.task = { k: 'move', x: f.x, y: f.y }; return f; });
const hp0 = foes.map(f => f.hp);
run(s, 1.5);
const hits = foes.filter((f, k) => f.dead || f.hp < hp0[k] - 8).length;
ok(hits === 3 && s.fx.some(f => f.k === 'scorch'), `fireball hit ${hits} of 3 clustered archers`);
const school2 = school;
for (const f of foes) f.hp = 0, f.dead = true;
// school lost: units stay, no training
for (const u of s.ents) if (u.kind === 'u' && u.owner === 0 && Math.hypot(u.x - 21, u.y - 45) < 8) { u.x = 10.5; u.y = 10.5; u.task = null; u.path = null; }
spawnUnit(s, 'swordsman', 1, 21.5, 46.6);
run(s, 15, () => school2.owner === 1);
ok(school2.owner === 1 && s.ents.some(u => u.kind === 'u' && u.owner === 0 && UNITS[u.type].fantasy && !u.dead), 'enemy took the school; your magic units stay yours');

// save / load
const s2 = deserialize(serialize(s));
ok(s2.ents.find(e => e.type === 'castle').status !== undefined && s2.ents.some(e => e.type === 'tradeport'), 'save/load with special sites');
run(s2, 5);

// AI: clears the castle guards and claims sites near home, uses the port and school
{
  const m3 = MF.fromSeed(777), b1 = m3.bases[1];
  const cx = b1.tx + (b1.tx > 32 ? -14 : 14), cy = b1.ty + (b1.ty > 32 ? -10 : 10);
  for (let y = cy - 2; y < cy + 5; y++) for (let x = cx - 2; x < cx + 5; x++) { m3.res[y * 64 + x] = 0; m3.terrain[y * 64 + x] = 0; }
  m3.buildings.push({ type: 'castle', owner: -1, tx: cx, ty: cy, opts: { guards: 2, stock: 'normal' } });
  const s3 = newGame(undefined, { aiMode: 'friendly', mapData: m3 });
  const c3 = s3.ents.find(e => e.type === 'castle');
  let when = null;
  for (let t = 0; t < 900; t += 0.05) { update(s3, 0.05); aiUpdate(s3, 1, 0.05); if (when === null && c3.owner === 1) when = t; }
  ok(c3.owner === 1, `AI cleared the guards and claimed the castle${when !== null ? ` after ${(when / 60).toFixed(1)} min` : ''}, stock left ${Object.values(c3.stock).reduce((a, v) => a + v, 0)}`);
}
