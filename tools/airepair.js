// AI repair test.
// A) no enemies near: every damaged building gets repaired after the calm period.
// B) an enemy unit stays next to it: only about 1/3 get repaired (the brave-repair roll).
import { newGame, update, spawnUnit } from '../js/sim.js';
import { aiUpdate, REPAIR_CHANCE, REPAIR_CALM_TIME } from '../js/ai.js';
function trial(seed, withEnemy) {
  const s = newGame(seed, { aiMode: 'friendly' });
  s.provoked = true;
  s.players[1].res.wood = 2000; s.players[1].res.stone = 500;
  const tc = s.ents.find(e => e.type === 'towncenter' && e.owner === 1);
  tc.hp = 900;
  if (withEnemy) { const u = spawnUnit(s, 'villager', 0, tc.tx + 1.5, tc.ty + 3 + 4.5); u.hp = 1e9; } // stands 6 tiles from the centre, can't die
  let startedAt = null;
  for (let t = 0; t < 120; t += 0.05) {
    aiUpdate(s, 1, 0.05); update(s, 0.05);
    if (startedAt === null && s.ents.some(e => e.owner === 1 && e.task && e.task.k === 'repair')) startedAt = t;
  }
  return { repaired: tc.hp >= 1200, startedAt, rollCleared: tc.repairRoll == null };
}
const N = 60;
const A = Array.from({ length: N }, (_, i) => trial(200 + i, false));
const startA = A.filter(r => r.startedAt !== null).map(r => r.startedAt);
console.log(`A) no enemies: repaired ${A.filter(r => r.repaired).length}/${N}, repair started after ${Math.min(...startA).toFixed(0)}-${Math.max(...startA).toFixed(0)}s (calm time ${REPAIR_CALM_TIME}s), roll cleared ${A.filter(r => r.rollCleared).length}/${N}`);
const B = Array.from({ length: N }, (_, i) => trial(300 + i, true));
console.log(`B) enemy next to it: repaired ${B.filter(r => r.repaired).length}/${N} (expected ~${Math.round(N * REPAIR_CHANCE)})`);
