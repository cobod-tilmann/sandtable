// Headless smoke test: both sides played by the AI. Usage: node tools/headless.js [seed] [minutes]
import { newGame, update, serialize, deserialize } from '../js/sim.js';
import { aiUpdate } from '../js/ai.js';
const seed = +process.argv[2] || 1, minutes = +process.argv[3] || 20;
let s = newGame(seed);
const ai = [{}, {}];
const dt = 1 / 20;
const t0 = Date.now();
for (let i = 0; i < minutes * 60 / dt; i++) {
  for (let p = 0; p < 2; p++) { s.ai = ai[p].st; aiUpdate(s, p, dt); ai[p].st = s.ai; }
  update(s, dt);
  if (i % (60 / dt) === 0 || s.winner >= 0) {
    const line = s.players.map((pl, p) => {
      const e = s.ents.filter(x => x.owner === p);
      const c = t => e.filter(x => x.type === t).length;
      return `P${p} v${c('villager')} sw${c('swordsman')} ar${c('archer')} pop${pl.pop}/${pl.popCap} b:${e.filter(x => x.kind === 'b').map(x => x.type[0] + (x.done ? '' : '*')).join('')} f${pl.res.food|0} w${pl.res.wood|0} g${pl.res.gold|0} s${pl.res.stone|0}`;
    }).join(' | ');
    console.log(`t=${(s.time / 60).toFixed(1)}m ${line}`);
    if (s.winner >= 0) { console.log('winner', s.winner); break; }
  }
  if (i === 2400) { s = deserialize(serialize(s)); console.log('(save/load roundtrip ok)'); }
}
console.log('wall', Date.now() - t0, 'ms');
