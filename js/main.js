// Entry point: game loop, camera, selection & command handling, save/load, menus.
import { TILE, MAP_W, MAP_H, UNITS, BUILDINGS, BUILD_MENU, TILE_RES, PLAYER_COLORS, HOUSE_TIERS, GOALS, RES_ICON, JOBS, BUILD_GROUPS, CONSUME } from './config.js';
import { houseInfo, inputsOf, outputOf, supplierCandidates, linkedSuppliers, toggleRoute, routesOf, corridorsOf, depositsInRadius, setDig, DIG_GOOD } from './economy.js';
import { idx } from './map.js';
import * as S from './sim.js';
import { aiUpdate } from './ai.js';
import { createRenderer, towersInReach } from './render.js';
import { attachInput } from './input.js';
import { planRoad, buildRoad, removeRoad, roadCost, roadProblem, pendingRoad, cancelRoadJob } from './roads.js';
import { initUI, costText } from './ui.js';
import { rates } from './stats.js';
import * as MF from './mapfile.js';

const VERSION = 'v0.3.0';
const SAVE_KEY = 'sandtable.save.v1';          // pre-0.1.1 single slot (still read as a fallback)
const SLOT_KEYS = [0, 1, 2].map(i => `sandtable.autosave.${i}`); // rotating autosaves
const ICON = { watchman: '💂', villager: '👷', swordsman: '🗡️', archer: '🏹', manatarms: '🛡️', crossbow: '🎯', towncenter: '🏰', house: '🏠', farm: '🌾', storehouse: '📦', barracks: '⚔️', tower: '🗼', mill: '🌀', bakery: '🥖', toolmaker: '⚒️', ironmine: '⛏️', lumberjack: '🪓', marker: '🚩', fishery: '🎣', butcher: '🔪', sheepfarm: '🐑', weaver: '🧵', chapel: '⛪' };
const JOB_ICON = { Fisher: '🎣', Butcher: '🔪', Watchman: '💂',  Farmer: '🧑‍🌾', Logger: '🪓', Miner: '⛏️', Miller: '🌀', Baker: '🧑‍🍳', Smith: '🔨', Shepherd: '🐑', Weaver: '🧵' };
const NEED_ICON = { food: '🍖', bread: '🍞', protein: '🐟', cloth: '👕', chapel: '⛪', wood: '🪵', tools: '🛠️', full: '' };
const RES_NAME = { 1: 'Trees', 2: 'Gold mine', 3: 'Stone', 4: 'Berry bush', 5: 'Iron deposit' };

const canvas = document.getElementById('game');
const mini = document.getElementById('minimap');
const R = createRenderer(canvas, mini);
const ui = initUI();

let state = null;
let running = false;
let speed = 1;
const cam = { x: 0, y: 0, z: 1.4, vx: 0, vy: 0 };
const sel = { selected: new Set(), placing: null, ghost: null, mode: null, marker: null, box: null };
let alert = null;            // minimap alert {x,y,until}
let lastTap = { id: 0, t: 0 };
let idleCycle = 0;

// ---------- camera ----------
function zoomLimits() { const { W, H } = R.size; return [Math.max(0.5, Math.max(W / (MAP_W * TILE), H / (MAP_H * TILE))), 2.6]; }
function clampCam() {
  const { W, H } = R.size;
  const [zmin, zmax] = zoomLimits();
  cam.z = Math.max(zmin, Math.min(zmax, cam.z));
  const maxX = MAP_W * TILE - W / cam.z, maxY = MAP_H * TILE - H / cam.z;
  // the map edges may be scrolled out from under the HUD: top bar, side buttons, minimap and the
  // bottom panel (its current height) plus a margin
  const hud = hudInsets();
  const padTop = (hud.top + 40) / cam.z, padBot = (hud.bottom + 60) / cam.z;
  const padL = (hud.left + 40) / cam.z, padR = (hud.right + 40) / cam.z;
  cam.x = Math.max(-padL, Math.min(maxX + padR, cam.x));
  cam.y = Math.max(-padTop, Math.min(maxY + padBot, cam.y));
}
function hudInsets() {
  const box = id => { const e = document.getElementById(id); return e ? e.getBoundingClientRect() : { height: 0, width: 0 }; };
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--gap')) || 0;
  return { top: box('topbar').height, bottom: box('panel').height - gap, left: box('side').width + 8, right: 0 };
}
function centerOn(x, y) { const { W, H } = R.size; cam.x = x * TILE - W / 2 / cam.z; cam.y = y * TILE - H / 2 / cam.z + 40 / cam.z; clampCam(); }
const toWorld = (sx, sy) => [(cam.x + sx / cam.z) / TILE, (cam.y + sy / cam.z) / TILE];

// ---------- selection helpers ----------
const selEnts = () => [...sel.selected].map(id => state.byId.get(id)).filter(Boolean);
const ownUnits = () => selEnts().filter(e => e.kind === 'u' && e.owner === 0);
function select(ids) { sel.selected = new Set(ids); sel.mode = null; sel.buildGroup = null; }
function deselect() { select([]); sel.inspect = null; }

function hitTest(wx, wy) {
  const r = Math.max(0.5, 24 / (cam.z * TILE));
  let unit = null, best = Infinity;
  for (const e of state.ents) {
    if (e.kind !== 'u' || !S.isVisibleTo0(state, e)) continue;
    const d = Math.hypot(e.x - wx, (e.y - 0.35) - wy);
    if (d < r && d < best) { unit = e; best = d; }
  }
  const tx = Math.floor(wx), ty = Math.floor(wy);
  let building = null;
  for (const [x, y] of [[tx, ty], [tx, ty + 1]]) { // tall sprites (tower): also check the tile below
    if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) continue;
    const b = state.byId.get(state.map.occ[idx(x, y)]);
    if (b && S.isVisibleTo0(state, b)) { building = b; break; }
  }
  let res = null;
  if (tx >= 0 && ty >= 0 && tx < MAP_W && ty < MAP_H && state.map.res[idx(tx, ty)] && state.explored[idx(tx, ty)]) res = { tx, ty, type: state.map.res[idx(tx, ty)] };
  return { unit, building, res };
}

