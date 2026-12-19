// Canvas rendering: terrain (pre-baked), buildings, units, fog, overlays and minimap.
import { TILE, MAP_W, MAP_H, UNITS, BUILDINGS, R, PLAYER_COLORS, HOUSE_TIERS, RES_ICON, ROAD } from './config.js';
const BUILD_ROAD_TIME = ROAD.time;
import { idx } from './map.js';
import { wearLevel } from './roads.js';
import { isVisibleTo0, maxHp, centerOf, jobOf, demolishTime, claimTime } from './sim.js';
import { houseInfo, supplierCandidates, linkedSuppliers, routesOf, outputOf, inputsOf, nearestStore } from './economy.js';
import { guardsOf, stockLeft, portStatus } from './sites.js';
import { yardStatus } from './walls.js';
let curState = null;   // the state being drawn (wall pieces look at their neighbours)

const hash = (x, y, k = 0) => { let h = (x * 374761393 + y * 668265263 + k * 2147483647) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

export function createRenderer(canvas, mini) {
  const ctx = canvas.getContext('2d');
  const mctx = mini.getContext('2d');
  const terrain = document.createElement('canvas');
  terrain.width = MAP_W * TILE; terrain.height = MAP_H * TILE;
  const tctx = terrain.getContext('2d');
  const fog = document.createElement('canvas');
  fog.width = MAP_W; fog.height = MAP_H;
  const fctx = fog.getContext('2d');
  const fogImg = fctx.createImageData(MAP_W, MAP_H);
  // trodden ground: WS px per tile, drawn smoothed over the terrain so worn tiles join into paths
  const WS = 6;
  const wearCv = document.createElement('canvas');
  wearCv.width = MAP_W * WS; wearCv.height = MAP_H * WS;
  const wctx = wearCv.getContext('2d');
  const wearImg = wctx.createImageData(MAP_W * WS, MAP_H * WS);
  let wearDirty = true, wearAt = 0;
  const miniBase = document.createElement('canvas');
  miniBase.width = MAP_W; miniBase.height = MAP_H;
  const mbctx = miniBase.getContext('2d');
  const miniImg = mbctx.createImageData(MAP_W, MAP_H);
  let dpr = 1, W = 0, H = 0, warm = null;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.clientWidth; H = canvas.clientHeight;
    warm = null;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const mw = mini.clientWidth;
    mini.width = Math.round(mw * dpr); mini.height = Math.round(mw * dpr);
  }

  // ---- terrain ----
  function drawTile(map, x, y) {
    const i = idx(x, y), px = x * TILE, py = y * TILE;
    const water = map.terrain[i] === 1;
    const v = hash(x, y);
    if (water) {
      tctx.fillStyle = `hsl(205, 55%, ${40 + v * 4}%)`;
      tctx.fillRect(px, py, TILE, TILE);
      tctx.strokeStyle = 'rgba(255,255,255,0.18)'; tctx.lineWidth = 1.5;
      tctx.beginPath(); const wy = py + 8 + v * 16; tctx.moveTo(px + 6, wy); tctx.quadraticCurveTo(px + 12, wy - 3, px + 18, wy); tctx.stroke();
      return;
    }
    tctx.fillStyle = `hsl(${84 + v * 4}, 38%, ${43 + v * 2}%)`;
    tctx.fillRect(px, py, TILE, TILE);
    // grass tufts
    tctx.fillStyle = 'rgba(40,70,20,0.25)';
    for (let k = 0; k < 3; k++) { const a = hash(x, y, k + 1), b = hash(x, y, k + 9); tctx.fillRect(px + a * 28, py + b * 28, 2, 3); }
    if (map.road && map.road[i]) { drawRoad(map, x, y, px, py); return; }
    const t = map.res[i];
    if (t === R.TREE) {
      tctx.fillStyle = 'rgba(0,0,0,0.22)'; ellipse(tctx, px + 17, py + 26, 11, 4);
      tctx.fillStyle = '#6b4a2b'; tctx.fillRect(px + 14, py + 16, 4, 11);
      const g = 28 + v * 10;
      tctx.fillStyle = `hsl(${110 + v * 20}, 45%, ${g - 6}%)`; circle(tctx, px + 16, py + 13, 11);
      tctx.fillStyle = `hsl(${110 + v * 20}, 45%, ${g}%)`; circle(tctx, px + 13, py + 10, 7); circle(tctx, px + 20, py + 12, 6);
    } else if (t === R.GOLD || t === R.STONE || t === R.IRON) {
      const base = t === R.GOLD ? ['#b8901e', '#e9c13c', '#fff2a8'] : t === R.IRON ? ['#4a3530', '#7a4f40', '#c08060'] : ['#77777a', '#a4a4a8', '#d8d8dc'];
      for (let k = 0; k < 3; k++) {
        const cx = px + 8 + hash(x, y, k + 3) * 16, cy = py + 10 + hash(x, y, k + 5) * 14, r = 5 + hash(x, y, k + 7) * 4;
        tctx.fillStyle = base[0]; poly(tctx, cx, cy + 1, r + 1);
        tctx.fillStyle = base[1]; poly(tctx, cx, cy, r);
        tctx.fillStyle = base[2]; tctx.fillRect(cx - r * 0.4, cy - r * 0.5, 2, 2);
      }
    } else if (t === R.BERRY) {
      tctx.fillStyle = '#2f6b2a'; circle(tctx, px + 16, py + 17, 10);
      tctx.fillStyle = '#3d8a35'; circle(tctx, px + 13, py + 14, 6);
      tctx.fillStyle = '#d0263a';
      for (let k = 0; k < 6; k++) circle(tctx, px + 9 + hash(x, y, k + 11) * 14, py + 10 + hash(x, y, k + 21) * 14, 1.8);
    }
  }

  // road tile: gravel bed with cobbles, joined to neighbouring road tiles
  function drawRoad(map, x, y, px, py) {
    const at = (dx, dy) => { const nx = x + dx, ny = y + dy; return nx >= 0 && ny >= 0 && nx < MAP_W && ny < MAP_H && map.road[ny * MAP_W + nx]; };
    const c = TILE / 2, w = 11, e = 3;
    const parts = [[c - w, c - w, 2 * w, 2 * w]];
    if (at(0, -1)) parts.push([c - w, 0, 2 * w, c]);
    if (at(0, 1)) parts.push([c - w, c, 2 * w, c]);
    if (at(-1, 0)) parts.push([0, c - w, c, 2 * w]);
    if (at(1, 0)) parts.push([c, c - w, c, 2 * w]);
    tctx.fillStyle = '#7d6a4c'; for (const [a, b, ww, hh] of parts) tctx.fillRect(px + a, py + b, ww, hh);
    // lighter surface, inset except where it runs on into the next tile
    const inset = (lo, len) => [lo === 0 ? 0 : lo + e / 2, (lo + len >= TILE ? TILE : lo + len - e / 2) - (lo === 0 ? 0 : lo + e / 2)];
    tctx.fillStyle = '#b9a47c';
    for (const [a, b, ww, hh] of parts) { const [x0, wx] = inset(a, ww), [y0, hy] = inset(b, hh); tctx.fillRect(px + x0, py + y0, wx, hy); }
    tctx.fillStyle = 'rgba(90,72,48,0.45)';
    for (let k = 0; k < 7; k++) { const a = hash(x, y, k + 51), b = hash(x, y, k + 61); const cx = px + c - w + 3 + a * (2 * w - 6), cy = py + c - w + 3 + b * (2 * w - 6); tctx.fillRect(cx, cy, 3, 2); }
  }

  function rebuildTerrain(state) {
    wearDirty = true;
    for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) drawTile(state.map, x, y);
    rebuildMiniBase(state);
  }

  // each worn tile adds a soft round blob (gaussian falloff from its centre); neighbouring blobs join into a path
  const WK = [];                                   // weights: [subpixel][3x3 neighbour]
  for (let sy = 0; sy < WS; sy++) for (let sx = 0; sx < WS; sx++) {
    const k = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const ox = (sx + 0.5) / WS - 0.5 - dx, oy = (sy + 0.5) / WS - 0.5 - dy;
      k.push(Math.exp(-(ox * ox + oy * oy) / (2 * 0.5 * 0.5)));
    }
    WK.push(k);
  }
  function updateWearImage(state) {
    const w = state.map.wear, d = wearImg.data, row = MAP_W * WS;
    const A = new Float32Array(MAP_W * MAP_H);
    for (let i = 0; i < A.length; i++) { const lv = wearLevel(w[i]); A[i] = lv >= 2 ? Math.min(0.62, (lv - 1) * 0.11) : 0; }
    for (let ty = 0; ty < MAP_H; ty++) for (let tx = 0; tx < MAP_W; tx++) {
      let any = false;
      for (let dy = -1; dy <= 1 && !any; dy++) for (let dx = -1; dx <= 1; dx++) { const x = tx + dx, y = ty + dy; if (x >= 0 && y >= 0 && x < MAP_W && y < MAP_H && A[y * MAP_W + x]) { any = true; break; } }
      for (let sy = 0; sy < WS; sy++) for (let sx = 0; sx < WS; sx++) {
        const px = tx * WS + sx, py = ty * WS + sy, o = (py * row + px) * 4;
        if (!any) { d[o + 3] = 0; continue; }
        const k = WK[sy * WS + sx];
        let a = 0, j = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++, j++) {
          const x = tx + dx, y = ty + dy;
          if (x >= 0 && y >= 0 && x < MAP_W && y < MAP_H) a = Math.max(a, A[y * MAP_W + x] * k[j]);
        }
        const n = hash(px, py, 7);                     // grain
        d[o] = 146 - n * 22; d[o + 1] = 114 - n * 18; d[o + 2] = 74 - n * 12;
        d[o + 3] = Math.min(255, a * (0.8 + n * 0.4) * 255 * 1.15);
      }
    }
    wctx.putImageData(wearImg, 0, 0);
    wearDirty = false;
  }

  function refreshDirty(state) {
    if (!state.dirtyTiles.length) return;
    wearDirty = true;
    for (const i of state.dirtyTiles) drawTile(state.map, i % MAP_W, (i / MAP_W) | 0);
    state.dirtyTiles.length = 0;
    rebuildMiniBase(state);
  }

  function rebuildMiniBase(state) {
    const m = state.map, d = miniImg.data;
    for (let i = 0; i < MAP_W * MAP_H; i++) {
      let c = [104, 142, 70];
      if (m.terrain[i] === 1) c = [60, 110, 160];
      else if (m.res[i] === R.TREE) c = [40, 85, 35];
      else if (m.res[i] === R.GOLD) c = [235, 195, 60];
      else if (m.res[i] === R.STONE) c = [170, 170, 175];
      else if (m.res[i] === R.BERRY) c = [190, 50, 70];
      else if (m.res[i] === R.IRON) c = [130, 80, 65];
      else if (m.road && m.road[i]) c = [190, 170, 125];
      d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = 255;
    }
    mbctx.putImageData(miniImg, 0, 0);
  }

  function updateFogImage(state) {
    const d = fogImg.data;
    for (let i = 0; i < MAP_W * MAP_H; i++) {
      d[i * 4] = 8; d[i * 4 + 1] = 10; d[i * 4 + 2] = 14;
      d[i * 4 + 3] = state.visible[i] ? 0 : state.explored[i] ? 120 : 255;
    }
    fctx.putImageData(fogImg, 0, 0);
  }

  // ---- main draw ----
  // true if the canvas' on-screen size no longer matches its drawing buffer
  const sizeChanged = () => canvas.clientWidth !== W || canvas.clientHeight !== H || Math.min(window.devicePixelRatio || 1, 2) !== dpr;

  function draw(state, cam, ui, now) {
    curState = state;
    if (sizeChanged()) resize();
    refreshDirty(state);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0b0d12'; ctx.fillRect(0, 0, W, H);
    const z = cam.z;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, -cam.x * dpr * z, -cam.y * dpr * z);
    ctx.imageSmoothingEnabled = z < 1;
    const vw = W / z, vh = H / z;
    const sx = Math.max(0, cam.x), sy = Math.max(0, cam.y);
    const sw = Math.min(terrain.width - sx, vw + 2), sh = Math.min(terrain.height - sy, vh + 2);
    if (sw > 0 && sh > 0) ctx.drawImage(terrain, sx, sy, sw, sh, sx, sy, sw, sh);
    if (wearDirty && now - (wearAt || 0) > 500) { wearAt = now; updateWearImage(state); }
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(wearCv, 0, 0, MAP_W * WS, MAP_H * WS, 0, 0, MAP_W * TILE, MAP_H * TILE);
    const inView = (x, y, m = 64) => x > cam.x - m && y > cam.y - m && x < cam.x + vw + m && y < cam.y + vh + m;

    const sel = ui.selected;
    for (const f of state.fx || []) if (f.k === 'scorch' && inView(f.x * TILE, f.y * TILE)) scorch(ctx, f);
    // buildings (farms first so they sit under everything)
    const bs = state.ents.filter(e => e.kind === 'b' && isVisibleTo0(state, e));
    bs.sort((a, b) => (a.type === 'farm' ? -1 : 0) - (b.type === 'farm' ? -1 : 0) || (a.ty + a.size) - (b.ty + b.size));
    for (const b of bs) {
      if (!inView(b.tx * TILE, b.ty * TILE, 128)) continue;
      if (sel.has(b.id)) selRing(ctx, (b.tx + b.size / 2) * TILE, (b.ty + b.size) * TILE - 4, b.size * TILE * 0.6, b.size * TILE * 0.22);
      drawBuilding(ctx, b, now);
    }
    // units, sorted by y
    const us = state.ents.filter(e => e.kind === 'u' && isVisibleTo0(state, e) && inView(e.x * TILE, e.y * TILE));
    us.sort((a, b) => a.y - b.y);
    for (const u of us) {
      if (sel.has(u.id)) selRing(ctx, u.x * TILE, u.y * TILE + 2, 11, 5);
      drawUnit(ctx, u, now, jobOf(state, u));
    }
    // chimney smoke (working workshops, townhouses, town centers)
    for (const b of bs) {
      if (!b.done || !inView(b.tx * TILE, b.ty * TILE, 128)) continue;
      const src = smokeSource(b);
      if (src) smoke(ctx, src[0], src[1], now, b.id);
    }
    // supply routes: for the selected building (both directions), candidates while editing routes
    drawRoutes(ctx, state, ui, now);
    // chapel service radius while a chapel is selected or being placed
    for (const id of sel) { const b = state.byId.get(id); if (b && b.type === 'chapel') serviceRing(ctx, b.tx + b.size / 2, b.ty + b.size / 2, BUILDINGS.chapel.service); }
    if (ui.placing === 'chapel' && ui.ghost) serviceRing(ctx, ui.ghost.tx + 1, ui.ghost.ty + 1, BUILDINGS.chapel.service);
    // carts
    for (const c of state.carts || []) {
      if (c.owner !== (state.viewer || 0) && !state.visible[Math.floor(c.y) * MAP_W + Math.floor(c.x)]) continue;
      if (!inView(c.x * TILE, c.y * TILE)) continue;
      drawCart(ctx, c, now);
    }
    // spells: fireballs, explosions, heal sparkles
    for (const p of state.projectiles) if (p.fire) fireball(ctx, p, now);
    for (const f of state.fx || []) if (f.k !== 'scorch' && inView(f.x * TILE, f.y * TILE)) spellFx(ctx, f);
    // projectiles
    ctx.strokeStyle = '#3a2a18'; ctx.lineWidth = 1.5;
    for (const p of state.projectiles) {
      if (p.fire) continue;
      const t = state.byId.get(p.tid); if (!t) continue;
      const [tx, ty] = centerOf(t);
      const a = Math.atan2(ty - p.y, tx - p.x);
      const x = p.x * TILE, y = p.y * TILE - 10;
      ctx.beginPath(); ctx.moveTo(x - Math.cos(a) * 7, y - Math.sin(a) * 7); ctx.lineTo(x, y); ctx.stroke();
    }
    // fog (soft, via bilinear upscaling of a 1px-per-tile canvas)
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(fog, 0, 0, MAP_W, MAP_H, 0, 0, MAP_W * TILE, MAP_H * TILE);
    drawTerritory(ctx, state, cam, vw, vh, !!ui.placing || ui.mode === 'road' || ui.mode === 'wall'); // on top of the fog so the border stays readable
    roadOrders(ctx, state);
    if (ui.mode === 'road' && ui.road) roadPreview(ctx, state, ui.road, now);
    if (ui.mode === 'wall' && ui.wall) wallPreview(ctx, state, ui.wall, now);
    for (const id of sel) { const b = state.byId.get(id); if (b && b.kind === 'b' && BUILDINGS[b.type].gate) gatePosts(ctx, state, b, now); }
    ctx.fillStyle = '#0b0d12'; // map border
    // health bars (above fog for own and visible)
    for (const e of [...bs, ...us]) {
      const hp = maxHp(e);
      if (!(sel.has(e.id) || e.hp < hp) || (e.kind === 'b' && !e.done && !sel.has(e.id))) continue;
      if (e.kind === 'b' && BUILDINGS[e.type].special) continue;
      const [cx, cy] = e.kind === 'u' ? [e.x * TILE, e.y * TILE - 22 - (e.onWall ? 8 : 0)] : [(e.tx + e.size / 2) * TILE, e.ty * TILE - (e.type === 'tower' ? 26 : 6)];
      const w = e.kind === 'u' ? 18 : e.size * 18;
      bar(ctx, cx - w / 2, cy, w, 3, e.hp / hp, e.owner === (state.viewer || 0) ? '#5fd35f' : '#e0503c');
    }
    // unclaimed buildings and special sites: flag, guards, claim progress
    for (const b of bs) {
      const special = BUILDINGS[b.type].special;
      if (b.owner >= 0 && !special) continue;
      const top = b.ty * TILE - (b.type === 'magicschool' ? 34 : b.type === 'castle' ? 22 : 12);
      if (b.type === 'castle' && b.owner < 0 && guardsOf(state, b).length) bubble(ctx, (b.tx + b.size / 2) * TILE, top, '⚔️', now);
      else if (b.owner < 0) bubble(ctx, (b.tx + b.size / 2) * TILE, top, '🏳️', now);
      if (b.claim) bar(ctx, b.tx * TILE + 4, b.ty * TILE + 3, b.size * TILE - 8, 4, b.claim.t / claimTime(b), PLAYER_COLORS[b.claim.p]);
    }
    // status bubbles (own houses and production buildings)
    for (const b of bs) {
      if (b.owner !== (state.viewer || 0) || !b.done) continue;
      const icon = b.demolishing ? '🔨' : b.type === 'house' ? houseBubble(state, b) : BUILDINGS[b.type].prod ? prodBubble(b)
        : b.type === 'tradeport' ? { notrader: '👷', nogold: RES_ICON.gold }[portStatus(state, b)] : b.type === 'masonyard' && yardStatus(state, b) === 'nomason' ? '👷' : null;
      if (b.upgrade) bar(ctx, b.tx * TILE + 3, b.ty * TILE + 2, TILE - 6, 3, b.upgrade.t, '#c8c8d0');
      if (b.demolishing) bar(ctx, b.tx * TILE + 4, b.ty * TILE + 3, b.size * TILE - 8, 4, 1 - b.demoT / demolishTime(b), '#e08a2c');
      if (icon) bubble(ctx, (b.tx + b.size / 2) * TILE, b.ty * TILE - 12, icon, now);
    }
    // construction progress
    for (const b of bs) if (!b.done) bar(ctx, (b.tx + b.size / 2) * TILE - b.size * 9, b.ty * TILE - 6, b.size * 18, 3, b.progress, '#f0c040');
    // rally point
    for (const id of sel) {
      const b = state.byId.get(id);
      if (b && b.kind === 'b' && b.rally) flag(ctx, b.rally.x * TILE, b.rally.y * TILE);
    }
    // placement ghost
    if (ui.placing === 'tower' && ui.ghost) towerReach(ctx, state, ui.ghost);
    if (ui.placing === 'fishery' && ui.ghost) fishRadius(ctx, state, { tx: ui.ghost.tx, ty: ui.ghost.ty, size: 2 });
    for (const id of sel) { const b = state.byId.get(id); if (b && b.type === 'fishery') fishRadius(ctx, state, b); }
    if (ui.placing && ui.ghost && BUILDINGS[ui.placing].gather) workRadius(ctx, state, { type: ui.placing, tx: ui.ghost.tx, ty: ui.ghost.ty, size: BUILDINGS[ui.placing].size });
    for (const id of sel) { const b = state.byId.get(id); if (b && b.kind === 'b' && BUILDINGS[b.type].gather) workRadius(ctx, state, b); }
    if (ui.placing && ui.ghost) {
      const def = BUILDINGS[ui.placing];
      ctx.globalAlpha = 0.55;
      drawBuilding(ctx, { type: ui.placing, owner: 0, tx: ui.ghost.tx, ty: ui.ghost.ty, size: def.size, done: true, progress: 1 }, now);
      ctx.globalAlpha = 1;
      ctx.fillStyle = ui.ghost.ok ? 'rgba(80,220,80,0.25)' : 'rgba(230,60,60,0.35)';
      ctx.fillRect(ui.ghost.tx * TILE, ui.ghost.ty * TILE, def.size * TILE, def.size * TILE);
      ctx.strokeStyle = ui.ghost.ok ? '#6f6' : '#f66'; ctx.lineWidth = 2;
      ctx.strokeRect(ui.ghost.tx * TILE, ui.ghost.ty * TILE, def.size * TILE, def.size * TILE);
    }
    // move marker
    if (ui.marker && now - ui.marker.t < 600) {
      const k = (now - ui.marker.t) / 600;
      ctx.strokeStyle = ui.marker.color; ctx.lineWidth = 2; ctx.globalAlpha = 1 - k;
      ctx.beginPath(); ctx.ellipse(ui.marker.x * TILE, ui.marker.y * TILE, 10 * (1 - k * 0.5), 5 * (1 - k * 0.5), 0, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // warm late-afternoon light
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!warm || warm.h !== H) { warm = ctx.createLinearGradient(0, 0, 0, H); warm.addColorStop(0, 'rgba(255,200,120,0.10)'); warm.addColorStop(1, 'rgba(255,170,90,0.04)'); warm.h = H; }
    ctx.fillStyle = warm; ctx.fillRect(0, 0, W, H);
    // box selection (screen space)
    if (ui.box) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.fillStyle = 'rgba(255,255,255,0.1)';
      const { x0, y0, x1, y1 } = ui.box;
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    }
  }

  function drawMinimap(state, cam, alert) {
    updateFogImage(state);
    const s = mini.width / MAP_W;
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.imageSmoothingEnabled = false;
    mctx.drawImage(miniBase, 0, 0, mini.width, mini.height);
    for (const e of state.ents) {
      if (!isVisibleTo0(state, e)) continue;
      mctx.fillStyle = PLAYER_COLORS[e.owner];
      if (e.kind === 'b') mctx.fillRect(e.tx * s, e.ty * s, e.size * s, e.size * s);
      else mctx.fillRect(e.x * s - s, e.y * s - s, s * 2, s * 2);
    }
    mctx.imageSmoothingEnabled = true;
    mctx.drawImage(fog, 0, 0, mini.width, mini.height);
    mctx.strokeStyle = '#fff'; mctx.lineWidth = Math.max(1, dpr);
    mctx.strokeRect(cam.x / TILE * s, cam.y / TILE * s, W / cam.z / TILE * s, H / cam.z / TILE * s);
    if (alert) {
      mctx.strokeStyle = '#ff3b30'; mctx.lineWidth = 2 * dpr;
      mctx.beginPath(); mctx.arc(alert.x * s, alert.y * s, 6 * dpr, 0, Math.PI * 2); mctx.stroke();
    }
  }

  return { resize, draw, drawMinimap, rebuildTerrain, get size() { return { W, H }; } };
}

