// Economy statistics: how much of each good is made and used, and by whom.
// Flows are recorded where goods are created (production, gathering, taxes) and where they
// are used up (production inputs, residents, construction). Moving goods between buildings
// and the storehouse is not counted. Rates cover the last WINDOW seconds.

const BUCKET = 10;          // seconds per bucket
const WINDOW = 120;         // seconds shown as "per minute" average

function statsOf(state, owner) {
  state.stats = state.stats || [];
  return state.stats[owner] || (state.stats[owner] = { start: state.time, t: Math.floor(state.time / BUCKET), cur: { made: {}, used: {} }, hist: [] });
}

function roll(state, st) {
  const t = Math.floor(state.time / BUCKET);
  while (st.t < t) {
    st.hist.push(st.cur);
    if (st.hist.length > WINDOW / BUCKET) st.hist.shift();
    st.cur = { made: {}, used: {} };
    st.t++;
    if (t - st.t > WINDOW / BUCKET) st.t = t; // long gap (e.g. loaded save): skip ahead
  }
}

// kind: 'made' | 'used'; src: who made or used it (building name, 'Residents', ...)
export function record(state, owner, kind, good, amount, src) {
  if (!amount || !good || owner == null) return;
  const st = statsOf(state, owner);
  roll(state, st);
  const g = st.cur[kind][good] || (st.cur[kind][good] = {});
  g[src] = (g[src] || 0) + amount;
}

// { good: { made, used, net, madeBy: {src: perMin}, usedBy: {src: perMin} } }, all per minute
// Read-only: the UI calls it, and in an online game the UI must not change the game state, so the buckets
// are rolled forward on a copy.
export function rates(state, owner) {
  const saved = state.stats && state.stats[owner];
  const st = saved ? { ...saved, hist: [...saved.hist] } : { start: state.time, t: Math.floor(state.time / BUCKET), cur: { made: {}, used: {} }, hist: [] };
  roll(state, st);
  const span = Math.max(BUCKET, Math.min(WINDOW, state.time - st.start, (st.hist.length + 1) * BUCKET));
  const per = 60 / span;
  const out = {};
  for (const b of [...st.hist, st.cur]) for (const kind of ['made', 'used']) for (const [good, srcs] of Object.entries(b[kind])) {
    const o = out[good] || (out[good] = { made: 0, used: 0, madeBy: {}, usedBy: {} });
    for (const [src, v] of Object.entries(srcs)) {
      o[kind] += v * per;
      const by = kind === 'made' ? o.madeBy : o.usedBy;
      by[src] = (by[src] || 0) + v * per;
    }
  }
  for (const o of Object.values(out)) o.net = o.made - o.used;
  return { goods: out, span };
}