function onTap(sx, sy) {
  if (!running) return;
  const [wx, wy] = toWorld(sx, sy);
  if (sel.placing) {
    const s = BUILDINGS[sel.placing].size;
    const tx = Math.floor(wx - s / 2 + 0.5), ty = Math.floor(wy - s / 2 + 0.5);
    const problem = S.placeProblem(state, sel.placing, tx, ty, 0, { needExplored: true });
    sel.ghost = { tx, ty, ok: !problem, problem };
    return;
  }
  if (sel.mode === 'road') return roadTap(Math.floor(wx), Math.floor(wy));
  const hit = hitTest(wx, wy);
  let mine = ownUnits();
  const now = performance.now();

  if (sel.mode === 'patrol') {
    const b = hit.building;
    if (!b || b.owner !== 0 || b.type !== 'tower' || !b.done) { ui.toast('Tap one of your Watch Towers'); return; }
    if (!sel.patrolFirst) { sel.patrolFirst = b.id; ui.toast('Now tap the second tower'); return; }
    const err = S.cmdPatrol(state, [...sel.selected], sel.patrolFirst, b.id);
    if (err) { ui.toast(err); sel.patrolFirst = null; return; }
    sel.mode = null; sel.patrolFirst = null;
    ui.toast('💂 Patrolling – the land between the towers is yours while they keep watch');
    return;
  }
  if (sel.mode === 'routes') {
    const c = state.byId.get(sel.routeFor);
    const b = hit.building;
    if (!c || !b || b.owner !== 0) { ui.toast('Tap a highlighted building to link or unlink it'); return; }
    const r = toggleRoute(state, b.id, c.id);
    if (r === null) ui.toast(b === c ? 'Tap the suppliers, not the building itself' : `${BUILDINGS[b.type].name} can't supply the ${BUILDINGS[c.type].name} (wrong goods or more than 12 tiles away)`);
    else ui.toast(r ? `🔗 ${BUILDINGS[b.type].name} now delivers to the ${BUILDINGS[c.type].name}` : `Unlinked – it delivers to the storehouse`);
    return;
  }
  if (sel.mode === 'rally') {
    const b = selEnts().find(e => e.kind === 'b');
    if (b) b.rally = hit.res && TILE_RES[hit.res.type] ? { x: hit.res.tx + 0.5, y: hit.res.ty + 0.5, res: true, tx: hit.res.tx, ty: hit.res.ty } : { x: wx, y: wy };
    sel.mode = null; marker(wx, wy, '#fff');
    return;
  }
  if (sel.mode === 'amove' && mine.length) {
    S.cmdMove(state, mine.map(u => u.id), wx, wy, true);
    sel.mode = null; marker(wx, wy, '#ff5a4a');
    return;
  }

  if (mine.length) {
    // assigned villagers (farmers, loggers, millers, ...) are locked: orders only go to the free ones
    const free = mine.filter(u => !S.jobOf(state, u));
    if (!free.length && !(hit.unit && hit.unit.owner === 0)) {
      if (hit.building && hit.building.owner === 0) { select([hit.building.id]); return; }
      ui.toast(`🔒 ${mine.length > 1 ? 'These villagers are' : 'This villager is'} assigned – tap 🔓 Release first`);
      return;
    }
    if (free.length < mine.length && !(hit.unit && hit.unit.owner === 0)) ui.toast(`🔒 ${mine.length - free.length} assigned villager${mine.length - free.length > 1 ? 's stay' : ' stays'} at work`);
    mine = free.length ? free : mine;
    const ids = mine.map(u => u.id);
    const vills = mine.filter(u => u.type === 'villager');
    if (hit.unit) {
      if (hit.unit.owner !== 0) { S.cmdAttack(state, ids, hit.unit.id); marker(hit.unit.x, hit.unit.y, '#ff5a4a'); return; }
      return selectUnitTap(hit.unit, now);
    }
    if (vills.length && !hit.building && pendingRoad(state, idx(Math.floor(wx), Math.floor(wy)))) { S.cmdPave(state, vills.map(v => v.id), 0); marker(wx, wy, '#f0c040'); return; }
    if (hit.building) {
      const b = hit.building;
      if (b.owner < 0) { const [cx, cy] = S.centerOf(b); S.cmdMove(state, ids, cx, cy); marker(wx, wy, '#fff'); ui.toast('Keep a unit next to it for 5 s to claim it'); return; }
      if (b.owner !== 0) { S.cmdAttack(state, ids, b.id); marker(wx, wy, '#ff5a4a'); return; }
      if (vills.length && b.demolishing) { S.cmdHelpDemolish(state, vills.map(v => v.id), b.id); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && !b.done) { S.cmdBuild(state, vills.map(v => v.id), b.id); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && b.type !== 'farm' && b.hp < BUILDINGS[b.type].hp) { S.cmdRepair(state, vills.map(v => v.id), b.id); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && BUILDINGS[b.type].prod) { const w = S.cmdWork(state, vills.map(v => v.id), b.id); if (w) ui.toast(`No free ${BUILDINGS[b.type].name} for ${w} villager${w > 1 ? 's' : ''} – one worker each`); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && b.type === 'farm') { const w = S.cmdFarm(state, vills.map(v => v.id), b.id); if (w) ui.toast(`🌾 No free field for ${w} villager${w > 1 ? 's' : ''} – one farmer per field`); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && BUILDINGS[b.type].dropoff && vills.some(v => v.carry.n > 0)) { S.cmdDropoff(state, vills.map(v => v.id), b.id); marker(wx, wy, '#f0c040'); return; }
      select([b.id]); return;
    }
    if (hit.res && vills.length) {
      if (S.cmdGather(state, vills.map(v => v.id), hit.res.tx, hit.res.ty) === 'mine-only') { ui.toast('⛏️ Iron is dug by a Mine – build one touching the deposit'); return; }
      const others = mine.filter(u => u.type !== 'villager');
      if (others.length) S.cmdMove(state, others.map(u => u.id), wx, wy);
      marker(hit.res.tx + 0.5, hit.res.ty + 0.5, '#f0c040');
      return;
    }
    S.cmdMove(state, ids, wx, wy);
    marker(wx, wy, '#7cff7c');
    return;
  }
  // nothing commandable selected
  if (hit.unit) return selectUnitTap(hit.unit, now);
  if (hit.building) { select([hit.building.id]); return; }
  if (hit.res) { select([]); sel.inspect = hit.res; return; }
  select([]); sel.inspect = null;
}

function selectUnitTap(u, now) {
  if (u.owner === 0 && lastTap.id === u.id && now - lastTap.t < 400) {
    // double tap: all own units of that type on screen
    const { W, H } = R.size;
    const [x0, y0] = toWorld(0, 0), [x1, y1] = toWorld(W, H);
    select(state.ents.filter(e => e.kind === 'u' && e.owner === 0 && e.type === u.type && S.jobOf(state, e) === S.jobOf(state, u) && e.x >= x0 && e.x <= x1 && e.y >= y0 && e.y <= y1).map(e => e.id));
  } else select([u.id]);
  lastTap = { id: u.id, t: now };
  sel.inspect = null;
}

function onBox(x0, y0, x1, y1) {
  const [a, b] = toWorld(Math.min(x0, x1), Math.min(y0, y1));
  const [c, d] = toWorld(Math.max(x0, x1), Math.max(y0, y1));
  const ids = state.ents.filter(e => e.kind === 'u' && e.owner === 0 && e.x >= a && e.x <= c && e.y >= b && e.y <= d).map(e => e.id);
  if (ids.length) select(ids);
  setBoxMode(false);
}

function marker(x, y, color) { sel.marker = { x, y, color, t: performance.now() }; }

// ---------- side buttons ----------
let boxMode = false;
function setBoxMode(on) { boxMode = on; document.getElementById('btn-box').classList.toggle('on', on); }
document.getElementById('btn-box').addEventListener('click', () => setBoxMode(!boxMode));
document.getElementById('btn-idle').addEventListener('click', () => {
  const idle = state.ents.filter(e => e.type === 'villager' && e.owner === 0 && !e.task);
  if (!idle.length) return ui.toast('No idle villagers');
  const u = idle[idleCycle++ % idle.length];
  select([u.id]); centerOn(u.x, u.y);
});
document.getElementById('btn-army').addEventListener('click', () => {
  const army = state.ents.filter(e => e.kind === 'u' && e.owner === 0 && UNITS[e.type].military);
  if (!army.length) return ui.toast('No military units');
  select(army.map(a => a.id));
  const cx = army.reduce((s, a) => s + a.x, 0) / army.length, cy = army.reduce((s, a) => s + a.y, 0) / army.length;
  centerOn(cx, cy);
});
document.getElementById('btn-tc').addEventListener('click', () => {
  const tcs = state.ents.filter(e => e.type === 'towncenter' && e.owner === 0);
  if (!tcs.length) return;
  const tc = tcs[idleCycle++ % tcs.length];
  select([tc.id]); centerOn(tc.tx + 1.5, tc.ty + 1.5);
});
document.getElementById('btn-menu').addEventListener('click', () => openMenu());
mini.addEventListener('pointerdown', e => {
  const r = mini.getBoundingClientRect();
  centerOn((e.clientX - r.left) / r.width * MAP_W, (e.clientY - r.top) / r.height * MAP_H - 40 / cam.z / TILE);
  cam.vx = cam.vy = 0;
});