const NEED_ICON = { food: '🍖', bread: '🍞', protein: '🐟', cloth: '👕', chapel: '⛪', wood: '🪵', tools: '🛠️' };
function houseBubble(state, b) {
  const miss = houseInfo(state, b).needs.find(n => !n.ok);
  if (miss) return NEED_ICON[miss.need];
  if (b.upT > 0) return '⬆️';
  return null;
}
// Supply chain arrows for the selected building:
//   yellow = supply route between buildings, white = delivery to a storehouse,
//   blue = inputs its cart fetches from a storehouse. A selected storehouse shows all deliveries to it.
const FLOW = { route: '255,220,120', store: '240,240,240', fetch: '140,190,255' };
function drawRoutes(c, state, ui, now) {
  const editing = ui.mode === 'routes' && state.byId.get(ui.routeFor);
  const arrows = []; // [from, to, kind]
  if (editing) {
    const linked = new Set(linkedSuppliers(state, editing).map(e => e.id));
    for (const s of supplierCandidates(state, editing)) {
      // highlight candidates
      c.strokeStyle = linked.has(s.id) ? 'rgba(255,220,120,0.95)' : 'rgba(255,255,255,0.75)';
      c.lineWidth = 2; c.setLineDash(linked.has(s.id) ? [] : [5, 4]);
      c.strokeRect(s.tx * TILE + 1, s.ty * TILE + 1, s.size * TILE - 2, s.size * TILE - 2);
      c.setLineDash([]);
      if (linked.has(s.id)) arrows.push([s, editing, 'route']);
    }
    c.strokeStyle = 'rgba(255,220,120,0.5)'; c.lineWidth = 1.5; c.setLineDash([3, 5]);
    c.beginPath(); c.arc((editing.tx + editing.size / 2) * TILE, (editing.ty + editing.size / 2) * TILE, 12 * TILE, 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
  } else {
    for (const id of ui.selected) {
      const b = state.byId.get(id);
      // a selected watchman / tower shows its patrol routes
      const t = b && b.kind === 'u' && b.task && (b.task.k === 'patrol' ? b.task : b.task.resume && b.task.resume.k === 'patrol' ? b.task.resume : null);
      if (t) patrolLine(c, state, t.a, t.b, now);
      if (b && b.type === 'tower') for (const cor of Object.values(state.corridors || {})) if (cor.a === b.id || cor.b === b.id) patrolLine(c, state, cor.a, cor.b, now);
      if (!b || b.kind !== 'b' || !b.done) continue;
      if (b.type === 'storehouse' || b.type === 'towncenter') {
        // everything delivered here (buildings without a route whose nearest store this is)
        for (const e of state.ents) {
          if (e.kind !== 'b' || e.owner !== b.owner || !e.done || e.dead || !outputOf(e)) continue;
          if (routesOf(e).some(rid => state.byId.get(rid)) || nearestStore(state, e) !== b) continue;
          arrows.push([e, b, 'store']);
        }
        continue;
      }
      // incoming: linked suppliers; inputs nobody supplies come from the storehouse
      const sup = linkedSuppliers(state, b);
      for (const s of sup) arrows.push([s, b, 'route']);
      const store = nearestStore(state, b);
      const supplied = new Set(sup.map(outputOf));
      if (store && inputsOf(b.type).some(g => !supplied.has(g))) arrows.push([store, b, 'fetch']);
      // outgoing: linked receivers, otherwise the storehouse
      const out = outputOf(b);
      const recv = routesOf(b).map(rid => state.byId.get(rid)).filter(r => r && !r.dead);
      for (const r of recv) arrows.push([b, r, 'route']);
      if (out && !recv.length && store) arrows.push([b, store, 'store']);
    }
  }
  for (const [a, b, kind] of arrows) flowArrow(c, a, b, FLOW[kind], now);
}

// curved, animated arrow from building a to building b (curved so parallel routes don't overlap)
function flowArrow(c, a, b, rgb, now) {
  const ax = (a.tx + a.size / 2) * TILE, ay = (a.ty + a.size / 2) * TILE, bx = (b.tx + b.size / 2) * TILE, by = (b.ty + b.size / 2) * TILE;
  const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
  if (len < 1) return;
  const bend = Math.min(0.35 * len, 60) * ((a.id + b.id) % 2 ? 1 : -1) * 0.5;
  const mx = (ax + bx) / 2 - dy / len * bend, my = (ay + by) / 2 + dx / len * bend;   // control point
  const end = Math.min(18, b.size * TILE * 0.45);
  const ang = Math.atan2(by - my, bx - mx);
  const ex = bx - Math.cos(ang) * end, ey = by - Math.sin(ang) * end;
  c.strokeStyle = `rgba(${rgb},0.9)`; c.lineWidth = 3; c.setLineDash([10, 6]); c.lineDashOffset = -now / 40;
  c.beginPath(); c.moveTo(ax, ay); c.quadraticCurveTo(mx, my, ex, ey); c.stroke();
  c.setLineDash([]); c.lineDashOffset = 0;
  c.fillStyle = `rgba(${rgb},0.95)`;
  c.beginPath(); c.moveTo(ex + Math.cos(ang) * 8, ey + Math.sin(ang) * 8); c.lineTo(ex + Math.cos(ang + 2.5) * 8, ey + Math.sin(ang + 2.5) * 8); c.lineTo(ex + Math.cos(ang - 2.5) * 8, ey + Math.sin(ang - 2.5) * 8); c.fill();
}
// While placing a Watch Tower: patrol range (20 tiles) and lines to the other towers –
// green = a patrol between them is possible, red = too far.
export function towersInReach(state, gx, gy) {
  return state.ents.filter(e => e.type === 'tower' && e.owner === (state.viewer || 0) && !e.dead)
    .map(t => ({ t, d: Math.hypot(t.tx - gx, t.ty - gy) }));
}
function towerReach(c, state, g) {
  const cx = (g.tx + 0.5) * TILE, cy = (g.ty + 0.5) * TILE;
  c.strokeStyle = 'rgba(150,200,255,0.8)'; c.lineWidth = 2; c.setLineDash([6, 6]);
  c.beginPath(); c.arc(cx, cy, 20 * TILE, 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
  for (const { t, d } of towersInReach(state, g.tx, g.ty)) {
    if (d > 32) continue;
    const ok = d <= 20;
    c.strokeStyle = ok ? 'rgba(110,230,110,0.95)' : 'rgba(240,90,70,0.8)'; c.lineWidth = 3; c.setLineDash(ok ? [] : [4, 6]);
    c.beginPath(); c.moveTo(cx, cy); c.lineTo((t.tx + 0.5) * TILE, (t.ty + 0.5) * TILE); c.stroke(); c.setLineDash([]);
    c.fillStyle = ok ? 'rgba(110,230,110,0.95)' : 'rgba(240,90,70,0.9)';
    c.font = 'bold 12px -apple-system, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(`${Math.round(d)}`, (cx + (t.tx + 0.5) * TILE) / 2, (cy + (t.ty + 0.5) * TILE) / 2 - 8);
  }
}
// Work radius of a lumberjack hut / mine, with the resource tiles inside it highlighted.
function workRadius(c, state, b) {
  const g = BUILDINGS[b.type].gather;
  const cx = b.tx + b.size / 2, cy = b.ty + b.size / 2;
  c.strokeStyle = 'rgba(255,235,160,0.9)'; c.lineWidth = 2; c.setLineDash([6, 5]);
  c.beginPath(); c.arc(cx * TILE, cy * TILE, g.radius * TILE, 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
  c.fillStyle = 'rgba(255,235,160,0.08)'; c.fill();
  c.strokeStyle = 'rgba(255,235,160,0.95)'; c.lineWidth = 1.5;
  for (let y = Math.floor(cy - g.radius); y <= cy + g.radius; y++) for (let x = Math.floor(cx - g.radius); x <= cx + g.radius; x++) {
    if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) continue;
    if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) > g.radius || !g.codes.includes(state.map.res[y * MAP_W + x]) || !state.explored[y * MAP_W + x]) continue;
    c.strokeRect(x * TILE + 2, y * TILE + 2, TILE - 4, TILE - 4);
  }
}
// ordered road tiles: dashed outline, filling up while a villager paves them
function roadOrders(c, state) {
  const jobs = state.roadJobs;
  if (!jobs || !jobs.length) return;
  c.setLineDash([4, 3]); c.lineWidth = 1.5;
  for (const j of jobs) {
    if (j.owner !== (state.viewer || 0)) continue;
    const x = (j.i % MAP_W) * TILE, y = ((j.i / MAP_W) | 0) * TILE;
    c.fillStyle = 'rgba(185,164,124,0.35)'; c.fillRect(x + 5, y + 5, TILE - 10, TILE - 10);
    if (j.t > 0) { c.fillStyle = 'rgba(185,164,124,0.9)'; c.fillRect(x + 5, y + 5, (TILE - 10) * Math.min(1, j.t / BUILD_ROAD_TIME), TILE - 10); }
    c.strokeStyle = 'rgba(255,240,200,0.8)'; c.strokeRect(x + 5, y + 5, TILE - 10, TILE - 10);
  }
  c.setLineDash([]);
}
// road tool: planned tiles (new = bright, existing road = faint) and the start marker
function roadPreview(c, state, r, now) {
  if (r.plan && r.plan.tiles) for (const [x, y] of r.plan.tiles) {
    const old = state.map.road[y * MAP_W + x];
    c.fillStyle = old ? 'rgba(255,255,255,0.15)' : `rgba(255,236,170,${0.45 + 0.15 * Math.sin(now / 250)})`;
    c.fillRect(x * TILE + 2, y * TILE + 2, TILE - 4, TILE - 4);
  }
  if (r.a) {
    c.strokeStyle = '#fff'; c.lineWidth = 2.5;
    c.strokeRect(r.a[0] * TILE + 1.5, r.a[1] * TILE + 1.5, TILE - 3, TILE - 3);
  }
}
// fishery reach: circle + water tiles shaded by how much fish they hold
function fishRadius(c, state, b) {
  const R = BUILDINGS.fishery.fish.radius, cx = b.tx + b.size / 2, cy = b.ty + b.size / 2;
  c.strokeStyle = 'rgba(170,220,255,0.9)'; c.lineWidth = 2; c.setLineDash([6, 5]);
  c.beginPath(); c.arc(cx * TILE, cy * TILE, R * TILE, 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
  for (let y = Math.floor(cy - R); y <= cy + R; y++) for (let x = Math.floor(cx - R); x <= cx + R; x++) {
    if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) continue;
    const i = y * MAP_W + x;
    if (state.map.terrain[i] !== 1 || Math.hypot(x + 0.5 - cx, y + 0.5 - cy) > R) continue;
    const f = (state.map.fish ? state.map.fish[i] : 20) / 20;
    c.fillStyle = `rgba(${Math.round(255 * (1 - f))},${Math.round(200 * f + 40)},255,0.35)`;
    c.fillRect(x * TILE + 3, y * TILE + 3, TILE - 6, TILE - 6);
  }
}
function patrolLine(c, state, aId, bId, now) {
  const a = state.byId.get(aId), b = state.byId.get(bId);
  if (!a || !b) return;
  c.strokeStyle = 'rgba(150,200,255,0.9)'; c.lineWidth = 2.5; c.setLineDash([4, 6]); c.lineDashOffset = -now / 60;
  c.beginPath(); c.moveTo((a.tx + 0.5) * TILE, (a.ty + 0.5) * TILE); c.lineTo((b.tx + 0.5) * TILE, (b.ty + 0.5) * TILE); c.stroke();
  c.setLineDash([]); c.lineDashOffset = 0;
}
function smokeSource(b) {
  const x = b.tx * TILE, y = b.ty * TILE, s = b.size * TILE;
  if (b.type === 'bakery' && b.status === 'working') return [x + s - 12.5, y + 4];
  if (b.type === 'toolmaker' && b.status === 'working') return [x + s / 2, y + 8];
  if (b.type === 'house' && b.tier === 2) return [x + s - 11.5, y - 4];
  if (b.type === 'towncenter') return [x + s * 0.25, y + s * 0.35];
  return null;
}
function smoke(c, x, y, now, seed) {
  for (let k = 0; k < 4; k++) {
    const ph = ((now / 2600) + k / 4 + (seed % 7) / 7) % 1;
    c.fillStyle = `rgba(220,220,225,${0.45 * (1 - ph)})`;
    circle(c, x + Math.sin(ph * 4 + seed) * 3 + ph * 6, y - ph * 26, 2.5 + ph * 5);
  }
}
function serviceRing(c, cx, cy, r) {
  c.strokeStyle = 'rgba(255,230,150,0.8)'; c.lineWidth = 2; c.setLineDash([4, 4]);
  c.beginPath(); c.arc(cx * TILE, cy * TILE, r * TILE, 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
  c.fillStyle = 'rgba(255,230,150,0.07)'; c.fill();
}
function prodBubble(b) {
  return { noworker: '👷', nostore: '📦', full: '⏸️', nores: '🚫', nofish: '🐟', noinput: b.missing && RES_ICON[b.missing[0]] }[b.status] || null;
}
function drawCart(c, cart, now) {
  const x = cart.x * TILE, y = cart.y * TILE;
  const col = PLAYER_COLORS[cart.owner];
  c.save(); c.translate(x, y); c.scale(cart.face || 1, 1);
  c.fillStyle = 'rgba(0,0,0,0.25)'; ellipse(c, 0, 2, 9, 3);
  c.fillStyle = '#8a5a2b'; c.fillRect(-8, -9, 13, 7);
  c.fillStyle = shade(col, 0.9); c.fillRect(-8, -10, 13, 2);
  c.strokeStyle = '#3a2a18'; c.lineWidth = 1.5;
  const a = now / 150;
  for (const wx of [-5, 3]) { c.beginPath(); c.arc(wx, -1, 3, 0, Math.PI * 2); c.stroke(); c.beginPath(); c.moveTo(wx + Math.cos(a) * 3, -1 + Math.sin(a) * 3); c.lineTo(wx - Math.cos(a) * 3, -1 - Math.sin(a) * 3); c.stroke(); }
  c.fillStyle = '#6b4a2b'; c.fillRect(5, -6, 6, 1.5); // shaft
  c.restore();
  if (cart.n > 0) {
    c.font = '9px -apple-system, "Apple Color Emoji", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    iconText(c, RES_ICON[cart.good] || '', x - 1, y - 14, 4);
  }
}
// fillText for icons, with our own gold coin in place of 🪙 (silver on iOS)
function iconText(c, s, x, y, r) {
  if (s !== RES_ICON.gold) { c.fillText(s, x, y); return; }
  const g = c.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r);
  g.addColorStop(0, '#fff6b0'); g.addColorStop(0.35, '#ffd23a'); g.addColorStop(0.75, '#e3a312'); g.addColorStop(1, '#a86a00');
  c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
  c.strokeStyle = '#b77a06'; c.lineWidth = Math.max(0.7, r * 0.18); c.beginPath(); c.arc(x, y, r * 0.68, 0, Math.PI * 2); c.stroke();
}
function bubble(c, x, y, icon, now) {
  const bob = Math.sin(now / 300 + x) * 1.5;
  c.fillStyle = 'rgba(255,255,255,0.92)';
  c.beginPath(); c.arc(x, y + bob, 9, 0, Math.PI * 2); c.fill();
  c.beginPath(); c.moveTo(x - 3, y + 7 + bob); c.lineTo(x, y + 12 + bob); c.lineTo(x + 3, y + 7 + bob); c.fill();
  c.font = '11px -apple-system, "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
  c.textAlign = 'center'; c.textBaseline = 'middle';
  iconText(c, icon, x, y + bob + 0.5, 5);
}

