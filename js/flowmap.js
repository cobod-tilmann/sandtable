// Production map: how sources, buildings, goods, houses and units are connected.
// The graph is built from config.js (prod recipes, gather codes, house needs, unit costs), so it stays
// in step with the game. Laid out left → right in columns; tapping a node highlights its whole chain.
import { BUILDINGS, UNITS, HOUSE_TIERS, NEED_GOODS, CONSUME, TILE_RES, TRADE, CASTLE, RES_ICON, BUILD_GROUPS, JOBS, R } from './config.js';

const BICON = { farm: '🌾', mill: '🌀', bakery: '🥖', sheepfarm: '🐑', butcher: '🔪', fishery: '🎣', weaver: '🧵', lumberjack: '🪓', ironmine: '⛏️', toolmaker: '⚒️', chapel: '⛪', tradeport: '⚓', castle: '🏚️', barracks: '⚔️', magicschool: '🔮' };
const GNAME = { food: 'Food', wood: 'Wood', gold: 'Gold', stone: 'Stone', wheat: 'Wheat', flour: 'Flour', bread: 'Bread', iron: 'Iron', tools: 'Tools', wool: 'Wool', cloth: 'Cloth', sheep: 'Old sheep', meat: 'Meat', fish: 'Fish' };
const BASIC = ['food', 'wood', 'gold', 'stone'];
const UICON = { manatarms: '🛡️', crossbow: '🎯', mage: '🧝', wizard: '🧙', villager: '👷' };
const groupOf = t => { const g = BUILD_GROUPS.find(x => x.items.includes(t)); return g ? `${g.icon} ${g.label}` : null; };
const cost = c => Object.entries(c || {}).map(([k, v]) => `${RES_ICON[k]}${v}`).join(' ');
const list = (ids, nodes) => ids.map(id => `${nodes[id].icon} ${nodes[id].name}`).join(', ');