// ---------- command panel ----------
function buildPanel() {
  if (!state) return;
  const es = selEnts();
  const res = state.players[0].res;
  if (sel.placing) {
    const def = BUILDINGS[sel.placing];
    return ui.setPanel({
      icon: ICON[sel.placing], title: 'Place ' + def.name + (sel.placed ? ` (${sel.placed} placed)` : ''),
      note: sel.placing === 'tower' && sel.ghost ? (() => {
        const near = towersInReach(state, sel.ghost.tx, sel.ghost.ty).filter(x => x.d <= 20).length;
        return near ? `💂 Can patrol to ${near} tower${near > 1 ? 's' : ''} (green lines, max 20 tiles)` : '💂 No other tower within 20 tiles – watchmen can\'t patrol from here yet';
      })() : undefined,
      sub: sel.ghost ? (sel.ghost.ok ? 'Tap ✓ to build here, or tap elsewhere' : sel.ghost.problem === 'territory' ? (BUILDINGS[sel.placing].nearTerritory ? 'A Boundary Post must be next to your territory' : 'Outside your territory (dashed line) – tap inside it') : sel.ghost.problem === 'nodeposit' ? 'A Mine needs iron, gold or stone within 5 tiles (circle)' : sel.ghost.problem === 'notrees' ? 'A Lumberjack Hut needs trees within 6 tiles' : sel.ghost.problem === 'nowater' ? 'A Fishery must be built at the shore (water within 2 tiles)' : 'Can\'t build here – tap another spot') : (sel.placed ? 'Tap the map to place another, or Done' : 'Tap the map where it should go'),
      buttons: [
        { icon: '✓', label: 'Build', cls: 'ok', disabled: !(sel.ghost && sel.ghost.ok), onClick: confirmPlace },
        { icon: sel.placed ? '✔︎' : '✕', label: sel.placed ? 'Done' : 'Cancel', onClick: () => { sel.placing = null; sel.ghost = null; } },
      ],
    }, `place|${sel.placing}|${sel.placed}|${sel.ghost ? sel.ghost.tx + ',' + sel.ghost.ty + sel.ghost.ok : ''}`);
  }
  if (sel.mode === 'road') {
    const r = sel.road, n = r.plan && r.plan.tiles ? r.plan.newTiles : 0;
    const cost = roadCost(Math.max(1, n));
    const sub = r.erase ? 'Tap road tiles to remove them' : !r.a ? 'Tap where the road should start' : `${n} new tile${n === 1 ? '' : 's'} · ${costText(roadCost(n))} – tap further to extend, then ✓`;
    return ui.setPanel({ icon: '🛤️', title: r.erase ? 'Remove road' : 'Build road', sub,
      note: 'A free villager paves ordered tiles (idle ones first; a borrowed gatherer goes back afterwards). Tap ordered tiles with villagers selected to send more. On roads units and carts move at full speed; on open ground 30% slower.',
      buttons: r.erase ? [
        { icon: '🛤️', label: 'Build', onClick: () => { r.erase = false; } },
        { icon: '✔︎', label: 'Done', onClick: () => { sel.mode = null; } },
      ] : [
        { icon: '✓', label: 'Build', cls: 'ok', cost: n ? costText(roadCost(n)) : '', disabled: !n || !S.canAfford(state, 0, cost), onClick: confirmRoad },
        { icon: '↩︎', label: 'New start', disabled: !r.a, onClick: () => { r.a = null; r.plan = null; } },
        { icon: '🧹', label: 'Remove', onClick: () => { r.erase = true; r.a = null; r.plan = null; } },
        { icon: '✔︎', label: 'Done', onClick: () => { sel.mode = null; } },
      ] }, `road|${r.erase}|${r.a}|${n}|${S.canAfford(state, 0, cost)}`);
  }
  if (sel.mode === 'patrol') {
    return ui.setPanel({ icon: '🔁', title: 'Patrol route', sub: sel.patrolFirst ? 'Tap the second Watch Tower (max 20 tiles away)' : 'Tap the first Watch Tower',
      note: 'Watchmen walk between the towers; the land along the way (4 tiles each side) is yours while they patrol.',
      buttons: [{ icon: '✕', label: 'Cancel', onClick: () => { sel.mode = null; sel.patrolFirst = null; } }] }, 'patrol|' + sel.patrolFirst);
  }
  if (sel.mode === 'routes') {
    const c = state.byId.get(sel.routeFor);
    if (!c) { sel.mode = null; return; }
    const n = linkedSuppliers(state, c).length, cand = supplierCandidates(state, c).length;
    const what = inputsOf(c.type).map(g => RES_ICON[g]).join(' ');
    return ui.setPanel({ icon: '🔗', title: `Routes for ${BUILDINGS[c.type].name}`, sub: `${n} of ${cand} nearby suppliers linked (${what}). Tap one to link or unlink.`,
      note: 'Linked suppliers deliver here while there is room, the rest goes to the storehouse.',
      buttons: [{ icon: '✔︎', label: 'Done', onClick: () => { sel.mode = null; } }] }, `routes|${c.id}|${n}|${cand}`);
  }
  if (sel.mode) {
    const label = sel.mode === 'rally' ? 'Tap where new units should go' : 'Tap where to attack-move';
    return ui.setPanel({ icon: sel.mode === 'rally' ? '🚩' : '⚔️', title: sel.mode === 'rally' ? 'Set rally point' : 'Attack move', sub: label,
      buttons: [{ icon: '✕', label: 'Cancel', onClick: () => { sel.mode = null; } }] }, 'mode|' + sel.mode);
  }
  if (!es.length) {
    if (sel.inspect) {
      const i = idx(sel.inspect.tx, sel.inspect.ty);
      const t = state.map.res[i];
      if (t) return ui.setPanel({ icon: { 1: '🌲', 2: '🪙', 3: '🪨', 4: '🫐', 5: '⛓️' }[t], title: RES_NAME[t], sub: `${state.map.amt[i]} ${TILE_RES[t].res} left`, close: deselect }, 'insp|' + i + '|' + state.map.amt[i]);
    }
    return ui.setPanel({ note: 'Tap a unit or building to select it. Drag to scroll, pinch to zoom. ⬚ = box select.' }, 'none');
  }
  const first = es[0];
  const own = first.owner === 0;
  const affordSig = Object.values(res).map(v => Math.floor(v / 5)).join(',');

  if (first.kind === 'u') {
    const counts = {};
    for (const u of es) counts[u.type] = (counts[u.type] || 0) + 1;
    const types = Object.keys(counts);
    const title = es.length === 1 ? UNITS[first.type].name : types.map(t => `${counts[t]} ${counts[t] > 1 ? plural(UNITS[t].name) : UNITS[t].name}`).join(', ');
    let sub = own ? taskText(first) : 'Enemy';
    const assigned = own ? es.filter(u => S.jobOf(state, u)) : [];
    const freeVills = es.filter(u => u.type === 'villager' && !S.jobOf(state, u));
    let icon = ICON[first.type], title2 = title;
    if (own && es.length === 1 && assigned.length) {
      const job = S.jobOf(state, first), place = state.byId.get(first.task.id);
      title2 = job; icon = JOB_ICON[job] || icon;
      sub = job === 'Watchman' ? '🔒 Patrolling between two Watch Towers' : `🔒 Assigned to ${place ? BUILDINGS[place.type].name : 'a building'}`;
    } else if (own && assigned.length) sub = `🔒 ${assigned.length} assigned, ${es.length - assigned.length} free`;
    if (es.length === 1 && first.type === 'villager' && first.carry.n) sub += ` · carrying ${first.carry.n} ${first.carry.res}`;
    const buttons = [];
    if (own && assigned.length) {
      buttons.push({ icon: '🔓', label: assigned.length > 1 ? `Release ${assigned.length}` : 'Release', onClick: () => { S.cmdStop(state, assigned.map(u => u.id)); ui.toast(`🔓 Released – ${assigned.length > 1 ? 'they are' : 'the villager is'} free for new orders`); } });
      if (es.length === 1 && first.task.id) buttons.push({ icon: '📍', label: 'Workplace', onClick: () => { const p = state.byId.get(first.task.id); if (p) { select([p.id]); centerOn(...S.centerOf(p)); } } });
    }
    if (own) {
      if (freeVills.length) {
        const group = BUILD_GROUPS.find(g => g.id === sel.buildGroup);
        if (group) {
          buttons.push({ icon: '‹', label: 'Back', cls: 'back', onClick: () => { sel.buildGroup = null; } });
          for (const t of group.items) {
            const def = BUILDINGS[t];
            buttons.push({ icon: ICON[t], label: def.short || def.name, cost: costText(def.cost), disabled: !S.canAfford(state, 0, def.cost), onClick: () => startPlacing(t) });
          }
        } else for (const g of BUILD_GROUPS) {
          // a group is dimmed when nothing in it is affordable
          const any = g.items.some(t => S.canAfford(state, 0, BUILDINGS[t].cost));
          buttons.push({ icon: g.icon, label: g.label, cls: 'group', disabled: !any, onClick: () => { sel.buildGroup = g.id; } });
        }
        if (!group) buttons.push({ icon: '🛤️', label: 'Roads', cls: 'group', onClick: startRoads });
      }
      if (es.some(u => u.type === 'watchman' && !S.jobOf(state, u))) buttons.push({ icon: '🔁', label: 'Patrol', onClick: () => { sel.selected = new Set(es.filter(u => u.type === 'watchman' && !S.jobOf(state, u)).map(u => u.id)); sel.mode = 'patrol'; sel.patrolFirst = null; } });
      if (es.some(u => UNITS[u.type].military && !S.jobOf(state, u))) buttons.push({ icon: '⚔️', label: 'Attack move', onClick: () => { sel.mode = 'amove'; } });
      if (es.length > assigned.length) buttons.push({ icon: '✋', label: 'Stop', onClick: () => S.cmdStop(state, es.filter(u => !S.jobOf(state, u)).map(e => e.id)) });
    }
    const hp = es.length === 1 ? [first.hp, S.maxHp(first)] : null;
    return ui.setPanel({ icon, title: title2, sub, hp, buttons, close: deselect },
      `u|${sel.buildGroup}|${es.map(e => e.id).join(',')}|${sub}|${hp ? Math.ceil(hp[0]) : ''}|${affordSig}`);
  }

  // building
  const b = first, def = BUILDINGS[b.type];
  const buttons = [], queue = [];
  let sub = own ? '' : b.owner < 0 ? 'Unclaimed' : 'Enemy';
  let note = '', title = def.name;
  if (b.owner < 0) {
    sub = b.claim ? `${b.claim.p === 0 ? 'You are' : 'The enemy is'} claiming it – ${Math.floor(b.claim.t / 5 * 100)}%` : 'Unclaimed';
    note = 'Nobody owns this building. Select units and tap it: a unit that stays next to it for 5 s, with no enemy unit close by, claims it for you.';
  }
  if (own && !b.done) sub = `Under construction ${Math.floor(b.progress * 100)}%`;
  else if (own && b.type === 'farm') sub = (b.crop === 'wheat' ? (routesOf(b).some(id => state.byId.get(id)) ? `🔗 Wheat → ${routesOf(b).filter(id => state.byId.get(id)).length > 1 ? 'mills' : 'Mill'} · ` : 'Wheat → storehouse · ') : '') + (b.food > 0 ? `${Math.floor(b.food)} left`
    : b.sow != null ? `Sowing ${Math.floor(b.sow * 100)}%`
    : `Fallow – tap it with a villager to resow (${costText(def.resowCost)})`);
  else if (own && b.hp < def.hp) sub = '🔨 Damaged – select villagers and tap it to repair';
  else if (own && b.type === 'house') {
    const h = houseInfo(state, b);
    title = h.tier.name;
    sub = `${h.tier.people}: ${h.residents}/${h.cap} · taxes ${h.tax.toFixed(1)} ${RES_ICON.gold}/min`;
    const needs = h.needs.map(n => `${NEED_ICON[n.need]}${n.ok ? '✓' : '✗'}`).join('  ');
    let up = '';
    if (h.next) {
      const what = h.upBlock === 'full' ? 'house must be full' : h.upBlock ? `needs ${NEED_ICON[h.upBlock] || ''} ${h.upBlock}` : `upgrading… ${Math.ceil(20 - h.upT)}s`;
      up = ` · Next: ${h.next.name} (${what})`;
    }
    note = `Needs: ${needs}${up}`;
  }
  else if (own && b.type === 'marker') sub = 'Claims land within 5 tiles';
  else if (own && b.type === 'tower' && b.done) { const n = corridorsOf(state, b.id).length; sub = n ? `💂 ${n} patrol route${n > 1 ? 's' : ''} from here` : 'No patrols – select Watchmen and tap 🔁 Patrol'; }
  else if (own && def.pop) sub = `+${def.pop} population`;
  else if (own && def.dropoff) sub = 'Villagers drop off resources here';
  if (own && b.done && b.type === 'farm') {
    const farmer = S.activeFarmer(state, b);
    if (farmer) buttons.push({ icon: '🔓', label: 'Release', onClick: () => { S.cmdStop(state, [farmer.id]); ui.toast('🔓 Farmer released'); } });
    const wheat = b.crop === 'wheat';
    buttons.push({ icon: wheat ? '🌾' : '🍖', label: wheat ? 'Crop: wheat' : 'Crop: food', onClick: () => { S.cmdSetCrop(state, b.id, wheat ? 'food' : 'wheat'); ui.toast(wheat ? '🍖 This field now grows food' : '🌾 This field now grows wheat for the mill'); } });
    const on = b.resow !== false;
    buttons.push({ icon: on ? '🔁' : '⏸️', label: on ? 'Auto-resow on' : 'Auto-resow off', cls: on ? 'on' : '',
      onClick: () => { const n = S.cmdSetResow(state, b.id, !on); ui.toast(`🌾 Auto-resow ${!on ? 'on' : 'off'}${n > 1 ? ` for ${n} connected fields` : ''}`); } });
  }
  if (own && b.done && def.prod) {
    const outText = def.gather ? '1' + RES_ICON[outputOf(b)] : Object.entries(def.prod.out).map(([k, v]) => v + RES_ICON[k]).join('');
    const sideText = def.prod.side ? `, and every ${def.prod.side.every === 3 ? '3rd' : def.prod.side.every + 'th'} time ${def.prod.side.n}${RES_ICON[def.prod.side.good]} (old sheep for the Butcher)` : '';
    const recipe = `${Object.entries(def.prod.in).map(([k, v]) => v + RES_ICON[k]).join(' + ')} → ${outText} every ${def.prod.time}s${sideText}`;
    if (def.gather && def.gather.codes.length > 1) {
      title = `Mine (${outputOf(b)})`;
      const kinds = depositsInRadius(state, b);
      // show the choice whenever there is something else to dig (also when the current deposit is used up)
      if (kinds.some(code => code !== b.dig)) for (const code of kinds) {
        const g = DIG_GOOD[code];
        buttons.push({ icon: RES_ICON[g], label: `Dig ${g}`, cls: b.dig === code ? 'on' : '', onClick: () => { if (b.dig !== code && setDig(state, b, code)) ui.toast(`⛏️ The mine now digs ${g}`); } });
      }
    }
    const status = { nofish: '🐟 No fish left within 7 tiles – it recovers slowly', nores: b.type === 'lumberjack' ? '🌲 No trees left within 6 tiles' : depositsInRadius(state, b).length ? `⛏️ No ${outputOf(b)} left in reach – switch below` : '⛏️ Nothing left to dig within 5 tiles', working: `Working ${Math.floor((b.pt || 0) * 100)}%`, noworker: '👷 No worker – tap it with a villager', noinput: `Waiting for ${(b.missing || []).map(k => RES_ICON[k] + ' ' + k).join(', ')}`, full: 'Storage full – cart on its way', nostore: '📦 No Storehouse/Town Center within 16 tiles' }[b.status] || '';
    sub = (def.gather || def.fish) && b.status === 'working' ? (b.type === 'lumberjack' ? 'Loggers at work' : b.type === 'fishery' ? 'Fishing' : 'Miners at work') : status;
    const stock = inputsOf(b.type).map(g => `${RES_ICON[g]} ${Math.floor((b.inStock && b.inStock[g]) || 0)}/10`).join('  ');
    const out = outputOf(b), targets = routesOf(b).map(id => state.byId.get(id)).filter(Boolean).map(t => BUILDINGS[t.type].name);
    note = recipe + (stock ? ` · in store: ${stock}` : '') + (out ? ` · delivers to: ${targets.length ? targets.join(', ') + ' (storehouse when full)' : 'storehouse'}` : '');
    if (inputsOf(b.type).length) buttons.push({ icon: '🔗', label: 'Routes', onClick: () => { sel.mode = 'routes'; sel.routeFor = b.id; } });
    const workers = S.activeWorkers(state, b), slots = S.workerSlots(b);
    sub = `👷 ${workers.length}/${slots} · ` + sub;
    if (def.fish) note = `The fisher rows out to spots with fish within ${def.fish.radius} tiles and moves on when a spot is fished out (it recovers slowly) · fish stored ${Math.floor(b.out || 0)} · delivers to: ${targets.length ? targets.join(', ') : 'storehouse'}`;
    if (def.gather) note = `${JOBS[b.type]}s ${b.type === 'lumberjack' ? 'fell trees' : 'dig ' + outputOf(b)} within ${def.gather.radius} tiles, ${def.gather.rateMul}× faster than villagers` + (out ? ` · ${outputOf(b)} stored ${Math.floor(b.out || 0)} · delivers to: ${targets.length ? targets.join(', ') + ' (storehouse when full)' : 'storehouse'}` : '');
    if (workers.length) buttons.push({ icon: '🔓', label: 'Release', onClick: () => { S.cmdStop(state, workers.map(w => w.id)); ui.toast(`🔓 ${workers.length} worker${workers.length > 1 ? 's' : ''} released`); } });
    if (workers.length < slots) buttons.push({ icon: '👷', label: 'Get worker', onClick: () => {
      const [cx, cy] = S.centerOf(b);
      const cand = state.ents.filter(e => e.type === 'villager' && e.owner === 0 && (!e.task || e.task.k === 'gather'))
        .sort((a, c) => (!!a.task - !!c.task) || Math.hypot(a.x - cx, a.y - cy) - Math.hypot(c.x - cx, c.y - cy));
      if (!cand.length) return ui.toast('No idle or gathering villager available');
      S.cmdWork(state, [cand[0].id], b.id); ui.toast('👷 A villager is on the way');
    } });
  }
  if (own && b.type === 'chapel' && b.done) {
    const served = state.ents.filter(e => e.type === 'house' && e.owner === 0 && Math.hypot(e.tx + 1 - b.tx - 1, e.ty + 1 - b.ty - 1) <= def.service).length;
    sub = `Serves ${served} house${served === 1 ? '' : 's'} within ${def.service} tiles`;
    note = 'Townhouses need a chapel nearby (circle).';
  }
  if (own && b.type === 'towncenter') {
    const pl = state.players[0];
    buttons.push({ icon: '🛤️', label: 'Roads', onClick: startRoads });
    note = `Town: ${pl.residents || 0} residents · taxes +${(pl.taxPerMin || 0).toFixed(0)} ${RES_ICON.gold}/min` + ((pl.short || []).length ? ` · short of ${pl.short.map(n => NEED_ICON[n]).join(' ')}` : '');
  }
  if (own && b.done && def.trains) {
    for (const t of def.trains) {
      const u = UNITS[t];
      buttons.push({ icon: ICON[t], label: u.name, cost: costText(u.cost), disabled: !S.canAfford(state, 0, u.cost), onClick: () => { const r = S.cmdTrain(state, b.id, t); if (!r.ok) ui.toast(r.reason); } });
    }
    buttons.push({ icon: '🚩', label: 'Rally point', onClick: () => { sel.mode = 'rally'; } });
    b.queue.forEach((q, i) => queue.push({ icon: ICON[q.type], progress: q.t / UNITS[q.type].time, blocked: q.blocked, onClick: () => S.cmdCancelTrain(state, b.id, i) }));
    if (b.queue[0] && b.queue[0].blocked) sub = '⚠️ Population limit – build houses';
  }
  const lastTC = b.type === 'towncenter' && b.done && !state.ents.some(e => e !== b && !e.dead && e.owner === 0 && e.type === 'towncenter' && e.done);
  if (own && b.demolishing) {
    const n = state.ents.filter(u => u.kind === 'u' && !u.dead && u.task && u.task.k === 'demolish' && u.task.id === b.id).length;
    const pct = Math.floor(100 * b.demoT / S.demolishTime(b));
    sub = `🔨 Being demolished – ${pct}% · ` + (n ? `${n} villager${n > 1 ? 's' : ''} at work` : 'waiting for a free villager');
    note = `Refund when it's gone: ${costText(S.demolishRefund(b)) || 'nothing'}. Tap it with villagers selected to send more help.`;
    buttons.length = 0;
    buttons.push({ icon: '↩︎', label: 'Stop demolishing', onClick: () => { S.cmdStopDemolish(state, b.id); ui.toast(`${def.name} keeps standing`); } });
  } else if (own && !lastTC) {
    // two taps: Demolish, then confirm (resets after 3 s)
    const armed = sel.demolish === b.id && performance.now() < sel.demolishUntil;
    const refund = costText(S.demolishRefund(b));
    buttons.push({ icon: armed ? '⚠️' : '🔨', label: armed ? 'Tap to confirm' : b.done ? 'Demolish' : 'Cancel', cls: armed ? 'danger' : '', cost: refund ? '+' + refund : '',
      onClick: () => {
        if (!armed) { sel.demolish = b.id; sel.demolishUntil = performance.now() + 3000; setTimeout(() => ui.forcePanel(), 3050); return; }
        const err = S.cmdDemolish(state, 0, b.id);
        sel.demolish = null;
        if (err) return ui.toast(err);
        if (!b.done) { ui.toast(`🔨 ${def.name} cancelled${refund ? ' · ' + refund + ' back' : ''}`); select([]); }
        else ui.toast(`🔨 A villager is coming to take the ${def.name} down`);
      } });
  }
  return ui.setPanel({ icon: ICON[b.type], title, sub, hp: [b.hp, def.hp], buttons, queue, note, close: deselect },
    `b|${sel.demolish === b.id && performance.now() < sel.demolishUntil}|${b.demolishing}|${b.claim ? b.claim.p + ':' + Math.floor(b.claim.t) : ''}|${b.id}|${b.dig}|${b.side ? JSON.stringify(b.side) : ''}|${b.resow}|${b.crop}|${routesOf(b).join(',')}|${S.activeWorkers(state, b).length}|${S.activeFarmer(state, b) ? 1 : 0}|${sub}|${note}|${Math.ceil(b.hp)}|${b.queue.map(q => q.type + Math.floor(q.t / UNITS[q.type].time * 20)).join(',')}|${affordSig}`);
}

