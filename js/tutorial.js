// Interactive tutorial: a guided first game. Each step shows a short text in a card above the bottom
// panel, points at what to tap (a button, a unit, a tree or a free building spot) and moves on by
// itself once the player has done it. Progress is kept in state.tutorial, so it survives saves.
import { TILE, MAP_W, MAP_H, BUILDINGS, UNITS, R as RES } from './config.js';
import * as S from './sim.js';

// extra resources for the tutorial game, so nobody has to wait for wood before the next step
export const TUTORIAL_BONUS = { food: 150, wood: 250, gold: 60 };
export const TUTORIAL_SEED = 2412;

const own = (s, type) => s.ents.filter(e => e.owner === 0 && !e.dead && e.type === type);
const villagers = s => own(s, 'villager');
const military = s => s.ents.filter(e => e.owner === 0 && !e.dead && e.kind === 'u' && UNITS[e.type].military);
const tc = s => own(s, 'towncenter')[0];
// the villager (matching `ok`) closest to the middle of the screen, as an arrow target
function pickVillager(c, ok = () => true) {
  const [mx, my] = c.center();
  const v = villagers(c.state).filter(ok).sort((a, b) => Math.hypot(a.x - mx, a.y - my) - Math.hypot(b.x - mx, b.y - my))[0];
  return v ? { world: [v.x, v.y - 0.3], follow: v.id } : null;
}

// nearest explored resource tile of a kind (tree, berry bush) to a point
function nearestRes(s, code, x, y) {
  let best = null, bd = Infinity;
  for (let ty = 0; ty < MAP_H; ty++) for (let tx = 0; tx < MAP_W; tx++) {
    const i = ty * MAP_W + tx;
    if (s.map.res[i] !== code || !s.explored[i] || !s.map.amt[i]) continue;
    const d = Math.hypot(tx + 0.5 - x, ty + 0.5 - y);
    if (d < bd) { bd = d; best = [tx + 0.5, ty + 0.5]; }
  }
  return best;
}

// a free spot for a building near the Town Center (centre of its footprint, where a tap places it)
function freeSpot(s, type) {
  const t = tc(s); if (!t) return null;
  const [cx, cy] = S.centerOf(t), size = BUILDINGS[type].size;
  for (let r = 4; r <= 10; r++) {
    for (let a = 0; a < 24; a++) {
      const ang = a / 24 * Math.PI * 2 + 0.6; // start on the side towards the map centre-ish
      const x = cx + Math.cos(ang) * r, y = cy + Math.sin(ang) * r;
      const tx = Math.floor(x - size / 2 + 0.5), ty = Math.floor(y - size / 2 + 0.5);
      if (!S.placeProblem(s, type, tx, ty, 0, { needExplored: true })) return [tx + size / 2, ty + size / 2];
    }
  }
  return null;
}

// Guidance for "build X": select a free villager → open the group → pick the building → tap a spot → ✓
function buildGuide(c, type, group, groupLabel) {
  const s = c.state, def = BUILDINGS[type];
  if (c.sel.placing === type) {
    if (c.sel.ghost && c.sel.ghost.ok) return { hint: 'Tap ✓ Build to place it.', target: { cmd: 'Build' } };
    const spot = c.data.spot && !S.placeProblem(s, type, Math.floor(c.data.spot[0] - def.size / 2), Math.floor(c.data.spot[1] - def.size / 2), 0, { needExplored: true }) ? c.data.spot : (c.data.spot = freeSpot(s, type));
    return { hint: c.sel.ghost ? 'Can\'t build there – try the spot with the arrow.' : 'Tap a free spot on the map, e.g. here.', target: spot ? { world: spot } : null };
  }
  if (!S.canAfford(s, 0, def.cost)) return { hint: `Not enough yet (${S.missing(s, 0, def.cost).join(' & ')}) – your villagers are gathering it, wait a moment.` };
  const freeSel = c.selEnts().some(u => u.owner === 0 && u.type === 'villager' && !S.jobOf(s, u));
  if (!freeSel) {
    return { hint: 'First tap a villager.', target: pickVillager(c, u => !S.jobOf(s, u)) };
  }
  if (c.sel.buildGroup && c.sel.buildGroup !== group) return { hint: 'Tap ‹ Back.', target: { cmd: 'Back' } };
  if (c.sel.buildGroup !== group) return { hint: `Tap ${groupLabel}.`, target: { cmd: groupLabel.replace(/^\S+\s/, '') } };
  return { hint: `Tap ${def.name}.`, target: { cmd: def.short || def.name } };
}

