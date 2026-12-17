// Map generation and tile helpers.
import { MAP_W, MAP_H, R, TILE_RES } from './config.js';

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

// Town center top-left tiles for player 0 and 1 (point-mirrored).
export const TC_POS = [{ tx: 6, ty: 54 }, { tx: MAP_W - 6 - 3, ty: MAP_H - 54 - 3 }];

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
  };
}

export const idx = (x, y) => y * MAP_W + x;
export const inBounds = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;

export function passable(map, x, y) {
  if (!inBounds(x, y)) return false;
  const i = idx(x, y);
  return map.terrain[i] === T.GRASS && map.res[i] === R.NONE && map.block[i] === 0;
}

export function generateMap(seed) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const map = tryGenerate(seed + attempt * 7919);
    if (connected(map)) return map;
  }
  return tryGenerate(seed); // practically unreachable
}

function tryGenerate(seed) {
  const rand = rng(seed);
  const map = newMap();
  const W = MAP_W, H = MAP_H;
  const mirror = (x, y) => [W - 1 - x, H - 1 - y];
  const tcCenters = TC_POS.map(p => [p.tx + 1.5, p.ty + 1.5]);
  const distToBase = (x, y) => Math.min(...tcCenters.map(([cx, cy]) => Math.hypot(x + 0.5 - cx, y + 0.5 - cy)));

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
      seen.add(nx + ',' + ny);
      tiles.push([nx, ny]);
    }
    return tiles;
  };

  // Lakes (away from bases)
  for (let k = 0; k < 2; k++) {
    const cx = 8 + Math.floor(rand() * (W - 16)), cy = 8 + Math.floor(rand() * (H - 16));
    if (distToBase(cx, cy) < 16) continue;
    for (const [x, y] of blob(cx, cy, 18 + Math.floor(rand() * 20))) {
      if (distToBase(x, y) > 12) sym(x, y, (a, b) => { map.terrain[idx(a, b)] = T.WATER; });
    }
  }

  // Random forests
  for (let k = 0; k < 11; k++) {
    const cx = Math.floor(rand() * W), cy = Math.floor(rand() * H);
    if (distToBase(cx, cy) < 11) continue;
    for (const [x, y] of blob(cx, cy, 12 + Math.floor(rand() * 26))) {
      if (distToBase(x, y) > 9) sym(x, y, (a, b) => setRes(a, b, R.TREE));
    }
  }

  // Base resources, relative to player 0 town center (tx 6, ty 54)
  const bx = TC_POS[0].tx, by = TC_POS[0].ty;
  // home forest, behind the base
  for (const [x, y] of blob(bx - 3, by - 7, 30)) if (distToBase(x, y) > 6) sym(x, y, (a, b) => setRes(a, b, R.TREE));
  for (const [x, y] of blob(bx + 11, by + 6, 22)) if (distToBase(x, y) > 6) sym(x, y, (a, b) => setRes(a, b, R.TREE));
  // berries
  for (const [x, y] of [[5, -2], [6, -2], [5, -1], [6, -1], [5, 0], [6, 0]]) sym(bx + x, by + y, (a, b) => setRes(a, b, R.BERRY));
  // gold
  for (const [x, y] of [[0, -6], [1, -6], [2, -6], [0, -7], [1, -7]]) sym(bx + x, by + y, (a, b) => setRes(a, b, R.GOLD));
  // stone
  for (const [x, y] of [[7, 4], [8, 4], [7, 5], [8, 5]]) sym(bx + x, by + y, (a, b) => setRes(a, b, R.STONE));

  // iron, at the back of the base
  for (const [x, y] of [[-4, 1], [-4, 2], [-5, 1], [-5, 2]]) sym(bx + x, by + y, (a, b) => setRes(a, b, R.IRON));

  // Contested gold / stone / iron near the middle
  const extras = [[R.GOLD, 5], [R.GOLD, 5], [R.STONE, 4], [R.IRON, 5]];
  for (const [type, n] of extras) {
    const cx = 14 + Math.floor(rand() * (W - 28)), cy = 14 + Math.floor(rand() * (H - 28));
    if (distToBase(cx, cy) < 14) continue;
    for (const [x, y] of blob(cx, cy, n)) sym(x, y, (a, b) => setRes(a, b, type));
  }

  for (let i = 0; i < W * H; i++) if (map.terrain[i] === T.WATER) map.fish[i] = 20;

  // Keep the town center footprints and a ring around them clear
  for (const p of TC_POS) {
    for (let y = p.ty - 1; y <= p.ty + 3; y++) for (let x = p.tx - 1; x <= p.tx + 3; x++) {
      if (!inBounds(x, y)) continue;
      const i = idx(x, y);
      map.res[i] = R.NONE; map.amt[i] = 0; map.terrain[i] = T.GRASS;
    }
  }
  return map;
}

function connected(map) {
  const a = TC_POS[0], b = TC_POS[1];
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
    const d = Math.hypot(tx + 0.5 - x, ty + 0.5 - y);
    if (d >= bestD || d > maxDist) continue;
    if (!(passable(map, tx + 1, ty) || passable(map, tx - 1, ty) || passable(map, tx, ty + 1) || passable(map, tx, ty - 1))) continue;
    best = { tx, ty }; bestD = d;
  }
  return best;
}