// Men-at-Arms, Watchmen, Crossbowmen, Villagers ...
const plural = n => n === 'Man-at-Arms' ? 'Men-at-Arms' : /man$/.test(n) ? n.replace(/man$/, 'men') : n + 's';

function taskText(u) {
  const t = u.task;
  if (!t) return 'Idle';
  if (t.k === 'farm') { const f = state.byId.get(t.id); if (f && f.food <= 0 && t.ph === 'work') return 'Sowing the field'; }
  return { move: 'Moving', amove: 'Attack-moving', attack: 'Attacking', gather: `Gathering ${t.res}`, farm: 'Farming', work: 'Working', build: 'Building', repair: 'Repairing', drop: 'Dropping off' }[t.k] || '';
}

// ---- road tool: tap a start tile, then an end tile; the road follows the cheapest line ----
function startRoads() { sel.mode = 'road'; sel.road = { a: null, plan: null, erase: false }; sel.placing = null; }
const ROAD_WHY = { blocked: 'Roads go on open ground – not on buildings, trees or water', territory: 'Roads can only be built in your territory', unreachable: 'No way through your territory to there' };
function roadTap(tx, ty) {
  const r = sel.road;
  if (r.erase) { if (cancelRoadJob(state, 0, tx, ty)) ui.toast('Planned tile cancelled (stone back)'); else if (removeRoad(state, 0, tx, ty)) ui.toast('Road removed (half the stone back)'); else ui.toast('Tap a road tile to remove it'); return; }
  if (!r.a) {
    const p = state.map.road[ty * MAP_W + tx] ? null : roadProblem(state, 0, tx, ty);
    if (p) return ui.toast(ROAD_WHY[p]);
    r.a = [tx, ty]; r.plan = planRoad(state, 0, r.a, r.a); return;
  }
  const plan = planRoad(state, 0, r.a, [tx, ty]);
  if (plan.problem) return ui.toast(ROAD_WHY[plan.problem] || 'Can\'t build a road there');
  r.plan = plan;
}
function confirmRoad() {
  const r = sel.road;
  if (!r.plan || !r.plan.tiles) return;
  const n = buildRoad(state, 0, r.plan.tiles);
  if (n < r.plan.newTiles) ui.toast(n ? `🛤️ ${n} tiles ordered – out of stone for the rest` : 'Not enough stone');
  else ui.toast(n ? `🛤️ ${n} road tile${n === 1 ? '' : 's'} ordered – a free villager paves them` : 'Already a road');
  if (n) { r.a = r.plan.tiles[r.plan.tiles.length - 1]; r.plan = planRoad(state, 0, r.a, r.a); } // carry on from the end
}

