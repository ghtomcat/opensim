#!/usr/bin/env node
/* OpenSim — scripts/glb-nose-profile.mjs
   Measure an aircraft's nose from a GLB (a model converted from the manufacturer's
   airport-planning drawing) and print it as a nose profile — the `nose.profile` the
   builder lofts (display/outside-wb.js, sampleNoseProfile): four curves along the
   fuselage, as the drawing's side and top views give them —
     top   crown height         bot  keel height        (above the fuselage axis)
     hw    half-width           zw   height of the widest points (where the upper and
                                     lower half-ellipses meet)
   Each section is two half-ellipses; the script reports how far the GLB's sections are
   from that. Read-only: prints, writes nothing.

   With the cockpit panes (mesh *windows_glass* by default), each pane's outline as
   `profile.windows`: corners [vF, t], t the angle around the section in degrees
   (0 top, 90 the widest point, 180 the keel), right side — the builder mirrors it.

     node scripts/glb-nose-profile.mjs <model.glb> [aircraft.json] [--tol 0.01] [--end 9.0]
          [--mesh fuselage_white] [--glass windows_glass] [--windows-to 6] [--wtol 0.015]
          [--mask-margin 0.06]

   --windows-to  panes ending within this many metres of the nose are the cockpit's
   --wtol        metres: how far a simplified pane outline may stray from the GLB's
   --mask-margin metres: also print `profile.mask`, the dark surround (the A350's band):
                 each pane grown by this margin on the skin, the posts between
                 neighbouring panes (and the centre post) closed, right half. The GLB has no surround: the
                 margin comes from a photo or drawing.
   --end   metres from the nose where the profile stops; default: 0.5 m ahead of the
           aircraft's first geometry.tailRings station (the profile hands over to them),
           else 9 m.
   GLB convention: metres, y up, nose +z, x span. Profile: NM, vF from nose.tipX.      */

import { readFileSync } from 'node:fs';
import { readGlbTriangles, slice3 } from './glb-read.mjs';
import { pchip } from '../display/outside-wb.js';

const NM = 1852;
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const TOL  = +opt('--tol', 0.01);                 // metres: max interpolation error of any curve
const MESH = opt('--mesh', 'fuselage_white');
const GLASS = opt('--glass', 'windows_glass');
const WTO  = +opt('--windows-to', 6);
const WTOL = +opt('--wtol', 0.015);
const MASK = opt('--mask-margin', null);          // metres: the dark surround around the panes, if given
let   END  = opt('--end', null);
const [glbPath, acPath] = args;
if (!glbPath) { console.error('usage: glb-nose-profile.mjs <model.glb> [aircraft.json] [--tol m] [--end m] [--mesh name]'); process.exit(1); }

const tris = readGlbTriangles(glbPath, MESH);
if (!tris.length) { console.error(`no triangles in meshes named *${MESH}*`); process.exit(1); }
let zMin = 1e9, zMax = -1e9;
for (const t of tris) for (const k of [2, 5, 8]) { zMin = Math.min(zMin, t[k]); zMax = Math.max(zMax, t[k]); }
const len = zMax - zMin;
const section = d => slice3(tris, 2, zMax - d).map(p => [p[0], p[1]]);

/* The fuselage axis: the median equator height of the round mid-sections — the same
   sections and test as glb-fuselage-rings.mjs, so the nose and the tail rings share it */
const med = a => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
const mids = [];
for (let d = 0.05; d < len - 0.02; d += d < 6 ? 0.1 : d > len - 8 ? 0.2 : 0.5) {
  if (d <= 0.15 * len || d >= 0.85 * len) continue;
  const P = section(d); if (P.length < 6) continue;
  const ry = Math.max(...P.map(p => Math.abs(p[0])));
  const eq = P.filter(p => Math.abs(p[0]) > ry * 0.985), cz = eq.reduce((s, p) => s + p[1], 0) / eq.length;
  const c = P.filter(p => Math.abs(p[0]) < ry * 0.15);
  const top = Math.max(...c.map(p => p[1])), bot = Math.min(...c.map(p => p[1]));
  if (Math.abs((top - cz) - (cz - bot)) < 0.03) mids.push(cz);
}
const axis = med(mids);

let ac = null;
if (acPath) ac = JSON.parse(readFileSync(acPath, 'utf8'));
const tipX = ac?.nose?.tipX ?? null;
if (END == null) {
  const tr = ac?.geometry?.tailRings?.[0];
  END = tr && tipX != null ? (tipX - tr.vF) * NM - 0.5 : 9.0;
}
END = +END;

