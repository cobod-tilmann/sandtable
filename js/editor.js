// Map builder: paint terrain and resources, set the two starts, place buildings (yours, the
// enemy's or unclaimed), then save a map file, copy a map code, or play the map.
import { MAP_W, MAP_H, R, TILE_RES, BUILDINGS, PLAYER_COLORS, SPECIAL_SITES, CASTLE } from './config.js';
import * as MF from './mapfile.js';

const N = MAP_W * MAP_H;
const STORE = 'sandtable.editor';          // the map being edited (survives reloads)
export const PENDING = 'sandtable.pendingMap'; // handed to the game by ▶ Play
const $ = id => document.getElementById(id);
const ICON = { tradeport: '⚓', castle: '🏚️', magicschool: '🔮', masonyard: '🏗️', towncenter: '🏰', house: '🏠', farm: '🌾', storehouse: '📦', barracks: '⚔️', tower: '🗼', mill: '🌀', bakery: '🥖', toolmaker: '⚒️', ironmine: '⛏️', lumberjack: '🪓', marker: '🚩', fishery: '🎣', butcher: '🔪', sheepfarm: '🐑', weaver: '🧵', chapel: '⛪' };

// ---------- tools ----------
const TOOLS = [
  { id: 'grass', icon: '🌱', label: 'Grass / clear', key: '1', paint: { t: 0, r: R.NONE } },
  { id: 'water', icon: '💧', label: 'Water', key: '2', paint: { t: 1, r: R.NONE } },
  { id: 'tree', icon: '🌲', label: 'Trees', key: '3', paint: { t: 0, r: R.TREE } },
  { id: 'berry', icon: '🫐', label: 'Berries', key: '4', paint: { t: 0, r: R.BERRY } },
  { id: 'gold', icon: '🟡', label: 'Gold', key: '5', paint: { t: 0, r: R.GOLD } },
  { id: 'stone', icon: '🪨', label: 'Stone', key: '6', paint: { t: 0, r: R.STONE } },
  { id: 'iron', icon: '⛓️', label: 'Iron', key: '7', paint: { t: 0, r: R.IRON } },
  { id: 'base0', icon: '🏰', label: 'Your start', key: 'Y' },
  { id: 'base1', icon: '🚩', label: 'Enemy start', key: 'E' },
  { id: 'building', icon: '🏠', label: 'Buildings', key: 'B' },
  { id: 'special', icon: '✨', label: 'Special sites', key: 'S' },
  { id: 'pan', icon: '✋', label: 'Move view', key: 'Space' },
];
const BTYPES = Object.keys(BUILDINGS).filter(t => ICON[t] && !BUILDINGS[t].special);
const SITE_INFO = {
  tradeport: 'Trade Port – must touch water. Whoever holds it sends traders to buy goods for gold.',
  castle: 'Abandoned Castle – a store of resources, guarded by neutral soldiers. Beat the guards, claim it, and its cart hauls the goods home.',
  magicschool: 'School of Magic – trains Mages (heal) and Wizards (fireball), at most 3 per side.',
};
const OWNERS = [[-1, 'Unclaimed'], [0, 'Yours'], [1, 'Enemy']];

let m = load() || MF.fromSeed((Math.random() * 1e9) | 0);
let tool = 'tree', brush = 1, mirror = true, btype = 'storehouse', bowner = -1, stype = 'tradeport';
const castleOpts = { guards: CASTLE.guards, stock: 'normal' };
const undo = [], redo = [];

function load() {
  try { const s = localStorage.getItem(STORE); return s ? MF.fromFile(JSON.parse(s)) : null; } catch (e) { return null; }
}
let saveT = 0;
function persist() { clearTimeout(saveT); saveT = setTimeout(() => { try { localStorage.setItem(STORE, JSON.stringify(MF.toFile(m))); } catch (e) { /* full */ } }, 300); }

const snap = () => ({ terrain: m.terrain.slice(), res: m.res.slice(), amt: m.amt.slice(), bases: m.bases.map(b => ({ ...b })), buildings: m.buildings.map(b => ({ ...b })) });
const restore = s => { Object.assign(m, { terrain: s.terrain.slice(), res: s.res.slice(), amt: s.amt.slice(), bases: s.bases.map(b => ({ ...b })), buildings: s.buildings.map(b => ({ ...b })) }); };
function checkpoint() { undo.push(snap()); if (undo.length > 60) undo.shift(); redo.length = 0; }
function doUndo() { if (!undo.length) return; redo.push(snap()); restore(undo.pop()); changed(); }
function doRedo() { if (!redo.length) return; undo.push(snap()); restore(redo.pop()); changed(); }