// Territory: tinted while placing a building, dashed border in the owner's colour (explored tiles only).
function drawTerritory(c, state, cam, vw, vh, tint) {
  const t = state.territory;
  if (!t) return;
  const x0 = Math.max(0, Math.floor(cam.x / TILE) - 1), x1 = Math.min(MAP_W - 1, Math.ceil((cam.x + vw) / TILE) + 1);
  const y0 = Math.max(0, Math.floor(cam.y / TILE) - 1), y1 = Math.min(MAP_H - 1, Math.ceil((cam.y + vh) / TILE) + 1);
  for (let p = 0; p < 2; p++) {
    c.beginPath();
    if (tint) c.fillStyle = p === 0 ? 'rgba(80,140,255,0.18)' : 'rgba(230,80,60,0.14)';
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * MAP_W + x;
      if (t[i] !== p || !state.explored[i]) continue;
      if (tint) c.fillRect(x * TILE, y * TILE, TILE, TILE);
      const px = x * TILE, py = y * TILE;
      if (x === 0 || t[i - 1] !== p) { c.moveTo(px, py); c.lineTo(px, py + TILE); }
      if (x === MAP_W - 1 || t[i + 1] !== p) { c.moveTo(px + TILE, py); c.lineTo(px + TILE, py + TILE); }
      if (y === 0 || t[i - MAP_W] !== p) { c.moveTo(px, py); c.lineTo(px + TILE, py); }
      if (y === MAP_H - 1 || t[i + MAP_W] !== p) { c.moveTo(px, py + TILE); c.lineTo(px + TILE, py + TILE); }
    }
    c.strokeStyle = p === 0 ? 'rgba(90,150,255,0.95)' : 'rgba(240,80,60,0.9)';
    c.lineWidth = 2.5; c.setLineDash([7, 5]);
    c.stroke();
    c.setLineDash([]);
  }
}