// nodes: { id: { id, kind: 'src'|'bld'|'good'|'use', icon, name, info } }, edges: [[from, to, label?]]
export function buildFlow({ special = false } = {}) {
  const nodes = {}, edges = [];
  const node = (id, kind, icon, name, info = '') => (nodes[id] = nodes[id] || { id, kind, icon, name, info });
  const edge = (a, b) => { if (!edges.some(e => e[0] === a && e[1] === b)) edges.push([a, b]); };
  const good = g => node('g:' + g, 'good', RES_ICON[g], GNAME[g] || g);

  // villagers gathering by hand (trees, berry bushes, gold and stone deposits)
  node('b:hand', 'bld', '👷', 'Villagers', 'Gather by hand: wood from trees, food from berry bushes, gold and stone from deposits, and carry it to the nearest Storehouse or Town Center. Iron only comes out of a Mine.');
  for (const t of Object.values(TILE_RES)) if (t.res !== 'iron') { good(t.res); edge('b:hand', 'g:' + t.res); }

  // farms (crop choice) and production buildings
  const bld = t => {
    const d = BUILDINGS[t];
    return node('b:' + t, 'bld', BICON[t] || '🏠', d.name, '');
  };
  bld('farm');
  for (const g of ['food', 'wheat']) { good(g); edge('b:farm', 'g:' + g); }
  nodes['b:farm'].info = `Grows 🍖 food or 🌾 wheat (switch in its panel). One farmer per field; an empty field is resown for ${cost(BUILDINGS.farm.resowCost)}. Costs ${cost(BUILDINGS.farm.cost)} (${groupOf('farm')}).`;

  for (const [t, d] of Object.entries(BUILDINGS)) {
    if (!d.prod) continue;
    const n = bld(t);
    const outs = d.gather ? d.gather.codes.map(c => TILE_RES[c].res) : Object.keys(d.prod.out);
    if (d.prod.side) outs.push(d.prod.side.good);
    for (const g of Object.keys(d.prod.in)) { good(g); edge('g:' + g, n.id); }
    for (const g of outs) { good(g); edge(n.id, 'g:' + g); }
    const workers = d.workers || 1;
    const recipe = d.gather ? `${JOBS[t]}s ${t === 'lumberjack' ? 'fell trees' : 'dig an iron, gold or stone deposit'} within ${d.gather.radius} tiles, ${d.gather.rateMul}× as fast as villagers.`
      : d.fish ? `Built at a lake; the fisher catches fish within ${d.fish.radius} tiles.`
      : Object.keys(d.prod.in).length ? `${Object.entries(d.prod.in).map(([k, v]) => v + RES_ICON[k]).join(' + ')} → ${Object.entries(d.prod.out).map(([k, v]) => v + RES_ICON[k]).join(' + ')} every ${d.prod.time} s.`
      : `Makes ${Object.entries(d.prod.out).map(([k, v]) => v + RES_ICON[k]).join(' + ')} every ${d.prod.time} s.`;
    const side = d.prod.side ? ` Every ${d.prod.side.every}rd batch also ${d.prod.side.n} ${RES_ICON[d.prod.side.good]} old sheep for the Butcher.` : '';
    n.info = `${recipe}${side} ${workers} ${JOBS[t] ? JOBS[t].toLowerCase() + (workers > 1 ? 's' : '') : 'worker'}. Costs ${cost(d.cost)} (${groupOf(t)}).`;
  }

  // special sites (maps from the map builder) – optional, they add many lines
  if (special) {
  node('b:tradeport', 'bld', BICON.tradeport, 'Trade Port', `Special site (custom maps): its traders buy goods for ${RES_ICON.gold} gold. Each unit bought makes that good a bit dearer for a while.`);
  for (const g of Object.keys(TRADE.goods)) { good(g); edge('b:tradeport', 'g:' + g); }
  node('b:castle', 'bld', BICON.castle, 'Abandoned Castle', 'Special site (custom maps): a stock of goods behind neutral guards. Beat them, claim it, and its cart hauls the stock home.');
  for (const g of Object.keys(CASTLE.stock)) { good(g); edge('b:castle', 'g:' + g); }
  }

  // houses: what residents need, what an upgrade costs
  HOUSE_TIERS.forEach((tier, i) => {
    const id = 'u:house' + i;
    const needs = tier.needs.filter(n => n !== 'chapel');
    const upTools = tier.up && Object.keys(tier.up).filter(k => !BASIC.includes(k));
    node(id, 'use', ['🛖', '🏠', '🏛️'][i], tier.name,
      `${tier.people}, up to ${tier.cap} per house. They eat ${needs.map(n => `${(NEED_GOODS[n] || [n]).map(g => RES_ICON[g]).join('/')} ${CONSUME[n]}`).join(', ')} per resident per minute${tier.needs.includes('chapel') ? ' and need a ⛪ Chapel within 10 tiles' : ''}, and pay ${tier.tax} ${RES_ICON.gold} taxes per resident per minute.${tier.up ? ` Upgrade from the tier below: ${cost(tier.up)}.` : ''}`);
    for (const n of needs) for (const g of NEED_GOODS[n] || [n]) { good(g); edge('g:' + g, id); }
    if (tier.needs.includes('chapel')) { bld('chapel'); edge('b:chapel', id); }
    for (const g of upTools || []) { good(g); edge('g:' + g, id); }
  });
  nodes['b:chapel'].info = `A service, not a good: Townhouses need one within ${BUILDINGS.chapel.service} tiles. Costs ${cost(BUILDINGS.chapel.cost)} (${groupOf('chapel')}).`;

  // units that need more than the four basic resources
  for (const [t, u] of Object.entries(UNITS)) {
    const special = Object.keys(u.cost).filter(k => !BASIC.includes(k));
    if (!special.length) continue;
    const where = u.fantasy ? '🔮 School of Magic (custom maps)' : '⚔️ Barracks';
    node('u:' + t, 'use', UICON[t] || '🗡️', u.name, `Trained at the ${where} for ${cost(u.cost)}.`);
    for (const g of special) edge('g:' + g, 'u:' + t);
  }

  // good descriptions: who makes it, who needs it
  for (const n of Object.values(nodes)) {
    if (n.kind !== 'good') continue;
    const g = n.id.slice(2);
    const from = edges.filter(e => e[1] === n.id).map(e => e[0]);
    const to = edges.filter(e => e[0] === n.id).map(e => e[1]);
    n.info = `Made by ${list(from, nodes) || 'nobody'}.${to.length ? ` Used by ${list(to, nodes)}.` : ''}${BASIC.includes(g) ? ' Also pays for buildings and units.' : ''}${g === 'gold' ? ' Residents pay taxes in gold.' : ''}`;
  }
  return { nodes, edges };
}