// ---------- editing ----------
const inMap = (x, y) => x >= 0 && y >= 0 && x < MAP_W && y < MAP_H;
const mirrorTile = (x, y) => [MAP_W - 1 - x, MAP_H - 1 - y];
const mirrorRect = (tx, ty, s) => [MAP_W - tx - s, MAP_H - ty - s];

function paintTile(x, y, p) {
  if (!inMap(x, y)) return;
  const i = y * MAP_W + x;
  m.terrain[i] = p.t; m.res[i] = p.r; m.amt[i] = p.r ? TILE_RES[p.r].amount : 0;
}
function paint(cx, cy) {
  const p = TOOLS.find(t => t.id === tool).paint;
  const r = (brush - 1) / 2;
  for (let y = Math.ceil(cy - r); y <= Math.floor(cy + r); y++) for (let x = Math.ceil(cx - r); x <= Math.floor(cx + r); x++) {
    if (brush > 2 && Math.hypot(x - cx, y - cy) > r + 0.3) continue;   // round brush
    paintTile(x, y, p);
    if (mirror) paintTile(...mirrorTile(x, y), p);
  }
}
const buildingAt = (x, y) => m.buildings.findIndex(b => x >= b.tx && y >= b.ty && x < b.tx + BUILDINGS[b.type].size && y < b.ty + BUILDINGS[b.type].size);
function clearUnder(tx, ty, s) { for (let y = ty; y < ty + s; y++) for (let x = tx; x < tx + s; x++) paintTile(x, y, { t: 0, r: R.NONE }); }

function placeBase(k, x, y) {
  const tx = Math.max(0, Math.min(MAP_W - 3, x - 1)), ty = Math.max(0, Math.min(MAP_H - 3, y - 1));
  m.bases[k] = { tx, ty }; clearUnder(tx, ty, 3);
  if (mirror) { const [mx, my] = mirrorRect(tx, ty, 3); m.bases[1 - k] = { tx: mx, ty: my }; clearUnder(mx, my, 3); }
}
function placeBuilding(x, y, type = btype, owner = bowner, opts = null) {
  const hit = buildingAt(x, y);
  if (hit >= 0) {
    // tapping a building removes it (and its mirror image)
    const b = m.buildings[hit], s = BUILDINGS[b.type].size;
    m.buildings.splice(hit, 1);
    if (mirror) { const [mx, my] = mirrorRect(b.tx, b.ty, s); const j = m.buildings.findIndex(o => o.type === b.type && o.tx === mx && o.ty === my); if (j >= 0) m.buildings.splice(j, 1); }
    return;
  }
  const s = BUILDINGS[type].size;
  const tx = Math.max(0, Math.min(MAP_W - s, x - Math.floor((s - 1) / 2))), ty = Math.max(0, Math.min(MAP_H - s, y - Math.floor((s - 1) / 2)));
  const add = (bx, by, o) => { const b = { type, owner: o, tx: bx, ty: by }; if (opts) b.opts = { ...opts }; m.buildings.push(b); clearUnder(bx, by, s); };
  add(tx, ty, owner);
  if (mirror) {
    const [mx, my] = mirrorRect(tx, ty, s);
    if (mx !== tx || my !== ty) add(mx, my, owner < 0 ? -1 : 1 - owner);
  }
}

function changed() { persist(); dirty = true; status(); }

// ---------- view ----------
const cv = $('cv'), ctx = cv.getContext('2d');
const view = { x: 0, y: 0, z: 14 };   // z = screen px per tile
let dirty = true, W = 0, H = 0, dpr = 1, hover = null;
function fit() {
  W = cv.clientWidth; H = cv.clientHeight; dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  view.z = Math.max(4, Math.min(40, Math.floor(Math.min(W, H) / MAP_W)));
  view.x = (W - MAP_W * view.z) / 2; view.y = (H - MAP_H * view.z) / 2;
  dirty = true;
}
const toTile = (sx, sy) => [Math.floor((sx - view.x) / view.z), Math.floor((sy - view.y) / view.z)];
function zoomAt(sx, sy, f) {
  const nz = Math.max(4, Math.min(48, view.z * f));
  view.x = sx - (sx - view.x) * nz / view.z; view.y = sy - (sy - view.y) * nz / view.z; view.z = nz; dirty = true;
}