// ---------- drawing helpers ----------

function circle(c, x, y, r) { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); }
function ellipse(c, x, y, rx, ry) { c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); c.fill(); }
function poly(c, x, y, r) {
  c.beginPath();
  for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2 + 0.3; c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r * 0.8); }
  c.closePath(); c.fill();
}
function bar(c, x, y, w, h, f, col) {
  c.fillStyle = 'rgba(0,0,0,0.6)'; c.fillRect(x - 1, y - 1, w + 2, h + 2);
  c.fillStyle = col; c.fillRect(x, y, w * Math.max(0, Math.min(1, f)), h);
}
function selRing(c, x, y, rx, ry) {
  c.strokeStyle = '#ffffff'; c.lineWidth = 1.5;
  c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); c.stroke();
}
function flag(c, x, y) {
  c.strokeStyle = '#333'; c.lineWidth = 1.5;
  c.beginPath(); c.moveTo(x, y); c.lineTo(x, y - 16); c.stroke();
  c.fillStyle = PLAYER_COLORS[0]; c.beginPath(); c.moveTo(x, y - 16); c.lineTo(x + 10, y - 12); c.lineTo(x, y - 8); c.fill();
}
function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const ch = s => Math.max(0, Math.min(255, Math.round(((n >> s) & 255) * f)));
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

// Work clothes: hat style, apron colour, tool
const DRESS = {
  none:     { hat: 'straw', tool: 'hammer' },
  Farmer:   { hat: 'wide', tool: 'scythe' },
  Logger:   { hat: 'redcap', tool: 'axe', toolAlways: true, apron: '#6d4b2a' },
  Miner:    { hat: 'helmet', tool: 'pick', toolAlways: true, apron: '#55504a' },
  Miller:   { hat: 'whitecap', tool: 'sack', apron: '#efe9dc' },
  Baker:    { hat: 'toque', tool: 'peel', apron: '#f4f0e6' },
  Smith:    { hat: 'dark', tool: 'hammer', apron: '#5a3d22' },
  Shepherd: { hat: 'greenhood', tool: 'crook', toolAlways: true },
  Fisher:   { hat: 'sou', tool: 'none', apron: '#d8b13a' },
  Butcher:  { hat: 'whitecap', tool: 'cleaver', apron: '#f0e8e8' },
  Weaver:   { hat: 'scarf', tool: 'none', apron: '#8e6aa8' },
  Trader:   { hat: 'dark', tool: 'sack', apron: '#2f5d8a' },
  Mason:    { hat: 'whitecap', tool: 'hammer', toolAlways: true, apron: '#9a9488' },
};
function drawHat(c, h) {
  switch (h) {
    case 'wide': c.fillStyle = '#e3c25a'; c.beginPath(); c.ellipse(0, -18.5, 6.5, 2, 0, 0, Math.PI * 2); c.fill(); c.beginPath(); c.arc(0, -19, 2.8, Math.PI, 0); c.fill(); break;
    case 'redcap': c.fillStyle = '#b8342c'; c.beginPath(); c.arc(0, -17.5, 3.8, Math.PI, 0); c.fill(); c.fillRect(-1, -22.5, 2, 2); break;
    case 'helmet': c.fillStyle = '#5b5e63'; c.beginPath(); c.arc(0, -17.5, 4.2, Math.PI, 0); c.fill(); c.fillStyle = '#ffd34d'; circle(c, 0, -20, 1.3); break;
    case 'whitecap': c.fillStyle = '#f4f1ea'; c.beginPath(); c.ellipse(0, -19, 4.4, 2.2, 0, 0, Math.PI * 2); c.fill(); break;
    case 'toque': c.fillStyle = '#ffffff'; c.fillRect(-3, -25, 6, 6); circle(c, 0, -25, 3.5); break;
    case 'dark': c.fillStyle = '#3a3330'; c.beginPath(); c.arc(0, -17.5, 3.8, Math.PI, 0); c.fill(); break;
    case 'greenhood': c.fillStyle = '#5a7d3a'; c.beginPath(); c.arc(0, -16.5, 4.6, Math.PI * 0.95, Math.PI * 2.05); c.fill(); break;
    case 'sou': c.fillStyle = '#e0b83a'; c.beginPath(); c.ellipse(0, -18.5, 5.5, 2, 0, 0, Math.PI * 2); c.fill(); c.beginPath(); c.arc(0, -19, 3, Math.PI, 0); c.fill(); break;
    case 'scarf': c.fillStyle = '#7a4a8a'; c.beginPath(); c.arc(0, -17, 4, Math.PI, 0); c.fill(); c.fillRect(2.5, -17, 2, 4); break;
    default: c.fillStyle = '#c9a25a'; c.beginPath(); c.ellipse(0, -18.5, 5, 1.8, 0, 0, Math.PI * 2); c.fill();
  }
}
function drawTool(c, t) {
  c.fillStyle = '#6b4a2b';
  switch (t) {
    case 'axe': c.fillRect(-0.75, -10, 1.5, 10); c.fillStyle = '#b9bec6'; c.beginPath(); c.moveTo(0.5, -10); c.lineTo(4.5, -11); c.lineTo(4.5, -6.5); c.lineTo(0.5, -7.5); c.fill(); break;
    case 'pick': c.fillRect(-0.75, -10, 1.5, 10); c.fillStyle = '#9aa0a8'; c.beginPath(); c.moveTo(-5, -9); c.quadraticCurveTo(0, -12.5, 5, -9); c.lineTo(5, -8); c.quadraticCurveTo(0, -11, -5, -8); c.fill(); break;
    case 'scythe': c.fillRect(-0.75, -12, 1.5, 12); c.strokeStyle = '#c9ced6'; c.lineWidth = 1.3; c.beginPath(); c.moveTo(0, -12); c.quadraticCurveTo(6, -12, 7, -8); c.stroke(); break;
    case 'crook': c.strokeStyle = '#7a5230'; c.lineWidth = 1.3; c.beginPath(); c.moveTo(0, 2); c.lineTo(0, -12); c.arc(2, -12, 2, Math.PI, 0); c.stroke(); break;
    case 'peel': c.fillRect(-0.6, -11, 1.2, 11); c.fillStyle = '#c49a5a'; c.fillRect(-2.5, -13, 5, 3); break;
    case 'cleaver': c.fillRect(-0.7, -6, 1.4, 6); c.fillStyle = '#c9ced6'; c.fillRect(-0.5, -11, 4, 5); break;
    case 'sack': c.fillStyle = '#e8dfca'; c.beginPath(); c.ellipse(0, -5, 3, 3.5, 0, 0, Math.PI * 2); c.fill(); break;
    case 'none': break;
    default: c.fillRect(-0.75, -9, 1.5, 9); c.fillStyle = '#9aa0a8'; c.fillRect(-2.5, -10, 5, 2.5);
  }
}