// columns: sources 0, then longest path; houses and units all in the last column
export function layout({ nodes, edges }) {
  const col = {};
  for (const id in nodes) col[id] = 0;
  for (let k = 0; k < 20; k++) for (const [a, b] of edges) if (nodes[b].kind !== 'use' && b !== 'b:chapel' && col[b] < col[a] + 1) col[b] = col[a] + 1;
  const last = Math.max(...Object.keys(nodes).filter(id => nodes[id].kind !== 'use' && id !== 'b:chapel').map(id => col[id])) + 1;
  for (const id in nodes) if (nodes[id].kind === 'use') col[id] = last;
  if (nodes['b:chapel']) col['b:chapel'] = last - 1; // a service, drawn next to the houses it serves
  const cols = Array.from({ length: last + 1 }, () => []);
  // initial order: insertion order (roughly grouped by stream)
  for (const id in nodes) cols[col[id]].push(id);
  // a few sweeps of barycentre ordering against neighbours to reduce crossings
  const pos = {};
  const setPos = () => cols.forEach(c => c.forEach((id, i) => { pos[id] = c.length > 1 ? i / (c.length - 1) : 0.5; }));
  setPos();
  for (let s = 0; s < 8; s++) {
    for (const c of (s % 2 ? [...cols].reverse() : cols)) {
      const bary = id => {
        const nb = edges.filter(e => e[0] === id || e[1] === id).map(e => e[0] === id ? e[1] : e[0]);
        return nb.length ? nb.reduce((a, n) => a + pos[n], 0) / nb.length : pos[id];
      };
      const b = Object.fromEntries(c.map(id => [id, bary(id)]));
      c.sort((x, y) => b[x] - b[y]);
      setPos();
    }
  }
  return { col, cols };
}

// upstream + downstream of a node (the whole chain through it)
export function chainOf({ edges }, id) {
  const set = new Set([id]);
  for (const [from, to] of [[0, 1], [1, 0]]) {      // downstream, then upstream
    const todo = [id];
    while (todo.length) {
      const n = todo.pop();
      for (const e of edges) if (e[from] === n && !set.has(e[to])) { set.add(e[to]); todo.push(e[to]); }
    }
  }
  return set;
}