function startPlacing(type) {
  const def = BUILDINGS[type];
  if (!S.canAfford(state, 0, def.cost)) return ui.toast('Not enough ' + S.missing(state, 0, def.cost).join(' & '));
  sel.placing = type; sel.ghost = null; sel.placed = 0;
}

function confirmPlace() {
  if (!sel.ghost || !sel.ghost.ok) return;
  const vills = ownUnits().filter(u => u.type === 'villager').map(u => u.id);
  const r = S.cmdPlaceBuilding(state, 0, sel.placing, sel.ghost.tx, sel.ghost.ty, vills, { queue: sel.placed > 0 });
  if (!r.ok) { ui.toast(r.reason); return; }
  sel.placed++;
  if (r.helpers) ui.toast(`👷 ${r.helpers} idle villager${r.helpers > 1 ? 's' : ''} came to help`);
  // stay in placement mode for the same building type while affordable
  sel.ghost = null;
  const def = BUILDINGS[sel.placing];
  if (!S.canAfford(state, 0, def.cost)) { ui.toast(`Placed ${sel.placed} – not enough ${S.missing(state, 0, def.cost).join(' & ')} for more`); sel.placing = null; }
}

// ---------- events ----------
function handleEvents() {
  for (const ev of state.events) {
    if (ev.type === 'attacked') { ui.toast('⚠️ You are under attack!', 'bad'); alert = { x: ev.x, y: ev.y, until: performance.now() + 6000 }; vibrate(80); }
    else if (ev.type === 'corridorLost' && ev.owner === 0) ui.toast('💂 A patrol corridor lapsed – no watchmen on that route');
    else if (ev.type === 'townGrew' && ev.owner === 0) ui.toast(`🏘️ Your town grew – Town Center land radius now ${ev.radius}`);
    else if (ev.type === 'houseUp' && ev.owner === 0) ui.toast(`⬆️ A house became a ${HOUSE_TIERS[ev.tier].name}`);
    else if (ev.type === 'provoked') ui.toast('⚔️ You attacked – the enemy will fight back now', 'bad');
    else if (ev.type === 'fallow' && ev.owner === 0) ui.toast(`🌾 Field empty – need ${costText(BUILDINGS.farm.resowCost)} to resow`);
    else if (ev.type === 'repairStopped' && ev.owner === 0) ui.toast('🔨 Repair stopped – not enough ' + ev.missing.join(' & '));
    else if (ev.type === 'repaired' && ev.owner === 0) ui.toast(`🔨 ${BUILDINGS[ev.building].name} repaired`);
    else if (ev.type === 'claimed') ui.toast(ev.owner === 0 ? `🏳️ You claimed the ${BUILDINGS[ev.building].name}` : `🚩 The enemy claimed a ${BUILDINGS[ev.building].name}`);
    else if (ev.type === 'digSwitch' && ev.owner === 0) ui.toast(`⛏️ No ${ev.from} left in reach – a mine now digs ${ev.to}`);
    else if (ev.type === 'demolished' && ev.owner === 0 && ev.done) ui.toast(`🔨 ${BUILDINGS[ev.building].name} demolished`);
    else if (ev.type === 'built' && ev.owner === 0) ui.toast(`${ICON[ev.building]} ${BUILDINGS[ev.building].name} finished`);
    else if (ev.type === 'gameover') gameOver(ev.winner, ev.reason);
  }
  state.events.length = 0;
}
function vibrate(ms) { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) { /* not on iOS */ } }