function drawUnit(c, u, now, job) {
  const def = UNITS[u.type];
  const col = PLAYER_COLORS[u.owner];
  const x = u.x * TILE, y = u.y * TILE - (u.onWall ? 8 : 0);
  const bob = u.moving ? Math.abs(Math.sin(now / 90 + u.id)) * 1.5 : 0;
  c.save();
  c.translate(x, y - bob);
  c.scale(u.face || 1, 1);
  if (u.boat) {
    // rowing boat
    c.fillStyle = '#6b4a2b'; c.beginPath(); c.moveTo(-11, -3); c.lineTo(11, -3); c.lineTo(8, 2); c.lineTo(-8, 2); c.closePath(); c.fill();
    c.fillStyle = '#8a5f37'; c.fillRect(-10, -4, 20, 1.5);
    c.strokeStyle = 'rgba(255,255,255,0.35)'; c.lineWidth = 1; c.beginPath(); c.moveTo(-13, 3); c.quadraticCurveTo(0, 6, 13, 3); c.stroke();
    if (u.working) { c.strokeStyle = '#3a2a18'; c.beginPath(); c.moveTo(4, -12); c.lineTo(14, -20); c.stroke(); c.strokeStyle = 'rgba(255,255,255,0.6)'; c.beginPath(); c.moveTo(14, -20); c.lineTo(15, -2); c.stroke(); }
  } else { c.fillStyle = 'rgba(0,0,0,0.28)'; ellipse(c, 0, bob + 1, 7, 3); }
  // legs
  c.fillStyle = '#3b3128';
  const step = u.moving ? Math.sin(now / 90 + u.id) * 2 : 0;
  if (!u.boat) { c.fillRect(-3 + step * 0.5, -4, 2, 5); c.fillRect(1 - step * 0.5, -4, 2, 5); }
  // body
  c.fillStyle = shade(col, u.type === 'villager' ? 1.0 : 0.85);
  c.beginPath(); c.roundRect(-5, -13, 10, 10, 3); c.fill();
  // head
  c.fillStyle = '#f1c9a0'; circle(c, 0, -16, 3.6);
  if (u.type === 'swordsman') {
    c.fillStyle = '#8d939c'; c.beginPath(); c.arc(0, -17, 4, Math.PI, 0); c.fill();
    // shield
    c.fillStyle = shade(col, 0.6); circle(c, -5, -8, 3.5);
    c.fillStyle = '#e6d27a'; circle(c, -5, -8, 1.2);
    // sword
    const sw = u.swing > 0 ? -0.9 : 0.4;
    c.save(); c.translate(5, -9); c.rotate(sw);
    c.fillStyle = '#d9dde3'; c.fillRect(-0.75, -11, 1.5, 11); c.fillStyle = '#6b4a2b'; c.fillRect(-2, -1, 4, 1.5);
    c.restore();
  } else if (u.type === 'watchman') {
    c.fillStyle = '#8d939c'; c.beginPath(); c.ellipse(0, -19, 5.5, 1.6, 0, 0, Math.PI * 2); c.fill(); c.beginPath(); c.arc(0, -19, 3, Math.PI, 0); c.fill(); // kettle hat
    c.fillStyle = shade(col, 0.6); c.fillRect(-5, -13, 10, 3);                                   // tabard stripe
    c.strokeStyle = '#7a5230'; c.lineWidth = 1.3; c.beginPath(); c.moveTo(5, 1); c.lineTo(5, -22); c.stroke(); // spear
    c.fillStyle = '#d9dde3'; c.beginPath(); c.moveTo(3.5, -22); c.lineTo(5, -26); c.lineTo(6.5, -22); c.fill();
    c.fillStyle = '#ffcf5a'; c.fillRect(-7, -9, 3, 4); c.fillStyle = 'rgba(255,207,90,0.25)'; circle(c, -5.5, -7, 4); // lantern
  } else if (u.type === 'manatarms') {
    c.fillStyle = '#9aa1ab'; c.beginPath(); c.roundRect(-4.5, -21, 9, 8, 2); c.fill();      // great helm
    c.fillStyle = '#222'; c.fillRect(-3, -17.5, 6, 1);
    c.fillStyle = shade(col, 0.55); c.fillRect(-9, -13, 6, 10);                              // tower shield
    c.fillStyle = '#e6d27a'; c.fillRect(-7, -9, 2, 2);
    const sw = u.swing > 0 ? -0.9 : 0.4;
    c.save(); c.translate(5, -9); c.rotate(sw);
    c.fillStyle = '#d9dde3'; c.fillRect(-1, -13, 2, 13); c.fillStyle = '#6b4a2b'; c.fillRect(-2.5, -1, 5, 2);
    c.restore();
  } else if (u.type === 'crossbow') {
    c.fillStyle = '#6b6f77'; c.beginPath(); c.arc(0, -17, 4, Math.PI, 0); c.fill();
    c.fillStyle = '#7a5230'; c.fillRect(1, -10, 10, 2);                                         // stock
    c.strokeStyle = '#4a3420'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(10, -15); c.quadraticCurveTo(13, -9, 10, -3); c.stroke();
  } else if (u.type === 'mage' || u.type === 'wizard') {
    const mage = u.type === 'mage';
    // long robe over the body, pointed hat, staff with a glowing tip
    c.fillStyle = mage ? '#e9e4f2' : '#3b2a5c';
    c.beginPath(); c.moveTo(-5.5, -12); c.lineTo(5.5, -12); c.lineTo(7, 1); c.lineTo(-7, 1); c.closePath(); c.fill();
    c.fillStyle = shade(col, 0.85); c.fillRect(-5.5, -12, 11, 2.5);                               // owner sash
    c.fillStyle = '#f1c9a0'; circle(c, 0, -16, 3.6);
    c.fillStyle = mage ? '#cfc6e4' : '#2a1d45';
    c.beginPath(); c.moveTo(-5, -18); c.lineTo(5, -18); c.lineTo(mage ? 0 : 2, mage ? -26 : -29); c.closePath(); c.fill();
    c.fillStyle = mage ? '#b9e7a5' : '#d9b54a'; c.fillRect(-5, -18.5, 10, 1.5);                    // hat band
    c.strokeStyle = '#7a5230'; c.lineWidth = 1.3; c.beginPath(); c.moveTo(6, 1); c.lineTo(6, -21); c.stroke();
    const glow = u.castT > 0 ? 1 : 0.55 + 0.25 * Math.sin(now / 250 + u.id);
    c.fillStyle = mage ? `rgba(150,255,170,${0.35 * glow})` : `rgba(255,150,60,${0.4 * glow})`; circle(c, 6, -22, 5 + glow * 2);
    c.fillStyle = mage ? '#c8ffd2' : '#ffb347'; circle(c, 6, -22, 2.2);
  } else if (u.type === 'archer') {
    c.fillStyle = '#3d5a2a'; c.beginPath(); c.arc(0, -17, 4, Math.PI, 0); c.fill();
    c.strokeStyle = '#7a5230'; c.lineWidth = 1.3;
    c.beginPath(); c.arc(4, -9, 7, -1.2, 1.2); c.stroke();
    c.strokeStyle = 'rgba(240,240,240,0.7)'; c.lineWidth = 0.6;
    c.beginPath(); c.moveTo(4 + Math.cos(-1.2) * 7, -9 + Math.sin(-1.2) * 7); c.lineTo(4 + Math.cos(1.2) * 7, -9 + Math.sin(1.2) * 7); c.stroke();
  } else {
    // villager: clothes and tool by job
    const d = DRESS[job] || DRESS.none;
    if (d.apron) { c.fillStyle = d.apron; c.fillRect(-4, -8, 8, 5); }
    drawHat(c, d.hat);
    if (u.working || d.toolAlways) {
      const a = u.working ? Math.sin(now / 120 + u.id) * 0.8 : 0.6;
      c.save(); c.translate(4, -9); c.rotate(-0.5 + a);
      drawTool(c, d.tool);
      c.restore();
    }
    if (u.carry && u.carry.n > 0) {
      c.fillStyle = { food: '#d0263a', wood: '#8a5a2b', gold: '#e9c13c', stone: '#a4a4a8' }[u.carry.res] || '#fff';
      c.fillRect(-7, -12, 4, 5);
    }
  }
  c.restore();
}

