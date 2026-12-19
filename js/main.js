// Entry point: game loop, camera, selection & command handling, save/load, menus.
import { TILE, MAP_W, MAP_H, UNITS, BUILDINGS, BUILD_MENU, TILE_RES, PLAYER_COLORS, HOUSE_TIERS, GOALS, RES_ICON, JOBS, BUILD_GROUPS, CONSUME, TRADE, GATE, FANTASY_MAX, WALL_UPGRADE, CLAIM, DIFFICULTY, DIFFICULTY_IDS, SIM_TICK } from './config.js';
import { tradePrice, tradeCost, portStatus, traders, guardsOf, stockLeft } from './sites.js';
import { planWall, WALL_WHY, gateGroup, postedTo, yardStatus, masonWork, isGate, isWall } from './walls.js';
import { houseInfo, inputsOf, outputOf, supplierCandidates, linkedSuppliers, routesOf, corridorsOf, depositsInRadius, DIG_GOOD } from './economy.js';
import { idx } from './map.js';
import * as S from './sim.js';
import { aiUpdate } from './ai.js';
import { createRenderer, towersInReach } from './render.js';
import { attachInput } from './input.js';
import { planRoad, roadCost, roadProblem, pendingRoad } from './roads.js';
import { initUI, costText, coinHtml } from './ui.js';
import { createTutorial, TUTORIAL_BONUS, TUTORIAL_SEED } from './tutorial.js';
import { rates } from './stats.js';
import * as MF from './mapfile.js';
import { renderFlowMap } from './flowmap.js';
import { apply } from './commands.js';
import { connect, RELAY_KEY } from './net.js';

const VERSION = 'v0.6.0-dev';
const SAVE_KEY = 'sandtable.save.v1';          // pre-0.1.1 single slot (still read as a fallback)
const SLOT_KEYS = [0, 1, 2].map(i => `sandtable.autosave.${i}`); // rotating autosaves
const TUT_SAVE_KEY = 'sandtable.tutorial.save'; // the tutorial game has its own slot and never replaces a real save
const ICON = { mage: '🧝', wizard: '🧙', tradeport: '⚓', castle: '🏚️', magicschool: '🔮', masonyard: '🏗️', palisade: '🪵', stonewall: '🧱', gate: '🚪', stonegate: '🚪', watchman: '💂', villager: '👷', swordsman: '🗡️', archer: '🏹', manatarms: '🛡️', crossbow: '🎯', towncenter: '🏰', house: '🏠', farm: '🌾', storehouse: '📦', barracks: '⚔️', tower: '🗼', mill: '🌀', bakery: '🥖', toolmaker: '⚒️', ironmine: '⛏️', lumberjack: '🪓', marker: '🚩', fishery: '🎣', butcher: '🔪', sheepfarm: '🐑', weaver: '🧵', chapel: '⛪' };
const JOB_ICON = { Trader: '⚖️', Mason: '🧱', 'Gate guard': '🛡️', Fisher: '🎣', Butcher: '🔪', Watchman: '💂',  Farmer: '🧑‍🌾', Logger: '🪓', Miner: '⛏️', Miller: '🌀', Baker: '🧑‍🍳', Smith: '🔨', Shepherd: '🐑', Weaver: '🧵' };
const NEED_ICON = { food: '🍖', bread: '🍞', protein: '🐟', cloth: '👕', chapel: '⛪', wood: '🪵', tools: '🛠️', full: '' };
const RES_NAME = { 1: 'Trees', 2: 'Gold mine', 3: 'Stone', 4: 'Berry bush', 5: 'Iron deposit' };

const canvas = document.getElementById('game');
const mini = document.getElementById('minimap');
const R = createRenderer(canvas, mini);
const ui = initUI();

let state = null;
// the player this device controls; every change to the game goes through issue() as a command object
// (single player: applied at once; multiplayer later: sent to the relay and applied at the agreed tick)
let ME = 0;
// online game: { net, runner, code, status } (see net.js); null in single player
let mp = null;
// single player: run the command now. Online: send it to the relay (it runs on both devices at the same turn)
// and, for the UI's messages, predict its result on a throw-away copy of the game.
const issue = cmd => {
  if (!mp) return apply(state, { p: ME, ...cmd });
  mp.net.cmd(cmd);
  try { return apply(structuredClone(state), { p: ME, ...cmd }); } catch (e) { return undefined; }
};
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
const toScreen = (wx, wy) => [(wx * TILE - cam.x) * cam.z, (wy * TILE - cam.y) * cam.z];
// test hook: index.html?debug exposes the running game to test scripts (window.__st)
if (/[?&]debug\b/.test(location.search)) window.__st = { get state() { return state; }, issue: c => issue(c), cam, sel, toScreen, get ME() { return ME; }, get mp() { return mp; }, select: ids => select(ids), buildPanel: () => buildPanel(), openEconomy: () => openEconomy(), openFlowMap: () => openFlowMap(), reportText: t => reportText(t), startGame: s => startGame(s), stop: () => { running = false; } };

// ---------- selection helpers ----------
const selEnts = () => [...sel.selected].map(id => state.byId.get(id)).filter(Boolean);
const ownUnits = () => selEnts().filter(e => e.kind === 'u' && e.owner === ME);
const tut = createTutorial({ getState: () => state, sel, cam, centerOn: (x, y) => { cam.vx = cam.vy = 0; centerOn(x, y); }, selEnts: () => selEnts(), overlayOpen: () => ui.overlayOpen(), coinHtml, openMenu: () => openMenu(), size: () => R.size });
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
    const problem = S.placeProblem(state, sel.placing, tx, ty, ME, { needExplored: true });
    sel.ghost = { tx, ty, ok: !problem, problem };
    return;
  }
  if (sel.mode === 'road') return roadTap(Math.floor(wx), Math.floor(wy));
  if (sel.mode === 'wall') return wallTap(Math.floor(wx), Math.floor(wy));
  const hit = hitTest(wx, wy);
  let mine = ownUnits();
  const now = performance.now();

  if (sel.mode === 'patrol') {
    const b = hit.building;
    if (!b || b.owner !== ME || b.type !== 'tower' || !b.done) { ui.toast('Tap one of your Watch Towers'); return; }
    if (!sel.patrolFirst) { sel.patrolFirst = b.id; ui.toast('Now tap the second tower'); return; }
    const err = issue({ t: 'patrol', ids: [...sel.selected], a: sel.patrolFirst, b: b.id });
    if (err) { ui.toast(err); sel.patrolFirst = null; return; }
    sel.mode = null; sel.patrolFirst = null;
    ui.toast('💂 Patrolling – the land between the towers is yours while they keep watch');
    return;
  }
  if (sel.mode === 'routes') {
    const c = state.byId.get(sel.routeFor);
    const b = hit.building;
    if (!c || !b || b.owner !== ME) { ui.toast('Tap a highlighted building to link or unlink it'); return; }
    const r = issue({ t: 'route', from: b.id, to: c.id });
    if (r === null) ui.toast(b === c ? 'Tap the suppliers, not the building itself' : `${BUILDINGS[b.type].name} can't supply the ${BUILDINGS[c.type].name} (wrong goods or more than 12 tiles away)`);
    else ui.toast(r ? `🔗 ${BUILDINGS[b.type].name} now delivers to the ${BUILDINGS[c.type].name}` : `Unlinked – it delivers to the storehouse`);
    return;
  }
  if (sel.mode === 'rally') {
    const b = selEnts().find(e => e.kind === 'b');
    if (b) issue({ t: 'rally', bid: b.id, rally: hit.res && TILE_RES[hit.res.type] ? { x: hit.res.tx + 0.5, y: hit.res.ty + 0.5, res: true, tx: hit.res.tx, ty: hit.res.ty } : { x: wx, y: wy } });
    sel.mode = null; marker(wx, wy, '#fff');
    return;
  }
  if (sel.mode === 'amove' && mine.length) {
    issue({ t: 'move', ids: mine.map(u => u.id), x: wx, y: wy, amove: true });
    sel.mode = null; marker(wx, wy, '#ff5a4a');
    return;
  }

  if (mine.length) {
    // assigned villagers (farmers, loggers, millers, ...) are locked: orders only go to the free ones
    const free = mine.filter(u => !S.jobOf(state, u));
    if (!free.length && !(hit.unit && hit.unit.owner === ME)) {
      if (hit.building && hit.building.owner === ME) { select([hit.building.id]); return; }
      ui.toast(`🔒 ${mine.length > 1 ? 'These villagers are' : 'This villager is'} assigned – tap 🔓 Release first`);
      return;
    }
    if (free.length < mine.length && !(hit.unit && hit.unit.owner === ME)) ui.toast(`🔒 ${mine.length - free.length} assigned villager${mine.length - free.length > 1 ? 's stay' : ' stays'} at work`);
    mine = free.length ? free : mine;
    const ids = mine.map(u => u.id);
    const vills = mine.filter(u => u.type === 'villager');
    if (hit.unit) {
      if (hit.unit.owner !== ME) { issue({ t: 'attack', ids, target: hit.unit.id }); marker(hit.unit.x, hit.unit.y, '#ff5a4a'); return; }
      return selectUnitTap(hit.unit, now);
    }
    if (vills.length && !hit.building && pendingRoad(state, idx(Math.floor(wx), Math.floor(wy)))) { issue({ t: 'pave', ids: vills.map(v => v.id) }); marker(wx, wy, '#f0c040'); return; }
    if (hit.building) {
      const b = hit.building;
      if (b.owner < 0 || (BUILDINGS[b.type].special && b.owner !== ME)) {
        const [cx, cy] = S.centerOf(b); issue({ t: 'move', ids, x: cx, y: cy }); marker(wx, wy, '#fff');
        ui.toast(b.type === 'castle' && guardsOf(state, b).length ? '⚔️ Guarded – beat its guards first, then keep a unit next to it' : `Keep a unit next to it for ${S.claimTime(b)} s, with no rival unit close, to claim it`);
        return;
      }
      if (b.owner !== ME) { issue({ t: 'attack', ids, target: b.id }); marker(wx, wy, '#ff5a4a'); return; }
      if (isGate(b) && mine.some(u => UNITS[u.type].military)) {
        const left = issue({ t: 'post', ids: mine.filter(u => UNITS[u.type].military).map(u => u.id), gate: b.id });
        ui.toast(left ? `🛡️ The gate post is full (${GATE.posts} per gate) – ${left} stay${left > 1 ? '' : 's'} free` : '🛡️ Posted at the gate – archers go onto the wall, the rest hold behind the gate');
        marker(wx, wy, '#f0c040'); return;
      }
      if (vills.length && b.type === 'castle' && stockLeft(b)) { issue({ t: 'loot', ids: vills.map(v => v.id), bid: b.id }); ui.toast('🏚️ Carrying the castle\'s goods to the storehouse'); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && BUILDINGS[b.type].masonBuilt && (!b.done || b.hp < BUILDINGS[b.type].hp)) { ui.toast('🧱 Only a Mason builds and repairs stone walls – build a 🏗️ Mason\'s Yard and give it a worker'); return; }
      if (vills.length && b.demolishing) { issue({ t: 'helpDemolish', ids: vills.map(v => v.id), bid: b.id }); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && !b.done) { issue({ t: 'build', ids: vills.map(v => v.id), bid: b.id }); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && b.type !== 'farm' && b.hp < BUILDINGS[b.type].hp) { issue({ t: 'repair', ids: vills.map(v => v.id), bid: b.id }); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && (BUILDINGS[b.type].prod || BUILDINGS[b.type].trade || BUILDINGS[b.type].mason)) { const w = issue({ t: 'work', ids: vills.map(v => v.id), bid: b.id }); if (w) ui.toast(`No free place at the ${BUILDINGS[b.type].name} for ${w} villager${w > 1 ? 's' : ''} – ${S.workerSlots(b)} worker${S.workerSlots(b) > 1 ? 's' : ''} each`); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && b.type === 'farm') { const w = issue({ t: 'farm', ids: vills.map(v => v.id), bid: b.id }); if (w) ui.toast(`🌾 No free field for ${w} villager${w > 1 ? 's' : ''} – one farmer per field`); marker(wx, wy, '#f0c040'); return; }
      if (vills.length && BUILDINGS[b.type].dropoff && vills.some(v => v.carry.n > 0)) { issue({ t: 'dropoff', ids: vills.map(v => v.id), bid: b.id }); marker(wx, wy, '#f0c040'); return; }
      select([b.id]); return;
    }
    if (hit.res && vills.length) {
      if (issue({ t: 'gather', ids: vills.map(v => v.id), tx: hit.res.tx, ty: hit.res.ty }) === 'mine-only') { ui.toast('⛏️ Iron is dug by a Mine – build one touching the deposit'); return; }
      const others = mine.filter(u => u.type !== 'villager');
      if (others.length) issue({ t: 'move', ids: others.map(u => u.id), x: wx, y: wy });
      marker(hit.res.tx + 0.5, hit.res.ty + 0.5, '#f0c040');
      return;
    }
    issue({ t: 'move', ids, x: wx, y: wy });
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
  if (u.owner === ME && lastTap.id === u.id && now - lastTap.t < 400) {
    // double tap: all own units of that type on screen
    const { W, H } = R.size;
    const [x0, y0] = toWorld(0, 0), [x1, y1] = toWorld(W, H);
    select(state.ents.filter(e => e.kind === 'u' && e.owner === ME && e.type === u.type && S.jobOf(state, e) === S.jobOf(state, u) && e.x >= x0 && e.x <= x1 && e.y >= y0 && e.y <= y1).map(e => e.id));
  } else select([u.id]);
  lastTap = { id: u.id, t: now };
  sel.inspect = null;
}