// ---------- loop ----------
let last = performance.now(), hudT = 0, miniT = 0, saveT = 0;
// The loop must never die: an error is shown on screen (so it can be reported) and the game pauses.
let lastError = null;
function frame(now) {
  try { tick(now); }
  catch (e) { reportError(e); }
  requestAnimationFrame(frame);
}
function reportError(e) {
  console.error(e);
  const msg = `${e && e.message || e}\n${(e && e.stack || '').split('\n').slice(0, 4).join('\n')}`;
  if (lastError === msg) return;
  lastError = msg;
  running = false;
  const o = ui.showOverlay(`<h2>Something went wrong</h2>
    <p class="ver">The game is paused. Please send a screenshot of this to fix it.</p>
    <pre class="err">${VERSION} · game time ${state ? Math.floor(state.time) : 0}s\n${msg.replace(/</g, '&lt;')}</pre>
    <button data-a="resume" class="primary">Try to continue</button>
    <button data-a="menu" class="small">Menu</button>`);
  o.querySelector('[data-a=resume]').addEventListener('click', () => { ui.hideOverlay(); running = true; last = performance.now(); });
  o.querySelector('[data-a=menu]').addEventListener('click', () => openMenu());
}
window.addEventListener('error', e => reportError(e.error || e.message));
window.addEventListener('unhandledrejection', e => reportError(e.reason));

function tick(now) {
  const rdt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state) {
    if (running) {
      const dt = rdt * speed;
      // sub-step at high speed to keep the simulation stable
      const steps = Math.ceil(dt / 0.05);
      for (let i = 0; i < steps; i++) { aiUpdate(state, 1, dt / steps); S.update(state, dt / steps); }
      handleEvents();
      for (const id of [...sel.selected]) if (!state.byId.has(id)) sel.selected.delete(id);
      saveT += rdt;
      if (saveT > 30) { saveT = 0; autosave(); }
    }
    // camera momentum
    if (Math.abs(cam.vx) + Math.abs(cam.vy) > 0.01) {
      cam.x -= cam.vx * rdt * 1000 / cam.z; cam.y -= cam.vy * rdt * 1000 / cam.z;
      const k = Math.pow(0.004, rdt); cam.vx *= k; cam.vy *= k;
      clampCam();
    }
    R.draw(state, cam, sel, now);
    hudT -= rdt; miniT -= rdt;
    if (hudT <= 0) {
      hudT = 0.2;
      const idle = state.ents.filter(e => e.type === 'villager' && e.owner === 0 && !e.task).length;
      const popBlocked = state.ents.some(e => e.owner === 0 && e.kind === 'b' && e.queue[0] && e.queue[0].blocked);
      ui.updateHud(state, { idle, popBlocked });
      buildPanel();
    }
    if (miniT <= 0) { miniT = 0.3; R.drawMinimap(state, cam, alert && alert.until > now ? alert : null); }
  }
}

// ---------- game lifecycle ----------
function startGame(s) {
  state = s;
  requestPersistence();
  R.rebuildTerrain(state);
  select([]); sel.placing = null; sel.ghost = null; sel.inspect = null;
  const tc = state.ents.find(e => e.type === 'towncenter' && e.owner === 0) || state.ents.find(e => e.owner === 0);
  cam.z = 1.4;
  if (tc) centerOn(...S.centerOf(tc));
  running = true;
  ui.hideOverlay();
  ui.forcePanel();
  autosave();
}

// Autosaves rotate through 3 slots; loading picks the newest one that still parses,
// so one corrupted or half-written save can't lose the game.
let slotIdx = 0;
function autosave() {
  if (!state) return;
  try {
    if (state.winner >= 0) { clearSaves(); return; }
    const entry = JSON.stringify({ t: Date.now(), d: S.serialize(state) });
    try { localStorage.setItem(SLOT_KEYS[slotIdx], entry); }
    catch (e) { localStorage.removeItem(SLOT_KEYS[(slotIdx + 1) % 3]); localStorage.setItem(SLOT_KEYS[slotIdx], entry); } // quota: drop oldest, retry
    slotIdx = (slotIdx + 1) % SLOT_KEYS.length;
  } catch (e) { console.warn('autosave failed', e); }
}
function savedEntries() {
  const out = [];
  SLOT_KEYS.forEach((k, i) => { try { const v = localStorage.getItem(k); if (v) { const o = JSON.parse(v); out.push({ t: o.t, d: o.d, i }); } } catch (e) { /* corrupt slot */ } });
  try { const old = localStorage.getItem(SAVE_KEY); if (old) out.push({ t: 0, d: old, i: -1 }); } catch (e) { /* ignore */ }
  return out.sort((a, b) => b.t - a.t);
}
const hasSave = () => savedEntries().length > 0;
function loadAutosave() {
  for (const e of savedEntries()) {
    try { const s = S.deserialize(e.d); if (e.i >= 0) slotIdx = (e.i + 1) % SLOT_KEYS.length; return s; }
    catch (err) { console.warn('skipping unreadable save', err); }
  }
  return null;
}
function clearSaves() { for (const k of [...SLOT_KEYS, SAVE_KEY]) try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }

// Ask the browser to keep our storage even when the device is low on space.
// iOS 17+ decides with heuristics (e.g. whether the app runs from the Home Screen).
async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch (e) { /* not supported */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { autosave(); if (running) { running = false; openMenu(); } }
});
window.addEventListener('pagehide', autosave);

