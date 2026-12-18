// Map generation and tile helpers.
import { MAP_W, MAP_H, R, TILE_RES } from './config.js';
import { hyp } from './det.js';

export function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const T = { GRASS: 0, WATER: 1 };

// Town center top-left tiles for player 0 and 1 (point-mirrored). TC_POS is the layout of maps
// made before v0.2.26; newer maps pick a corner and an offset from their seed (map.tcPos).
export const TC_POS = [{ tx: 6, ty: 54 }, { tx: MAP_W - 6 - 3, ty: MAP_H - 54 - 3 }];
export const basePos = map => (map && map.tcPos) || TC_POS;
// version of the map generator: a seed only means the same map for the same generator
export const GEN_VERSION = 'g2';

// is there a way over land between the two bases? (occ: tiles taken by buildings, -1 = free)
export function connectedBases(terrain, res, bases, occ) {
  const free = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H && terrain[idx(x, y)] === T.GRASS && !res[idx(x, y)] && (!occ || occ[idx(x, y)] < 0);
  const ring = b => { const t = []; for (let y = b.ty - 1; y <= b.ty + 3; y++) for (let x = b.tx - 1; x <= b.tx + 3; x++) if ((x < b.tx || x > b.tx + 2 || y < b.ty || y > b.ty + 2) && free(x, y)) t.push([x, y]); return t; };
  const goal = new Set(ring(bases[1]).map(([x, y]) => idx(x, y)));
  const seen = new Uint8Array(MAP_W * MAP_H), q = ring(bases[0]);
  for (const [x, y] of q) seen[idx(x, y)] = 1;
  while (q.length) {
    const [x, y] = q.pop();
    if (goal.has(idx(x, y))) return true;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (free(nx, ny) && !seen[idx(nx, ny)]) { seen[idx(nx, ny)] = 1; q.push([nx, ny]); }
    }
  }
  return false;
}

export function newMap() {
  const n = MAP_W * MAP_H;
  return {
    w: MAP_W, h: MAP_H,
    terrain: new Uint8Array(n),
    res: new Uint8Array(n),
    amt: new Uint16Array(n),
    block: new Uint8Array(n),   // 1 = non-walkable building
    occ: new Int32Array(n),     // building id on tile (0 = none)
    fish: new Uint8Array(n),    // fish in water tiles (see economy.js)
    road: new Uint8Array(n),    // 1 + owner = road tile (see roads.js)
    wear: new Uint8Array(n),    // trodden ground, cosmetic (see roads.js)
    wall: new Uint8Array(n),    // 1 = wall or gate tile (built or foundation)
    gate: new Uint8Array(n),    // gate tiles: 1 + owner, + GATE_SHUT while shut (see walls.js)
  };
}

export const idx = (x, y) => y * MAP_W + x;
export const inBounds = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;

export function passable(map, x, y) {
  if (!inBounds(x, y)) return false;
  const i = idx(x, y);
  return map.terrain[i] === T.GRASS && map.res[i] === R.NONE && map.block[i] === 0;
}

// Gates block everyone except their owner, whose units pass even while it is shut (they wait at it).
export const GATE_SHUT = 8;
export const ownGate = (map, i, owner) => owner != null && owner >= 0 && map.gate && (map.gate[i] & 7) === owner + 1;
export function passFor(map, x, y, owner) {
  if (!inBounds(x, y)) return false;
  const i = idx(x, y);
  if (map.terrain[i] !== T.GRASS || map.res[i] !== R.NONE) return false;
  return map.block[i] === 0 || ownGate(map, i, owner);
}
export function ensureWallLayers(map) {
  const n = MAP_W * MAP_H;
  if (!map.wall || map.wall.length !== n) map.wall = new Uint8Array(n);
  if (!map.gate || map.gate.length !== n) map.gate = new Uint8Array(n);
}

export function generateMap(seed) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const map = tryGenerate(seed + attempt * 7919);
    if (connected(map)) return map;
  }
  return tryGenerate(seed); // practically unreachable
}

// scramble the seed so that neighbouring seeds (1, 2, 3 …) give unrelated maps
function mix(seed) { let h = Math.imul((seed >>> 0) ^ 0x9e3779b9, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); return (h ^ (h >>> 16)) >>> 0; }

