// A* pathfinding on the tile grid (8 directions, no corner cutting).
import { MAP_W, MAP_H, ROAD } from './config.js';
// route choice, not walking speed: a road is taken unless the detour is over ~ROAD.prefer × the direct way
const OFFROAD_COST = ROAD.prefer || 1 / ROAD.offroad;
import { passable, inBounds, passFor, GATE_SHUT } from './map.js';
import { hyp } from './det.js';

const N = MAP_W * MAP_H;
const g = new Float32Array(N);
const f = new Float32Array(N);
const came = new Int32Array(N);
const stamp = new Uint32Array(N);
const closed = new Uint32Array(N);
let gen = 1;

// Binary heap of node indices keyed by f[]
let heap = new Int32Array(N * 4);
let hlen = 0;
function push(n) {
  if (hlen >= heap.length) { const h2 = new Int32Array(heap.length * 2); h2.set(heap); heap = h2; }
  let i = hlen++; heap[i] = n;
  while (i > 0) { const p = (i - 1) >> 1; if (f[heap[p]] <= f[heap[i]]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
}
function pop() {
  const top = heap[0]; heap[0] = heap[--hlen];
  let i = 0;
  for (;;) {
    const l = 2 * i + 1, r = l + 1; let m = i;
    if (l < hlen && f[heap[l]] < f[heap[m]]) m = l;
    if (r < hlen && f[heap[r]] < f[heap[m]]) m = r;
    if (m === i) break;
    [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
  }
  return top;
}

const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

// Distance from tile (x,y) to rectangle goal {x,y,w,h} in tiles (Chebyshev-ish octile)
function rectDist(x, y, r) {
  const dx = Math.max(r.x - x, 0, x - (r.x + r.w - 1));
  const dy = Math.max(r.y - y, 0, y - (r.y + r.h - 1));
  return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
}

/**
 * Find a path from world position (sx,sy) to a goal rectangle.
 * goal: {x, y, w, h, adjacent, owner, ignoreWalls} in tiles. adjacent=true means stopping next to the rect is enough.
 * owner: own gates count as open (a shut one costs a detour); ignoreWalls: plan as if walls weren't there
 * (attackers use that to find the wall tile in their way).
 * Returns an array of [x,y] world points (tile centres), possibly empty if already there.
 * If the goal is unreachable, returns a path to the closest reachable tile.
 */
export function findPath(map, sx, sy, goal) {
  gen++;
  if (gen === 0xffffffff) { stamp.fill(0); closed.fill(0); gen = 1; }
  const owner = goal.owner, ignoreWalls = goal.ignoreWalls;
  const passable = (m, x, y) => passFor(m, x, y, owner) || (ignoreWalls && inBounds(x, y) && m.wall[y * MAP_W + x] === 1);
  let stx = Math.max(0, Math.min(MAP_W - 1, Math.floor(sx)));
  let sty = Math.max(0, Math.min(MAP_H - 1, Math.floor(sy)));
  // A unit squeezed into a blocked tile (e.g. a tree edge) starts from the nearest free tile instead
  if (!passable(map, stx, sty)) {
    let best = null, bd = Infinity;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (!passable(map, stx + dx, sty + dy)) continue;
      const d = hyp(stx + dx + 0.5 - sx, sty + dy + 0.5 - sy);
      if (d < bd) { bd = d; best = [stx + dx, sty + dy]; }
    }
    if (best) [stx, sty] = best;
  }
  const isGoal = (x, y) => {
    const d = rectDist(x, y, goal);
    return goal.adjacent ? d <= 1.5 && passable(map, x, y) : d === 0;
  };
  // If target tile is blocked and not adjacent-mode, switch to adjacent
  if (!goal.adjacent) {
    let anyFree = false;
    for (let y = goal.y; y < goal.y + goal.h && !anyFree; y++) for (let x = goal.x; x < goal.x + goal.w; x++) if (passable(map, x, y)) { anyFree = true; break; }
    if (!anyFree) goal = { ...goal, adjacent: true };
  }

  const s = sty * MAP_W + stx;
  hlen = 0;
  g[s] = 0; f[s] = rectDist(stx, sty, goal); stamp[s] = gen; came[s] = -1;
  push(s);
  let best = s, bestH = f[s];
  let found = -1;
  let expanded = 0;
  while (hlen > 0) {
    const cur = pop();
    if (closed[cur] === gen) continue;
    closed[cur] = gen;
    const cx = cur % MAP_W, cy = (cur / MAP_W) | 0;
    if (isGoal(cx, cy)) { found = cur; break; }
    const h = rectDist(cx, cy, goal);
    if (h < bestH) { bestH = h; best = cur; }
    if (++expanded > N) break;
    for (const [dx, dy, cost] of DIRS) {
      const nx = cx + dx, ny = cy + dy;
      if (!inBounds(nx, ny) || !passable(map, nx, ny)) continue;
      if (dx && dy && (!passable(map, cx + dx, cy) || !passable(map, cx, cy + dy))) continue;
      const n = ny * MAP_W + nx;
      if (closed[n] === gen) continue;
      // roads are faster; a diagonal step only counts as road if both corner tiles are road too,
      // so units and carts follow a road around its bends instead of cutting across the grass
      let m = map.road && !map.road[n] ? OFFROAD_COST : 1;
      if (m === 1 && dx && dy && map.road && !(map.road[cy * MAP_W + nx] && map.road[ny * MAP_W + cx])) m = OFFROAD_COST + 0.05;
      let extra = 0;
      if (map.gate && map.gate[n] & GATE_SHUT) extra = 6;          // shut own gate: wait there only if it's much shorter
      if (ignoreWalls && map.block[n] && map.wall[n]) extra = 4;     // breaking through a wall takes time
      const ng = g[cur] + cost * m + extra;
      if (stamp[n] === gen && ng >= g[n]) continue;
      stamp[n] = gen; g[n] = ng; came[n] = cur;
      f[n] = ng + rectDist(nx, ny, goal) * 1.001;
      push(n);
    }
  }
  const end = found >= 0 ? found : best;
  const path = [];
  for (let n = end; n !== -1 && n !== s; n = came[n]) path.push([(n % MAP_W) + 0.5, ((n / MAP_W) | 0) + 0.5]);
  path.reverse();
  if (stx !== Math.floor(sx) || sty !== Math.floor(sy)) path.unshift([stx + 0.5, sty + 0.5]);
  return { path, reached: found >= 0 };
}