// ---------- menus ----------
const HELP = `
<h2>How to play</h2>
<ul class="help">
<li><b>Tap</b> a unit to select it. <b>Double-tap</b> selects all of that type on screen. <b>⬚</b> then drag = box select.</li>
<li>With units selected, <b>tap the ground</b> to move, a <b>tree/mine/bush</b> to gather, an <b>enemy</b> to attack.</li>
<li><b>Drag</b> to scroll, <b>pinch</b> to zoom, tap the <b>minimap</b> to jump.</li>
<li>Villagers build: pick a building, tap the map, then ✓. You stay in placement mode to place more of the same (the villagers build them one after another) – tap Done when finished. Idle villagers nearby come to help; villagers who build a farm start farming it (or a free field nearby). Tap an unfinished building to help, or a damaged one to repair it (costs some resources).</li>
<li>Tap <b>✕</b> in the bottom panel to deselect.</li>
<li>Houses add population. Farms give food once the berries run out; when a field is empty its farmer resows it for 🪵60. Each farm has an auto-resow toggle that also applies to farms touching it; new farms placed next to a field copy its setting. Tap a fallow field with a villager to resow it by hand. Storehouses shorten walks.</li>
<li><b>Territory</b>: most buildings must go inside your dashed border. Every finished building claims some land around it (Town Center 10, Storehouse 7, Chapel 5, Boundary Post 5, Tower 4, others 3, fields 2). Houses claim more as they upgrade (3/4/5) and the Town Center's land grows with your residents (+1 per 13, up to +8). A 🚩 Boundary Post (20 wood) placed next to your border is the cheap way to push it out. Town Centers, Storehouses and Watch Towers can be built anywhere you have explored for bigger jumps.</li>
<li><b>Residents</b> move into houses while their needs are met and pay taxes in gold. Full huts upgrade to Citizen houses once you have bread, and later to Townhouses (bread, cloth and a chapel nearby). No food → residents leave.</li>
<li><b>Production</b>: fields can grow 🍖 food or 🌾 wheat (button in the field's panel). Mill: wheat → flour, Bakery: flour → bread, Toolmaker: iron + wood → tools. Each needs one worker (tap it with a villager) and a Storehouse or Town Center within 16 tiles; carts bring the goods there.</li>
<li><b>Arrows</b> when you select a building: yellow = supply route, white = delivery to the storehouse, blue = inputs fetched from the storehouse. Select a Storehouse to see what is delivered to it.</li>
<li><b>Supply routes</b>: a wheat field delivers to its mill, a mill to its bakery, sheep farms to their weaver, an Iron Mine to its toolmaker – linked automatically when built (within 12 tiles). Change them with 🔗 Routes in the receiving building's panel. When a building's input store (10) is full, goods go to the storehouse instead, and its cart fetches missing inputs from there.</li>
<li><b>Lumberjack Hut</b>: two villagers become loggers (1.5× faster, carry 15) and fell trees within 6 tiles; its cart takes the wood to the storehouse or a linked Toolmaker.</li>
<li><b>Assigned villagers are locked</b> (🔒): farmers and workers ignore orders until you tap 🔓 Release in their panel or the building's. They wear their job's clothes.</li>
<li>A supplier with several linked receivers takes turns delivering to them; if one is full on arrival, the load goes to the storehouse.</li>
<li><b>Watchmen</b> (Barracks): select them, tap 🔁 Patrol and two Watch Towers up to 20 tiles apart. While they patrol, the land along the route (4 tiles each side) is yours; it lapses 30 s after the last watchman leaves. Buildings keep their own land.</li>
<li>A <b>Mine</b> (two miners) digs iron, gold or stone within 5 tiles (switch in its panel if several are in reach) – 1.6× faster than villagers. Iron only comes from mines; gold and stone can also be mined by hand. Men-at-Arms and Crossbowmen need 🛠️ tools.</li>
<li><b>Demolish</b> 🔨 (in a building's panel, tap twice): a finished building stops working and a free villager takes it down (half its build time; send more villagers to go faster). You get half its cost back plus the goods stored in it. An unfinished foundation is cancelled at once with a full refund.</li>
<li><b>Map builder</b> 🗺️ (menu, best on a computer): paint water, trees and deposits, set both starts, place buildings that are yours, the enemy's or unclaimed. Mirror keeps both sides equal. Save it as a file or copy a short map code, then load it in New game → Map, or press ▶ Play. <b>Unclaimed buildings</b> 🏳️ belong to whoever keeps a unit next to them for 5 s with no rival unit close by – the enemy tries too.</li>
<li><b>Economy overview</b>: tap the resource bar at the top. It shows, per minute over the last 2 minutes, how much of each good is made and used, by whom, and what your residents want – so you can see where a chain is short.</li>
<li><b>Roads</b> 🛤️ (Town Center or the build menu): tap a start and an end tile, then ✓. A free villager paves the tiles (about a second each). Units and carts are 30% slower on open ground and full speed on roads, and they prefer roads. 2 stone per tile. Well-walked ground wears into a dirt path that shows where your people go.</li>
<li><b>Fish or meat</b> 🐟🥩: Citizens and Patricians need it. A Fishery at a lake sends its fisher out by boat (fished spots recover slowly); every 3rd batch a Sheep Farm also sends an old sheep to a Butcher, which makes meat.</li>
<li><b>Townhouses</b>: Citizen houses upgrade when you have 👕 cloth (Sheep Farm → Weaver), a ⛪ Chapel within 10 tiles, plus 40 wood and 2 tools. Patricians pay the most taxes.</li>
<li>💤 jumps to idle villagers, ⚔️ selects your army, 🏰 your Town Center.</li>
<li>Each field holds one farmer; extra villagers sent to a field take the nearest free one.</li>
<li>Enemy ☮️ Friendly: nobody attacks automatically until you hurt the enemy, and its army stays at most 25% bigger than yours (minimum 3). ⚔️ Aggressive: the enemy attacks after a few minutes. Switch any time in the menu. Destroy its Town Center and villagers to win.</li>
</ul>`;

// ---- economy overview: tap the resource bar ----
const GOOD_NAME = { food: 'Food', wood: 'Wood', gold: 'Gold', stone: 'Stone', wheat: 'Wheat', flour: 'Flour', bread: 'Bread', fish: 'Fish', sheep: 'Sheep', meat: 'Meat', wool: 'Wool', cloth: 'Cloth', iron: 'Iron', tools: 'Tools' };
const fmt = v => (Math.abs(v) >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toString();
function openEconomy() {
  if (!state || ui.overlayOpen()) return;
  running = false;
  const pl = state.players[0], { goods, span } = rates(state, 0);
  const g = k => goods[k] || { made: 0, used: 0, net: 0, madeBy: {}, usedBy: {} };
  // what residents ask for (per minute), by need – shows shortages even when the stock is empty
  const want = {};
  for (const h of state.ents) {
    if (h.type !== 'house' || h.owner !== 0 || !h.done || h.dead) continue;
    for (const n of HOUSE_TIERS[h.tier || 0].needs) if (CONSUME[n]) want[n] = (want[n] || 0) + (h.residents || 0) * CONSUME[n];
  }
  const NEED = { food: ['🍖', 'Food', ['food']], bread: ['🍞', 'Bread', ['bread']], protein: ['🐟', 'Fish or meat', ['fish', 'meat']], cloth: ['👕', 'Cloth', ['cloth']] };
  let needs = '';
  for (const [n, [ic, name, gs]] of Object.entries(NEED)) {
    const w = want[n] || 0, made = gs.reduce((a, k) => a + g(k).made, 0), stock = gs.reduce((a, k) => a + (pl.res[k] || 0), 0);
    if (!w && !made) continue;
    const ok = made >= w * 0.98; void stock;
    needs += `<div class="eco-row"><span class="eco-ic">${ic}</span><span class="eco-name">${name}</span><span class="eco-num">want ${fmt(w)} · make ${fmt(made)}</span><span class="eco-flag ${ok ? 'good' : 'bad'}">${ok ? '✓' : `⚠️ −${fmt(w - made)}`}</span></div>`;
  }
  let rows = '';
  for (const k of Object.keys(GOOD_NAME)) {
    const o = g(k), stock = Math.floor(pl.res[k] || 0);
    if (!stock && !o.made && !o.used) continue;
    const by = m => Object.entries(m).filter(([, v]) => v > 0.05).sort((a, b) => b[1] - a[1]).map(([s, v]) => `${s} ${fmt(v)}`).join(', ');
    const lasts = o.net < -0.05 && stock > 0 ? ` · lasts ~${Math.max(1, Math.round(stock / -o.net))} min` : '';
    rows += `<div class="eco-good">
      <div class="eco-row"><span class="eco-ic">${RES_ICON[k]}</span><span class="eco-name">${GOOD_NAME[k]} <small>${stock}</small></span>
        <span class="eco-num">+${fmt(o.made)} −${fmt(o.used)}</span><span class="eco-flag ${o.net > 0.05 ? 'good' : o.net < -0.05 ? 'bad' : ''}">${Math.abs(o.net) < 0.05 ? '±0' : (o.net > 0 ? '+' : '−') + fmt(Math.abs(o.net))}</span></div>
      <div class="eco-src">${by(o.madeBy) ? 'from ' + by(o.madeBy) : 'nobody makes it'}${by(o.usedBy) ? ' · to ' + by(o.usedBy) : ''}${lasts}</div></div>`;
  }
  const o = ui.showOverlay(`<h2>Economy</h2><div class="ver">per minute, last ${Math.round(span / 60 * 10) / 10 >= 2 ? '2 minutes' : Math.round(span) + ' seconds'} · game paused</div>
    ${needs ? `<div class="eco-head">Residents need</div>${needs}` : ''}
    <div class="eco-head">Goods <small>(made − used = net)</small></div>${rows || '<div class="eco-src">Nothing yet.</div>'}
    <button data-a="close" class="primary">Back to the game</button>`);
  o.classList.add('eco');
  o.querySelector('[data-a=close]').addEventListener('click', () => { o.classList.remove('eco'); ui.hideOverlay(); running = true; last = performance.now(); });
}
for (const id of ['r-food', 'r-wood', 'r-gold', 'r-stone', 'goods']) document.getElementById(id).addEventListener('click', openEconomy);

function openMenu() {
  running = false;
  const hasGame = !!state;
  const o = ui.showOverlay(`
    <h1>Sandtable</h1>
    <div class="ver">${VERSION}${hasGame ? ` · game time ${Math.floor(state.time / 60)}:${String(Math.floor(state.time % 60)).padStart(2, '0')}` : ''}</div>
    ${hasGame ? (state.mapName && !String(state.mapName).startsWith('Seed ') || state.seed == null ? `<div class="ver seed">Map <b>${esc(state.mapName || 'Custom map')}</b>${state.seed != null ? ` · based on seed ${state.seed}` : ''}</div>` : `<div class="ver seed">Map seed <b>${state.seed}</b>${state.mapName ? ' (edited)' : ''}</div>`) : ''}
    ${hasGame && state.winner < 0 ? '<button data-a="resume" class="primary">Resume</button>' : ''}
    ${!hasGame && hasSave() ? '<button data-a="continue" class="primary">Continue</button>' : ''}
    <button data-a="new">New game</button>
    ${hasGame ? `<button data-a="speed">Speed: ${speed}×</button>` : ''}
    ${hasGame && state.winner < 0 ? `<button data-a="aimode">Enemy: ${state.aiMode === 'friendly' ? (state.provoked ? '☮️ Friendly (provoked – fighting back)' : '☮️ Friendly') : '⚔️ Aggressive'}</button>` : ''}
    <button data-a="help">How to play</button>
    <button data-a="builder">🗺️ Map builder</button>
    <div class="row">
      ${hasGame ? '<button data-a="export" class="small">Export save</button>' : ''}
      <button data-a="import" class="small">Import save</button>
    </div>`);
  o.querySelectorAll('button').forEach(b => b.addEventListener('click', () => menuAction(b.dataset.a)));
}

function menuAction(a) {
  if (a === 'resume') { ui.hideOverlay(); running = true; last = performance.now(); }
  else if (a === 'continue') { const s = loadAutosave(); if (s) startGame(s); else startGame(S.newGame()); }
  else if (a === 'new') {
    if (state && state.winner < 0 && !confirmBox()) return;
    chooseMode();
  }
  else if (a === 'aimode') {
    S.setAiMode(state, state.aiMode === 'friendly' ? 'aggressive' : 'friendly');
    saveModePref(state.aiMode);
    openMenu();
  }
  else if (a === 'speed') { speed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1; openMenu(); }
  else if (a === 'help') {
    const o = ui.showOverlay(HELP + '<button data-a="back" class="primary">Back</button>');
    o.querySelector('button').addEventListener('click', () => openMenu());
  }
  else if (a === 'builder') { if (state) autosave(); location.href = 'editor.html'; }
  else if (a === 'export') exportSave();
  else if (a === 'import') document.getElementById('file-import').click();
}
const MODE_KEY = 'sandtable.aiMode';
const modePref = () => { try { return localStorage.getItem(MODE_KEY) || 'aggressive'; } catch (e) { return 'aggressive'; } };
const saveModePref = m => { try { localStorage.setItem(MODE_KEY, m); } catch (e) { /* ignore */ } };
const GOAL_KEY = 'sandtable.goal';
function chooseMode(preMap = null) {
  let seedText = '', mapData = preMap;
  let mode = modePref();
  let goal = (() => { try { return localStorage.getItem(GOAL_KEY) || 'conquest'; } catch (e) { return 'conquest'; } })();
  const render = () => {
    const o = ui.showOverlay(`<h2>New game</h2>
      <div class="opt-label">Enemy</div>
      <div class="row">
        <button data-m="friendly" class="${mode === 'friendly' ? 'primary' : ''}">☮️ Friendly<br><small>Leaves you alone until you attack</small></button>
        <button data-m="aggressive" class="${mode === 'aggressive' ? 'primary' : ''}">⚔️ Aggressive<br><small>Attacks after a few minutes</small></button>
      </div>
      <div class="opt-label">Goal</div>
      ${GOALS.map(g => `<button data-g="${g.id}" class="${goal === g.id ? 'primary' : ''}">${g.label}<br><small>${g.sub}</small></button>`).join('')}
      <div class="opt-label">Map</div>
      ${mapData ? `<div class="custom-map"><span>🗺️ <b>${esc(mapData.name)}</b></span><button data-k="unmap" class="small">✕</button></div>`
        : `<input id="seed-in" class="seed-in" inputmode="numeric" autocomplete="off" placeholder="Seed – empty = random map" value="${seedText.replace(/"/g, '&quot;')}">
      <div class="row"><button data-k="mapfile" class="small">🗺️ Open map file</button><button data-k="mapcode" class="small">Paste map code</button></div>`}
      <button data-a="start" class="go">Start</button>
      <button data-a="back" class="small">Back</button>`);
    const si = o.querySelector('#seed-in'); if (si) si.addEventListener('input', e => { seedText = e.target.value; });
    o.querySelectorAll('button').forEach(b => b.addEventListener('click', async () => {
      if (b.dataset.k === 'unmap') { mapData = null; return render(); }
      if (b.dataset.k === 'mapfile') { pickMapFile(m => { mapData = m; render(); }); return; }
      if (b.dataset.k === 'mapcode') {
        const code = window.prompt('Paste a map code (STM1.…)');
        if (!code) return;
        try { mapData = await MF.fromCode(code); render(); } catch (e) { ui.toast('⚠️ ' + e.message); }
        return;
      }
      if (b.dataset.m) { mode = b.dataset.m; return render(); }
      if (b.dataset.g) { goal = b.dataset.g; return render(); }
      if (b.dataset.a === 'back') return openMenu();
      saveModePref(mode);
      try { localStorage.setItem(GOAL_KEY, goal); } catch (e) { /* ignore */ }
      if (mapData) { const p = MF.problems(mapData); if (p.length) return ui.toast('⚠️ ' + p[0]); }
      startGame(mapData ? S.newGame(undefined, { aiMode: mode, goal, mapData }) : S.newGame(parseSeed(seedText), { aiMode: mode, goal }));
    }));
  };
  render();
}
// open a map file made in the map builder
function pickMapFile(done) {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try { done(MF.fromFile(JSON.parse(await f.text()))); } catch (e) { ui.toast('⚠️ ' + e.message); }
  };
  inp.click();
}
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// map seed from the New game field: empty = random, a number = that seed, any other text is hashed
function parseSeed(text) {
  const t = String(text || '').trim();
  if (!t) return (Math.random() * 1e9) | 0;
  if (/^\d+$/.test(t)) return Number(t.slice(-9));
  let h = 2166136261;
  for (const ch of t.toLowerCase()) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 1e9;
}
function confirmBox() { return window.confirm('Start a new game? The current game will be lost.'); }

