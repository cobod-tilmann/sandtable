// Touch / mouse gestures on the game canvas: tap, pan (with momentum), pinch-zoom, box-select.

export function attachInput(canvas, h) {
  // h: { cam, getZoomLimits(), boxMode(), onTap(sx,sy), onBox(x0,y0,x1,y1), onBoxDrag(box|null), clampCam() }
  const pts = new Map();
  let g = null; // current gesture
  const TAP_SLOP = 10;

  const pos = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    const p = pos(e);
    pts.set(e.pointerId, p);
    h.cam.vx = h.cam.vy = 0;
    if (pts.size === 1) {
      g = { type: 'pending', sx: p.x, sy: p.y, cx: h.cam.x, cy: h.cam.y, lx: p.x, ly: p.y, lt: performance.now(), vx: 0, vy: 0 };
    } else if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      if (g && g.type === 'box') h.onBoxDrag(null);
      g = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), z0: h.cam.z, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, cx: h.cam.x, cy: h.cam.y };
    }
  });

  canvas.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    const p = pos(e);
    pts.set(e.pointerId, p);
    if (!g) return;
    const cam = h.cam;
    if (g.type === 'pending' && Math.hypot(p.x - g.sx, p.y - g.sy) > TAP_SLOP) g.type = h.boxMode() ? 'box' : 'pan';
    if (g.type === 'pan') {
      cam.x = g.cx - (p.x - g.sx) / cam.z;
      cam.y = g.cy - (p.y - g.sy) / cam.z;
      const now = performance.now(), dtm = Math.max(1, now - g.lt);
      g.vx = 0.7 * g.vx + 0.3 * (p.x - g.lx) / dtm; g.vy = 0.7 * g.vy + 0.3 * (p.y - g.ly) / dtm;
      g.lx = p.x; g.ly = p.y; g.lt = now;
      h.clampCam();
    } else if (g.type === 'box') {
      h.onBoxDrag({ x0: g.sx, y0: g.sy, x1: p.x, y1: p.y });
    } else if (g.type === 'pinch' && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const [zmin, zmax] = h.getZoomLimits();
      const z = Math.max(zmin, Math.min(zmax, g.z0 * d / Math.max(10, g.d0)));
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const wx = g.cx + g.mx / g.z0, wy = g.cy + g.my / g.z0; // world point under initial midpoint
      cam.z = z; cam.x = wx - mx / z; cam.y = wy - my / z;
      h.clampCam();
    }
  });

  const end = e => {
    if (!pts.has(e.pointerId)) return;
    const p = pos(e);
    pts.delete(e.pointerId);
    if (!g) return;
    if (g.type === 'pending' && pts.size === 0 && e.type === 'pointerup') h.onTap(p.x, p.y);
    else if (g.type === 'pan' && pts.size === 0) {
      if (performance.now() - g.lt < 80) { h.cam.vx = g.vx; h.cam.vy = g.vy; }
    } else if (g.type === 'box' && pts.size === 0) {
      h.onBoxDrag(null);
      h.onBox(g.sx, g.sy, p.x, p.y);
    }
    if (pts.size === 0) g = null;
    else if (g.type === 'pinch') g = { type: 'done' };
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const p = pos(e), cam = h.cam;
    const [zmin, zmax] = h.getZoomLimits();
    const z = Math.max(zmin, Math.min(zmax, cam.z * Math.exp(-e.deltaY * 0.0015)));
    const wx = cam.x + p.x / cam.z, wy = cam.y + p.y / cam.z;
    cam.z = z; cam.x = wx - p.x / z; cam.y = wy - p.y / z;
    h.clampCam();
  }, { passive: false });

  // Prevent iOS long-press menus / double-tap zoom on the canvas
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('gesturestart', e => e.preventDefault());
}
