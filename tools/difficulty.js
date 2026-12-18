// Difficulty test: the AI plays alone (the player only has its start) for N minutes on each difficulty.
// Usage: node tools/difficulty.js [minutes] [seeds...]
// Prints per difficulty and seed: AI villagers, soldiers, finished buildings, stock and when its first wave left.
import { newGame, update } from '../js/sim.js';
import { aiUpdate } from '../js/ai.js';
import { UNITS, DIFFICULTY_IDS } from '../js/config.js';
const minutes = +process.argv[2] || 12;
const seeds = process.argv.slice(3).map(Number);
if (!seeds.length) seeds.push(1, 2, 3);
const dt = 1 / 20;
const avg = {};
for (const difficulty of DIFFICULTY_IDS) {
  for (const seed of seeds) {
    const s = newGame(seed, { aiMode: 'aggressive', difficulty });
    let firstWave = null;
    for (let i = 0; i < minutes * 60 / dt && s.winner < 0; i++) {
      aiUpdate(s, 1, dt); update(s, dt);
      if (firstWave == null && s.ents.some(e => e.owner === 1 && e.kind === 'u' && e.task && e.task.k === 'amove')) firstWave = s.time;
    }
    const mine = s.ents.filter(e => e.owner === 1 && !e.dead);
    const vills = mine.filter(e => e.type === 'villager').length;
    const army = mine.filter(e => e.kind === 'u' && UNITS[e.type].military).length;
    const bs = mine.filter(e => e.kind === 'b' && e.done).length;
    const r = s.players[1].res;
    const stock = Math.round(r.food + r.wood + r.gold + r.stone);
    console.log(`${difficulty.padEnd(6)} seed ${seed}: vills ${vills} army ${army} buildings ${bs} stock ${stock} bread ${r.bread | 0} tools ${r.tools | 0} | first wave ${firstWave == null ? '–' : (firstWave / 60).toFixed(1) + ' min'}${s.winner >= 0 ? ' | winner ' + s.winner + ' at ' + (s.time / 60).toFixed(1) + ' min' : ''}`);
    const a = avg[difficulty] || (avg[difficulty] = { vills: 0, army: 0, bs: 0, n: 0 });
    a.vills += vills; a.army += army; a.bs += bs; a.n++;
  }
}
for (const [d, a] of Object.entries(avg)) console.log(`avg ${d.padEnd(6)}: vills ${(a.vills / a.n).toFixed(1)} army ${(a.army / a.n).toFixed(1)} buildings ${(a.bs / a.n).toFixed(1)}`);