async function exportSave() {
  const blob = new Blob([S.serialize(state)], { type: 'application/json' });
  const name = `sandtable-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Sandtable save' }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
document.getElementById('file-import').addEventListener('change', async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try { startGame(S.deserialize(await f.text())); ui.toast('Save loaded'); }
  catch (err) { ui.toast('Could not load that file'); }
});

function gameOver(winner, reason) {
  running = false;
  autosave();
  const t = `${Math.floor(state.time / 60)}:${String(Math.floor(state.time % 60)).padStart(2, '0')}`;
  const goal = GOALS.find(g => g.id === state.goal);
  const text = reason === 'residents' ? `Your town reached ${goal.residents} residents.` : winner === 0 ? 'The enemy has been wiped out.' : 'Your Town Center and villagers are gone.';
  const o = ui.showOverlay(`<h1>${winner === 0 ? 'Victory!' : 'Defeat'}</h1>
    <p>${text}</p>
    <p class="ver">Game time ${t}</p>
    <button data-a="new" class="primary">New game</button>`);
  o.querySelector('button').addEventListener('click', () => chooseMode());
}

// ---------- boot ----------
// iOS standalone bug: the layout viewport can be shorter than the screen, leaving a dead band at the
// bottom. Measure it and stretch the canvas / move the panel into it (CSS var --gap).
function fixStandaloneGap() {
  const standalone = navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  let gap = 0;
  if (standalone && screen && screen.height) {
    const portrait = window.innerHeight >= window.innerWidth;
    const full = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
    const g = Math.round(full - window.innerHeight);
    if (g > 0 && g < 120) gap = g;  // only the known band, never a keyboard or split view
  }
  document.documentElement.style.setProperty('--gap', gap + 'px');
}
function resize() { fixStandaloneGap(); R.resize(); if (state) clampCam(); }
window.visualViewport && window.visualViewport.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 300));
window.addEventListener('resize', resize);
resize();
attachInput(canvas, {
  cam, getZoomLimits: zoomLimits, boxMode: () => boxMode, clampCam,
  onTap, onBox, onBoxDrag: b => { sel.box = b; },
});
// ▶ Play in the map builder hands over its map here
const pendingMap = (() => {
  if (!/[?&]map=pending/.test(location.search)) return null;
  try { const s = localStorage.getItem('sandtable.pendingMap'); localStorage.removeItem('sandtable.pendingMap'); return s ? MF.fromFile(JSON.parse(s)) : null; } catch (e) { return null; }
})();
if (pendingMap) { history.replaceState(null, '', location.pathname); chooseMode(pendingMap); } else openMenu();
requestAnimationFrame(frame);

// Offline support + automatic updates: check for a new version on start and whenever the app comes
// back to the foreground; when the new service worker takes over, save and reload once.
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    reg.update().catch(() => {});
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(e => console.warn('SW registration failed', e));
  // A new version is ready: never reload by itself mid-game (that can hang a home-screen app on iOS).
  // Show a button instead; the game is saved first, then the page reloads when the player taps it.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;
    const btn = document.getElementById('btn-update');
    btn.hidden = false;
    ui.toast('⬆️ A new version is ready – tap ⬆️ in the top bar to restart (your game is saved)');
  });
  document.getElementById('btn-update').addEventListener('click', () => {
    autosave();
    try { sessionStorage.setItem('sandtable.updated', '1'); } catch (e) { /* ignore */ }
    location.reload();
  });
}
try { if (sessionStorage.getItem('sandtable.updated')) { sessionStorage.removeItem('sandtable.updated'); ui.toast(`Updated to ${VERSION} – tap Continue to resume`); } } catch (e) { /* ignore */ }

// for debugging in the console
window.sandtable = { get state() { return state; }, cam, sel, S };
