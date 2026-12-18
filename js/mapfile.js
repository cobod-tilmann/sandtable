// Custom maps: the map builder's file format and share code, and turning one into a game map.
//
// Map file (JSON, .sandtable-map.json):
//   { format: 'sandtable-map', version: 1, name, seed, gen, size: 64,
//     bases: [[tx, ty], [tx, ty]],               // Town Center top-left tiles, player 0 (you) and 1
//     terrain: RLE, res: RLE,                    // full layers, 64×64, run-length encoded [value, count, …]
//     amt: { "i": amount, … }                    // only tiles whose amount differs from the default
//     buildings: [[type, owner, tx, ty, opts?], …] } // owner -1 = unclaimed, 0 = you, 1 = enemy;
//                                                 // opts for special sites, e.g. castle { guards, stock }
// A file always holds the whole map, so it loads the same whatever the generator does later.
//
// Map code (text to copy and paste): "STM1." + base64url(deflate(JSON)). When the map started from a
// seed, the code holds the seed, the generator version and only the tiles that differ from it,
// which keeps it short; otherwise it holds the full layers like a file.
import { MAP_W, MAP_H, TILE_RES, BUILDINGS } from './config.js';
import { newMap, generateMap, GEN_VERSION, connectedBases } from './map.js';

const N = MAP_W * MAP_H;
export const CODE_PREFIX = 'STM1.';

export function rle(arr) {
  const out = [];
  for (let i = 0; i < arr.length;) {
    let j = i; while (j < arr.length && arr[j] === arr[i]) j++;
    out.push(arr[i], j - i); i = j;
  }
  return out;
}
export function unrle(runs, n = N) {
  const a = new Uint8Array(n);
  let k = 0;
  for (let r = 0; r < runs.length; r += 2) for (let c = 0; c < runs[r + 1] && k < n; c++) a[k++] = runs[r];
  return a;
}

// map data (the builder's working copy) -> file object
export function toFile(m) {
  const amt = {};
  for (let i = 0; i < N; i++) if (m.res[i] && m.amt[i] !== TILE_RES[m.res[i]].amount) amt[i] = m.amt[i];
  return {
    format: 'sandtable-map', version: 1, name: m.name || 'Custom map', seed: m.seed ?? null, gen: GEN_VERSION, size: MAP_W,
    bases: m.bases.map(b => [b.tx, b.ty]),
    terrain: rle(m.terrain), res: rle(m.res), amt,
    buildings: m.buildings.map(b => b.opts ? [b.type, b.owner, b.tx, b.ty, b.opts] : [b.type, b.owner, b.tx, b.ty]),
  };
}

// 6 hex digits of an FNV-1a hash of the file text: same map → same name, any change → a new one
export function fingerprint(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}
export const fileName = (name, json) => (name || 'map').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-') + '-' + fingerprint(json) + '.sandtable-map.json';

// file object (or decoded code) -> map data
export function fromFile(f) {
  if (!f || f.format !== 'sandtable-map') throw new Error('Not a Sandtable map');
  if ((f.size || 64) !== MAP_W) throw new Error('Map size not supported');
  let terrain, res, amt;
  if (f.edits) {
    // seed + edits (map code)
    if (f.gen !== GEN_VERSION) throw new Error(`This code was made for map generator ${f.gen} – this version has ${GEN_VERSION}. Use a map file instead.`);
    const g = generateMap(f.seed);
    terrain = g.terrain.slice(); res = g.res.slice(); amt = g.amt.slice();
    for (const [i, t, r] of f.edits) { terrain[i] = t; res[i] = r; amt[i] = r ? TILE_RES[r].amount : 0; }
  } else {
    terrain = unrle(f.terrain); res = unrle(f.res);
    amt = new Uint16Array(N);
    for (let i = 0; i < N; i++) amt[i] = res[i] ? TILE_RES[res[i]].amount : 0;
  }
  for (const [i, v] of Object.entries(f.amt || {})) amt[+i] = v;
  return {
    name: f.name || 'Custom map', seed: f.seed ?? null,
    terrain, res, amt: Uint16Array.from(amt),
    bases: f.bases.map(([tx, ty]) => ({ tx, ty })),
    buildings: (f.buildings || []).filter(b => BUILDINGS[b[0]]).map(([type, owner, tx, ty, opts]) => opts ? { type, owner, tx, ty, opts } : { type, owner, tx, ty }),
  };
}