function onBox(x0, y0, x1, y1) {
  const [a, b] = toWorld(Math.min(x0, x1), Math.min(y0, y1));
  const [c, d] = toWorld(Math.max(x0, x1), Math.max(y0, y1));
  const ids = state.ents.filter(e => e.kind === 'u' && e.owner === ME && e.x >= a && e.x <= c && e.y >= b && e.y <= d).map(e => e.id);
  if (ids.length) select(ids);
  setBoxMode(false);
}

function marker(x, y, color) { sel.marker = { x, y, color, t: performance.now() }; }

// ---------- side buttons ----------
let boxMode = false;
function setBoxMode(on) { boxMode = on; document.getElementById('btn-box').classList.toggle('on', on); }
document.getElementById('btn-box').addEventListener('click', () => setBoxMode(!boxMode));
document.getElementById('btn-idle').addEventListener('click', () => {
  const idle = state.ents.filter(e => e.type === 'villager' && e.owner === ME && !e.task);
  if (!idle.length) return ui.toast('No idle villagers');
  const u = idle[idleCycle++ % idle.length];
  select([u.id]); centerOn(u.x, u.y);
});
document.getElementById('btn-army').addEventListener('click', () => {
  const army = state.ents.filter(e => e.kind === 'u' && e.owner === ME && UNITS[e.type].military);
  if (!army.length) return ui.toast('No military units');
  select(army.map(a => a.id));
  const cx = army.reduce((s, a) => s + a.x, 0) / army.length, cy = army.reduce((s, a) => s + a.y, 0) / army.length;
  centerOn(cx, cy);
});
document.getElementById('btn-tc').addEventListener('click', () => {
  const tcs = state.ents.filter(e => e.type === 'towncenter' && e.owner === ME);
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
  const res = state.players[ME].res;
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
        { icon: '✓', label: 'Build', cls: 'ok', cost: n ? costText(roadCost(n)) : '', disabled: !n || !S.canAfford(state, ME, cost), onClick: confirmRoad },
        { icon: '↩︎', label: 'New start', disabled: !r.a, onClick: () => { r.a = null; r.plan = null; } },
        { icon: '🧹', label: 'Remove', onClick: () => { r.erase = true; r.a = null; r.plan = null; } },
        { icon: '✔︎', label: 'Done', onClick: () => { sel.mode = null; } },
      ] }, `road|${r.erase}|${r.a}|${n}|${S.canAfford(state, ME, cost)}`);
  }
  if (sel.mode === 'wall') {
    const w = sel.wall, plan = w.plan && w.plan.fresh ? w.plan : null;
    const n = plan ? plan.fresh.length : 0, gates = plan ? plan.fresh.filter(f => f.gate).length : 0;
    const subs = {
      line: !w.a ? 'Tap where the wall should start' : `${n} new tile${n === 1 ? '' : 's'}${gates ? ` (${gates} gate${gates > 1 ? 's' : ''} at the road)` : ''} · ${costText(plan ? plan.cost : {})} – tap further to extend, then ✓`,
      gate: 'Tap a tile of your wall to turn it into a gate (1–3 touching tiles make one gate)',
      upgrade: 'Tap a wooden wall: it and the wooden wall joined to it become stone, as far as your stone goes',
    };
    const masons = state.ents.some(u => u.kind === 'u' && u.owner === ME && S.jobOf(state, u) === 'Mason');
    const note = w.tool === 'line' ? (w.kind === 'stone' ? `Stone wall: ${costText(BUILDINGS.stonewall.cost)} a tile, 400 HP. ${masons ? 'Your Masons build it.' : '⚠️ Only a Mason builds stone walls – build a 🏗️ Mason\'s Yard (Military) and give it a worker.'}` : `Palisade: ${costText(BUILDINGS.palisade.cost)} a tile, 120 HP; a free villager builds it.`) + ' Walls block everyone; your own units pass through your gates.'
      : w.tool === 'gate' ? `Gate: ${costText(BUILDINGS.gate.cost)} (wood) or ${costText(BUILDINGS.stonegate.cost)} (stone). Select soldiers and tap a gate to post them there (up to ${GATE.posts}).`
      : `Stone: ${costText(BUILDINGS.stonewall.cost)} a wall tile, ${costText(BUILDINGS.stonegate.cost)} a gate. ${masons ? 'Your Masons do the work.' : '⚠️ Needs a Mason (🏗️ Mason\'s Yard + worker).'}`;
    const tool = (id, icon, label) => ({ icon, label, cls: w.tool === id ? 'on' : '', onClick: () => { w.tool = id; w.a = null; w.plan = null; } });
    return ui.setPanel({ icon: '🧱', title: { line: w.kind === 'stone' ? 'Build stone wall' : 'Build palisade', gate: 'Make a gate', upgrade: 'Upgrade to stone' }[w.tool], sub: subs[w.tool], note,
      buttons: [
        ...(w.tool === 'line' ? [{ icon: '✓', label: 'Build', cls: 'ok', cost: n ? costText(plan.cost) : '', disabled: !n || !S.canAfford(state, ME, plan.cost), onClick: confirmWall }] : []),
        { icon: '🪵', label: 'Palisade', cls: w.tool === 'line' && w.kind === 'wood' ? 'on' : '', onClick: () => { w.tool = 'line'; w.kind = 'wood'; replanWall(); } },
        { icon: '🧱', label: 'Stone wall', cls: w.tool === 'line' && w.kind === 'stone' ? 'on' : '', onClick: () => { w.tool = 'line'; w.kind = 'stone'; replanWall(); } },
        tool('gate', '🚪', 'Gate'), tool('upgrade', '⬆️', 'To stone'),
        ...(w.tool === 'line' ? [{ icon: '↩︎', label: 'New start', disabled: !w.a, onClick: () => { w.a = null; w.plan = null; } }] : []),
        { icon: '✔︎', label: 'Done', onClick: () => { sel.mode = null; } },
      ] }, `wall|${w.tool}|${w.kind}|${w.a}|${n}|${masons}|${plan && S.canAfford(state, ME, plan.cost)}`);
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
  const own = first.owner === ME;
  const affordSig = Object.values(res).map(v => Math.floor(v / 5)).join(',');

  if (first.kind === 'u') {
    const counts = {};
    for (const u of es) counts[u.type] = (counts[u.type] || 0) + 1;
    const types = Object.keys(counts);
    const title = es.length === 1 ? UNITS[first.type].name : types.map(t => `${counts[t]} ${counts[t] > 1 ? plural(UNITS[t].name) : UNITS[t].name}`).join(', ');
    let sub = own ? taskText(first) : first.owner === -2 ? '⚔️ Castle guard – attacks anyone who comes close' : 'Enemy';
    const assigned = own ? es.filter(u => S.jobOf(state, u)) : [];
    const freeVills = es.filter(u => u.type === 'villager' && !S.jobOf(state, u));
    let icon = ICON[first.type], title2 = title;
    if (own && es.length === 1 && assigned.length) {
      const job = S.jobOf(state, first), place = state.byId.get(first.task.id);
      title2 = job; icon = JOB_ICON[job] || icon;
      sub = job === 'Watchman' ? '🔒 Patrolling between two Watch Towers' : job === 'Gate guard' ? `🔒 Guarding a gate${first.onWall ? ' from the wall (+1 range, half damage)' : ''}` : `🔒 Assigned to ${place ? BUILDINGS[place.type].name : 'a building'}`;
    } else if (own && assigned.length) sub = `🔒 ${assigned.length} assigned, ${es.length - assigned.length} free`;
    if (es.length === 1 && first.type === 'villager' && first.carry.n) sub += ` · carrying ${first.carry.n} ${first.carry.res}`;
    const buttons = [];
    if (own && assigned.length) {
      buttons.push({ icon: '🔓', label: assigned.length > 1 ? `Release ${assigned.length}` : 'Release', onClick: () => { issue({ t: 'stop', ids: assigned.map(u => u.id) }); ui.toast(`🔓 Released – ${assigned.length > 1 ? 'they are' : 'the villager is'} free for new orders`); } });
      const wp = first.task && (first.task.id || (first.task.ids && first.task.ids[0]) || (first.task.resume && first.task.resume.ids && first.task.resume.ids[0]));
      if (es.length === 1 && wp && first.task.k !== 'attack') buttons.push({ icon: '📍', label: 'Workplace', onClick: () => { const p = state.byId.get(wp); if (p) { select([p.id]); centerOn(...S.centerOf(p)); } } });
    }
    if (own) {
      if (freeVills.length) {
        const group = BUILD_GROUPS.find(g => g.id === sel.buildGroup);
        if (group) {
          buttons.push({ icon: '‹', label: 'Back', cls: 'back', onClick: () => { sel.buildGroup = null; } });
          for (const t of group.items) {
            const def = BUILDINGS[t];
            buttons.push({ icon: ICON[t], label: def.short || def.name, cost: costText(def.cost), disabled: !S.canAfford(state, ME, def.cost), onClick: () => startPlacing(t) });
          }
          if (group.id === 'army') buttons.push({ icon: '🧱', label: 'Walls', cost: `${costText(BUILDINGS.palisade.cost)}/tile`, onClick: startWalls });
        } else for (const g of BUILD_GROUPS) {
          // a group is dimmed when nothing in it is affordable
          const any = g.items.some(t => S.canAfford(state, ME, BUILDINGS[t].cost));
          buttons.push({ icon: g.icon, label: g.label, cls: 'group', disabled: !any, onClick: () => { sel.buildGroup = g.id; } });
        }
        if (!group) buttons.push({ icon: '🛤️', label: 'Roads', cls: 'group', onClick: startRoads });
      }
      if (es.some(u => u.type === 'watchman' && !S.jobOf(state, u))) buttons.push({ icon: '🔁', label: 'Patrol', onClick: () => { sel.selected = new Set(es.filter(u => u.type === 'watchman' && !S.jobOf(state, u)).map(u => u.id)); sel.mode = 'patrol'; sel.patrolFirst = null; } });
      if (es.some(u => UNITS[u.type].military && !S.jobOf(state, u))) buttons.push({ icon: '⚔️', label: 'Attack move', onClick: () => { sel.mode = 'amove'; } });
      if (es.length > assigned.length) buttons.push({ icon: '✋', label: 'Stop', onClick: () => issue({ t: 'stop', ids: es.filter(u => !S.jobOf(state, u)).map(e => e.id) }) });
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
  // panels of special sites and walls fill in `info` (sub, note, title)
  const info = { get sub() { return sub; }, set sub(v) { sub = v; }, get note() { return note; }, set note(v) { note = v; }, get title() { return title; }, set title(v) { title = v; } };
  if (b.owner < 0) {
    sub = b.claim ? `${b.claim.p === 0 ? 'You are' : 'The enemy is'} claiming it – ${Math.floor(b.claim.t / S.claimTime(b) * 100)}%` : 'Unclaimed';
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
    if (farmer) buttons.push({ icon: '🔓', label: 'Release', onClick: () => { issue({ t: 'stop', ids: [farmer.id] }); ui.toast('🔓 Farmer released'); } });
    const wheat = b.crop === 'wheat';
    buttons.push({ icon: wheat ? '🌾' : '🍖', label: wheat ? 'Crop: wheat' : 'Crop: food', onClick: () => { issue({ t: 'crop', bid: b.id, crop: wheat ? 'food' : 'wheat' }); ui.toast(wheat ? '🍖 This field now grows food' : '🌾 This field now grows wheat for the mill'); } });
    const on = b.resow !== false;
    buttons.push({ icon: on ? '🔁' : '⏸️', label: on ? 'Auto-resow on' : 'Auto-resow off', cls: on ? 'on' : '',
      onClick: () => { const n = issue({ t: 'resow', bid: b.id, on: !on }); ui.toast(`🌾 Auto-resow ${!on ? 'on' : 'off'}${n > 1 ? ` for ${n} connected fields` : ''}`); } });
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
        buttons.push({ icon: RES_ICON[g], label: `Dig ${g}`, cls: b.dig === code ? 'on' : '', onClick: () => { if (b.dig !== code && issue({ t: 'dig', bid: b.id, code })) ui.toast(`⛏️ The mine now digs ${g}`); } });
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
    if (workers.length) buttons.push({ icon: '🔓', label: 'Release', onClick: () => { issue({ t: 'stop', ids: workers.map(w => w.id) }); ui.toast(`🔓 ${workers.length} worker${workers.length > 1 ? 's' : ''} released`); } });
    if (workers.length < slots) buttons.push({ icon: '👷', label: 'Get worker', onClick: () => {
      const [cx, cy] = S.centerOf(b);
      const cand = state.ents.filter(e => e.type === 'villager' && e.owner === ME && (!e.task || e.task.k === 'gather'))
        .sort((a, c) => (!!a.task - !!c.task) || Math.hypot(a.x - cx, a.y - cy) - Math.hypot(c.x - cx, c.y - cy));
      if (!cand.length) return ui.toast('No idle or gathering villager available');
      issue({ t: 'work', ids: [cand[0].id], bid: b.id }); ui.toast('👷 A villager is on the way');
    } });
  }
  if (BUILDINGS[b.type].special) Object.assign(info, sitePanel(b, own, buttons));
  if (BUILDINGS[b.type].wall) Object.assign(info, wallPanel(b, own, buttons));
  if (own && b.type === 'masonyard' && b.done) {
    const st = yardStatus(state, b), todo = masonWork(state, ME).length;
    sub = `👷 ${S.activeWorkers(state, b).length}/1 · ` + ({ nomason: 'No Mason – tap it with a villager', idle: 'Mason waiting – nothing to do', working: `Mason at work · ${todo} job${todo === 1 ? '' : 's'} left` }[st]);
    note = 'The Mason builds stone walls and gates, upgrades palisades to stone and repairs stone walls (nearest job first). More yards = more Masons. Build walls with 🧱 Walls in the Military menu.';
    workerButtons(b, buttons);
  }
  if (own && b.type === 'chapel' && b.done) {
    const served = state.ents.filter(e => e.type === 'house' && e.owner === ME && Math.hypot(e.tx + 1 - b.tx - 1, e.ty + 1 - b.ty - 1) <= def.service).length;
    sub = `Serves ${served} house${served === 1 ? '' : 's'} within ${def.service} tiles`;
    note = 'Townhouses need a chapel nearby (circle).';
  }
  if (own && b.type === 'towncenter') {
    const pl = state.players[ME];
    buttons.push({ icon: '🛤️', label: 'Roads', onClick: startRoads });
    note = `Town: ${pl.residents || 0} residents · taxes +${(pl.taxPerMin || 0).toFixed(0)} ${RES_ICON.gold}/min` + ((pl.short || []).length ? ` · short of ${pl.short.map(n => NEED_ICON[n]).join(' ')}` : '');
  }
  if (own && b.done && def.trains) {
    const magic = def.trains.some(t => UNITS[t].fantasy), mn = magic ? S.fantasyCount(state, ME) : 0;
    for (const t of def.trains) {
      const u = UNITS[t];
      buttons.push({ icon: ICON[t], label: u.name, cost: costText(u.cost), disabled: !S.canAfford(state, ME, u.cost) || (u.fantasy && mn >= FANTASY_MAX), onClick: () => { const r = issue({ t: 'train', bid: b.id, unit: t }); if (!r.ok) ui.toast(r.reason); } });
    }
    buttons.push({ icon: '🚩', label: 'Rally point', onClick: () => { sel.mode = 'rally'; } });
    b.queue.forEach((q, i) => queue.push({ icon: ICON[q.type], progress: q.t / UNITS[q.type].time, blocked: q.blocked, onClick: () => issue({ t: 'cancelTrain', bid: b.id, i }) }));
    if (b.queue[0] && b.queue[0].blocked) sub = '⚠️ Population limit – build houses';
  }
  const lastTC = b.type === 'towncenter' && b.done && !state.ents.some(e => e !== b && !e.dead && e.owner === ME && e.type === 'towncenter' && e.done);
  if (own && b.demolishing) {
    const n = state.ents.filter(u => u.kind === 'u' && !u.dead && u.task && u.task.k === 'demolish' && u.task.id === b.id).length;
    const pct = Math.floor(100 * b.demoT / S.demolishTime(b));
    sub = `🔨 Being demolished – ${pct}% · ` + (n ? `${n} villager${n > 1 ? 's' : ''} at work` : 'waiting for a free villager');
    note = `Refund when it's gone: ${costText(S.demolishRefund(b)) || 'nothing'}. Tap it with villagers selected to send more help.`;
    buttons.length = 0;
    buttons.push({ icon: '↩︎', label: 'Stop demolishing', onClick: () => { issue({ t: 'stopDemolish', bid: b.id }); ui.toast(`${def.name} keeps standing`); } });
  } else if (own && !lastTC && !def.special) {
    // two taps: Demolish, then confirm (resets after 3 s)
    const armed = sel.demolish === b.id && performance.now() < sel.demolishUntil;
    const refund = costText(S.demolishRefund(b));
    buttons.push({ icon: armed ? '⚠️' : '🔨', label: armed ? 'Tap to confirm' : b.done ? 'Demolish' : 'Cancel', cls: armed ? 'danger' : '', cost: refund ? '+' + refund : '',
      onClick: () => {
        if (!armed) { sel.demolish = b.id; sel.demolishUntil = performance.now() + 3000; setTimeout(() => ui.forcePanel(), 3050); return; }
        const err = issue({ t: 'demolish', bid: b.id });
        sel.demolish = null;
        if (err) return ui.toast(err);
        if (!b.done) { ui.toast(`🔨 ${def.name} cancelled${refund ? ' · ' + refund + ' back' : ''}`); select([]); }
        else ui.toast(`🔨 A villager is coming to take the ${def.name} down`);
      } });
  }
  return ui.setPanel({ icon: ICON[b.type], title, sub, hp: [b.hp, def.hp], buttons, queue, note, close: deselect },
    `b|${b.shut}|${b.mode}|${b.upgrade ? Math.floor(b.upgrade.t * 20) : ''}|${b.status}|${JSON.stringify(b.orders || '')}|${b.stock ? stockLeft(b) : ''}|${b.owner}|${sel.demolish === b.id && performance.now() < sel.demolishUntil}|${b.demolishing}|${b.claim ? b.claim.p + ':' + Math.floor(b.claim.t) : ''}|${b.id}|${b.dig}|${b.side ? JSON.stringify(b.side) : ''}|${b.resow}|${b.crop}|${routesOf(b).join(',')}|${S.activeWorkers(state, b).length}|${S.activeFarmer(state, b) ? 1 : 0}|${sub}|${note}|${Math.ceil(b.hp)}|${b.queue.map(q => q.type + Math.floor(q.t / UNITS[q.type].time * 20)).join(',')}|${affordSig}`);
}

// worker slots of a building: release / get a worker
function workerButtons(b, buttons) {
  const workers = S.activeWorkers(state, b), slots = S.workerSlots(b);
  if (workers.length) buttons.push({ icon: '🔓', label: 'Release', onClick: () => { issue({ t: 'stop', ids: workers.map(w => w.id) }); ui.toast(`🔓 ${workers.length} worker${workers.length > 1 ? 's' : ''} released`); } });
  if (workers.length < slots) buttons.push({ icon: '👷', label: 'Get worker', onClick: () => {
    const [cx, cy] = S.centerOf(b);
    const cand = state.ents.filter(e => e.type === 'villager' && e.owner === ME && (!e.task || e.task.k === 'gather'))
      .sort((a, c) => (!!a.task - !!c.task) || Math.hypot(a.x - cx, a.y - cy) - Math.hypot(c.x - cx, c.y - cy));
    if (!cand.length) return ui.toast('No idle or gathering villager available');
    issue({ t: 'work', ids: [cand[0].id], bid: b.id }); ui.toast('👷 A villager is on the way');
  } });
}

// panel of a special site (Trade Port, Abandoned Castle, School of Magic)
function sitePanel(b, own, buttons) {
  const o = {};
  const claimNote = `Special site: it can't be built, damaged or demolished – only claimed. Keep units next to it (no rival unit within ${CLAIM.guard} tiles): ${CLAIM.time} s while nobody owns it, ${CLAIM.reclaim} s to take it from its owner.`;
  if (b.claim) o.sub = `${b.claim.p === 0 ? 'You are' : 'The enemy is'} taking it – ${Math.floor(b.claim.t / S.claimTime(b) * 100)}%`;
  else if (b.owner === 1) o.sub = 'Held by the enemy – take it with units next to it';
  if (b.type === 'castle') {
    const g = guardsOf(state, b).length, left = stockLeft(b);
    const stock = Object.entries(b.stock || {}).filter(([, v]) => v > 0).map(([k, v]) => `${RES_ICON[k]} ${v}`).join('  ') || 'empty';
    if (b.owner < 0 && !b.claim) o.sub = g ? `⚔️ ${g} guard${g > 1 ? 's' : ''} – beat them before you can claim it` : 'Unguarded – claim it';
    if (own && !b.claim) o.sub = left ? ({ hauling: '🛒 Its cart hauls the goods to your nearest storehouse', nostore: '📦 No Storehouse or Town Center to take the goods to' }[b.status] || '') : 'Empty – a ruin now; it keeps its land and view';
    o.note = `In store: ${stock}. ${own && left ? 'Tap it with villagers selected to carry goods out faster. ' : ''}${claimNote}`;
    if (!left && b.stock) o.title = 'Castle ruin';
  }
  if (b.type === 'tradeport') {
    const pr = Object.keys(TRADE.goods).map(g => `${RES_ICON[g]} ${tradePrice(b, g).toFixed(1)}`).join('  ');
    if (own) {
      const st = portStatus(state, b), ts = traders(state, b).length;
      const orders = Object.entries(b.orders || {}).filter(([, n]) => n > 0).map(([g, n]) => `${RES_ICON[g]} ${n}`).join('  ');
      if (!b.claim) o.sub = `👷 ${ts}/${S.workerSlots(b)} traders · ` + ({ notrader: 'no trader – tap it with a villager', noorder: 'nothing to buy – tap a good below', nogold: `${RES_ICON.gold} not enough gold for the next load`, nostore: 'no storehouse to fetch gold from', trading: `buying: ${orders}` }[st] || '');
      for (const g of Object.keys(TRADE.goods)) {
        const cost = Math.ceil(tradeCost(b, g, TRADE.load));
        buttons.push({ icon: RES_ICON[g], label: `Buy ${TRADE.load}`, cost: `${RES_ICON.gold}${cost}`, onClick: () => { issue({ t: 'trade', bid: b.id, good: g, n: TRADE.load }); ui.toast(`⚖️ ${TRADE.load} ${g} on the list – about ${cost} gold at today's price`); } });
      }
      if (orders) buttons.push({ icon: '🧹', label: 'Clear list', onClick: () => { for (const g of Object.keys(b.orders)) issue({ t: 'trade', bid: b.id, good: g, n: -1 }); } });
      workerButtons(b, buttons);
    }
    o.note = `Price per unit now: ${pr} ${RES_ICON.gold}. Every unit bought makes that good 2% dearer; prices drift back slowly. Traders carry gold from the storehouse and bring the goods back (up to ${TRADE.load} a trip) – enemies can catch them on the way. ${claimNote}`;
  }
  if (b.type === 'magicschool') {
    const n = S.fantasyCount(state, ME);
    if (own && !b.claim) o.sub = `🔮 ${n}/${FANTASY_MAX} magic units`;
    o.note = `🧝 Mage: heals the most wounded of your units nearby (+25 HP every 6 s). 🧙 Wizard: hurls a fireball at the thickest group of enemies (area damage, every 12 s). At most ${FANTASY_MAX} in all. ${claimNote}`;
  }
  return o;
}

// panel of a wall tile or gate
function wallPanel(b, own, buttons) {
  const o = {}, def = BUILDINGS[b.type];
  if (!own) return o;
  const masons = state.ents.some(u => u.kind === 'u' && u.owner === ME && S.jobOf(state, u) === 'Mason');
  if (b.upgrade) o.sub = `⬆️ Turning to stone – ${Math.floor(b.upgrade.t * 100)}%${masons ? '' : ' (needs a Mason)'}`;
  else if (b.done && b.hp < def.hp && def.masonBuilt) o.sub = `🔨 Damaged – ${masons ? 'a Mason repairs it' : 'needs a Mason to repair it'}`;
  else if (!b.done) o.sub = def.masonBuilt ? `Foundation – a Mason builds it ${Math.floor(b.progress * 100)}%${masons ? '' : ' (no Mason yet)'}` : `Foundation – a free villager builds it ${Math.floor(b.progress * 100)}%`;
  if (isGate(b)) {
    const g = gateGroup(state, b), posted = postedTo(state, g), mode = b.mode || 'close';
    o.title = `${def.name}${g.length > 1 ? ` (${g.length} wide)` : ''}`;
    if (b.done && !b.upgrade) o.sub = `${b.shut ? '🔒 Shut – enemies near' : '🔓 Open for your units'} · 🛡️ ${posted.length}/${GATE.posts} posted`;
    buttons.push({ icon: mode === 'close' ? '🔒' : '🔓', label: mode === 'close' ? 'Shuts if enemies near' : 'Always open for you', cls: mode === 'close' ? 'on' : '',
      onClick: () => { issue({ t: 'gateMode', bid: b.id, mode: mode === 'close' ? 'open' : 'close' }); ui.toast(mode === 'close' ? '🔓 The gate stays open for your units even with enemies near – they may follow them in' : '🔒 The gate shuts while enemies are near – also for your units'); } });
    if (posted.length) buttons.push({ icon: '🔓', label: `Release ${posted.length}`, onClick: () => { issue({ t: 'stop', ids: posted.map(u => u.id) }); ui.toast('🛡️ Gate guards released'); } });
    o.note = `Rivals can't pass a gate; your units and carts can. Select soldiers and tap the gate to post them (up to ${GATE.posts}): archers stand on the wall next to it (+${GATE.rangeBonus} range, half damage), others hold inside and go out against enemies within ${GATE.sally} tiles.`;
  } else o.note = `Walls block everyone. ${def.wall === 'stone' ? 'Masons repair stone walls.' : 'Villagers repair palisades.'} Enemies who find no way round break through.`;
  if (b.done && WALL_UPGRADE[b.type] && !b.upgrade) {
    const c = BUILDINGS[WALL_UPGRADE[b.type]].cost;
    buttons.push({ icon: '⬆️', label: 'To stone (whole wall)', cost: costText(c) + '/tile', onClick: () => { const r = issue({ t: 'upgradeWall', wall: b.id }); ui.toast(r.n ? `⬆️ ${r.n} tile${r.n > 1 ? 's' : ''} ordered${r.left ? ` – not enough stone for ${r.left} more` : ''}. A Mason does the work.` : 'Not enough stone'); } });
  }
  if (b.upgrade) buttons.push({ icon: '↩︎', label: 'Cancel upgrade', onClick: () => issue({ t: 'cancelUpgrade', wall: b.id }) });
  if (isWall(b) && !isGate(b) && b.done) buttons.push({ icon: '🚪', label: 'Make gate', cost: costText(BUILDINGS[def.wall === 'stone' ? 'stonegate' : 'gate'].cost), onClick: () => { const err = issue({ t: 'makeGate', wall: b.id }); ui.toast(err || '🚪 Gate ordered'); if (!err) select([]); } });
  return o;
}

// ---- wall tool: line (palisade / stone), gate, upgrade ----
function startWalls() { sel.mode = 'wall'; sel.wall = { tool: 'line', kind: 'wood', a: null, plan: null, end: null }; sel.placing = null; }
function replanWall() { const w = sel.wall; if (!w.a) return; const p = planWall(state, ME, w.a, w.end || w.a, w.kind); w.plan = p.problem ? null : p; }
function wallTap(tx, ty) {
  const w = sel.wall;
  const tapped = tx >= 0 && ty >= 0 && tx < MAP_W && ty < MAP_H ? state.byId.get(state.map.occ[ty * MAP_W + tx]) : null;
  if (w.tool === 'gate') { if (!isWall(tapped) || tapped.owner !== ME) return ui.toast('Tap a tile of your wall'); const err = issue({ t: 'makeGate', wall: tapped.id }); return ui.toast(err || '🚪 Gate ordered'); }
  if (w.tool === 'upgrade') {
    if (!isWall(tapped) || tapped.owner !== ME || BUILDINGS[tapped.type].wall !== 'wood') return ui.toast('Tap one of your palisades or wooden gates');
    const r = issue({ t: 'upgradeWall', wall: tapped.id });
    return ui.toast(r.n ? `⬆️ ${r.n} tile${r.n > 1 ? 's' : ''} ordered${r.left ? ` – not enough stone for ${r.left} more` : ''}` : r.left ? 'Not enough stone' : 'Nothing to upgrade there (finished wooden parts only)');
  }
  if (!w.a) {
    const p = planWall(state, ME, [tx, ty], [tx, ty], w.kind);
    if (p.problem) return ui.toast(WALL_WHY[p.problem]);
    w.a = [tx, ty]; w.end = [tx, ty]; w.plan = p; return;
  }
  const plan = planWall(state, ME, w.a, [tx, ty], w.kind);
  if (plan.problem) return ui.toast(WALL_WHY[plan.problem] || 'Can\'t build a wall there');
  w.plan = plan; w.end = [tx, ty];
}
function confirmWall() {
  const w = sel.wall;
  if (!w.plan || !w.plan.fresh) return;
  const n = issue({ t: 'wall', kind: w.plan.kind, fresh: w.plan.fresh });
  if (n < w.plan.fresh.length) ui.toast(n ? `🧱 ${n} tiles ordered – not enough for the rest` : 'Not enough resources');
  else ui.toast(`🧱 ${n} tile${n === 1 ? '' : 's'} ordered – ${w.kind === 'stone' ? 'your Masons build them' : 'free villagers build them'}`);
  if (n) { w.a = w.end; w.plan = planWall(state, ME, w.a, w.a, w.kind); if (w.plan.problem) { w.a = null; w.plan = null; } }
}

// Men-at-Arms, Watchmen, Crossbowmen, Villagers ...
const plural = n => n === 'Man-at-Arms' ? 'Men-at-Arms' : /man$/.test(n) ? n.replace(/man$/, 'men') : n + 's';

function taskText(u) {
  const t = u.task;
  if (!t) return 'Idle';
  if (t.k === 'farm') { const f = state.byId.get(t.id); if (f && f.food <= 0 && t.ph === 'work') return 'Sowing the field'; }
  return { move: 'Moving', amove: 'Attack-moving', attack: 'Attacking', gather: `Gathering ${t.res}`, farm: 'Farming', work: 'Working', build: t.wall ? 'Building the wall' : 'Building', repair: 'Repairing', drop: 'Dropping off', loot: 'Carrying goods out of the castle', post: 'Guarding a gate', guard: 'On guard' }[t.k] || '';
}

// ---- road tool: tap a start tile, then an end tile; the road follows the cheapest line ----
function startRoads() { sel.mode = 'road'; sel.road = { a: null, plan: null, erase: false }; sel.placing = null; }
const ROAD_WHY = { blocked: 'Roads go on open ground – not on buildings, trees or water', territory: 'Roads can only be built in your territory', unreachable: 'No way through your territory to there' };
function roadTap(tx, ty) {
  const r = sel.road;
  if (r.erase) { if (issue({ t: 'roadCancel', x: tx, y: ty })) ui.toast('Planned tile cancelled (stone back)'); else if (issue({ t: 'roadRemove', x: tx, y: ty })) ui.toast('Road removed (half the stone back)'); else ui.toast('Tap a road tile to remove it'); return; }
  if (!r.a) {
    const p = state.map.road[ty * MAP_W + tx] ? null : roadProblem(state, ME, tx, ty);
    if (p) return ui.toast(ROAD_WHY[p]);
    r.a = [tx, ty]; r.plan = planRoad(state, ME, r.a, r.a); return;
  }
  const plan = planRoad(state, ME, r.a, [tx, ty]);
  if (plan.problem) return ui.toast(ROAD_WHY[plan.problem] || 'Can\'t build a road there');
  r.plan = plan;
}
function confirmRoad() {
  const r = sel.road;
  if (!r.plan || !r.plan.tiles) return;
  const n = issue({ t: 'road', tiles: r.plan.tiles });
  if (n < r.plan.newTiles) ui.toast(n ? `🛤️ ${n} tiles ordered – out of stone for the rest` : 'Not enough stone');
  else ui.toast(n ? `🛤️ ${n} road tile${n === 1 ? '' : 's'} ordered – a free villager paves them` : 'Already a road');
  if (n) { r.a = r.plan.tiles[r.plan.tiles.length - 1]; r.plan = planRoad(state, ME, r.a, r.a); } // carry on from the end
}

function startPlacing(type) {
  const def = BUILDINGS[type];
  if (!S.canAfford(state, ME, def.cost)) return ui.toast('Not enough ' + S.missing(state, ME, def.cost).join(' & '));
  sel.placing = type; sel.ghost = null; sel.placed = 0;
}

function confirmPlace() {
  if (!sel.ghost || !sel.ghost.ok) return;
  const vills = ownUnits().filter(u => u.type === 'villager').map(u => u.id);
  const r = issue({ t: 'place', type: sel.placing, tx: sel.ghost.tx, ty: sel.ghost.ty, ids: vills, queue: sel.placed > 0 });
  if (!r.ok) { ui.toast(r.reason); return; }
  sel.placed++;
  if (r.helpers) ui.toast(`👷 ${r.helpers} idle villager${r.helpers > 1 ? 's' : ''} came to help`);
  // stay in placement mode for the same building type while affordable
  sel.ghost = null;
  const def = BUILDINGS[sel.placing];
  if (!S.canAfford(state, ME, def.cost)) { ui.toast(`Placed ${sel.placed} – not enough ${S.missing(state, ME, def.cost).join(' & ')} for more`); sel.placing = null; }
}

// ---------- events ----------
function handleEvents() {
  for (const ev of state.events) {
    if (ev.type === 'attacked' && (ev.owner == null || ev.owner === ME)) { ui.toast('⚠️ You are under attack!', 'bad'); alert = { x: ev.x, y: ev.y, until: performance.now() + 6000 }; vibrate(80); }
    else if (ev.type === 'corridorLost' && ev.owner === ME) ui.toast('💂 A patrol corridor lapsed – no watchmen on that route');
    else if (ev.type === 'townGrew' && ev.owner === ME) ui.toast(`🏘️ Your town grew – Town Center land radius now ${ev.radius}`);
    else if (ev.type === 'houseUp' && ev.owner === ME) ui.toast(`⬆️ A house became a ${HOUSE_TIERS[ev.tier].name}`);
    else if (ev.type === 'provoked') ui.toast('⚔️ You attacked – the enemy will fight back now', 'bad');
    else if (ev.type === 'fallow' && ev.owner === ME) ui.toast(`🌾 Field empty – need ${costText(BUILDINGS.farm.resowCost)} to resow`);
    else if (ev.type === 'repairStopped' && ev.owner === ME) ui.toast('🔨 Repair stopped – not enough ' + ev.missing.join(' & '));
    else if (ev.type === 'repaired' && ev.owner === ME) ui.toast(`🔨 ${BUILDINGS[ev.building].name} repaired`);
    else if (ev.type === 'lostSite' && ev.owner === ME) ui.toast(`🚩 The enemy took your ${BUILDINGS[ev.building].name}!`, 'bad');
    else if (ev.type === 'claimed') ui.toast(ev.owner === ME ? `🏳️ You claimed the ${BUILDINGS[ev.building].name}` : `🚩 The enemy claimed a ${BUILDINGS[ev.building].name}`);
    else if (ev.type === 'digSwitch' && ev.owner === ME) ui.toast(`⛏️ No ${ev.from} left in reach – a mine now digs ${ev.to}`);
    else if (ev.type === 'demolished' && ev.owner === ME && ev.done) ui.toast(`🔨 ${BUILDINGS[ev.building].name} demolished`);
    else if (ev.type === 'built' && ev.owner === ME) ui.toast(`${ICON[ev.building]} ${BUILDINGS[ev.building].name} finished`);
    else if (ev.type === 'gameover') gameOver(ev.winner, ev.reason);
  }
  state.events.length = 0;
}
function vibrate(ms) { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) { /* not on iOS */ } }

// ---------- loop ----------
let last = performance.now(), hudT = 0, miniT = 0, saveT = 0;
// The loop must never die: an error is shown on screen (so it can be reported) and the game pauses.
let lastError = null;
let simAcc = 0;                       // simulation time not yet stepped (less than one SIM_TICK)
const MAX_TICKS_PER_FRAME = 16;
function frame(now) {
  try { tick(now); }
  catch (e) { reportError(e); }
  requestAnimationFrame(frame);
}
const recentErrors = [];   // last few errors, added to problem reports
function reportError(e) {
  console.error(e);
  const msg = `${e && e.message || e}\n${(e && e.stack || '').split('\n').slice(0, 4).join('\n')}`;
  if (lastError === msg) return;
  lastError = msg;
  recentErrors.push(`[${state ? Math.floor(state.time) : 0}s] ${msg}`); if (recentErrors.length > 3) recentErrors.shift();
  running = false;
  const o = ui.showOverlay(`<h2>Something went wrong</h2>
    <p class="ver">The game is paused. Please send a screenshot of this to fix it.</p>
    <pre class="err">${VERSION} · game time ${state ? Math.floor(state.time) : 0}s\n${msg.replace(/</g, '&lt;')}</pre>
    <button data-a="resume" class="primary">Try to continue</button>
    <button data-a="report">🐞 Report this problem</button>
    <button data-a="menu" class="small">Menu</button>`);
  o.querySelector('[data-a=report]').addEventListener('click', () => openReport());
  o.querySelector('[data-a=resume]').addEventListener('click', () => { ui.hideOverlay(); running = true; last = performance.now(); });
  o.querySelector('[data-a=menu]').addEventListener('click', () => openMenu());
}
window.addEventListener('error', e => reportError(e.error || e.message));
window.addEventListener('unhandledrejection', e => reportError(e.reason));

function tick(now) {
  const rdt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state) {
    if (mp && mp.runner && mp.runner.state === state) {
      // online: the game runs on even with the menu open; turns come from the relay (net.js runner)
      mp.runner.advance(rdt);
      handleEvents();
      for (const id of [...sel.selected]) if (!state.byId.has(id)) sel.selected.delete(id);
      mpStatus();
    } else if (running) {
      // fixed steps of SIM_TICK, whatever the frame rate (same result on every device: needed for lockstep);
      // after a long stall at most MAX_TICKS_PER_FRAME are run and the rest is dropped (no spiral of death)
      simAcc += rdt * speed;
      let n = 0;
      while (simAcc >= SIM_TICK && n < MAX_TICKS_PER_FRAME) { if (state.players[1].isAI) aiUpdate(state, 1, SIM_TICK); S.update(state, SIM_TICK); simAcc -= SIM_TICK; n++; }
      if (n === MAX_TICKS_PER_FRAME) simAcc = 0;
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
      const idle = state.ents.filter(e => e.type === 'villager' && e.owner === ME && !e.task).length;
      const popBlocked = state.ents.some(e => e.owner === ME && e.kind === 'b' && e.queue[0] && e.queue[0].blocked);
      ui.updateHud(state, { idle, popBlocked });
      buildPanel();
      tut.update();
    }
    tut.frame();
    if (miniT <= 0) { miniT = 0.3; R.drawMinimap(state, cam, alert && alert.until > now ? alert : null); }
  }
}

