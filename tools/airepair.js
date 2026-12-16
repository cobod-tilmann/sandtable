// AI repair test: over many damaged buildings about 1/3 get repaired; the roll resets after a full repair.
import { newGame, update } from '../js/sim.js';
import { aiUpdate, REPAIR_CHANCE } from '../js/ai.js';
let repaired = 0, tries = 0, rerolled = 0;
for (let g = 0; g < 60; g++) {
  const s = newGame(100 + g, { aiMode: 'friendly' });
  s.provoked = true;
  s.players[1].res.wood = 2000; s.players[1].res.stone = 500;
  const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 1);
  tc.hp = 900; tries++;
  for (let t = 0; t < 90; t += 0.05) { aiUpdate(s, 1, 0.05); update(s, 0.05); }
  if (tc.hp >= 1200) { repaired++; if (tc.repairRoll == null) rerolled++; }
}
console.log(`AI repaired ${repaired}/${tries} damaged Town Centers (expected ~${Math.round(tries * REPAIR_CHANCE)}); roll cleared after repair: ${rerolled}/${repaired}`);