// ---- walls and gates ----
function wallAt(state, b, dx, dy) {
  const x = b.tx + dx, y = b.ty + dy;
  if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return null;
  const o = state.byId.get(state.map.occ[y * MAP_W + x]);
  return o && !o.dead && BUILDINGS[o.type].wall && o.owner === b.owner ? o : null;
}
function drawWallPiece(c, b, x, y, col, now) {
  const st = curState, def = BUILDINGS[b.type], stone = def.wall === 'stone';
  const n = { e: st && wallAt(st, b, 1, 0), w: st && wallAt(st, b, -1, 0), s: st && wallAt(st, b, 0, 1), nn: st && wallAt(st, b, 0, -1) };
  const horiz = !!(n.e || n.w) || !(n.s || n.nn);
  if (def.gate) {
    const shut = b.shut || !b.done;
    if (horiz) {
      c.fillStyle = stone ? '#8e8a80' : '#6b4a2b';
      c.fillRect(x, y + 6, 6, 22); c.fillRect(x + TILE - 6, y + 6, 6, 22);                         // posts
      if (stone) { c.fillStyle = '#a9a497'; c.fillRect(x, y + 2, TILE, 7); }                         // lintel
      c.fillStyle = shut ? (stone ? '#5a5248' : '#8a5f37') : 'rgba(30,22,14,0.55)';
      c.fillRect(x + 6, y + 9, TILE - 12, 18);
      if (shut) { c.strokeStyle = 'rgba(0,0,0,0.3)'; c.lineWidth = 1; for (let k = 1; k < 4; k++) { c.beginPath(); c.moveTo(x + 6 + k * (TILE - 12) / 4, y + 9); c.lineTo(x + 6 + k * (TILE - 12) / 4, y + 27); c.stroke(); } c.fillStyle = '#3a3330'; c.fillRect(x + 6, y + 16, TILE - 12, 2); }
      else { c.fillStyle = stone ? '#5a5248' : '#8a5f37'; c.fillRect(x + 6, y + 9, 4, 18); c.fillRect(x + TILE - 10, y + 9, 4, 18); } // doors swung open
    } else {
      c.fillStyle = stone ? '#8e8a80' : '#6b4a2b';
      c.fillRect(x + 9, y, 14, 5); c.fillRect(x + 9, y + TILE - 5, 14, 5);
      c.fillStyle = shut ? (stone ? '#5a5248' : '#8a5f37') : 'rgba(30,22,14,0.4)';
      c.fillRect(x + 11, y + 5, 10, TILE - 10);
    }
    c.fillStyle = col; c.fillRect(x + TILE / 2 - 3, y + (horiz ? 3 : 1), 6, 4);                      // owner mark
    return;
  }
  if (stone) {
    const top = '#b4afa3', face = '#8e8a80', line = 'rgba(0,0,0,0.22)';
    const block = (bx, by, bw, bh) => { c.fillStyle = face; c.fillRect(bx, by + 5, bw, bh - 5); c.fillStyle = top; c.fillRect(bx, by, bw, 6); c.strokeStyle = line; c.lineWidth = 1; for (let yy = by + 11; yy < by + bh; yy += 6) { c.beginPath(); c.moveTo(bx, yy); c.lineTo(bx + bw, yy); c.stroke(); } };
    const cx = x + 9, cw = 14;
    block(cx, y + 6, cw, 22);
    if (n.e) block(x + 16, y + 6, 16, 22);
    if (n.w) block(x, y + 6, 16, 22);
    if (n.nn) block(cx, y - 4, cw, 18);
    if (n.s) block(cx, y + 16, cw, 18);
    c.fillStyle = '#a9a497'; for (let k = 0; k < 2; k++) c.fillRect(cx + 1 + k * 8, y + 2, 5, 5);  // crenellations
    return;
  }
  // palisade: pointed stakes
  const stake = (sx, base, h) => { c.fillStyle = '#7a5230'; c.fillRect(sx - 2, base - h, 4, h); c.beginPath(); c.moveTo(sx - 2, base - h); c.lineTo(sx, base - h - 4); c.lineTo(sx + 2, base - h); c.fill(); c.fillStyle = 'rgba(0,0,0,0.18)'; c.fillRect(sx + 1, base - h, 1, h); };
  const base = y + 27;
  if (horiz) { const x0 = n.w ? 0 : 10, x1 = n.e ? TILE : TILE - 10; for (let sx = x + x0 + 2; sx <= x + x1 - 1; sx += 4) stake(sx, base, 17 + ((sx * 7) % 3)); }
  if (n.nn || n.s || !horiz) { const y0 = n.nn ? -4 : 8, y1 = n.s ? TILE + 4 : TILE - 2; for (let sy = y + y0; sy <= y + y1 - 6; sy += 4) stake(x + TILE / 2, sy + 10, 14); }
}
// wall tool: planned tiles (gates where it crosses a road) and the start marker
function wallPreview(c, state, w, now) {
  if (w.plan && w.plan.fresh) for (const f of w.plan.fresh) {
    c.fillStyle = f.gate ? `rgba(255,210,120,${0.5 + 0.15 * Math.sin(now / 250)})` : w.kind === 'stone' ? `rgba(200,200,210,${0.5 + 0.15 * Math.sin(now / 250)})` : `rgba(190,140,80,${0.5 + 0.15 * Math.sin(now / 250)})`;
    c.fillRect(f.x * TILE + 3, f.y * TILE + 3, TILE - 6, TILE - 6);
  }
  if (w.a) { c.strokeStyle = '#fff'; c.lineWidth = 2.5; c.strokeRect(w.a[0] * TILE + 1.5, w.a[1] * TILE + 1.5, TILE - 3, TILE - 3); }
}
// a selected gate: its tiles and the reach of its sally (melee guards)
function gatePosts(c, state, b, now) {
  c.strokeStyle = 'rgba(255,220,140,0.6)'; c.lineWidth = 1.5; c.setLineDash([4, 5]); c.lineDashOffset = -now / 80;
  c.beginPath(); c.arc((b.tx + 0.5) * TILE, (b.ty + 0.5) * TILE, 4 * TILE, 0, Math.PI * 2); c.stroke();
  c.setLineDash([]); c.lineDashOffset = 0;
}
// ---- spells ----
function fireball(c, p, now) {
  const x = p.x * TILE, y = p.y * TILE - 10;
  const a = Math.atan2(p.ty - p.y, p.tx - p.x);
  for (let k = 4; k > 0; k--) { c.fillStyle = `rgba(255,${120 + k * 20},40,${0.15 * (5 - k)})`; circle(c, x - Math.cos(a) * k * 4, y - Math.sin(a) * k * 4, 3 + k); }
  c.fillStyle = '#ffdd88'; circle(c, x, y, 4); c.fillStyle = '#fff6d0'; circle(c, x, y, 2);
}
function spellFx(c, f) {
  const k = f.t / (f.life || 1), x = f.x * TILE, y = f.y * TILE;
  if (f.k === 'boom') {
    const r = f.r * TILE * (0.4 + k * 0.8);
    c.fillStyle = `rgba(255,170,60,${0.55 * (1 - k)})`; circle(c, x, y - 4, r);
    c.fillStyle = `rgba(255,240,180,${0.8 * (1 - k)})`; circle(c, x, y - 4, r * 0.45);
  } else if (f.k === 'heal') {
    if (f.from && k < 0.35) { c.strokeStyle = `rgba(160,255,170,${0.8 * (1 - k / 0.35)})`; c.lineWidth = 2; c.beginPath(); c.moveTo(f.from[0] * TILE + 6, f.from[1] * TILE - 22); c.lineTo(x, y - 10); c.stroke(); }
    for (let j = 0; j < 6; j++) { const a = j * 1.05; c.fillStyle = `rgba(170,255,180,${1 - k})`; c.fillRect(x + Math.cos(a) * 7 - 1, y - 6 - k * 22 - (j % 3) * 4, 2.5, 2.5); }
    c.strokeStyle = `rgba(170,255,180,${0.7 * (1 - k)})`; c.lineWidth = 1.5; c.beginPath(); c.ellipse(x, y, 9 + k * 6, 4 + k * 2, 0, 0, Math.PI * 2); c.stroke();
  }
}
function scorch(c, f) {
  const k = f.t / (f.life || 1);
  c.fillStyle = `rgba(30,22,14,${0.4 * (1 - k)})`;
  c.beginPath(); c.ellipse(f.x * TILE, f.y * TILE, f.r * TILE * 0.8, f.r * TILE * 0.45, 0, 0, Math.PI * 2); c.fill();
}