// ---------- game lifecycle ----------
function startGame(s, online = null) {
  if (mp && mp.runner && mp.runner.state !== s && !online) leaveOnline();
  if (!online) ME = 0;
  state = s;
  S.setViewer(state, ME);
  requestPersistence();
  R.rebuildTerrain(state);
  select([]); sel.placing = null; sel.ghost = null; sel.inspect = null;
  const tc = state.ents.find(e => e.type === 'towncenter' && e.owner === ME) || state.ents.find(e => e.owner === ME);
  cam.z = 1.4;
  if (tc) centerOn(...S.centerOf(tc));
  running = true;
  ui.hideOverlay();
  ui.forcePanel();
  tut.resume();
  autosave();
}

// the guided first game: fixed map, friendly enemy, a few extra resources
const TUT_KEY = 'sandtable.tutorialSeen';
const tutorialSeen = () => { try { return !!localStorage.getItem(TUT_KEY); } catch (e) { return true; } };
function startTutorial() {
  try { localStorage.setItem(TUT_KEY, '1'); } catch (e) { /* ignore */ }
  if (state && !state.tutorial) autosave(); // the real game stays in its own slots
  const s = S.newGame(TUTORIAL_SEED, { aiMode: 'friendly', goal: 'conquest' });
  for (const [k, v] of Object.entries(TUTORIAL_BONUS)) s.players[ME].res[k] += v;
  s.mapName = 'Tutorial';
  s.tutorial = { i: 0 };
  speed = 1;
  startGame(s);
}
function resumeTutorial() {
  if (state && state.tutorial) { ui.hideOverlay(); running = true; last = performance.now(); return; }
  if (state) autosave();
  const s = loadTutorialSave();
  if (s) startGame(s); else startTutorial();
}

