// Custom maps: map code and file round trips, playing a custom map, claiming unclaimed buildings (you and the AI).
import { aiUpdate } from "../js/ai.js";
import * as MF from '../js/mapfile.js';
import { newGame, update, spawnUnit, serialize, deserialize } from '../js/sim.js';
const m = MF.fromSeed(4242);
// edits: a lake, a gold field, an unclaimed storehouse and tower near the middle
for (let y = 30; y < 34; y++) for (let x = 20; x < 26; x++) { m.terrain[y * 64 + x] = 1; m.res[y * 64 + x] = 0; }
for (let x = 40; x < 44; x++) { m.res[28 * 64 + x] = 2; m.amt[28 * 64 + x] = 400; m.terrain[28 * 64 + x] = 0; }
const clear = (tx, ty, s) => { for (let y = ty; y < ty + s; y++) for (let x = tx; x < tx + s; x++) { m.res[y * 64 + x] = 0; m.terrain[y * 64 + x] = 0; } };
clear(30, 36, 2); clear(34, 36, 2);
m.buildings.push({ type: 'storehouse', owner: -1, tx: 30, ty: 36 }, { type: 'tower', owner: -1, tx: 34, ty: 36 });
console.log('problems:', MF.problems(m));
const code = await MF.toCode(m);
console.log('code length', code.length, code.slice(0, 40) + '…');
const back = await MF.fromCode(code);
const same = back.terrain.every((v, i) => v === m.terrain[i]) && back.res.every((v, i) => v === m.res[i]) && back.amt[28 * 64 + 41] === 400 && back.buildings.length === 2;
console.log('code round trip identical:', same);
const file = JSON.stringify(MF.toFile(m));
console.log('file size', file.length, 'bytes; file round trip identical:', MF.fromFile(JSON.parse(file)).res.every((v, i) => v === m.res[i]));
const blankCode = await MF.toCode(MF.blank());
console.log('blank map code length', blankCode.length);
// play it
const s = newGame(undefined, { aiMode: 'friendly', mapData: back });
const st = s.ents.find(e => e.type === 'storehouse' && e.owner === -1), tw = s.ents.find(e => e.type === 'tower' && e.owner === -1);
console.log('game: seed', s.seed, 'name', s.mapName, '| unclaimed storehouse', !!st, 'tower', !!tw, '| gold amount', s.map.amt[28 * 64 + 41]);
const u = spawnUnit(s, 'villager', 0, 30.5, 38.6);
for (let t = 0; t < 6; t += 0.05) update(s, 0.05);
console.log('after 6 s next to the storehouse: owner', st.owner, '| tower still unclaimed', tw.owner);
const e = spawnUnit(s, 'swordsman', 1, 35.5, 38.6), f = spawnUnit(s, 'villager', 0, 34.5, 38.6);
for (let t = 0; t < 8; t += 0.05) update(s, 0.05);
console.log('both sides at the tower: owner', tw.owner, '(-1 = contested, nobody gets it)');
const s2 = deserialize(serialize(s));
console.log('save/load keeps owners and name:', s2.ents.find(x => x.id === st.id).owner, s2.mapName);
{
const m2 = MF.fromSeed(777);
const b1 = m2.bases[1];
// an unclaimed storehouse 8 tiles from the enemy base, toward the middle
const tx = b1.tx + (b1.tx > 32 ? -8 : 8), ty = b1.ty + (b1.ty > 32 ? -6 : 6);
for (let y = ty - 1; y < ty + 3; y++) for (let x = tx - 1; x < tx + 3; x++) { m2.res[y * 64 + x] = 0; m2.terrain[y * 64 + x] = 0; }
m2.buildings.push({ type: 'storehouse', owner: -1, tx, ty });
const s3 = newGame(undefined, { aiMode: 'friendly', mapData: m2 });
const st3 = s3.ents.find(e => e.type === 'storehouse' && e.owner === -1);
let when = null;
for (let t = 0; t < 120; t += 0.05) { update(s3, 0.05); aiUpdate(s3, 1, 0.05); if (when === null && st3.owner === 1) when = t; }
console.log('enemy claimed the storehouse:', st3.owner === 1, when !== null ? `after ${when.toFixed(0)} s` : '');
}
