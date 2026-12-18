// Cross-engine check: prints state hashes of a fixed two-AI game every 2 minutes.
// Run with different engines and compare the output, e.g.:
//   node tools/enginehash.js 7 20 > v8.txt ; bun tools/enginehash.js 7 20 > jsc.txt ; diff v8.txt jsc.txt
// (bun runs JavaScriptCore, the engine family of Safari on iPhone; node runs V8 like Chrome on Android)
import { newGame, update, serialize } from '../js/sim.js';
import { aiUpdate } from '../js/ai.js';
import { SIM_TICK } from '../js/config.js';
import { fnv } from '../js/det.js';
const seed = +process.argv[2] || 7, minutes = +process.argv[3] || 20;
const s = newGame(seed, { aiMode: 'aggressive', difficulty: 'hard' });
const ai = [null, null];
const ticks = Math.round(minutes * 60 / SIM_TICK), every = Math.round(120 / SIM_TICK);
for (let i = 1; i <= ticks; i++) {
  for (let p = 0; p < 2; p++) { s.ai = ai[p]; aiUpdate(s, p, SIM_TICK); ai[p] = s.ai; }
  update(s, SIM_TICK);
  if (i % every === 0) console.log(`t=${(i * SIM_TICK / 60).toFixed(0)}m ${fnv(serialize(s) + JSON.stringify(ai))}`);
  if (s.winner >= 0) { console.log('winner', s.winner, 'tick', i, fnv(serialize(s))); break; }
}
