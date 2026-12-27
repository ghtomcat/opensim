/* OpenSim — display/part-colours.js
   The canvas in part colours: a debug view where every paint takes one flat colour per owner,
   so the final image says who painted each pixel. The sort check (sort-check.js) knows which
   part should show there — the nearest face — and paintCheck compares the two: wrong where a
   pixel shows another part, or a late pass's paint (a livery decal, the windows, a repaint)
   lands on a part it doesn't belong to. The painter's-order check alone sees only the sorted
   faces; the passes drawn after them (outside.js, outside-livery.js …) it can't see.

   Owners:
     paintAs(part)          a face of that part (the label the sort check gives it)
     paintLate(pass, on)    a late pass's paint, belonging on part group `on`
                            (fuselage, wing, tail, nacelle) — legal where that group shows
     paintNone()            not painted at all (lights, the axis cross, a gear draw face)
   partContext(ctx) → a stand-in for the 2-D context that paints every fill, stroke and text
   in the current owner's colour (opaque, plain source-over, no shadow; images left out).

   Colours are exact (no shading), so a pixel inside a face reads back as its owner; edge
   pixels are antialiased and paintCheck leaves them out. */

/* part → its group, for the late passes: a decal on the fuselage may sit on its skin cuts,
   the radome, the cockpit band … */
export const GROUP = {
  fuselage: 'fuselage', 'skin cuts': 'fuselage', radome: 'fuselage', 'cockpit band': 'fuselage',
  'cockpit glass': 'fuselage', 'belly fairing': 'fuselage', 'dorsal fillet': 'tail',
  wing: 'wing', winglet: 'wing', 'flap-track pods': 'wing',
  tail: 'tail', fin: 'tail', stabiliser: 'tail',
  nacelle: 'nacelle', engine: 'nacelle', 'core nozzle': 'nacelle', spinner: 'nacelle', 'engine interior': 'nacelle',
  pylon: 'pylon', 'gear doors': 'fuselage',
};
/* distinct, fixed colours for the parts one meets; others get one from the hash */
const FIXED = {
  fuselage: [150, 160, 175], 'skin cuts': [120, 135, 165], radome: [230, 120, 170], 'cockpit band': [60, 60, 70],
  'cockpit glass': [30, 40, 110], 'belly fairing': [40, 170, 160], 'dorsal fillet': [150, 220, 120],
  wing: [235, 140, 40], winglet: [250, 190, 60], 'flap-track pods': [60, 210, 230],
  tail: [60, 170, 60], nacelle: [150, 70, 200], 'core nozzle': [100, 40, 140], spinner: [200, 160, 240],
  pylon: [240, 230, 60], overlay: [140, 90, 50], 'gear doors': [200, 80, 60],
};
const _byKey = new Map(), _byRgb = new Map();
const _rgbKey = c => c.join(',');
function _register(key, info, rgb) {
  /* nudge until unique (an exact match is how a pixel reads back) */
  while (_byRgb.has(_rgbKey(rgb))) rgb = rgb.map((v, i) => (v + 7 * (i + 1)) % 256);
  const e = { ...info, rgb, css: `rgb(${rgb.join(',')})` };
  _byKey.set(key, e); _byRgb.set(_rgbKey(rgb), e);
  return e;
}
const _hashRgb = s => {
  let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const hue = (h >>> 0) % 360, f = n => { const k = (n + hue / 30) % 12; return Math.round(255 * (0.55 - 0.35 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
};
export function partEntry(part) {
  return _byKey.get('p:' + part) ?? _register('p:' + part, { part }, FIXED[part] ?? _hashRgb(part));
}
export function lateEntry(pass, on) {
  const key = `l:${pass}|${on}`;
  if (_byKey.has(key)) return _byKey.get(key);
  /* a late pass: its group's colour, lightened toward white, then hashed apart */
  const base = FIXED[on] ?? _hashRgb(on), t = _hashRgb(pass);
  return _register(key, { pass, on }, base.map((v, i) => Math.round(0.45 * v + 0.35 * 255 + 0.2 * t[i])));
}
/** the owner a pixel's colour names, or null (the background, or an image) */
export function decode(r, g, b) { return _byRgb.get(`${r},${g},${b}`) ?? null; }

/* the current owner */
let _on = false, _owner = null;
export function setPartColours(on) { _on = !!on; }
export function partColoursOn() { return _on; }
const _apply = t => { if (!t) return; const css = _owner ? _owner.css : 'rgba(0,0,0,0)'; t.fillStyle = css; t.strokeStyle = css; };
let _target = null;
export function paintAs(part) { _owner = partEntry(part); _apply(_target); }
export function paintLate(pass, on) { _owner = lateEntry(pass, on); _apply(_target); }
export function paintNone() { _owner = null; _apply(_target); }

/** The context to paint through: in part colours a stand-in that forces the owner's colour */
export function partContext(ctx) {
  if (!_on) return ctx;
  _target = ctx; _owner = null;
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.shadowBlur = 0; ctx.filter = 'none';
  _apply(ctx);
  const fns = new Map();
  return new Proxy(ctx, {
    get(t, k) {
      if (k === 'drawImage' || k === 'putImageData') return () => {};
      if (k === 'restore') return () => { t.restore(); _apply(t); };   // not the saved owner's colour
      const v = t[k];
      if (typeof v !== 'function') return v;
      if (!fns.has(k)) fns.set(k, v.bind(t));
      return fns.get(k);
    },
    set(t, k, v) {
      if (k === 'fillStyle' || k === 'strokeStyle') { _apply(t); return true; }
      if (k === 'globalAlpha' || k === 'globalCompositeOperation' || k === 'shadowBlur' || k === 'shadowColor' || k === 'filter') return true;
      t[k] = v; return true;
    },
  });
}