/* ── One section: half-width, the height of its widest points, crown and keel; and the
      largest distance of its points from the two half-ellipses through them ── */
function measure(d) {
  const P = section(d); if (P.length < 8) return null;
  const hw = Math.max(...P.map(p => Math.abs(p[0])));
  const eq = P.filter(p => Math.abs(p[0]) > hw * 0.99);
  const zw = eq.reduce((s, p) => s + p[1], 0) / eq.length;
  const c = P.filter(p => Math.abs(p[0]) < hw * 0.1);
  const top = Math.max(...c.map(p => p[1])), bot = Math.min(...c.map(p => p[1]));
  let dev = 0;
  for (const [x, y] of P) {
    const a = y >= zw ? top - zw : zw - bot, th = Math.atan2(Math.abs(y - zw), Math.abs(x));
    const R = 1 / Math.hypot(Math.cos(th) / hw, Math.sin(th) / a);
    dev = Math.max(dev, Math.abs(Math.hypot(x, y - zw) - R));
  }
  return { d, hw, zw: zw - axis, top: top - axis, bot: bot - axis, dev };
}
const samples = [];
for (let d = 0.05; d <= END + 1e-9; d += 0.05) { const m = measure(d); if (m) samples.push(m); }
if (samples.at(-1).d < END - 1e-6) { const m = measure(END); if (m) samples.push(m); }

/* ── The fewest stations whose curves (PCHIP in √d, as the builder interpolates) keep
      every sample within TOL ── */
const KEYS = ['top', 'bot', 'hw', 'zw'];
const u = s => Math.sqrt(s.d);
function worst(idx) {
  const st = idx.map(i => samples[i]);
  let wi = -1, we = 0;
  for (const k of KEYS) {
    const f = pchip(st.map(u), st.map(s => s[k]));
    samples.forEach((s, i) => { const e = Math.abs(f(u(s)) - s[k]); if (e > we) { we = e; wi = i; } });
  }
  return [wi, we];
}
const picked = new Set([0, Math.floor(samples.length / 2), samples.length - 1]);
for (;;) {
  const idx = [...picked].sort((a, b) => a - b);
  const [wi, we] = worst(idx);
  if (we <= TOL || picked.has(wi)) break;
  picked.add(wi);
}
const stations = [...picked].sort((a, b) => a - b).map(i => samples[i]);
let tipY = 0, best = -1e9;
for (const t of tris) for (const k of [0, 3, 6]) if (t[k + 2] > best) { best = t[k + 2]; tipY = t[k + 1]; }

/* ── The cockpit panes: each pane's boundary loop, simplified, as [d, t] ── */
const curve = Object.fromEntries(KEYS.map(k => [k, pchip(stations.map(u), stations.map(s => s[k]))]));
const angleAt = (d, x, y) => {                         // y relative to the axis
  const q = Math.sqrt(d), zw = curve.zw(q), a = y >= zw ? curve.top(q) - zw : zw - curve.bot(q);
  return Math.atan2(Math.abs(x) / curve.hw(q), (y - zw) / a) * 180 / Math.PI;
};
const glass = readGlbTriangles(glbPath, GLASS).filter(t => [2, 5, 8].every(k => zMax - t[k] < WTO) && t[0] + t[3] + t[6] > 0);
const key = (t, k) => `${t[k].toFixed(4)},${t[k + 1].toFixed(4)},${t[k + 2].toFixed(4)}`;
const pos = new Map(), par = new Map();
const root = k => { while (par.get(k) !== k) { par.set(k, par.get(par.get(k))); k = par.get(k); } return k; };
const triKeys = glass.map(t => [0, 3, 6].map(k => { const s = key(t, k); pos.set(s, [t[k], t[k + 1], t[k + 2]]); if (!par.has(s)) par.set(s, s); return s; }));
for (const [a, b, c] of triKeys) { par.set(root(b), root(a)); par.set(root(c), root(a)); }
const panes = new Map();
for (const ks of triKeys) { const r = root(ks[0]); if (!panes.has(r)) panes.set(r, []); panes.get(r).push(ks); }
/* A pane's outline: the convex hull of its vertices in (d, arc) — the pane meshes are
   closed slabs, with no open rim to trace; cockpit panes are convex — simplified
   (Douglas–Peucker, metres) and mapped to (d, t). */