const SIGN = { masonyard: '🧱', fishery: RES_ICON.fish, butcher: RES_ICON.meat, mill: RES_ICON.flour, bakery: RES_ICON.bread, toolmaker: RES_ICON.tools, ironmine: RES_ICON.iron, weaver: RES_ICON.cloth, sheepfarm: RES_ICON.wool, lumberjack: RES_ICON.wood, storehouse: '📦', barracks: '⚔️', chapel: '⛪' };
function drawBuilding(c, b, now) {
  const def = BUILDINGS[b.type];
  const col = PLAYER_COLORS[b.owner];
  const x = b.tx * TILE, y = b.ty * TILE, s = b.size * TILE;
  const prevAlpha = c.globalAlpha;
  if (!b.done) c.globalAlpha *= 0.55 + 0.45 * b.progress;
  if (!def.wall) { c.fillStyle = 'rgba(0,0,0,0.25)'; c.fillRect(x + 4, y + 6, s - 4, s - 4); }
  switch (b.type) {
    case 'farm': {
      c.fillStyle = '#8a6a3c'; c.fillRect(x + 2, y + 2, s - 4, s - 4);
      const empty = b.food !== undefined && b.food <= 0;
      if (empty && b.sow == null) {
        // fallow: bare soil furrows
        c.fillStyle = '#6f5432'; c.fillRect(x + 2, y + 2, s - 4, s - 4);
        c.strokeStyle = 'rgba(0,0,0,0.18)'; c.lineWidth = 2;
        for (let k = 0; k < 6; k++) { c.beginPath(); c.moveTo(x + 6, y + 8 + k * 9); c.lineTo(x + s - 6, y + 8 + k * 9); c.stroke(); }
      } else {
        const ripe = b.food !== undefined ? b.food / def.food : 1;
        const len = empty ? b.sow : 1; // sowing: rows grow across the field
        c.strokeStyle = empty ? 'hsl(100, 45%, 40%)' : `hsl(${70 - (1 - ripe) * 30}, 55%, ${42}%)`; c.lineWidth = empty ? 2 : 3;
        for (let k = 0; k < 6; k++) { c.beginPath(); c.moveTo(x + 6, y + 8 + k * 9); c.lineTo(x + 6 + (s - 12) * len, y + 8 + k * 9); c.stroke(); }
      }
      c.strokeStyle = shade(col, 0.8); c.lineWidth = 1.5; c.strokeRect(x + 2, y + 2, s - 4, s - 4);
      break;
    }
    case 'palisade': case 'stonewall': case 'gate': case 'stonegate': drawWallPiece(c, b, x, y, col, now); break;
    case 'castle': {
      const ruin = b.stock && !stockLeft(b);
      const wall = ruin ? '#7d776c' : '#9a9384', dark = ruin ? '#5e594f' : '#7a7466';
      c.fillStyle = dark; c.fillRect(x + 4, y + s * 0.35, s - 8, s * 0.65 - 4);                     // curtain wall
      c.fillStyle = wall; c.fillRect(x + 6, y + s * 0.38, s - 12, s * 0.6 - 8);
      for (const tx of [x + 2, x + s - 20]) {                                                         // corner towers
        c.fillStyle = dark; c.fillRect(tx, y + 10, 18, s - 14);
        c.fillStyle = wall; c.fillRect(tx + 2, y + 12, 14, s - 18);
        for (let k = 0; k < 3; k++) { c.fillStyle = dark; c.fillRect(tx + k * 6, y + 6, 4, 5); }
      }
      if (ruin) { c.fillStyle = '#3e3a33'; c.beginPath(); c.moveTo(x + s / 2 - 14, y + s * 0.38); c.lineTo(x + s / 2 - 4, y + s * 0.6); c.lineTo(x + s / 2 + 10, y + s * 0.38); c.fill(); }   // breach
      else { c.fillStyle = dark; c.fillRect(x + s / 2 - 12, y + 2, 24, s * 0.5); c.fillStyle = wall; c.fillRect(x + s / 2 - 10, y + 4, 20, s * 0.5 - 2); for (let k = 0; k < 4; k++) { c.fillStyle = dark; c.fillRect(x + s / 2 - 12 + k * 7, y - 2, 4, 5); } } // keep
      c.fillStyle = '#2a2218'; c.beginPath(); c.arc(x + s / 2, y + s - 14, 8, Math.PI, 0); c.fill(); c.fillRect(x + s / 2 - 8, y + s - 14, 16, 10); // gate arch
      if (b.owner >= 0) { c.fillStyle = '#333'; c.fillRect(x + s / 2, y - 22, 1.5, 22); c.fillStyle = col; c.beginPath(); c.moveTo(x + s / 2 + 1.5, y - 22); c.lineTo(x + s / 2 + 14, y - 18 + Math.sin(now / 400) * 1.5); c.lineTo(x + s / 2 + 1.5, y - 13); c.fill(); }
      if (!ruin && b.stock) {                                                                          // crates and coins in the yard
        c.fillStyle = '#8a5a2b'; c.fillRect(x + 24, y + s - 22, 9, 8); c.fillRect(x + s - 33, y + s - 22, 9, 8);
        c.fillStyle = '#e9c13c'; circle(c, x + 28, y + s - 25, 2.5); circle(c, x + s - 29, y + s - 25, 2.5);
      }
      if (ruin) { c.fillStyle = 'rgba(70,110,40,0.55)'; circle(c, x + 12, y + s - 8, 4); circle(c, x + s - 14, y + s * 0.4, 3.5); } // ivy
      break;
    }
    case 'tradeport': {
      c.fillStyle = '#8a6a43'; c.fillRect(x + 2, y + s * 0.62, s - 4, s * 0.38 - 2);                   // jetty planks
      c.strokeStyle = 'rgba(0,0,0,0.2)'; c.lineWidth = 1; for (let k = 1; k < 6; k++) { c.beginPath(); c.moveTo(x + 2 + k * (s - 4) / 6, y + s * 0.62); c.lineTo(x + 2 + k * (s - 4) / 6, y + s - 2); c.stroke(); }
      c.fillStyle = '#c4a77c'; c.fillRect(x + 4, y + s * 0.3, s * 0.55, s * 0.34);                     // warehouse
      c.fillStyle = shade(col, 0.85); c.beginPath(); c.moveTo(x + 2, y + s * 0.33); c.lineTo(x + 4 + s * 0.275, y + 6); c.lineTo(x + 6 + s * 0.55, y + s * 0.33); c.closePath(); c.fill();
      c.fillStyle = '#4a3420'; c.fillRect(x + 12, y + s * 0.44, 7, 9);
      c.strokeStyle = '#5a4026'; c.lineWidth = 2.5; c.beginPath(); c.moveTo(x + s - 10, y + s * 0.62); c.lineTo(x + s - 10, y + 6); c.lineTo(x + s - 22, y + 10); c.stroke(); // crane
      c.lineWidth = 1; c.beginPath(); c.moveTo(x + s - 21, y + 10); c.lineTo(x + s - 21, y + 20 + Math.sin(now / 700) * 2); c.stroke();
      c.fillStyle = '#7a5230'; c.fillRect(x + s - 25, y + 20 + Math.sin(now / 700) * 2, 8, 6);
      c.fillStyle = '#8a5a2b'; c.fillRect(x + s * 0.62, y + s * 0.5, 8, 7); c.fillRect(x + s * 0.62 + 4, y + s * 0.43, 7, 7); // barrels / crates
      c.fillStyle = '#e8e2d0'; c.beginPath(); c.moveTo(x + 6, y + s - 6); c.lineTo(x + 6, y + s - 20); c.lineTo(x + 16, y + s - 7); c.fill(); // little sail
      break;
    }
    case 'magicschool': {
      c.fillStyle = '#4b3a6e'; c.fillRect(x + 6, y + s * 0.4, s - 12, s * 0.6 - 4);                  // hall
      c.fillStyle = '#5d4a86'; c.fillRect(x + s / 2 - 9, y - 18, 18, s * 0.4 + 22);                 // tower
      c.fillStyle = '#3a2a5c'; c.beginPath(); c.moveTo(x + s / 2 - 12, y - 16); c.lineTo(x + s / 2, y - 40); c.lineTo(x + s / 2 + 12, y - 16); c.closePath(); c.fill(); // spire
      c.fillStyle = shade(col, 0.9); c.fillRect(x + 6, y + s * 0.4, s - 12, 3);
      const pulse = 0.6 + 0.4 * Math.sin(now / 500 + b.id);
      c.fillStyle = `rgba(190,140,255,${0.25 * pulse})`; circle(c, x + s / 2, y - 42, 9 + pulse * 3);  // orb glow
      c.fillStyle = '#e8d6ff'; circle(c, x + s / 2, y - 42, 3.2);
      c.fillStyle = `rgba(210,180,255,${0.7 * pulse})`; c.fillRect(x + s / 2 - 3, y - 6, 6, 9); c.fillRect(x + 12, y + s * 0.55, 5, 7); c.fillRect(x + s - 17, y + s * 0.55, 5, 7); // lit windows
      for (let k = 0; k < 3; k++) { const a = now / 900 + k * 2.1 + b.id; c.fillStyle = `rgba(220,190,255,${0.6 + 0.4 * Math.sin(a * 3)})`; circle(c, x + s / 2 + Math.cos(a) * 14, y - 30 + Math.sin(a) * 6, 1.3); } // sparks
      c.fillStyle = '#2a1d45'; c.beginPath(); c.arc(x + s / 2, y + s - 9, 5, Math.PI, 0); c.fill(); c.fillRect(x + s / 2 - 5, y + s - 9, 10, 6);
      break;
    }
    case 'masonyard': {
      c.fillStyle = '#9b8f7a'; c.fillRect(x + 4, y + s * 0.4, s * 0.55, s * 0.6 - 4);
      c.fillStyle = shade(col, 0.8); c.fillRect(x + 2, y + s * 0.32, s * 0.6, 7);                   // lean-to roof
      for (let k = 0; k < 3; k++) for (let j = 0; j <= k; j++) { c.fillStyle = (k + j) % 2 ? '#b7b7bc' : '#a2a2a8'; c.fillRect(x + s - 26 + j * 6 + (2 - k) * 3, y + s - 10 - (2 - k) * 6, 6, 6); c.strokeStyle = 'rgba(0,0,0,0.25)'; c.lineWidth = 0.8; c.strokeRect(x + s - 26 + j * 6 + (2 - k) * 3, y + s - 10 - (2 - k) * 6, 6, 6); } // stacked blocks
      c.fillStyle = '#4a3420'; c.fillRect(x + 12, y + s - 15, 8, 11);
      break;
    }
    case 'tower': {
      c.fillStyle = '#8e8a80'; c.fillRect(x + 6, y - 20, s - 12, s + 16);
      c.fillStyle = '#a9a497'; c.fillRect(x + 4, y - 24, s - 8, 8);
      c.fillStyle = col; c.fillRect(x + 8, y - 34, s - 16, 10);
      c.fillStyle = '#222'; c.fillRect(x + 14, y - 8, 4, 7);
      break;
    }
    case 'mill': {
      c.fillStyle = '#d6cbb2'; c.beginPath(); c.moveTo(x + 14, y + s - 4); c.lineTo(x + 18, y + 14); c.lineTo(x + s - 18, y + 14); c.lineTo(x + s - 14, y + s - 4); c.closePath(); c.fill();
      c.fillStyle = shade(col, 0.85); c.beginPath(); c.moveTo(x + 16, y + 15); c.lineTo(x + s / 2, y + 4); c.lineTo(x + s - 16, y + 15); c.closePath(); c.fill();
      c.fillStyle = '#4a3420'; c.fillRect(x + s / 2 - 3, y + s - 12, 6, 8);
      // sails
      const ang = b.status === 'working' ? now / 400 : 0.4;
      c.save(); c.translate(x + s / 2, y + 16); c.rotate(ang);
      c.fillStyle = '#efe6cf'; c.strokeStyle = '#6b4a2b'; c.lineWidth = 1;
      for (let k = 0; k < 4; k++) { c.rotate(Math.PI / 2); c.fillRect(-2, -20, 5, 16); c.strokeRect(-2, -20, 5, 16); }
      c.fillStyle = '#6b4a2b'; circle(c, 0, 0, 2.5);
      c.restore();
      break;
    }
    case 'bakery': {
      c.fillStyle = '#b5654a'; c.fillRect(x + 4, y + s * 0.45, s - 8, s * 0.55 - 4);
      c.fillStyle = shade(col, 0.85); c.fillRect(x + 2, y + s * 0.3, s - 4, s * 0.18);
      c.fillStyle = '#8e8a80'; c.fillRect(x + s - 16, y + 6, 7, s * 0.3);
      c.fillStyle = b.status === 'working' ? '#ffb347' : '#3a2a18'; c.beginPath(); c.arc(x + 18, y + s - 10, 6, Math.PI, 0); c.fill(); c.fillRect(x + 12, y + s - 10, 12, 4);
      c.fillStyle = '#4a3420'; c.fillRect(x + s - 22, y + s - 15, 8, 11);
      break;
    }
    case 'fishery': {
      c.fillStyle = '#8a6a43'; c.fillRect(x + 4, y + s * 0.45, s - 12, s * 0.55 - 4);
      c.fillStyle = shade(col, 0.8); c.beginPath(); c.moveTo(x + 1, y + s * 0.48); c.lineTo(x + (s - 8) / 2 + 2, y + 12); c.lineTo(x + s - 7, y + s * 0.48); c.closePath(); c.fill();
      c.strokeStyle = '#3a2a18'; c.lineWidth = 0.8;                                            // drying net
      for (let k = 0; k < 4; k++) { c.beginPath(); c.moveTo(x + s - 8, y + 10 + k * 4); c.lineTo(x + s - 1, y + 10 + k * 4); c.stroke(); c.beginPath(); c.moveTo(x + s - 8 + k * 2.3, y + 10); c.lineTo(x + s - 8 + k * 2.3, y + 22); c.stroke(); }
      c.fillStyle = '#4a3420'; c.fillRect(x + 12, y + s - 13, 7, 9);
      break;
    }
    case 'butcher': {
      c.fillStyle = '#c9b8a0'; c.fillRect(x + 4, y + s * 0.42, s - 8, s * 0.58 - 4);
      c.fillStyle = '#8c2f2a'; c.beginPath(); c.moveTo(x + 2, y + s * 0.45); c.lineTo(x + s / 2, y + 10); c.lineTo(x + s - 2, y + s * 0.45); c.closePath(); c.fill();
      c.fillStyle = shade(col, 0.85); for (let k = 0; k < 5; k++) c.fillRect(x + 4 + k * ((s - 8) / 5), y + s * 0.42, (s - 8) / 10, 4); // awning stripes
      c.fillStyle = '#4a3420'; c.fillRect(x + s / 2 - 4, y + s - 14, 8, 10);
      break;
    }
    case 'sheepfarm': {
      c.fillStyle = '#8fb35a'; c.fillRect(x + 2, y + 2, s - 4, s - 4);
      c.strokeStyle = '#8a6a3c'; c.lineWidth = 2; c.strokeRect(x + 3, y + 3, s - 6, s - 6);
      c.fillStyle = shade(col, 0.85); c.fillRect(x + 4, y + 4, 16, 10); c.fillStyle = '#8a6a3c'; c.fillRect(x + 4, y + 14, 16, 5); // shed
      for (let k = 0; k < 3; k++) {
        const t = now / 1500 + k * 2.1 + b.id;
        const sx = x + 22 + Math.sin(t) * 10 + k * 6 - 6, sy = y + 30 + Math.cos(t * 0.7) * 8 + (k % 2) * 8;
        c.fillStyle = '#f4f1e8'; ellipse(c, sx, sy, 5, 3.5); c.fillStyle = '#333'; circle(c, sx + 4.5, sy - 1, 1.6);
      }
      break;
    }
    case 'weaver': {
      c.fillStyle = '#c4a77c'; c.fillRect(x + 4, y + s * 0.42, s - 8, s * 0.58 - 4);
      c.fillStyle = shade(col, 0.85); c.beginPath(); c.moveTo(x + 2, y + s * 0.45); c.lineTo(x + s / 2, y + 8); c.lineTo(x + s - 2, y + s * 0.45); c.closePath(); c.fill();
      // cloth banners drying
      const sway = b.status === 'working' ? Math.sin(now / 300) * 1.5 : 0;
      c.fillStyle = '#c0504d'; c.fillRect(x + 8 + sway, y + s * 0.5, 5, 10);
      c.fillStyle = '#4f81bd'; c.fillRect(x + 15 + sway, y + s * 0.5, 5, 12);
      c.fillStyle = '#e8d36a'; c.fillRect(x + 22 + sway, y + s * 0.5, 5, 9);
      c.fillStyle = '#4a3420'; c.fillRect(x + s - 20, y + s - 15, 8, 11);
      break;
    }
    case 'chapel': {
      c.fillStyle = '#ece6da'; c.fillRect(x + 6, y + s * 0.45, s - 12, s * 0.55 - 4);
      c.fillStyle = shade(col, 0.8); c.beginPath(); c.moveTo(x + 3, y + s * 0.48); c.lineTo(x + s / 2, y + 14); c.lineTo(x + s - 3, y + s * 0.48); c.closePath(); c.fill();
      c.fillStyle = '#ece6da'; c.fillRect(x + s / 2 - 5, y - 6, 10, 22);                       // bell tower
      c.fillStyle = shade(col, 0.7); c.beginPath(); c.moveTo(x + s / 2 - 7, y - 4); c.lineTo(x + s / 2, y - 18); c.lineTo(x + s / 2 + 7, y - 4); c.fill();
      c.fillStyle = '#c9a23a'; circle(c, x + s / 2, y + 4, 2.5);                                 // bell
      c.fillStyle = '#6aa0d8'; c.fillRect(x + 12, y + s - 18, 5, 8); c.fillRect(x + s - 17, y + s - 18, 5, 8);
      c.fillStyle = '#4a3420'; c.beginPath(); c.arc(x + s / 2, y + s - 9, 4, Math.PI, 0); c.fill(); c.fillRect(x + s / 2 - 4, y + s - 9, 8, 6);
      break;
    }
    case 'marker': {
      c.fillStyle = '#7a5230'; c.fillRect(x + s / 2 - 1.5, y - 8, 3, s + 4);                 // post
      c.fillStyle = col; c.beginPath(); c.moveTo(x + s / 2 + 1.5, y - 8); c.lineTo(x + s / 2 + 13, y - 3 + Math.sin(now / 400 + b.id) * 1.5); c.lineTo(x + s / 2 + 1.5, y + 2); c.fill();
      c.fillStyle = '#8a8a82'; c.beginPath(); c.ellipse(x + s / 2, y + s - 3, 7, 3, 0, 0, Math.PI * 2); c.fill(); // stones at the foot
      break;
    }
    case 'lumberjack': {
      c.fillStyle = '#7b5530'; c.fillRect(x + 4, y + s * 0.42, s - 18, s * 0.58 - 4);              // log cabin
      c.strokeStyle = 'rgba(0,0,0,0.25)'; c.lineWidth = 1;
      for (let k = 0; k < 4; k++) { c.beginPath(); c.moveTo(x + 4, y + s * 0.48 + k * 6); c.lineTo(x + s - 14, y + s * 0.48 + k * 6); c.stroke(); }
      c.fillStyle = shade(col, 0.75); c.beginPath(); c.moveTo(x + 1, y + s * 0.45); c.lineTo(x + (s - 10) / 2, y + 12); c.lineTo(x + s - 11, y + s * 0.45); c.closePath(); c.fill();
      c.fillStyle = '#4a3420'; c.fillRect(x + 12, y + s - 13, 7, 9);
      // log pile grows with stored wood
      const logs = Math.min(6, Math.ceil((b.out || 0) / 8));
      for (let k = 0; k < logs; k++) { const lx = x + s - 11 + (k % 2) * 5, ly = y + s - 6 - Math.floor(k / 2) * 4; c.fillStyle = '#8a5a2b'; circle(c, lx, ly, 2.4); c.fillStyle = '#d9b77a'; circle(c, lx, ly, 1.2); }
      c.fillStyle = '#6b4a2b'; c.fillRect(x + s - 9, y + 10, 6, 5); c.fillStyle = '#b9bec6'; c.fillRect(x + s - 6, y + 6, 1.5, 5); // stump + axe
      break;
    }
    case 'ironmine': {
      c.fillStyle = '#6d625a'; c.beginPath(); c.moveTo(x + 2, y + s - 4); c.lineTo(x + 10, y + 10); c.lineTo(x + s - 10, y + 6); c.lineTo(x + s - 2, y + s - 4); c.closePath(); c.fill(); // rock
      c.fillStyle = '#1e1814'; c.beginPath(); c.arc(x + s / 2, y + s - 8, 10, Math.PI, 0); c.fill(); c.fillRect(x + s / 2 - 10, y + s - 8, 20, 4); // shaft
      c.strokeStyle = '#8a5a2b'; c.lineWidth = 3; c.beginPath(); c.moveTo(x + s / 2 - 11, y + s - 4); c.lineTo(x + s / 2 - 11, y + s - 18); c.lineTo(x + s / 2 + 11, y + s - 18); c.lineTo(x + s / 2 + 11, y + s - 4); c.stroke();
      c.fillStyle = shade(col, 0.85); c.fillRect(x + 4, y + 4, 10, 6);
      c.fillStyle = { iron: '#7a4f40', gold: '#e9c13c', stone: '#a4a4a8' }[outputOf(b)] || '#7a4f40'; for (let k = 0; k < 3; k++) circle(c, x + s - 12 + k * 3, y + s - 6 - (k % 2) * 2, 2.5); // ore pile
      break;
    }
    case 'toolmaker': {
      c.fillStyle = '#9b8f7a'; c.fillRect(x + 4, y + s * 0.4, s - 8, s * 0.6 - 4);
      c.fillStyle = shade(col, 0.75); c.beginPath(); c.moveTo(x + 2, y + s * 0.42); c.lineTo(x + s / 2, y + 8); c.lineTo(x + s - 2, y + s * 0.42); c.closePath(); c.fill();
      c.fillStyle = '#3c3c40'; c.fillRect(x + 10, y + s - 12, 14, 5); c.fillRect(x + 14, y + s - 8, 6, 5); // anvil
      if (b.status === 'working' && Math.sin(now / 90) > 0.7) { c.fillStyle = '#ffd36b'; circle(c, x + 22, y + s - 14, 1.5); circle(c, x + 25, y + s - 16, 1); }
      c.fillStyle = '#4a3420'; c.fillRect(x + s - 20, y + s - 15, 8, 11);
      break;
    }
    case 'house': {
      const tier = b.tier || 0;
      if (tier === 0) {
        // peasant hut: low wooden hut with thatched roof
        c.fillStyle = '#9c7446'; c.fillRect(x + 8, y + s * 0.55, s - 16, s * 0.45 - 4);
        c.fillStyle = '#c9a457'; c.beginPath(); c.moveTo(x + 4, y + s * 0.6); c.lineTo(x + s / 2, y + 12); c.lineTo(x + s - 4, y + s * 0.6); c.closePath(); c.fill();
        c.fillStyle = '#ad8a43'; c.beginPath(); c.moveTo(x + s / 2, y + 12); c.lineTo(x + s - 4, y + s * 0.6); c.lineTo(x + s / 2, y + s * 0.6); c.closePath(); c.fill();
        c.fillStyle = col; c.fillRect(x + s / 2 - 1, y + 8, 2, 6);
        c.fillStyle = '#4a3420'; c.fillRect(x + s / 2 - 4, y + s - 14, 8, 10);
      } else {
        const stone = tier === 2;
        const roofH = s * (stone ? 0.5 : 0.62);
        c.fillStyle = stone ? '#d8ccb0' : '#b48a5a'; c.fillRect(x + 3, y + roofH - 4, s - 6, s - roofH);
        c.fillStyle = shade(col, 0.9);
        c.beginPath(); c.moveTo(x + 1, y + roofH); c.lineTo(x + s / 2, y + (stone ? -6 : 2)); c.lineTo(x + s - 1, y + roofH); c.closePath(); c.fill();
        c.fillStyle = shade(col, 0.7);
        c.beginPath(); c.moveTo(x + s / 2, y + (stone ? -6 : 2)); c.lineTo(x + s - 1, y + roofH); c.lineTo(x + s / 2, y + roofH); c.closePath(); c.fill();
        c.fillStyle = '#4a3420'; c.fillRect(x + s / 2 - 4, y + s - 14, 8, 11);
        c.fillStyle = '#f3d98a';
        const rows = stone ? [y + roofH + 2, y + roofH + 12] : [y + roofH + 4];
        for (const wy of rows) { c.fillRect(x + 9, wy, 6, 5); c.fillRect(x + s - 15, wy, 6, 5); }
        if (stone) { c.fillStyle = '#8e8a80'; c.fillRect(x + s - 14, y - 2, 5, 12); } // chimney
      }
      break;
    }
    default: {
      const roofH = s * 0.62;
      const wall = b.type === 'house' || b.type === 'storehouse' ? '#b48a5a' : '#c9bda5';
      c.fillStyle = wall; c.fillRect(x + 3, y + roofH - 4, s - 6, s - roofH);
      c.fillStyle = shade(col, 0.9);
      c.beginPath(); c.moveTo(x + 1, y + roofH); c.lineTo(x + s / 2, y + 2); c.lineTo(x + s - 1, y + roofH); c.closePath(); c.fill();
      c.fillStyle = shade(col, 0.7);
      c.beginPath(); c.moveTo(x + s / 2, y + 2); c.lineTo(x + s - 1, y + roofH); c.lineTo(x + s / 2, y + roofH); c.closePath(); c.fill();
      // door
      c.fillStyle = '#4a3420'; c.fillRect(x + s / 2 - 4, y + s - 14, 8, 11);
      if (b.type === 'towncenter') {
        c.fillStyle = '#d7cdb6'; c.fillRect(x + s / 2 - 9, y - 10, 18, 24);
        c.fillStyle = shade(col, 0.8); c.beginPath(); c.moveTo(x + s / 2 - 11, y - 8); c.lineTo(x + s / 2, y - 22); c.lineTo(x + s / 2 + 11, y - 8); c.fill();
        c.fillStyle = col; c.fillRect(x + s / 2, y - 34, 10, 6); c.fillStyle = '#333'; c.fillRect(x + s / 2 - 1, y - 34, 1.5, 14);
        c.fillStyle = '#4a3420'; c.fillRect(x + 10, y + s - 18, 6, 6); c.fillRect(x + s - 16, y + s - 18, 6, 6);
      } else if (b.type === 'barracks') {
        c.strokeStyle = '#eee'; c.lineWidth = 2;
        c.beginPath(); c.moveTo(x + s / 2 - 7, y + roofH - 18); c.lineTo(x + s / 2 + 7, y + roofH - 4); c.moveTo(x + s / 2 + 7, y + roofH - 18); c.lineTo(x + s / 2 - 7, y + roofH - 4); c.stroke();
      } else if (b.type === 'storehouse') {
        c.fillStyle = '#7a5230'; c.fillRect(x + s - 14, y + s - 12, 9, 9); c.fillRect(x + 5, y + s - 11, 8, 8);
      }
    }
  }
  // small sign with what the building makes
  const sign = b.type === 'ironmine' || b.type === 'sheepfarm' ? RES_ICON[outputOf(b)] : SIGN[b.type];
  if (sign && b.done) {
    const sx = x + s - 9, sy = y + s * 0.42;
    c.fillStyle = '#f3e6c4'; c.strokeStyle = '#5a4026'; c.lineWidth = 1.2;
    c.beginPath(); c.arc(sx, sy, 6.5, 0, Math.PI * 2); c.fill(); c.stroke();
    c.font = '8px -apple-system, "Apple Color Emoji", "Segoe UI Emoji", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    iconText(c, sign, sx, sy + 0.5, 4);
  }
  if (!b.done && BUILDINGS[b.type].wall) { c.globalAlpha = prevAlpha; return; }
  if (!b.done) {
    c.strokeStyle = '#6b4a2b'; c.lineWidth = 1.5;
    for (let k = 0; k <= b.size; k++) { c.beginPath(); c.moveTo(x + k * TILE * 0.95 + 2, y + 2); c.lineTo(x + k * TILE * 0.95 + 2, y + s - 2); c.stroke(); }
    c.beginPath(); c.moveTo(x + 2, y + s / 2); c.lineTo(x + s - 2, y + s / 2); c.stroke();
  }
  c.globalAlpha = prevAlpha;
}