// draws the map into `host` (an element inside the overlay)
export function renderFlowMap(host) {
  let special = false, zoom = window.innerWidth < 600 ? 0.8 : 1, selected = null; // phones start a bit smaller
  host.innerHTML = `<div class="fm-legend"><span class="fm-k fm-k-bld">building</span><span class="fm-k fm-k-good">good</span><span class="fm-k fm-k-use">houses &amp; units</span>
      <button class="fm-sp" aria-pressed="false">✨ Special sites</button><button class="fm-z" data-z="-1" aria-label="Zoom out">−</button><button class="fm-z" data-z="1" aria-label="Zoom in">+</button></div>
    <div class="fm-scroll"></div><div class="fm-info"></div>`;
  const scroll = host.querySelector('.fm-scroll'), info = host.querySelector('.fm-info');
  const HINT = 'Tap anything to light up where it comes from and where it goes. Scroll sideways for the rest.';
  let g, svgEl, W, H;

  function draw() {
    g = buildFlow({ special });
    const { cols } = layout(g);
    const CW = 158, RH = 70, PADX = 12, PADY = 10, NW = 104, NH = 48, TOP = 22;
    const rows = Math.max(...cols.map(c => c.length));
    W = PADX * 2 + (cols.length - 1) * CW + NW; H = TOP + PADY * 2 + (rows - 1) * RH + NH;
    const xy = {};
    cols.forEach((c, ci) => {
      const off = (rows - c.length) * RH / 2; // centre each column vertically
      c.forEach((id, ri) => { xy[id] = [PADX + ci * CW, TOP + PADY + off + ri * RH]; });
    });
    // spread line ends over the side of a node, ordered by the other end's height (fewer crossings)
    const outs = {}, ins = {};
    for (const e of g.edges) { (outs[e[0]] = outs[e[0]] || []).push(e); (ins[e[1]] = ins[e[1]] || []).push(e); }
    const port = (list, e, end) => {
      const l = list.slice().sort((p, q) => xy[p[end]][1] - xy[q[end]][1]);
      const k = l.indexOf(e), n = l.length;
      return n === 1 ? NH / 2 : 8 + (NH - 16) * k / (n - 1);
    };
    const head = c => { const k = g.nodes[c[0]].kind; return k === 'good' ? 'Goods' : k === 'use' ? 'Needed by' : c.every(id => ins[id]) ? 'Processing' : 'Made by'; };
    let svg = `<svg class="fm-svg" width="${W * zoom}" height="${H * zoom}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
    cols.forEach((c, ci) => { svg += `<text class="fm-head" x="${PADX + ci * CW + NW / 2}" y="14">${head(c)}</text>`; });
    for (const e of g.edges) {
      const [a, b] = e, [ax, ay] = xy[a], [bx, by] = xy[b];
      const x1 = ax + NW, y1 = ay + port(outs[a], e, 1), x2 = bx - 3, y2 = by + port(ins[b], e, 0), mx = (x1 + x2) / 2;
      svg += `<path class="fm-edge" data-a="${a}" data-b="${b}" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}"/>`;
    }
    for (const [id, n] of Object.entries(g.nodes)) {
      const [x, y] = xy[id];
      svg += `<g class="fm-node fm-${n.kind}" data-id="${id}" transform="translate(${x},${y})">
        <rect width="${NW}" height="${NH}" rx="${n.kind === 'good' ? NH / 2 : 8}"/>
        <text class="fm-ic" x="${NW / 2}" y="21">${n.icon}</text>
        <text class="fm-name" x="${NW / 2}" y="39">${n.name.length > 16 ? n.name.slice(0, 15) + '…' : n.name}</text></g>`;
    }
    scroll.innerHTML = svg + '</svg>';
    svgEl = scroll.querySelector('svg');
    svgEl.addEventListener('click', e => { const el = e.target.closest('.fm-node'); pick(el && el.dataset.id !== selected ? el.dataset.id : null); });
    pick(selected && g.nodes[selected] ? selected : null);
  }
  function pick(id) {
    selected = id;
    svgEl.classList.toggle('fm-focus', !!id);
    const chain = id ? chainOf(g, id) : new Set();
    svgEl.querySelectorAll('.fm-node').forEach(el => { el.classList.toggle('on', chain.has(el.dataset.id)); el.classList.toggle('sel', el.dataset.id === id); });
    svgEl.querySelectorAll('.fm-edge').forEach(el => el.classList.toggle('on', chain.has(el.dataset.a) && chain.has(el.dataset.b)));
    const n = id && g.nodes[id];
    info.innerHTML = n ? `<b>${n.icon} ${n.name}</b> – ${n.info}` : HINT;
  }
  const setZoom = z => { zoom = Math.max(0.4, Math.min(1.6, z)); svgEl.setAttribute('width', Math.round(W * zoom)); svgEl.setAttribute('height', Math.round(H * zoom)); };
  host.querySelectorAll('.fm-z').forEach(b => b.addEventListener('click', () => setZoom(zoom * (b.dataset.z > 0 ? 1.25 : 0.8))));
  const sp = host.querySelector('.fm-sp');
  sp.addEventListener('click', () => { special = !special; sp.classList.toggle('on', special); sp.setAttribute('aria-pressed', special); draw(); });
  draw();
  return { pick };
}