function outline(tks) {
  const P = [...new Set(tks.flat())].map(s => pos.get(s)).map(([x, y, z]) => {
    const d = zMax - z, t = angleAt(d, x, y - axis), q = Math.sqrt(d);
    return { d, t, s: t * Math.PI / 180 * (curve.hw(q) + curve.top(q) - curve.zw(q)) / 2 };   // ~arc length
  });
  P.sort((a, b) => a.d - b.d || a.s - b.s);
  const cr = (o, a, b) => (a.d - o.d) * (b.s - o.s) - (a.s - o.s) * (b.d - o.d);
  const lo = [], up = [];
  for (const p of P) { while (lo.length > 1 && cr(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
  for (const p of [...P].reverse()) { while (up.length > 1 && cr(up.at(-2), up.at(-1), p) <= 0) up.pop(); up.push(p); }
  const H = [...lo.slice(0, -1), ...up.slice(0, -1)];
  const dist = (p, a, b) => { const L = Math.hypot(b.d - a.d, b.s - a.s) || 1e-12; return Math.abs((b.d - a.d) * (a.s - p.s) - (a.d - p.d) * (b.s - a.s)) / L; };
  const keep = new Set(H.map((_, i) => i));
  for (let changed = true; changed && keep.size > 3;) {     // drop the corner that matters least
    changed = false; const K = [...keep]; let bi = -1, be = WTOL;
    K.forEach((i, j) => { const e = dist(H[i], H[K[(j + K.length - 1) % K.length]], H[K[(j + 1) % K.length]]); if (e < be) { be = e; bi = i; } });
    if (bi >= 0) { keep.delete(bi); changed = true; }
  }
  return [...keep].map(i => ({ d: H[i].d, t: H[i].t }));
}
const windows = [...panes.values()].map(outline)
  .sort((A, B) => Math.min(...A.map(p => p.d)) - Math.min(...B.map(p => p.d)));

/* ── The surround: the panes grown by MASK on the skin, gaps between them closed ──
   On a 1 cm grid in (d, s) — s the arc from the top centre line, both sides — a point is
   surround if it lies within MASK + CLOSE of a pane and more than CLOSE from anything
   that does not (a morphological closing): the band follows each pane's edge at MASK
   and fills the posts between neighbouring panes (up to 2·(MASK + CLOSE) wide) without
   bulging over the panes' outer edges. Each grid column must hold one run; its two
   ends, chained fore-to-aft and back and simplified within WTOL, give the right half. */
let mask = null;
if (MASK != null && windows.length) {
  const m = +MASK, CLOSE = 0.15, G = 0.01;
  const R = d => { const q = Math.sqrt(d); return (curve.hw(q) + curve.top(q) - curve.zw(q)) / 2; };   // ~ the section's radius
  const polys = windows.flatMap(W => { const P = W.map(p => ({ d: p.d, s: p.t * Math.PI / 180 * R(p.d) }));
    return [P, P.map(p => ({ d: p.d, s: -p.s }))]; });
  const inside = (P, d, s) => { let c = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++)
      if ((P[i].s > s) !== (P[j].s > s) && d < (P[j].d - P[i].d) * (s - P[i].s) / (P[j].s - P[i].s) + P[i].d) c = !c;
    return c; };
  const segD = (d, s, a, b) => { const ex = b.d - a.d, ey = b.s - a.s, L = ex * ex + ey * ey;
    const u = L ? Math.max(0, Math.min(1, ((d - a.d) * ex + (s - a.s) * ey) / L)) : 0;
    return Math.hypot(d - a.d - u * ex, s - a.s - u * ey); };
  const dist = (d, s) => { let best = Infinity;
    for (const P of polys) { if (inside(P, d, s)) return 0;
      for (let i = 0; i < P.length; i++) best = Math.min(best, segD(d, s, P[i], P[(i + 1) % P.length])); }
    return best; };
  const pad = m + 2 * CLOSE;
  const all = polys.flat(), d0 = Math.min(...all.map(p => p.d)) - pad, d1 = Math.max(...all.map(p => p.d)) + pad;
  const s1 = Math.max(...all.map(p => p.s)) + pad;
  const nd = Math.ceil((d1 - d0) / G) + 1, ns = Math.ceil(2 * s1 / G) + 1, sAt = j => -s1 + j * G;
  const grown = new Uint8Array(nd * ns);
  for (let i = 0; i < nd; i++) for (let j = 0; j < ns; j++) grown[i * ns + j] = dist(d0 + i * G, sAt(j)) <= m + CLOSE ? 1 : 0;
  const k = Math.round(CLOSE / G), disk = [];
  for (let di = -k; di <= k; di++) for (let dj = -k; dj <= k; dj++) if (di * di + dj * dj <= k * k) disk.push([di, dj]);
  const band = (i, j) => grown[i * ns + j] && disk.every(([di, dj]) => { const a = i + di, b = j + dj;
    return a >= 0 && a < nd && b >= 0 && b < ns && grown[a * ns + b]; });
  const j0 = Math.round(s1 / G);                       // the column index of s = 0
  const top = [], bot = [];
  for (let i = 0; i < nd; i++) {
    let first = -1, last = -1, runs = 0, prev = false;
    for (let j = j0; j < ns; j++) { const on = band(i, j);
      if (on && !prev) { runs++; if (first < 0) first = j; } if (on) last = j; prev = on; }
    if (runs > 1) throw new Error(`surround: ${runs} runs at ${(d0 + i * G).toFixed(2)} m — not one band`);
    if (runs) { top.push({ d: d0 + i * G, s: sAt(first) }); bot.push({ d: d0 + i * G, s: sAt(last) }); }
  }
  const ring = [...top, ...bot.reverse()];
  const dp = (P, lo, hi, keep) => {                    // Douglas–Peucker, open chain
    let w = -1, wd = WTOL;
    for (let i = lo + 1; i < hi; i++) { const e = segD(P[i].d, P[i].s, P[lo], P[hi]); if (e > wd) { wd = e; w = i; } }
    if (w >= 0) { dp(P, lo, w, keep); keep.add(w); dp(P, w, hi, keep); } };
  const keep = new Set([0, ring.length - 1, top.length - 1, top.length]);
  dp(ring, 0, top.length - 1, keep); dp(ring, top.length, ring.length - 1, keep);
  mask = [...keep].sort((a, b) => a - b).map(i => ring[i]).map(q => ({ d: q.d, t: Math.max(0, q.s / R(q.d) * 180 / Math.PI) }));
}

const f3 = x => x.toFixed(3).padStart(7);
console.log(`${glbPath}: ${tris.length} triangles in *${MESH}*, axis at y ${axis.toFixed(3)} m, nose tip ${(tipY - axis).toFixed(3)} m from it`);
console.log(`sections are two half-ellipses within ${(Math.max(...samples.map(s => s.dev)) * 1000).toFixed(0)} mm (0.05–${END.toFixed(2)} m from the nose)`);
console.log(`\n${stations.length} stations, every curve within ${TOL} m:\n`);
console.log('  from nose     top     bot      hw      zw');
for (const s of stations) console.log(`  ${s.d.toFixed(2).padStart(7)} m ${f3(s.top)} ${f3(s.bot)} ${f3(s.hw)} ${f3(s.zw)}`);
console.log(`\n${windows.length} cockpit panes (right side; outlines within ${WTOL} m):`);
for (const W of windows) console.log(`  ${W.length} corners, ${Math.min(...W.map(p => p.d)).toFixed(2)}–${Math.max(...W.map(p => p.d)).toFixed(2)} m from the nose, ` +
  `${Math.min(...W.map(p => p.t)).toFixed(1)}–${Math.max(...W.map(p => p.t)).toFixed(1)}° from the top`);
if (mask) console.log(`surround: ${mask.length} corners, ${Math.min(...mask.map(p => p.d)).toFixed(2)}–${Math.max(...mask.map(p => p.d)).toFixed(2)} m from the nose, ` +
  `${Math.min(...mask.map(p => p.t)).toFixed(1)}–${Math.max(...mask.map(p => p.t)).toFixed(1)}° (margin ${MASK} m)`);
if (tipX == null) console.log('\n(no aircraft JSON: vF counted from 0 at the nose tip)');
const n = x => +(x / NM).toPrecision(6);
const out = {
  tipCz: n(tipY - axis),
  profile: {
    stations: stations.map(s => ({ vF: +((tipX ?? 0) - s.d / NM).toPrecision(8), top: n(s.top), bot: n(s.bot), hw: n(s.hw), zw: n(s.zw) })),
    ...(windows.length ? { windows: windows.map(W => W.map(p => [+((tipX ?? 0) - p.d / NM).toPrecision(8), +p.t.toFixed(2)])) } : {}),
    ...(mask ? { mask: mask.map(p => [+((tipX ?? 0) - p.d / NM).toPrecision(8), +p.t.toFixed(2)]) } : {}),
  },
};
console.log('\nnose.tipCz and nose.profile (NM; window corners [vF, t°]):');
console.log(JSON.stringify(out));
