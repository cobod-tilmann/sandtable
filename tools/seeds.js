// Tests written for the old fixed map (player 0 bottom-left) use this to pick a seed with the
// same base corner, so their offsets still point into the map.
import { newGame } from '../js/sim.js';
export function swSeed(from = 1) {
  for (let s = from; ; s++) {
    const g = newGame(s), tc = g.ents.find(e => e.type === 'towncenter' && e.owner === 0);
    if (tc.tx < 20 && tc.ty > 40) return s;
  }
}