// still placing a building (placement stays on after ✓) or in a tool mode: finish that first
function busy(c, st) {
  if (st.next) return null;
  if (c.sel.placing && c.sel.placing !== st.place) return { hint: `You are still placing a ${BUILDINGS[c.sel.placing].name} – tap ${c.sel.placed ? '✔︎ Done' : '✕ Cancel'}.`, target: { cmd: c.sel.placed ? 'Done' : 'Cancel' } };
  if (c.sel.mode) return { hint: 'Tap ✔︎ Done or ✕ Cancel in the bottom panel first.' };
  return null;
}

export const STEPS = [
  { id: 'welcome', next: 'Let\'s go',
    text: '👋 Welcome to <b>Sandtable</b>! You lead a small village: gather resources, grow a town and defend it. This tour shows the basics in about 5 minutes. The red enemy is set to ☮️ Friendly, so take your time.' },
  { id: 'camera',
    text: '👆 <b>Drag</b> with one finger to look around, <b>pinch</b> to zoom. Tapping the minimap (top right) jumps there.',
    enter: c => { c.data.cam = { x: c.cam.x, y: c.cam.y, z: c.cam.z }; },
    done: c => Math.hypot(c.cam.x - c.data.cam.x, c.cam.y - c.data.cam.y) > 2.5 * TILE || Math.abs(c.cam.z - c.data.cam.z) > 0.2 },
  { id: 'select',
    text: '👷 These are your <b>villagers</b>. Tap one to select it.',
    enter: c => { const v = villagers(c.state); if (v.length) c.centerOn(v.reduce((a, u) => a + u.x, 0) / v.length, v.reduce((a, u) => a + u.y, 0) / v.length); },
    guide: c => ({ target: pickVillager(c) }),
    done: c => c.selEnts().some(u => u.owner === 0 && u.type === 'villager') },
  { id: 'wood',
    text: '🪵 <b>Wood</b> builds almost everything. With the villager selected, <b>tap a tree</b>. It chops and carries the wood home by itself.',
    guide: c => {
      const v = c.selEnts().find(u => u.owner === 0 && u.type === 'villager');
      if (!v) return { hint: 'First tap a villager.', target: pickVillager(c) };
      const t = nearestRes(c.state, RES.TREE, v.x, v.y);
      return { target: t ? { world: t } : null };
    },
    done: c => villagers(c.state).some(u => u.task && u.task.k === 'gather' && u.task.res === 'wood') },
  { id: 'food',
    text: '🫐 Now <b>food</b>: tap <b>another villager</b>, then tap the <b>berry bush</b>.',
    guide: c => {
      const s = c.state, v = c.selEnts().find(u => u.owner === 0 && u.type === 'villager');
      if (!v || (v.task && v.task.k === 'gather' && v.task.res === 'wood' && villagers(s).filter(u => !u.task).length)) {
        return { hint: 'Tap a villager without a job.', target: pickVillager(c, u => !u.task) };
      }
      const b = nearestRes(s, RES.BERRY, v.x, v.y);
      return { target: b ? { world: b } : null };
    },
    done: c => villagers(c.state).some(u => u.task && u.task.k === 'gather' && u.task.res === 'food') },
  { id: 'train',
    text: '🏰 More villagers, faster growth. Select your <b>Town Center</b> (🏰 on the left) and train a <b>Villager</b>.',
    enter: c => { c.data.n = villagers(c.state).length; },
    guide: c => {
      const t = tc(c.state);
      if (!t || !c.sel.selected.has(t.id)) return { target: { dom: 'btn-tc' } };
      return { target: { cmd: 'Villager' } };
    },
    done: c => villagers(c.state).length > c.data.n || c.state.ents.some(e => e.owner === 0 && e.type === 'towncenter' && e.queue && e.queue.some(q => q.type === 'villager')) },
  { id: 'house', place: 'house',
    text: '🏠 Houses give <b>+5 population</b> and are home to <b>residents</b>. Build one: select a villager, then 🏠 Town → House, tap a spot and ✓.',
    enter: c => { c.data.n = own(c.state, 'house').length; c.data.spot = null; },
    guide: c => buildGuide(c, 'house', 'town', '🏠 Town'),
    done: c => own(c.state, 'house').length > c.data.n },
  { id: 'territory', next: 'Got it',
    enter: c => { const t = tc(c.state); c.cam.z = 0.55; if (t) c.centerOn(...S.centerOf(t)); },
    text: '🗺️ See the <b>dashed line</b> around your town? That is your <b>territory</b>. Most buildings must stand inside it, and every finished building claims a bit more land, so your town grows as you build.' },
  { id: 'farm', place: 'farm',
    text: '🌾 Berries run out, <b>farms</b> don\'t. Select a villager and build a Farm (🌾 Food → Farm). Whoever builds it starts farming it.',
    enter: c => { c.data.n = own(c.state, 'farm').length; c.data.spot = null; },
    guide: c => buildGuide(c, 'farm', 'food', '🌾 Food'),
    done: c => own(c.state, 'farm').length > c.data.n },
  { id: 'residents',
    text: '🏘️ When the house is finished, <b>residents</b> move in while there is food in stock, and they pay <b>taxes</b> in gold. The 🏘️ number in the top bar counts them.',
    guide: c => {
      const h = own(c.state, 'house');
      if (!h.length) return { hint: 'Your house is gone – build a new one.' };
      const nd = h.filter(x => !x.done);
      if (nd.length === h.length) return { hint: `House under construction – ${Math.floor(nd[0].progress * 100)}%. Tap it with villagers to help.`, target: { world: S.centerOf(nd[0]) } };
      return { hint: 'Waiting for the first residents…', target: { dom: 'r-town' } };
    },
    done: c => (c.state.players[0].residents || 0) >= 1 },
  { id: 'economy',
    text: '📊 Tap the <b>resource numbers</b> at the top: the Economy view shows what you make and use per minute and what your residents want. The game pauses while it is open.',
    guide: () => ({ target: { dom: 'r-food' } }),
    done: c => !!c.flags.economy },
  { id: 'barracks', place: 'barracks',
    text: '⚔️ Time to protect the town. Select a villager and build a <b>Barracks</b> (⚔️ Military → Barracks).',
    enter: c => { c.data.n = own(c.state, 'barracks').length; c.data.spot = null; },
    guide: c => buildGuide(c, 'barracks', 'army', '⚔️ Military'),
    done: c => own(c.state, 'barracks').length > c.data.n },
  { id: 'soldier',
    text: '🗡️ When the Barracks is finished, select it and train a <b>Swordsman</b>.',
    guide: c => {
      const b = own(c.state, 'barracks')[0];
      if (!b) return { hint: 'Your barracks is gone – build a new one.' };
      if (!b.done) return { hint: `Under construction – ${Math.floor(b.progress * 100)}%. Tap it with more villagers to build faster.`, target: { world: S.centerOf(b) } };
      if (!c.sel.selected.has(b.id)) return { hint: 'Tap the Barracks.', target: { world: S.centerOf(b) } };
      return { target: { cmd: 'Swordsman' } };
    },
    done: c => military(c.state).length > 0 },
  { id: 'army',
    text: '🛡️ Tap ⚔️ on the left to select your <b>army</b>, then tap the ground to move it. Tapping an enemy attacks it.',
    guide: c => {
      const sel = c.selEnts().some(u => u.owner === 0 && u.kind === 'u' && UNITS[u.type].military);
      return sel ? { hint: 'Now tap somewhere on the ground.' } : { target: { dom: 'btn-army' } };
    },
    done: c => military(c.state).some(u => u.task && (u.task.k === 'move' || u.task.k === 'amove')) },
  { id: 'end', next: 'Keep playing', last: true,
    text: '🎉 That\'s the basics! Next steps: <b>bread</b>, <b>tools</b> and <b>cloth</b> chains turn huts into bigger houses with more taxes – ☰ → How to play explains everything. Destroy the red Town Center to win, or just build. Have fun!' },
];