// Autosaves rotate through 3 slots; loading picks the newest one that still parses,
// so one corrupted or half-written save can't lose the game.
let slotIdx = 0;
function autosave() {
  if (!state || state.mp) return;   // online games are not saved (the relay can restart a dropped player)
  if (state.tutorial) { saveTutorial(); return; }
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
function saveTutorial() {
  try {
    if (state.winner >= 0) { localStorage.removeItem(TUT_SAVE_KEY); return; }
    localStorage.setItem(TUT_SAVE_KEY, JSON.stringify({ t: Date.now(), d: S.serialize(state) }));
  } catch (e) { console.warn('tutorial save failed', e); }
}
function loadTutorialSave() {
  try { const v = localStorage.getItem(TUT_SAVE_KEY); return v ? S.deserialize(JSON.parse(v).d) : null; }
  catch (e) { console.warn('unreadable tutorial save', e); return null; }
}
const hasTutorialSave = () => { try { return !!localStorage.getItem(TUT_SAVE_KEY); } catch (e) { return false; } };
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
<li><b>Special sites</b> ✨ (on maps from the map builder) can't be built, damaged or demolished – only claimed: keep a unit next to one for 5 s with no rival close; anyone can take it from its owner the same way in 10 s. ⚓ <b>Trade Port</b>: give it up to 2 traders (tap it with villagers), then tap a good to put 15 on the shopping list – traders carry gold from the storehouse, buy, and bring the goods back; each unit bought makes that good 2% dearer for a while. 🏚️ <b>Abandoned Castle</b>: full of resources but guarded by neutral soldiers – beat them, claim it, and its cart hauls the goods to your storehouse (tap it with villagers to help); empty, it stays as a ruin. 🔮 <b>School of Magic</b>: trains 🧝 Mages (heal your wounded) and 🧙 Wizards (fireball on groups of enemies), at most 3 in all.</li>
<li><b>Walls</b> 🧱 (Military menu → Walls): tap a start and an end, then ✓. Palisades (🪵2 a tile) are built by free villagers; stone walls (🪨3 a tile) only by a <b>Mason</b> – build a 🏗️ Mason's Yard and give it a worker. ⬆️ turns a wooden wall to stone. Where a wall crosses a road it gets a gate; 🚪 turns wall tiles into a gate (1–3 touching tiles = one gate). Rivals can't pass a gate, your units and carts can. A gate shuts while enemies are near (also for your units) or, switched in its panel, stays open for you. Select soldiers and tap a gate to post up to 4: archers stand on the wall (+1 range, half damage), others hold inside and go out against enemies near the gate. Attackers who find no way round break through the wall.</li>
<li>💤 jumps to idle villagers, ⚔️ selects your army, 🏰 your Town Center.</li>
<li>Each field holds one farmer; extra villagers sent to a field take the nearest free one.</li>
<li>Enemy ☮️ Friendly: nobody attacks automatically until you hurt the enemy, and its army stays at most 25% bigger than yours (minimum 3). ⚔️ Aggressive: the enemy attacks after a few minutes. Switch any time in the menu. Destroy its Town Center and villagers to win.</li>
<li><b>Difficulty</b> (New game, or the menu): 🙂 Easy – the enemy gathers slower, keeps a smaller army and attacks later (from ~10 min); 😐 Normal; 😠 Hard – it gathers faster, starts with extra resources and attacks from ~5½ min with bigger waves. In Friendly mode it changes how much bigger its army may get than yours (Easy: same size, Hard: +50%).</li>
<li>Something wrong? ☰ → ❓ Help → 🐞 <b>Report a problem</b>: describe it and send it – the game adds version, device and game details, and your save.</li>
</ul>`;

// ---- economy overview: tap the resource bar ----
const GOOD_NAME = { food: 'Food', wood: 'Wood', gold: 'Gold', stone: 'Stone', wheat: 'Wheat', flour: 'Flour', bread: 'Bread', fish: 'Fish', sheep: 'Sheep', meat: 'Meat', wool: 'Wool', cloth: 'Cloth', iron: 'Iron', tools: 'Tools' };
const fmt = v => (Math.abs(v) >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toString();
function openEconomy() {
  if (!state || ui.overlayOpen()) return;
  running = false;
  tut.flag('economy');
  const pl = state.players[ME], { goods, span } = rates(state, ME);
  const g = k => goods[k] || { made: 0, used: 0, net: 0, madeBy: {}, usedBy: {} };
  // what residents ask for (per minute), by need – shows shortages even when the stock is empty
  const want = {};
  for (const h of state.ents) {
    if (h.type !== 'house' || h.owner !== ME || !h.done || h.dead) continue;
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
    ${!hasGame && !hasSave() && !tutorialSeen() ? '<button data-a="tutorial" class="primary">🎓 Tutorial<br><small>New here? Start with a 5-minute guided game</small></button>' : ''}
    ${!hasGame && !hasSave() && hasTutorialSave() ? '<button data-a="tutresume" class="primary">🎓 Resume tutorial</button>' : ''}
    <button data-a="new">New game</button>
    ${mp ? `<button data-a="online">🌐 Online game ${mp.code ? '· ' + mp.code : ''}</button>` : '<button data-a="online">🌐 Play online<br><small>Two players, each on their own phone</small></button>'}
    ${hasGame && !state.mp ? `<button data-a="speed">Speed: ${speed}×</button>` : ''}
    ${hasGame && state.winner < 0 && !state.mp ? `<button data-a="aimode">Enemy: ${state.aiMode === 'friendly' ? (state.provoked ? '☮️ Friendly (provoked – fighting back)' : '☮️ Friendly') : '⚔️ Aggressive'}</button>` : ''}
    ${hasGame && state.winner < 0 && !state.tutorial && !state.mp ? `<button data-a="difficulty">Difficulty: ${(DIFFICULTY[state.difficulty] || DIFFICULTY.normal).label}</button>` : ''}
    <button data-a="helpmenu">❓ Help</button>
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
    const realGame = state && !state.tutorial && state.winner < 0;
    if ((realGame || hasSave()) && !confirmBox()) return;
    chooseMode();
  }
  else if (a === 'aimode') {
    S.setAiMode(state, state.aiMode === 'friendly' ? 'aggressive' : 'friendly');
    saveModePref(state.aiMode);
    openMenu();
  }
  else if (a === 'difficulty') {
    const i = DIFFICULTY_IDS.indexOf(state.difficulty);
    state.difficulty = DIFFICULTY_IDS[(i + 1) % DIFFICULTY_IDS.length];
    saveDiffPref(state.difficulty);
    openMenu();
  }
  else if (a === 'report') openReport();
  else if (a === 'online') openOnline();
  else if (a === 'tutorial') startTutorial();
  else if (a === 'tutresume') resumeTutorial();
  else if (a === 'helpmenu') openHelp();
  else if (a === 'flowmap') openFlowMap();
  else if (a === 'speed') { speed = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1; openMenu(); }
  else if (a === 'help') {
    const o = ui.showOverlay(HELP + '<button data-a="back" class="primary">Back</button>');
    o.querySelector('button').addEventListener('click', () => openHelp());
  }
  else if (a === 'builder') { if (state) autosave(); location.href = 'editor.html'; }
  else if (a === 'export') exportSave();
  else if (a === 'import') document.getElementById('file-import').click();
}
// ---- Help: tutorial, production map, how to play ----
function openHelp() {
  running = false;
  const inTut = state && state.tutorial;
  const canResume = inTut ? !state.tutorial.done : hasTutorialSave();
  const o = ui.showOverlay(`<h2>Help</h2>
    ${canResume ? '<button data-a="tutresume" class="primary">🎓 Resume tutorial</button>' : ''}
    <button data-a="tutorial" class="${canResume ? '' : 'primary'}">🎓 ${canResume || inTut ? 'Restart' : 'Start'} tutorial<br><small>A guided practice game – your saved game stays as it is</small></button>
    <button data-a="flowmap">🔗 Production map<br><small>How buildings, goods, houses and units connect</small></button>
    <button data-a="help">📖 How to play</button>
    <button data-a="report">🐞 Report a problem<br><small>Describe what happened – the game adds the details</small></button>
    <button data-a="back" class="small">Back</button>`);
  o.querySelectorAll('button').forEach(b => b.addEventListener('click', () => b.dataset.a === 'back' ? openMenu() : menuAction(b.dataset.a)));
}
// ---- Online play (two players, lockstep through the relay in server/relay.js) ----
const relayDefault = () => {
  try { const v = localStorage.getItem(RELAY_KEY); if (v) return v; } catch (e) { /* ignore */ }
  const h = location.hostname;
  return /^(localhost|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) ? `ws://${h}:8787` : '';
};
function leaveOnline() {
  if (!mp) return;
  try { mp.net.leave(); } catch (e) { /* ignore */ }
  mp = null;
  const b = document.getElementById('mp-badge'); if (b) b.remove();
}
function mpStatus() {
  let b = document.getElementById('mp-badge');
  if (!b) { b = document.createElement('div'); b.id = 'mp-badge'; document.body.appendChild(b); }
  const r = mp.runner, waiting = mp.paused || (r.waitingSince != null && performance.now() - r.waitingSince > 600);
  const text = waiting ? `⏳ ${mp.paused === 'reconnecting' ? 'Reconnecting…' : 'Waiting for the other player…'}` : `🌐 ${ME === 0 ? 'Blue' : 'Red'} · ${mp.net.rtt != null ? Math.round(mp.net.rtt) + ' ms' : '…'}`;
  if (b.textContent !== text) { b.textContent = text; b.classList.toggle('wait', !!waiting); }
}
function openOnline() {
  running = false;
  if (mp && mp.runner) {
    const o = ui.showOverlay(`<h2>🌐 Online game</h2>
      <div class="ver">Code <b>${mp.code || '–'}</b> · you are ${ME === 0 ? '🔵 Blue (host)' : '🔴 Red (guest)'} · ${mp.net.rtt != null ? Math.round(mp.net.rtt) + ' ms' : 'no ping yet'}</div>
      <button data-a="back" class="primary">Back to the game</button>
      <button data-a="leave">Leave the game</button>`);
    o.querySelector('[data-a=back]').addEventListener('click', () => { ui.hideOverlay(); running = true; last = performance.now(); });
    o.querySelector('[data-a=leave]').addEventListener('click', () => { leaveOnline(); state = null; openMenu(); });
    return;
  }
  let goal = 'conquest';
  const render = (msg = '') => {
    const o = ui.showOverlay(`<h2>🌐 Play online</h2>
      <div class="ver">Two players, each on their own device. One hosts and gets a code, the other joins with it.</div>
      <div class="opt-label">Server</div>
      <input id="mp-url" class="report-in" placeholder="wss://your-server.example/sandtable" value="${esc(relayDefault())}" autocapitalize="off" autocorrect="off" spellcheck="false">
      <div class="opt-label">Goal (host)</div>
      <div class="row">${GOALS.map(g => `<button data-g="${g.id}" class="${goal === g.id ? 'primary' : ''}">${g.label}</button>`).join('')}</div>
      <button data-a="host" class="primary">Host a game</button>
      <div class="row"><input id="mp-code" class="report-in code-in" placeholder="CODE" maxlength="4" autocapitalize="characters" autocorrect="off" spellcheck="false"><button data-a="join">Join</button></div>
      ${msg ? `<div class="ver mp-msg">${msg}</div>` : ''}
      <button data-a="back" class="small">Back</button>`);
    const url = () => { const v = o.querySelector('#mp-url').value.trim(); try { localStorage.setItem(RELAY_KEY, v); } catch (e) { /* ignore */ } return v; };
    o.querySelectorAll('[data-g]').forEach(b => b.addEventListener('click', () => { url(); goal = b.dataset.g; render(); }));
    o.querySelector('[data-a=back]').addEventListener('click', () => { url(); openMenu(); });
    o.querySelector('[data-a=host]').addEventListener('click', () => {
      const u = url(); if (!u) return render('Enter the server address first');
      const s = S.newGame(undefined, { mp: true, goal });
      s.mapName = 'Online game';
      startConnection(u, net => net.host(s, VERSION), true);
    });
    o.querySelector('[data-a=join]').addEventListener('click', () => {
      const u = url(), code = o.querySelector('#mp-code').value.trim().toUpperCase();
      if (!u) return render('Enter the server address first');
      if (code.length !== 4) return render('The code has 4 letters');
      startConnection(u, net => net.join(code, VERSION), false);
    });
    return o;
  };
  const waitScreen = (code) => {
    const o = ui.showOverlay(`<h2>🌐 Waiting for a friend</h2>
      <div class="ver">Tell them to open Sandtable → 🌐 Play online → enter this code:</div>
      <div class="mp-code">${code}</div>
      ${navigator.share ? '<button data-a="share">📤 Send the code</button>' : ''}
      <button data-a="cancel" class="small">Cancel</button>`);
    const sh = o.querySelector('[data-a=share]');
    if (sh) sh.addEventListener('click', () => navigator.share({ text: `Play Sandtable with me: 🌐 Play online → code ${code}\n${location.origin + location.pathname}` }).catch(() => {}));
    o.querySelector('[data-a=cancel]').addEventListener('click', () => { leaveOnline(); render(); });
  };
  function startConnection(u, first, hosting) {
    leaveOnline();
    const m = { net: null, runner: null, code: null, paused: null };
    mp = m;
    ui.showOverlay(`<h2>🌐 Connecting…</h2><div class="ver">${esc(u)}</div>`);
    m.net = connect(u, {
      onHosted: msg => { m.code = msg.code; waitScreen(msg.code); },
      onStart: msg => {
        const again = !!m.runner;
        m.runner = msg.runner; m.code = m.code || m.net.code; m.paused = null;
        ME = msg.p;
        startGame(msg.state, m);
        if (again) ui.toast('🌐 Back in the game');
        else ui.toast(ME === 0 ? '🌐 Your friend joined – you are Blue' : '🌐 Joined – you are Red');
      },
      onPaused: msg => { m.paused = msg.reason === 'reconnecting' ? 'reconnecting' : 'other'; },
      onResumed: () => { m.paused = null; },
      onDesync: msg => { console.warn('desync', msg); ui.toast('⚠️ The two games got out of sync – please report this (Help → Report a problem)', 'bad'); },
      onLeft: () => { if (mp === m) { ui.toast('🌐 The other player left the game', 'bad'); leaveOnline(); running = false; } },
      onError: msg => { if (mp === m && !m.runner) { leaveOnline(); render('⚠️ ' + esc(msg.msg)); } else ui.toast('⚠️ ' + msg.msg, 'bad'); },
      onClose: () => { if (mp === m && !m.runner) { leaveOnline(); render('⚠️ Could not reach the server'); } },
    });
    first(m.net);
  }
  render();
}