function tryGenerate(seed) {
  const rand = rng(mix(seed));
  const map = newMap();
  const W = MAP_W, H = MAP_H;
  const ri = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  // player 0 starts in a random corner, a few tiles in; player 1 opposite (point-mirrored)
  const corner = ri(0, 3), ox = ri(5, 12), oy = ri(5, 12);
  const p0 = { tx: corner & 1 ? W - 3 - ox : ox, ty: corner & 2 ? H - 3 - oy : oy };
  map.tcPos = [p0, { tx: W - 3 - p0.tx, ty: H - 3 - p0.ty }];
  const mirror = (x, y) => [W - 1 - x, H - 1 - y];
  const tcCenters = map.tcPos.map(p => [p.tx + 1.5, p.ty + 1.5]);
  const distToBase = (x, y) => Math.min(...tcCenters.map(([cx, cy]) => hyp(x + 0.5 - cx, y + 0.5 - cy)));

  const setRes = (x, y, type) => {
    if (!inBounds(x, y)) return;
    const i = idx(x, y);
    if (map.terrain[i] !== T.GRASS) return;
    map.res[i] = type;
    map.amt[i] = TILE_RES[type].amount;
  };
  const sym = (x, y, fn) => { fn(x, y); const [mx, my] = mirror(x, y); fn(mx, my); };

  const blob = (cx, cy, size) => {
    const tiles = [[cx, cy]];
    const seen = new Set([cx + ',' + cy]);
    while (tiles.length < size) {
      const [x, y] = tiles[Math.floor(rand() * tiles.length)];
      const d = [[1, 0], [-1, 0], [0, 1], [0, -1]][Math.floor(rand() * 4)];
      const nx = x + d[0], ny = y + d[1];
      if (!inBounds(nx, ny) || seen.has(nx + ',' + ny)) continue;
      seen.add(nx + ',' + ny); tiles.push([nx, ny]);
    }
    return tiles;
  };

  // Lakes (away from bases)
  const lakes = ri(1, 3);
  for (let k = 0; k < lakes; k++) {
    const cx = 8 + Math.floor(rand() * (W - 16)), cy = 8 + Math.floor(rand() * (H - 16));
    if (distToBase(cx, cy) < 16) continue;
    for (const [x, y] of blob(cx, cy, 14 + Math.floor(rand() * 26))) {
      if (distToBase(x, y) > 12) sym(x, y, (a, b) => { map.terrain[idx(a, b)] = T.WATER; });
    }
  }

  // Random forests
  const forests = ri(8, 14);
  for (let k = 0; k < forests; k++) {
    const cx = Math.floor(rand() * W), cy = Math.floor(rand() * H);
    if (distToBase(cx, cy) < 11) continue;
    for (const [x, y] of blob(cx, cy, 10 + Math.floor(rand() * 28))) {
      if (distToBase(x, y) > 9) sym(x, y, (a, b) => setRes(a, b, R.TREE));
    }
  }

  // Base resources around player 0 (mirrored for player 1): each at a random direction and
  // distance, on open ground and apart from the others
  const [bcx, bcy] = tcCenters[0];
  const freeAround = (cx, cy, r) => {
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if (!inBounds(x, y) || x < 2 || y < 2 || x > W - 3 || y > H - 3) return false;
      const i = idx(x, y);
      if (map.terrain[i] !== T.GRASS || map.res[i] !== R.NONE) return false;
    }
    return true;
  };
  const near = (type, size, dMin, dMax, gap = 1, keep = 4) => {
    for (let tries = 0; tries < 60; tries++) {
      const a = rand() * Math.PI * 2, d = dMin + rand() * (dMax - dMin);
      const cx = Math.round(bcx + Math.cos(a) * d), cy = Math.round(bcy + Math.sin(a) * d);
      if (!freeAround(cx, cy, gap)) continue;
      for (const [x, y] of blob(cx, cy, size)) if (distToBase(x, y) > keep) sym(x, y, (p, q) => setRes(p, q, type));
      return true;
    }
    return false;
  };
  near(R.BERRY, 6, 5, 7);
  near(R.GOLD, 5, 6, 9);
  near(R.STONE, 4, 7, 9);
  near(R.IRON, 4, 6, 9);
  near(R.TREE, 30, 9, 12, 1, 6);      // home forests
  near(R.TREE, 22, 9, 13, 1, 6);

  // Contested gold / stone / iron near the middle
  const extras = [[R.GOLD, 5], [R.GOLD, 5], [R.STONE, 4], [R.IRON, 5]];
  for (const [type, n] of extras) {
    const cx = 14 + Math.floor(rand() * (W - 28)), cy = 14 + Math.floor(rand() * (H - 28));
    if (distToBase(cx, cy) < 14) continue;
    for (const [x, y] of blob(cx, cy, n)) sym(x, y, (a, b) => setRes(a, b, type));
  }

  for (let i = 0; i < W * H; i++) if (map.terrain[i] === T.WATER) map.fish[i] = 20;

  // Keep the town center footprints and a ring around them clear
  for (const p of map.tcPos) {
    for (let y = p.ty - 1; y <= p.ty + 3; y++) for (let x = p.tx - 1; x <= p.tx + 3; x++) {
      if (!inBounds(x, y)) continue;
      const i = idx(x, y);
      map.res[i] = R.NONE; map.amt[i] = 0; map.terrain[i] = T.GRASS;
    }
  }
  return map;
}

function connected(map) {
  const [a, b] = basePos(map);
  const start = [a.tx + 1, a.ty - 1], goal = [b.tx + 1, b.ty + 3];
  const seen = new Uint8Array(MAP_W * MAP_H);
  const q = [start];
  seen[idx(...start)] = 1;
  while (q.length) {
    const [x, y] = q.pop();
    if (x === goal[0] && y === goal[1]) return true;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (passable(map, nx, ny) && !seen[idx(nx, ny)]) { seen[idx(nx, ny)] = 1; q.push([nx, ny]); }
    }
  }
  return false;
}

// Nearest resource tile of a given resource name that can be reached (has a free neighbour).
export function findNearestResource(map, x, y, resName, maxDist = 40, exclude) {
  let best = null, bestD = Infinity;
  const r = Math.ceil(maxDist);
  const x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(MAP_W - 1, Math.floor(x + r));
  const y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(MAP_H - 1, Math.floor(y + r));
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
    const t = map.res[idx(tx, ty)];
    if (!t || TILE_RES[t].res !== resName) continue;
    if (exclude && exclude(tx, ty)) continue;
    const d = hyp(tx + 0.5 - x, ty + 0.5 - y);
    if (d >= bestD || d > maxDist) continue;
    if (!(passable(map, tx + 1, ty) || passable(map, tx - 1, ty) || passable(map, tx, ty + 1) || passable(map, tx, ty - 1))) continue;
    best = { tx, ty }; bestD = d;
  }
  return best;
}