// DOM layer: the card, the arrow and the highlighted button
export function createTutorial(api) {
  const card = document.getElementById('tut'), arrow = document.getElementById('tut-arrow');
  const c = { get state() { return api.getState(); }, sel: api.sel, cam: api.cam, centerOn: api.centerOn, selEnts: api.selEnts, data: {}, flags: {},
    center: () => { const { W, H } = api.size(); return [(api.cam.x + W / 2 / api.cam.z) / TILE, (api.cam.y + H / 2 / api.cam.z) / TILE]; } };
  let shown = -1, sig = '', target = null, hlEl = null, lastKey = '', offT = 0;

  const active = () => { const s = api.getState(); return s && s.tutorial && !s.tutorial.done; };
  const step = () => STEPS[api.getState().tutorial.i];

  function go(i) {
    const s = api.getState();
    s.tutorial.i = i;
    c.data = {}; c.flags = {};
    if (i >= STEPS.length) { s.tutorial.done = true; return; }
    if (STEPS[i].enter) STEPS[i].enter(c);
    shown = -1;
  }
  function finish() { const s = api.getState(); if (s && s.tutorial) s.tutorial.done = true; hide(); }

  function hide() { card.hidden = true; arrow.hidden = true; setHl(null); }
  function setHl(el) {
    if (hlEl === el) return;
    if (hlEl) hlEl.classList.remove('tut-hl');
    hlEl = el;
    if (el) el.classList.add('tut-hl');
  }

  // every 0.2 s (after the panel is rebuilt): check the step, update text and highlight
  function update() {
    if (!active() || api.overlayOpen()) return hide();
    const s = api.getState();
    let st = step();
    if (shown === s.tutorial.i && st.done && st.done(c)) {
      card.classList.add('ok'); setTimeout(() => card.classList.remove('ok'), 700);
      go(s.tutorial.i + 1);
      if (!active()) return hide();
      st = step();
    }
    const g = busy(c, st) || (st.guide ? st.guide(c) || {} : {});
    target = g.target || null;
    const n = STEPS.filter(x => !x.last).length;
    const html = `<div class="tut-top"><span class="tut-step">${st.last ? 'Done' : `Step ${s.tutorial.i + 1} of ${n}`}</span><button class="tut-skip" data-a="skip">${st.last ? '' : 'Skip tutorial'}</button></div>
      <div class="tut-text">${st.text}</div>${g.hint ? `<div class="tut-hint">👉 ${g.hint}</div>` : ''}
      ${st.next ? `<div class="tut-btns">${st.last ? '<button data-a="menu" class="small">Main menu</button>' : ''}<button data-a="next" class="primary">${st.next}</button></div>` : ''}`;
    if (html !== sig) {
      sig = html; card.innerHTML = api.coinHtml(html);
      card.querySelectorAll('button[data-a]').forEach(b => b.addEventListener('click', e => {
        e.stopPropagation();
        const a = b.dataset.a;
        if (a === 'skip') { if (window.confirm('Skip the tutorial? You can start it again under ☰ → ❓ Help.')) finish(); }
        else if (a === 'menu') { finish(); api.openMenu(); }
        else if (a === 'next') { if (step().last) finish(); else go(api.getState().tutorial.i + 1); update(); }
      }));
    }
    shown = s.tutorial.i;
    // bring a new world target into view (e.g. the berry bush, a building site)
    const key = target && target.world ? `${shown}|${target.follow || target.world.map(Math.round).join(',')}` : '';
    if (key !== lastKey) { lastKey = key; offT = 0; if (key && !onScreen(target.world)) api.centerOn(...target.world); }
    // off screen for a while (scrolled away, or it walked off) and the camera is resting: bring it back
    if (key && !onScreen(target.world) && Math.abs(c.cam.vx) + Math.abs(c.cam.vy) < 0.05) { offT += 0.2; if (offT > 4) { offT = 0; api.centerOn(...target.world); } } else offT = 0;
    card.hidden = false;
    // highlighted button
    let el = null;
    if (target && target.dom) el = document.getElementById(target.dom);
    if (target && target.cmd) el = [...document.querySelectorAll('#cmds .cmd')].find(b => (b.querySelector('.cmd-label') || {}).textContent === target.cmd) || null;
    setHl(el);
    frame();
  }

  function toScreen([x, y]) { return [(x * TILE - c.cam.x) * c.cam.z, (y * TILE - c.cam.y) * c.cam.z]; }
  function onScreen(p) { const [sx, sy] = toScreen(p), { W, H } = api.size(); return sx > 80 && sy > 110 && sx < W - 50 && sy < H - 230; }

  // every frame: place the card above the bottom panel and the arrow over the world target
  function frame() {
    if (!active() || card.hidden) return;
    const panel = document.getElementById('panel').getBoundingClientRect();
    const H = window.innerHeight;
    let bottom = Math.max(8, H - panel.top + 8);
    let p = null;
    if (target && target.world) {
      if (target.follow) { const u = api.getState().byId.get(target.follow); if (u) target.world = [u.x, u.y - 0.3]; }
      p = toScreen(target.world);
    }
    // the arrow must not hide under the card: move the card to the top if it would
    const top = document.getElementById('topbar').getBoundingClientRect().bottom + 8;
    const ch = card.offsetHeight;
    if (p && p[1] > H - bottom - ch - 40) { card.style.bottom = 'auto'; card.style.top = top + 'px'; }
    else { card.style.top = 'auto'; card.style.bottom = bottom + 'px'; }
    if (p) {
      arrow.hidden = false;
      arrow.style.transform = `translate(${Math.round(p[0])}px, ${Math.round(p[1] - 0.45 * TILE * c.cam.z)}px)`;
    } else arrow.hidden = true;
  }

  return {
    update, frame, hide,
    flag: k => { if (active()) c.flags[k] = true; },
    resume: () => { shown = -1; sig = ''; c.data = {}; c.flags = {}; const s = api.getState(); if (s && s.tutorial && !s.tutorial.done) { if (s.tutorial.i == null) s.tutorial.i = 0; const st = STEPS[s.tutorial.i]; if (st && st.enter) st.enter(c); } },
  };
}