// map data -> the game's map object (arrays the simulation uses)
export function toGameMap(m) {
  const map = newMap();
  map.terrain.set(m.terrain); map.res.set(m.res); map.amt.set(m.amt);
  for (let i = 0; i < N; i++) map.fish[i] = map.terrain[i] === 1 ? 20 : 0;
  map.tcPos = m.bases.map(b => ({ tx: b.tx, ty: b.ty }));
  return map;
}

// fresh map data from a seed (or an empty meadow)
export function fromSeed(seed) {
  const g = generateMap(seed);
  return { name: `Seed ${seed}`, seed, terrain: g.terrain.slice(), res: g.res.slice(), amt: g.amt.slice(), bases: g.tcPos.map(b => ({ ...b })), buildings: [] };
}
export function blank() {
  return { name: 'Empty map', seed: null, terrain: new Uint8Array(N), res: new Uint8Array(N), amt: new Uint16Array(N),
    bases: [{ tx: 8, ty: 52 }, { tx: MAP_W - 11, ty: MAP_H - 55 }], buildings: [] };
}

// problems that keep a map from being played (empty list = fine)
export function problems(m) {
  const out = [];
  if (!m.bases || m.bases.length < 2) return ['Both start positions are needed'];
  const occ = new Int16Array(N).fill(-1);
  const mark = (tx, ty, s, id, what) => {
    for (let y = ty; y < ty + s; y++) for (let x = tx; x < tx + s; x++) {
      if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) { out.push(`${what} sticks out of the map`); return; }
      const i = y * MAP_W + x;
      if (m.terrain[i] !== 0 || m.res[i]) { out.push(`${what} stands on water or resources`); return; }
      if (occ[i] >= 0) { out.push(`${what} overlaps another building`); return; }
      occ[i] = id;
    }
  };
  m.bases.forEach((b, k) => mark(b.tx, b.ty, 3, 1000 + k, k ? 'The enemy start' : 'Your start'));
  m.buildings.forEach((b, k) => mark(b.tx, b.ty, BUILDINGS[b.type].size, k, BUILDINGS[b.type].name));
  for (const b of m.buildings) if (BUILDINGS[b.type].trade && !atShore(m, b.tx, b.ty, BUILDINGS[b.type].size)) out.push('A Trade Port must stand at the shore (water next to it)');
  if (!out.length && !connectedBases(m.terrain, m.res, m.bases, occ)) out.push('There is no way over land between the two starts');
  return [...new Set(out)];
}

// water within one tile of the footprint
export function atShore(m, tx, ty, s) {
  for (let y = ty - 1; y <= ty + s; y++) for (let x = tx - 1; x <= tx + s; x++)
    if (x >= 0 && y >= 0 && x < MAP_W && y < MAP_H && m.terrain[y * MAP_W + x] === 1) return true;
  return false;
}

// ---- share code ----
async function deflate(text) {
  const s = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function inflate(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return await new Response(s).text();
}
const b64url = bytes => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64url = str => { const s = atob(str.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, c => c.charCodeAt(0)); };

export async function toCode(m) {
  const f = toFile(m);
  if (m.seed != null) {
    // seed + the tiles that differ from it
    const g = generateMap(m.seed), edits = [];
    for (let i = 0; i < N; i++) if (g.terrain[i] !== m.terrain[i] || g.res[i] !== m.res[i]) edits.push([i, m.terrain[i], m.res[i]]);
    const full = JSON.stringify(f);
    const small = JSON.stringify({ ...f, terrain: undefined, res: undefined, edits });
    return CODE_PREFIX + b64url(await deflate(small.length < full.length ? small : full));
  }
  return CODE_PREFIX + b64url(await deflate(JSON.stringify(f)));
}
export async function fromCode(code) {
  const c = String(code || '').trim();
  if (!c.startsWith(CODE_PREFIX)) throw new Error('Not a Sandtable map code');
  return fromFile(JSON.parse(await inflate(unb64url(c.slice(CODE_PREFIX.length)))));
}