const hash = (x, y) => { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const RES_COL = { [R.TREE]: ['#2e5e2a', '#3f7a35'], [R.GOLD]: ['#b8901e', '#f0c840'], [R.STONE]: ['#7d7d82', '#b5b5ba'], [R.BERRY]: ['#2f6b2a', '#d0263a'], [R.IRON]: ['#5a3d33', '#a06a52'] };
function draw() {
  dirty = false;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0b0d12'; ctx.fillRect(0, 0, W, H);
  const z = view.z;
  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
    const i = y * MAP_W + x, px = view.x + x * z, py = view.y + y * z;
    if (px > W || py > H || px + z < 0 || py + z < 0) continue;
    const v = hash(x, y);
    ctx.fillStyle = m.terrain[i] === 1 ? `hsl(205,55%,${40 + v * 4}%)` : `hsl(${84 + v * 4},38%,${43 + v * 2}%)`;
    ctx.fillRect(px, py, z + 0.5, z + 0.5);
    const r = m.res[i];
    if (r) {
      const [a, b] = RES_COL[r];
      ctx.fillStyle = a; ctx.beginPath(); ctx.arc(px + z / 2, py + z / 2, z * 0.42, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = b;
      if (r === R.BERRY) { for (let k = 0; k < 3; k++) { ctx.beginPath(); ctx.arc(px + z * (0.3 + 0.2 * k), py + z * (0.4 + 0.15 * (k % 2)), z * 0.09, 0, Math.PI * 2); ctx.fill(); } }
      else { ctx.beginPath(); ctx.arc(px + z * 0.42, py + z * 0.4, z * 0.24, 0, Math.PI * 2); ctx.fill(); }
    }
  }
  if (z >= 10) { // grid
    ctx.strokeStyle = 'rgba(0,0,0,0.12)'; ctx.lineWidth = 1; ctx.beginPath();
    for (let k = 0; k <= MAP_W; k++) { ctx.moveTo(view.x + k * z + 0.5, view.y); ctx.lineTo(view.x + k * z + 0.5, view.y + MAP_H * z); ctx.moveTo(view.x, view.y + k * z + 0.5); ctx.lineTo(view.x + MAP_W * z, view.y + k * z + 0.5); }
    ctx.stroke();
  }
  if (mirror) { // centre of symmetry
    ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.arc(view.x + MAP_W * z / 2, view.y + MAP_H * z / 2, z * 1.2, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
  }
  const box = (tx, ty, s, col, icon, label) => {
    const px = view.x + tx * z, py = view.y + ty * z;
    ctx.fillStyle = col + 'cc'; ctx.fillRect(px + 1, py + 1, s * z - 2, s * z - 2);
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.strokeRect(px + 1, py + 1, s * z - 2, s * z - 2);
    ctx.font = `${Math.max(9, z * s * 0.5)}px -apple-system, "Apple Color Emoji", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(icon, px + s * z / 2, py + s * z / 2);
    if (label && z >= 8) { ctx.font = `600 ${Math.max(9, z * 0.7)}px -apple-system, sans-serif`; ctx.fillStyle = '#fff'; ctx.fillText(label, px + s * z / 2, py - z * 0.5); }
  };
  for (const b of m.buildings) box(b.tx, b.ty, BUILDINGS[b.type].size, BUILDINGS[b.type].special ? '#8a4fc0' : b.owner < 0 ? '#8a8270' : PLAYER_COLORS[b.owner], ICON[b.type],
    b.type === 'castle' ? `${b.opts?.guards ?? CASTLE.guards}⚔️ ${Math.round((CASTLE.stockSizes[b.opts?.stock] ?? 1) * 100)}%` : BUILDINGS[b.type].special ? BUILDINGS[b.type].short : b.owner < 0 ? 'unclaimed' : '');
  m.bases.forEach((b, k) => box(b.tx, b.ty, 3, PLAYER_COLORS[k], '🏰', k ? 'Enemy' : 'You'));
  // hover preview
  if (hover && tool !== 'pan') {
    const [x, y] = hover;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
    if (tool === 'building' || tool === 'special') { const s = BUILDINGS[tool === 'special' ? stype : btype].size; const tx = x - Math.floor((s - 1) / 2), ty = y - Math.floor((s - 1) / 2); ctx.strokeRect(view.x + tx * z, view.y + ty * z, s * z, s * z); }
    else if (tool === 'base0' || tool === 'base1') ctx.strokeRect(view.x + (x - 1) * z, view.y + (y - 1) * z, 3 * z, 3 * z);
    else { const r = (brush - 1) / 2; ctx.beginPath(); ctx.arc(view.x + (x + 0.5) * z, view.y + (y + 0.5) * z, (r + 0.5) * z, 0, Math.PI * 2); ctx.stroke(); }
  }
}
function frame() { if (dirty) draw(); requestAnimationFrame(frame); }

// ---------- input ----------
const ptrs = new Map();
let stroke = null, panFrom = null, pinch = null, spaceDown = false;
cv.addEventListener('contextmenu', e => e.preventDefault());
cv.addEventListener('pointerdown', e => {
  cv.setPointerCapture(e.pointerId);
  ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  if (ptrs.size === 2) { // two fingers: pan + pinch
    stroke = null; const [a, b] = [...ptrs.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 }; return;
  }
  if (e.button === 1 || e.button === 2 || tool === 'pan' || spaceDown) { panFrom = { x: e.offsetX, y: e.offsetY }; return; }
  const [x, y] = toTile(e.offsetX, e.offsetY);
  if (!inMap(x, y)) return;
  checkpoint();
  if (tool === 'building') { placeBuilding(x, y); changed(); return; }
  if (tool === 'special') { placeBuilding(x, y, stype, -1, stype === 'castle' ? castleOpts : null); changed(); return; }
  if (tool === 'base0' || tool === 'base1') { placeBase(tool === 'base0' ? 0 : 1, x, y); changed(); return; }
  stroke = { last: [x, y] }; paint(x, y); changed();
});
cv.addEventListener('pointermove', e => {
  const p = ptrs.get(e.pointerId);
  if (p) { p.x = e.offsetX; p.y = e.offsetY; }
  if (pinch && ptrs.size === 2) {
    const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    view.x += cx - pinch.cx; view.y += cy - pinch.cy; zoomAt(cx, cy, d / pinch.d);
    pinch = { d, cx, cy }; return;
  }
  if (panFrom) { view.x += e.offsetX - panFrom.x; view.y += e.offsetY - panFrom.y; panFrom = { x: e.offsetX, y: e.offsetY }; dirty = true; return; }
  const t = toTile(e.offsetX, e.offsetY);
  if (!hover || hover[0] !== t[0] || hover[1] !== t[1]) { hover = t; dirty = true; }
  if (stroke) {
    // fill the gap between pointer events so fast strokes stay continuous
    const [lx, ly] = stroke.last, n = Math.max(Math.abs(t[0] - lx), Math.abs(t[1] - ly));
    for (let k = 1; k <= n; k++) paint(Math.round(lx + (t[0] - lx) * k / n), Math.round(ly + (t[1] - ly) * k / n));
    stroke.last = t; if (n) changed();
  }
});
const up = e => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null; if (!ptrs.size) { stroke = null; panFrom = null; } };
cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
cv.addEventListener('pointerleave', () => { hover = null; dirty = true; });
cv.addEventListener('wheel', e => { e.preventDefault(); zoomAt(e.offsetX, e.offsetY, e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); return; }
  if (e.key === ' ') { spaceDown = true; e.preventDefault(); return; }
  if (e.key === '[') { setBrush(Math.max(1, brush - 2)); return; }
  if (e.key === ']') { setBrush(Math.min(9, brush + 2)); return; }
  if (e.key.toLowerCase() === 'm') { mirror = !mirror; tools(); dirty = true; return; }
  const t = TOOLS.find(t => t.key.toLowerCase() === e.key.toLowerCase());
  if (t) { tool = t.id; tools(); dirty = true; }
});
window.addEventListener('keyup', e => { if (e.key === ' ') spaceDown = false; });
window.addEventListener('resize', fit);

// ---------- side panel ----------
function setBrush(b) { brush = b; tools(); }
function tools() {
  const el = $('tools'); el.innerHTML = '';
  const h = t => { const x = document.createElement('h4'); x.textContent = t; el.append(x); };
  const btn = (html, on, fn, cls = '') => { const b = document.createElement('button'); b.className = cls + (on ? ' on' : ''); b.innerHTML = html; b.onclick = fn; el.append(b); return b; };
  h('Paint');
  for (const t of TOOLS.slice(0, 7)) btn(`<span>${t.icon}</span>${t.label}<span class="k">${t.key}</span>`, tool === t.id, () => { tool = t.id; tools(); }, 'tool');
  const sizes = document.createElement('div'); sizes.className = 'row';
  for (const s of [1, 3, 5, 9]) { const b = document.createElement('button'); b.textContent = s === 1 ? '1 tile' : '⌀' + s; b.className = brush === s ? 'on' : ''; b.onclick = () => setBrush(s); sizes.append(b); }
  el.append(sizes);
  h('Place');
  for (const t of TOOLS.slice(7, 11)) btn(`<span>${t.icon}</span>${t.label}<span class="k">${t.key}</span>`, tool === t.id, () => { tool = t.id; tools(); }, 'tool');
  if (tool === 'building') {
    const sel = document.createElement('select');
    for (const t of BTYPES) { const o = document.createElement('option'); o.value = t; o.textContent = `${ICON[t]} ${BUILDINGS[t].name}`; o.selected = t === btype; sel.append(o); }
    sel.onchange = () => { btype = sel.value; dirty = true; }; el.append(sel);
    const own = document.createElement('div'); own.className = 'row';
    for (const [v, l] of OWNERS) { const b = document.createElement('button'); b.textContent = l; b.className = bowner === v ? 'on' : ''; b.onclick = () => { bowner = v; tools(); }; own.append(b); }
    el.append(own);
    const hint = document.createElement('div'); hint.className = 'hint';
    hint.textContent = 'Tap the map to place, tap a building to remove it. Unclaimed buildings belong to whoever keeps a unit next to them for 5 s with no rival unit close by.';
    el.append(hint);
  }
  if (tool === 'special') {
    for (const t of SPECIAL_SITES) btn(`<span>${ICON[t]}</span>${BUILDINGS[t].name}`, stype === t, () => { stype = t; tools(); dirty = true; }, 'tool sub');
    if (stype === 'castle') {
      const g = document.createElement('div'); g.className = 'row';
      const gl = document.createElement('span'); gl.className = 'lbl'; gl.textContent = 'Guards'; g.append(gl);
      for (const n of [0, 2, 4, 6]) { const b = document.createElement('button'); b.textContent = n; b.className = castleOpts.guards === n ? 'on' : ''; b.onclick = () => { castleOpts.guards = n; tools(); }; g.append(b); }
      el.append(g);
      const st = document.createElement('div'); st.className = 'row';
      const sl = document.createElement('span'); sl.className = 'lbl'; sl.textContent = 'Stock'; st.append(sl);
      for (const k of Object.keys(CASTLE.stockSizes)) { const b = document.createElement('button'); b.textContent = Math.round(CASTLE.stockSizes[k] * 100) + '%'; b.title = k; b.className = castleOpts.stock === k ? 'on' : ''; b.onclick = () => { castleOpts.stock = k; tools(); }; st.append(b); }
      el.append(st);
    }
    const hint = document.createElement('div'); hint.className = 'hint';
    hint.textContent = SITE_INFO[stype] + ' Special sites belong to nobody at the start; they can only be claimed (and taken back), never built, damaged or demolished. Tap one to remove it.';
    el.append(hint);
  }
  h('View');
  btn(`<span>✋</span>Move view<span class="k">Space</span>`, tool === 'pan', () => { tool = 'pan'; tools(); }, 'tool');
  const z = document.createElement('div'); z.className = 'row';
  for (const [l, f] of [['−', 1 / 1.3], ['Fit', 0], ['+', 1.3]]) { const b = document.createElement('button'); b.textContent = l; b.onclick = () => f ? zoomAt(W / 2, H / 2, f) : fit(); z.append(b); }
  el.append(z);
  btn(`<span>⇋</span>Mirror ${mirror ? 'on' : 'off'}<span class="k">M</span>`, mirror, () => { mirror = !mirror; tools(); dirty = true; }, 'tool');
  const hint = document.createElement('div'); hint.className = 'hint';
  hint.textContent = 'Mirror copies every change to the opposite side, so both starts stay equal. Mouse: right-drag or Space+drag to move, wheel to zoom, [ ] brush size.';
  el.append(hint);
}

function status() {
  const p = MF.problems(m), count = c => m.res.reduce((a, v) => a + (v === c ? 1 : 0), 0);
  const water = m.terrain.reduce((a, v) => a + v, 0);
  $('status').innerHTML = (p.length ? `<span class="bad">⚠️ ${p.join(' · ')}</span>` : '<span class="good">✓ Ready to play</span>') +
    `<span>${m.seed != null ? 'from seed ' + m.seed : 'hand-made'}</span><span>water ${Math.round(water / N * 100)}% · trees ${count(R.TREE)} · gold ${count(R.GOLD)} · stone ${count(R.STONE)} · iron ${count(R.IRON)} · berries ${count(R.BERRY)} · buildings ${m.buildings.length}</span>`;
  $('name').value = m.name || '';
}

// ---------- dialogs and file actions ----------
function dialog(html) { const d = $('dialog'); d.querySelector('.card').innerHTML = html; d.classList.remove('hidden'); return d.querySelector('.card'); }
const close = () => $('dialog').classList.add('hidden');
$('dialog').addEventListener('click', e => { if (e.target.id === 'dialog') close(); });
function replaceMap(nm) { checkpoint(); m = nm; changed(); fit(); }

const actions = {
  new() {
    const c = dialog(`<h3>New map</h3><div class="muted">Start from a generated map (and change it), or from an empty meadow.</div>
      <input id="nseed" inputmode="numeric" placeholder="Seed – empty = random">
      <div class="row"><button data-k="seed">From seed</button><button data-k="blank">Empty map</button></div>
      <button data-k="cancel">Cancel</button>`);
    c.querySelector('[data-k=seed]').onclick = () => { const t = c.querySelector('#nseed').value.trim(); replaceMap(MF.fromSeed(t ? Number(t.replace(/\D/g, '').slice(-9)) || 0 : (Math.random() * 1e9) | 0)); close(); };
    c.querySelector('[data-k=blank]').onclick = () => { replaceMap(MF.blank()); close(); };
    c.querySelector('[data-k=cancel]').onclick = close;
  },
  open() { $('file').click(); },
  paste() {
    const c = dialog(`<h3>Load a map code</h3><textarea id="pcode" placeholder="STM1.…"></textarea><div class="muted" id="perr"></div>
      <div class="row"><button data-k="ok">Load</button><button data-k="cancel">Cancel</button></div>`);
    c.querySelector('[data-k=ok]').onclick = async () => { try { replaceMap(await MF.fromCode(c.querySelector('#pcode').value)); close(); } catch (e) { c.querySelector('#perr').textContent = '⚠️ ' + e.message; } };
    c.querySelector('[data-k=cancel]').onclick = close;
  },
  undo: doUndo, redo: doRedo,
  save() {
    const json = JSON.stringify(MF.toFile(m));
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    // name + fingerprint of the contents: every changed map gets its own file name (no "(1)", "(2)" copies)
    a.download = MF.fileName(m.name, json);
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  },
  async code() {
    const code = await MF.toCode(m);
    let copied = false; try { await navigator.clipboard.writeText(code); copied = true; } catch (e) { /* show it instead */ }
    const c = dialog(`<h3>Map code</h3><div class="muted">${copied ? 'Copied. ' : ''}Paste it into New game → Custom map, or into the map builder.${m.seed != null ? ' It is short because it only stores the seed and your changes.' : ''}</div>
      <textarea readonly>${code}</textarea><button data-k="ok">Done</button>`);
    c.querySelector('textarea').select(); c.querySelector('[data-k=ok]').onclick = close;
  },
  play() {
    const p = MF.problems(m);
    if (p.length) { const c = dialog(`<h3>Not playable yet</h3><div class="muted">${p.join('<br>')}</div><button data-k="ok">OK</button>`); c.querySelector('[data-k=ok]').onclick = close; return; }
    localStorage.setItem(PENDING, JSON.stringify(MF.toFile(m)));
    location.href = './?map=pending';
  },
};
document.querySelectorAll('#bar [data-a]').forEach(b => b.addEventListener('click', () => actions[b.dataset.a]()));
$('file').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { replaceMap(MF.fromFile(JSON.parse(await f.text()))); }
  catch (err) { const c = dialog(`<h3>Can't open this file</h3><div class="muted">${err.message}</div><button data-k="ok">OK</button>`); c.querySelector('[data-k=ok]').onclick = close; }
});
$('name').addEventListener('input', e => { m.name = e.target.value; persist(); });

tools(); fit(); status(); frame();
window.sandtableEditor = { get map() { return m; }, MF };