// ---- Report a problem: the player describes it, the game adds version, device, game and town details ----
const mmss = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
function reportText(what) {
  const L = [];
  L.push('Sandtable problem report', '', 'What happened:', what.trim() || '(not described)', '', '---');
  const standalone = navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  L.push(`${VERSION} · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  L.push(`Device: ${navigator.userAgent}`);
  L.push(`Screen ${innerWidth}×${innerHeight} @${devicePixelRatio}x${standalone ? ' · home screen app' : ' · browser'}`);
  if (state) {
    const map = state.mapName && !String(state.mapName).startsWith('Seed ') || state.seed == null ? `map "${state.mapName || 'Custom map'}"${state.seed != null ? ` (seed ${state.seed})` : ''}` : `seed ${state.seed}`;
    L.push(`Game: ${map} · enemy ${state.aiMode}${state.provoked ? ' (provoked)' : ''} · ${state.difficulty || 'normal'} · goal ${state.goal} · time ${mmss(state.time)} · speed ${speed}×${state.winner >= 0 ? ` · over, winner ${state.winner}` : ''}`);
    if (state.tutorial) L.push(`Tutorial: step ${state.tutorial.i + 1}${state.tutorial.done ? ' (done)' : ''}`);
    for (const p of [0, 1]) {
      const pl = state.players[p], mine = state.ents.filter(e => e.owner === p && !e.dead);
      const n = f => mine.filter(f).length;
      const res = ['food', 'wood', 'gold', 'stone'].map(k => `${k} ${Math.floor(pl.res[k] || 0)}`).join(', ');
      L.push(`${p ? 'Enemy' : 'You'}: villagers ${n(e => e.type === 'villager')}, soldiers ${n(e => e.kind === 'u' && UNITS[e.type].military)}, buildings ${n(e => e.kind === 'b' && !BUILDINGS[e.type].wall)}, residents ${pl.residents || 0}, pop ${pl.pop}/${pl.popCap} · ${res}`);
    }
    const selTypes = [...sel.selected].map(id => state.byId.get(id)).filter(Boolean).map(e => e.type);
    if (selTypes.length) L.push(`Selected: ${[...new Set(selTypes)].map(t => `${selTypes.filter(x => x === t).length}× ${t}`).join(', ')}`);
  } else L.push('Game: none running');
  if (recentErrors.length) L.push('', 'Errors:', ...recentErrors);
  return L.join('\n');
}
function openReport() {
  running = false;
  const o = ui.showOverlay(`<h2>Report a problem</h2>
    <div class="ver">Write what you did and what went wrong. Version, device and game details are added for you.</div>
    <textarea id="report-what" class="report-in" rows="5" placeholder="e.g. I sent 3 villagers to the mill, but only one started working"></textarea>
    <button data-a="share" class="primary">📤 Send report${state ? ' + save' : ''}</button>
    <button data-a="copy">📋 Copy report</button>
    <details class="report-details"><summary>What gets sent</summary><pre class="err report-pre"></pre></details>
    <button data-a="back" class="small">Back</button>`);
  const ta = o.querySelector('#report-what'), pre = o.querySelector('.report-pre');
  const refresh = () => { pre.textContent = reportText(ta.value); };
  ta.addEventListener('input', refresh); refresh();
  o.querySelector('[data-a=share]').addEventListener('click', async () => {
    const text = reportText(ta.value);
    const files = state ? [new File([S.serialize(state)], `sandtable-report-${new Date().toISOString().slice(0, 10)}.json`, { type: 'application/json' })] : [];
    try {
      if (files.length && navigator.canShare && navigator.canShare({ files, text })) { await navigator.share({ files, text, title: 'Sandtable problem report' }); return; }
      if (navigator.share) { await navigator.share({ text, title: 'Sandtable problem report' }); return; }
    } catch (e) { if (e.name === 'AbortError') return; }
    copyText(text);
  });
  o.querySelector('[data-a=copy]').addEventListener('click', () => copyText(reportText(ta.value)));
  o.querySelector('[data-a=back]').addEventListener('click', () => openHelp());
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); ui.toast('📋 Report copied – paste it in a message'); return; } catch (e) { /* fall back */ }
  const t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0';
  document.body.appendChild(t); t.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
  t.remove();
  ui.toast(ok ? '📋 Report copied – paste it in a message' : '⚠️ Could not copy – open "What gets sent" and copy it by hand');
}
function openFlowMap() {
  running = false;
  const o = ui.showOverlay(`<h2>Production map</h2><div class="fm-host"></div><button data-a="back" class="primary">Back</button>`);
  o.classList.add('wide');
  renderFlowMap(o.querySelector('.fm-host'));
  o.querySelector('[data-a=back]').addEventListener('click', () => { o.classList.remove('wide'); openHelp(); });
}

const MODE_KEY = 'sandtable.aiMode';
const modePref = () => { try { return localStorage.getItem(MODE_KEY) || 'aggressive'; } catch (e) { return 'aggressive'; } };
const saveModePref = m => { try { localStorage.setItem(MODE_KEY, m); } catch (e) { /* ignore */ } };
const GOAL_KEY = 'sandtable.goal';
const DIFF_KEY = 'sandtable.difficulty';
const diffPref = () => { try { const d = localStorage.getItem(DIFF_KEY); return DIFFICULTY[d] ? d : 'normal'; } catch (e) { return 'normal'; } };
const saveDiffPref = d => { try { localStorage.setItem(DIFF_KEY, d); } catch (e) { /* ignore */ } };
function chooseMode(preMap = null) {
  let seedText = '', mapData = preMap;
  let mode = modePref(), difficulty = diffPref();
  let goal = (() => { try { return localStorage.getItem(GOAL_KEY) || 'conquest'; } catch (e) { return 'conquest'; } })();
  const render = () => {
    const o = ui.showOverlay(`<h2>New game</h2>
      <div class="opt-label">Enemy</div>
      <div class="row">
        <button data-m="friendly" class="${mode === 'friendly' ? 'primary' : ''}">☮️ Friendly<br><small>Leaves you alone until you attack</small></button>
        <button data-m="aggressive" class="${mode === 'aggressive' ? 'primary' : ''}">⚔️ Aggressive<br><small>Attacks after a few minutes</small></button>
      </div>
      <div class="opt-label">Difficulty</div>
      <div class="row">${DIFFICULTY_IDS.map(id => `<button data-d="${id}" class="${difficulty === id ? 'primary' : ''}">${DIFFICULTY[id].label}<br><small>${DIFFICULTY[id].sub}</small></button>`).join('')}</div>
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
      if (b.dataset.d) { difficulty = b.dataset.d; return render(); }
      if (b.dataset.a === 'back') return openMenu();
      saveModePref(mode); saveDiffPref(difficulty);
      try { localStorage.setItem(GOAL_KEY, goal); } catch (e) { /* ignore */ }
      if (mapData) { const p = MF.problems(mapData); if (p.length) return ui.toast('⚠️ ' + p[0]); }
      startGame(mapData ? S.newGame(undefined, { aiMode: mode, goal, difficulty, mapData }) : S.newGame(parseSeed(seedText), { aiMode: mode, goal, difficulty }));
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
function confirmBox() { return window.confirm('Start a new game? Your saved game will be replaced.'); }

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
  const won = winner === ME;
  const text = reason === 'residents' ? (won ? `Your town reached ${goal.residents} residents.` : `The other town reached ${goal.residents} residents first.`) : won ? 'The enemy has been wiped out.' : 'Your Town Center and villagers are gone.';
  if (mp) leaveOnline();
  const o = ui.showOverlay(`<h1>${won ? 'Victory!' : 'Defeat'}</h1>
    <p>${text}</p>
    <p class="ver">Game time ${t}</p>
    <button data-a="new" class="primary">New game</button>`);
  o.querySelector('button').addEventListener('click', () => chooseMode());
}

// ---------- boot ----------
// iOS standalone bug: the layout viewport can be shorter than the screen, leaving a dead band at the
// bottom. Measure it and stretch the canvas / move the panel into it (CSS var --gap).
function fixStandaloneGap() {
  // iOS only: on Android, screen height minus innerHeight is the status + navigation bar, which the
  // page must stay clear of, so stretching into it hides the bottom panel behind the nav bar.
  const ios = /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  let gap = 0;
  if (ios && standalone && screen && screen.height) {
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
    try { sessionStorage.setItem('sandtable.updated', state && state.tutorial ? 'tut' : '1'); } catch (e) { /* ignore */ }
    location.reload();
  });
}
try { const u = sessionStorage.getItem('sandtable.updated'); if (u) { sessionStorage.removeItem('sandtable.updated'); ui.toast(`Updated to ${VERSION} – ${u === 'tut' ? 'tap ❓ Help → Resume tutorial' : 'tap Continue'} to resume`); } } catch (e) { /* ignore */ }

// for debugging in the console
window.sandtable = { get state() { return state; }, cam, sel, S };
