// DOM user interface: top bar, command panel, toasts and menu overlays.
import { RES_TYPES, RES_ICON } from './config.js';

const $ = id => document.getElementById(id);

export function initUI() {
  const resEls = {};
  for (const r of RES_TYPES) resEls[r] = $('r-' + r).querySelector('b');
  let toastT = 0;
  let lastSig = '';

  function updateHud(state, extra) {
    const p = state.players[state.viewer || 0];
    for (const r of RES_TYPES) resEls[r].textContent = Math.floor(p.res[r]);
    const popEl = $('r-pop');
    popEl.querySelector('b').textContent = `${p.pop}/${p.popCap}`;
    popEl.classList.toggle('warn', extra.popBlocked || (p.pop >= p.popCap && p.popCap < 50));
    const goal = { res100: 100, res200: 200 }[state.goal];
    $('r-town').querySelector('b').textContent = (p.residents || 0) + (goal ? '/' + goal : '');
    $('r-town').firstChild.textContent = state.aiMode === 'friendly' && !state.provoked ? '☮️' : '🏘️';
    // goods row: only goods this town has ever had (keeps the row short on a phone)
    const seen = p.seen || {};   // kept by the simulation (economy.js)
    for (const g of ['wheat', 'flour', 'bread', 'iron', 'tools', 'wool', 'cloth', 'sheep', 'meat', 'fish']) {
      const el = $('g-' + g); if (!el) continue;
      const n = Math.floor(p.res[g] || 0);
      el.hidden = !(seen[g] || n > 0);
      el.querySelector('b').textContent = n;
    }
    const t = Math.floor(state.time);
    $('clock').textContent = (state.aiMode === 'friendly' && !state.provoked ? '☮️ ' : '') + `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    $('idle-count').textContent = extra.idle ? extra.idle : '';
    $('btn-idle').classList.toggle('dim', !extra.idle);
  }

  // model: { title, sub, icon, hp:[cur,max], buttons:[{icon,label,cost,disabled,cls,onClick}], queue:[{icon,progress,blocked,onClick}], note }
  function setPanel(model, sig) {
    if (sig === lastSig) return;
    lastSig = sig;
    const info = $('sel-info'), cmds = $('cmds');
    info.innerHTML = ''; cmds.innerHTML = '';
    if (model.icon || model.title) {
      const head = el('div', 'sel-head');
      head.append(el('span', 'sel-icon', model.icon || ''));
      const txt = el('div', 'sel-text');
      txt.append(el('div', 'sel-title', model.title || ''));
      if (model.sub) txt.append(el('div', 'sel-sub', model.sub));
      if (model.hp) {
        const b = el('div', 'hpbar'); const f = el('div', 'hpfill');
        f.style.width = Math.max(0, Math.min(100, model.hp[0] / model.hp[1] * 100)) + '%';
        b.append(f); txt.append(b);
      }
      head.append(txt);
      if (model.close) {
        const x = el('button', 'sel-close', '✕');
        x.setAttribute('aria-label', 'Deselect');
        x.addEventListener('click', model.close);
        head.append(x);
      }
      info.append(head);
    }
    if (model.queue && model.queue.length) {
      const q = el('div', 'queue');
      for (const it of model.queue) {
        const b = el('button', 'qitem' + (it.blocked ? ' blocked' : ''), it.icon);
        const pr = el('div', 'qprog'); pr.style.width = (it.progress * 100) + '%';
        b.append(pr);
        b.addEventListener('click', it.onClick);
        q.append(b);
      }
      info.append(q);
    }
    if (model.note) info.append(el('div', 'note', model.note));
    for (const bt of model.buttons || []) {
      const b = el('button', 'cmd ' + (bt.cls || '') + (bt.disabled ? ' disabled' : ''));
      b.append(el('span', 'cmd-icon', bt.icon));
      b.append(el('span', 'cmd-label', bt.label));
      if (bt.cost) b.append(el('span', 'cmd-cost', bt.cost));
      b.addEventListener('click', () => bt.onClick && bt.onClick());
      cmds.append(b);
    }
  }

  function toast(msg, kind = '') {
    const t = $('toast');
    setText(t, msg);
    t.className = 'show ' + kind;
    clearTimeout(toastT);
    toastT = setTimeout(() => { t.className = ''; }, 2200);
  }

  function showOverlay(html) {
    const o = $('overlay');
    o.classList.remove('wide', 'eco');
    o.querySelector('.card').innerHTML = coinHtml(html);
    o.classList.remove('hidden');
    return o;
  }
  function hideOverlay() { $('overlay').classList.add('hidden'); }
  const overlayOpen = () => !$('overlay').classList.contains('hidden');

  return { updateHud, setPanel, toast, showOverlay, hideOverlay, overlayOpen, forcePanel: () => { lastSig = ''; } };
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) setText(e, text);
  return e;
}

// like textContent, but shows our gold coin in place of 🪙 (silver on iOS)
const COIN = '🪙';
export function setText(e, text) {
  text = String(text);
  if (!text.includes(COIN)) { e.textContent = text; return; }
  e.textContent = '';
  text.split(COIN).forEach((part, i) => {
    if (i) { const c = document.createElement('span'); c.className = 'coin'; e.append(c); }
    if (part) e.append(part);
  });
}
export const coinHtml = html => html.split(COIN).join('<span class="coin"></span>');

export function costText(cost) {
  return Object.entries(cost).map(([k, v]) => RES_ICON[k] + v).join(' ');
}
