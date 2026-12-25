#!/usr/bin/env node
/* OpenSim — scripts/glb-surface.mjs
   Measure a lifting surface (the stabiliser, the fin) from a GLB — a model
   converted from the manufacturer's airport-planning drawing — and print it as the
   station form the lifting-surface builder reads (display/lifting-surface.js):

     stations  [{ y, le, te, z, t }]   y  out from the centreline
                                       le, te  the leading and trailing edge's vF
                                       z  the chord line's height above the fuselage axis
                                       t  the section's thickness
               --vertical (a fin): [{ z, le, te, t }]  z  the height above the fuselage
               axis (its span), the chord line on the centreline (y, when off it)
               --wing: [{ y, le, te, z, t, cant }]  cant  the section's tilt about its
               chord line, degrees, + = tip up (a winglet's; left out when upright)
     surfaces  [{ name, from, to, hinge: [f0, f1] }]   a control surface: its span
               from → to and its hinge's chord fraction at each end (a straight hinge)

   all NM, body frame (vF from nose.tipX). The surface mesh is read row by row: the
   converter builds it as span rows of one aerofoil section each (cosine-spaced,
   symmetric). Rows inside the fuselage (a fin: below its top) are dropped, rows a straight line between
   their neighbours would give (within --tol) are left out. The hinge is the straight
   spanwise run of the panel lines on the surface; its chordwise ends give the span.
   Prints the block; writes nothing.

     node scripts/glb-surface.mjs <model.glb> <aircraft.json>
          [--mesh horizontal_tail_right] [--lines panel_lines] [--fuselage fuselage_white]
          [--name elevator] [--tol 0.02]
     node scripts/glb-surface.mjs <model.glb> <aircraft.json> --vertical
          [--mesh vertical_tail] [--name rudder] …
     node scripts/glb-surface.mjs <model.glb> <aircraft.json> --wing [--mesh wing_right] [--tol 0.02]

   --wing reads the surface as the converter wrote it, ring by ring in the file's vertex
   order (scripts/glb-read.mjs readGlbRings), so a section turned up out of the span (a
   winglet's) is still one section; rings that are no wing section (the flap-track
   fairings' cross-sections: no chord) and repeats (the tip cap) are left out. The
   ailerons from the panel lines: the chordwise lines that run to the trailing edge cut
   the trailing edge into ailerons (neighbours share a cut), and one straight hinge is
   fitted through the spanwise lines aft of mid-chord between them — the same line for
   neighbours, so they meet at one hinge point. The flaps, spoilers and slats are
   measured in their own steps.

   GLB convention: metres, y up, nose +z, x span (the right side at x < 0).            */

import { readFileSync } from 'node:fs';
import { readGlbTriangles, readGlbRings, slice3 } from './glb-read.mjs';

const NM = 1852;
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const VERT = args.includes('--vertical'); if (VERT) args.splice(args.indexOf('--vertical'), 1);
const WING = args.includes('--wing'); if (WING) args.splice(args.indexOf('--wing'), 1);
const MESH = opt('--mesh', WING ? 'wing_right' : VERT ? 'vertical_tail' : 'horizontal_tail_right');
const LINES = opt('--lines', 'panel_lines');
const FUS = opt('--fuselage', 'fuselage_white');
const NAME = opt('--name', VERT ? 'rudder' : 'elevator');
const TOL = +opt('--tol', '0.02');
const [glbPath, acPath] = args;
if (!glbPath || !acPath) { console.error('usage: glb-surface.mjs <model.glb> <aircraft.json> [--mesh name] [--tol m]'); process.exit(1); }
const ac = JSON.parse(readFileSync(acPath, 'utf8'));
const tipX = ac.nose?.tipX;
if (tipX == null) { console.error('the aircraft JSON has no nose.tipX'); process.exit(1); }

/* ── The fuselage: nose tip and axis (as glb-fuselage-rings.mjs takes it — the median
      equator height of the round mid-sections), and its half-width at a station/height ── */
const fus = readGlbTriangles(glbPath, FUS);
let zMin = 1e9, zMax = -1e9;
for (const t of fus) for (const k of [2, 5, 8]) { zMin = Math.min(zMin, t[k]); zMax = Math.max(zMax, t[k]); }
const len = zMax - zMin;
const med = a => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
const mids = [];
for (let d = 0.05; d < len - 0.02; d += 0.5) {
  if (d <= 0.15 * len || d >= 0.85 * len) continue;
  const P = slice3(fus, 2, zMax - d); if (P.length < 6) continue;
  const ry = Math.max(...P.map(p => Math.abs(p[0])));
  const eq = P.filter(p => Math.abs(p[0]) > ry * 0.985), cz = eq.reduce((s, p) => s + p[1], 0) / eq.length;
  const c = P.filter(p => Math.abs(p[0]) < ry * 0.15);
  const top = Math.max(...c.map(p => p[1])), bot = Math.min(...c.map(p => p[1]));
  if (Math.abs((top - cz) - (cz - bot)) < 0.03) mids.push(cz);
}
const axis = med(mids);
/* the fuselage's half-width at GLB station z and height y: the widest section point
   within 5 cm of that height */
const fusHalfW = (z, y) => {
  const P = slice3(fus, 2, z).filter(p => Math.abs(p[1] - y) < 0.05);
  return P.length ? Math.max(...P.map(p => Math.abs(p[0]))) : 0;
};
/* the fuselage's top at GLB station z (within 10 cm of the centreline) */
const fusTop = z => {
  const P = slice3(fus, 2, z).filter(p => Math.abs(p[0]) < 0.1);
  return P.length ? Math.max(...P.map(p => p[1])) : -Infinity;
};
const vF = z => tipX - (zMax - z) / NM;   // GLB z → the body frame's vF
if (WING) { measureWing(); process.exit(0); }

/* the span along GLB x (a stabiliser, out from the centreline) or y (a fin, up); the
   thickness across it, along y or x */
const spanOf = p => (VERT ? p[1] : Math.abs(p[0]));
const thickOf = p => (VERT ? p[0] : p[1]);

/* ── The surface, row by row: each distinct span position one aerofoil section ── */
const tris = readGlbTriangles(glbPath, MESH);
if (!tris.length) { console.error(`no triangles in meshes named *${MESH}*`); process.exit(1); }
const pts = new Map();
for (const t of tris) for (let k = 0; k < 9; k += 3) pts.set(t.slice(k, k + 3).map(v => v.toFixed(4)).join(','), t.slice(k, k + 3));
const P = [...pts.values()];
const side = VERT ? 1 : Math.sign(P.reduce((s, p) => s + p[0], 0));   // a stabiliser's side of the centreline
const spans = [...new Set(P.map(p => spanOf(p).toFixed(2)))].map(Number).sort((a, b) => a - b);
let rows = spans.map(s => {
  const R = P.filter(p => Math.abs(spanOf(p) - s) < 0.006);
  const zs = R.map(p => p[2]), le = Math.max(...zs), te = Math.min(...zs);
  const ys = R.map(thickOf), top = Math.max(...ys), bot = Math.min(...ys);
  const cLE = thickOf(R.find(p => p[2] === le));
  return { s, le, te, z: cLE, t: top - bot, n: R.length };   // z: the chord line, across the span
});
/* drop the rows buried in the fuselage at their mid-chord: inboard of its side (a
   stabiliser) or below its top (a fin) */
const buried = r => (VERT ? r.s < fusTop((r.le + r.te) / 2) : r.s < fusHalfW((r.le + r.te) / 2, r.z));
const nBuried = rows.filter(buried).length;
rows = rows.filter(r => !buried(r));
if (rows.length < 2) { console.error('fewer than two rows outside the fuselage'); process.exit(1); }

/* leave out the rows a straight line between their neighbours gives (Douglas–Peucker
   over the leading edge, trailing edge, height and thickness, all metres) */
function keep(a, b, out) {
  let worst = -1, iw = -1;
  for (let i = a + 1; i < b; i++) {
    const f = (rows[i].s - rows[a].s) / (rows[b].s - rows[a].s);
    const dev = Math.max(...['le', 'te', 'z', 't'].map(k => Math.abs(rows[i][k] - (rows[a][k] + f * (rows[b][k] - rows[a][k])))));
    if (dev > worst) { worst = dev; iw = i; }
  }
  if (worst > TOL) { keep(a, iw, out); out.add(iw); keep(iw, b, out); }
}
const kept = new Set([0, rows.length - 1]);
keep(0, rows.length - 1, kept);
const st = [...kept].sort((a, b) => a - b).map(i => rows[i]);

/* the planform at span s, interpolated over all the rows; beyond them the end row's
   (as the builder takes it: a hinge fraction there is of that row's chord) */
const at = s => {
  let i = 0; while (i < rows.length - 2 && rows[i + 1].s < s) i++;
  const a = rows[i], b = rows[i + 1], f = Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s)));
  return { le: a.le + f * (b.le - a.le), te: a.te + f * (b.te - a.te) };
};

/* ── The hinge: the panel lines on the surface — connected pieces; the spanwise ones
      (longer across the span than along the chord) are the hinge, their span the
      control surface's ── */
const sMin = rows[0].s - 0.6, sMax = rows[rows.length - 1].s + 0.1;
const yLo = Math.min(...P.map(thickOf)) - 0.05, yHi = Math.max(...P.map(thickOf)) + 0.05;
const zLo = Math.min(...P.map(p => p[2])) - 0.05, zHi = Math.max(...P.map(p => p[2])) + 0.05;
/* a stabiliser's lines on its side, a fin's on its right (+x: the mirror image) */
const lines = readGlbTriangles(glbPath, LINES).filter(t => [0, 3, 6].every(k => {
  const p = [t[k], t[k + 1], t[k + 2]], th = thickOf(p);
  return (VERT ? th > 0 : Math.sign(p[0]) === side) && spanOf(p) > sMin && spanOf(p) < sMax &&
    th > yLo && th < yHi && p[2] > zLo && p[2] < zHi; }));
const key = (t, k) => `${t[k].toFixed(4)},${t[k + 1].toFixed(4)},${t[k + 2].toFixed(4)}`;
const par = new Map();
const root = k => { while (par.get(k) !== k) { par.set(k, par.get(par.get(k))); k = par.get(k); } return k; };
const tk = lines.map(t => [0, 3, 6].map(k => { const s = key(t, k); if (!par.has(s)) par.set(s, s); return s; }));
for (const [a, b, c] of tk) { par.set(root(b), root(a)); par.set(root(c), root(a)); }
const pieces = new Map();
lines.forEach((t, i) => { const r = root(tk[i][0]); if (!pieces.has(r)) pieces.set(r, []); pieces.get(r).push(t); });
const run = [];   // the hinge's centre points [s, z]
let hs0 = Infinity, hs1 = -Infinity;
for (const ts of pieces.values()) {
  const V = ts.flatMap(t => [0, 3, 6].map(k => [spanOf(t.slice(k, k + 3)), t[k + 2]]));
  const s0 = Math.min(...V.map(v => v[0])), s1 = Math.max(...V.map(v => v[0]));
  const z0 = Math.min(...V.map(v => v[1])), z1 = Math.max(...V.map(v => v[1]));
  if (s1 - s0 <= z1 - z0) continue;                 // chordwise: an end of the surface
  run.push(...V); hs0 = Math.min(hs0, s0); hs1 = Math.max(hs1, s1);
}
let surface = null;
if (run.length) {
  /* least-squares line z = a + b·s through the run */
  const n = run.length, ms = run.reduce((q, v) => q + v[0], 0) / n, mz = run.reduce((q, v) => q + v[1], 0) / n;
  const b = run.reduce((q, v) => q + (v[0] - ms) * (v[1] - mz), 0) / run.reduce((q, v) => q + (v[0] - ms) ** 2, 0);
  const a = mz - b * ms;
  const frac = s => { const p = at(s), zh = a + b * s; return (p.le - zh) / (p.le - p.te); };
  const resid = Math.max(...run.map(v => Math.abs(v[1] - (a + b * v[0]))));
  surface = { name: NAME, from: hs0 / NM, to: hs1 / NM, hinge: [frac(hs0), frac(hs1)], _s: [hs0, hs1], _resid: resid,
              _sweep: Math.atan(Math.abs(b)) * 180 / Math.PI };
}

/* ── Report ── */
const n7 = v => +v.toPrecision(7);
/* a stabiliser's span from the centreline and chord line above the axis; a fin's span
   above the axis and chord line off the centreline */
const spanM = s => (VERT ? s - axis : s), offM = c => (VERT ? c : c - axis);
console.log(`${glbPath}: *${MESH}* ${tris.length} triangles, ${rows.length + nBuried} rows (${nBuried} inside the fuselage), axis at y ${axis.toFixed(3)} m`);
console.log(`  root row ${spanM(rows[0].s).toFixed(2)} m ${VERT ? 'up' : 'out'}, tip ${spanM(rows[rows.length - 1].s).toFixed(2)} m; ${st.length} stations kept (tol ${TOL} m)`);
console.log(`  ${VERT ? '  z' : '  y'} m    LE m    TE m  chord  ${VERT ? 'off y' : 'height'}  thick  t/c`);
for (const r of st) console.log(`  ${spanM(r.s).toFixed(2).padStart(6)} ${(zMax - r.le).toFixed(2).padStart(7)} ${(zMax - r.te).toFixed(2).padStart(7)}` +
  ` ${(r.le - r.te).toFixed(2).padStart(6)} ${offM(r.z).toFixed(3).padStart(7)} ${r.t.toFixed(3).padStart(6)} ${(r.t / (r.le - r.te) * 100).toFixed(1).padStart(4)}%`);
if (surface) console.log(`  ${NAME}: ${spanM(surface._s[0]).toFixed(2)} → ${spanM(surface._s[1]).toFixed(2)} m ${VERT ? 'up' : 'out'}, hinge at ` +
  `${(surface.hinge[0] * 100).toFixed(1)}% → ${(surface.hinge[1] * 100).toFixed(1)}% chord, swept ${surface._sweep.toFixed(1)}°, ` +
  `straight within ${(surface._resid * 100).toFixed(1)} cm (line width included)`);
else console.log(`  no spanwise panel line on the surface: no control surface`);
const station = r => VERT
  ? { z: n7(spanM(r.s) / NM), le: n7(vF(r.le)), te: n7(vF(r.te)), ...(Math.abs(r.z) > 0.001 ? { y: n7(r.z / NM) } : {}), t: n7(r.t / NM) }
  : { y: n7(r.s / NM), le: n7(vF(r.le)), te: n7(vF(r.te)), z: n7(offM(r.z) / NM), t: n7(r.t / NM) };
console.log(JSON.stringify({
  stations: st.map(station),
  surfaces: surface ? [{ name: NAME, from: n7(spanM(surface._s[0]) / NM), to: n7(spanM(surface._s[1]) / NM), hinge: surface.hinge.map(f => +f.toFixed(4)) }] : [],
}));

/* the fuselage's half-width at GLB station z and height y, interpolated between the
   section's points on either side of that height (the outer ones) */
function fusHalfWAt(z, y) {
  const P = slice3(fus, 2, z).map(p => [Math.abs(p[0]), p[1]]);
  const lo = P.filter(p => p[1] <= y).sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  const hi = P.filter(p => p[1] > y).sort((a, b) => a[1] - b[1] || b[0] - a[0])[0];
  if (!lo || !hi) return 0;
  return lo[0] + (y - lo[1]) / (hi[1] - lo[1]) * (hi[0] - lo[0]);
}

/* ── The wing: one station per section ring ── */
function measureWing() {
  const rings = readGlbRings(glbPath, MESH);
  if (!rings.length) { console.error(`no section rings in meshes named *${MESH}*`); process.exit(1); }
  let rows = [];
  const podRings = [];   // the rings that are no wing section: the fairing pods' cross-sections
  for (const R of rings) {
    const le = R.reduce((q, p) => (p[2] > q[2] ? p : q)), te = R.reduce((q, p) => (p[2] < q[2] ? p : q));
    const cx = R.reduce((a, p) => a + p[0], 0) / R.length, cy = R.reduce((a, p) => a + p[1], 0) / R.length;
    /* the thickness direction: the ring's principal spread across the chord (x, y) */
    let sxx = 0, syy = 0, sxy = 0;
    for (const p of R) { const dx = p[0] - cx, dy = p[1] - cy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    let tx = Math.cos(ang), ty = Math.sin(ang);
    if (ty < 0) { tx = -tx; ty = -ty; }                      // thickness up
    const pr = R.map(p => (p[0] - cx) * tx + (p[1] - cy) * ty);
    const t = Math.max(...pr) - Math.min(...pr), chord = le[2] - te[2];
    if (chord < 3 * t || chord < 0.05) { podRings.push(R); continue; }   // no wing section (a fairing's cross-section)
    /* the span direction ⟂ thickness, outward; cant its rise above the horizontal */
    const out = Math.sign(le[0]) || 1, sx = ty * out, sy = Math.abs(tx);
    const cant = Math.atan2(tx * -out >= 0 ? sy : -sy, sx * out) * 180 / Math.PI;
    rows.push({ s: Math.abs(le[0]), le: le[2], te: te[2], z: le[1], t, cant: Math.abs(cant) < 0.05 ? 0 : cant });
  }
  /* repeats out (the tip cap), root → tip, and the rows inside the fuselage */
  rows = rows.filter((r, i) => !rows.slice(0, i).some(q => Math.abs(q.s - r.s) < 1e-3 && Math.abs(q.le - r.le) < 1e-3 && Math.abs(q.te - r.te) < 1e-3 && Math.abs(q.z - r.z) < 1e-3));
  rows.sort((a, b) => a.s - b.s || a.z - b.z);
  /* the rows inside the fuselage out, all but the outermost: the builder seats the root
     on the body by sliding it towards the next station, so the root station just inside
     the body lands the root on the measured planform (the root fillet's sweep) */
  const nAll = rows.length;
  const inside = rows.filter(r => r.s < fusHalfWAt((r.le + r.te) / 2, r.z)).length;
  rows = rows.slice(Math.max(0, inside - 1));
  /* Douglas–Peucker over LE, TE, height, thickness (m) and cant (rad, as metres at 1 m) */
  const dev = (r, a, b) => {
    const f = (r.s - a.s) / (b.s - a.s);
    return Math.max(...['le', 'te', 'z', 't'].map(k => Math.abs(r[k] - (a[k] + f * (b[k] - a[k])))),
                    Math.abs(r.cant - (a.cant + f * (b.cant - a.cant))) * Math.PI / 180);
  };
  const kept = new Set([0, rows.length - 1]);
  const keepW = (a, b) => {
    let worst = -1, iw = -1;
    for (let i = a + 1; i < b; i++) { const d = dev(rows[i], rows[a], rows[b]); if (d > worst) { worst = d; iw = i; } }
    if (worst > TOL) { keepW(a, iw); kept.add(iw); keepW(iw, b); }
  };
  keepW(0, rows.length - 1);
  const st = [...kept].sort((a, b) => a - b).map(i => rows[i]);
  const n7 = v => +v.toPrecision(7);
  console.log(`${glbPath}: *${MESH}* ${rings.length} rings, ${nAll} wing sections (${inside} inside the fuselage, the outermost kept), axis at y ${axis.toFixed(3)} m`);
  console.log(`  root ${rows[0].s.toFixed(2)} m out, tip ${rows.at(-1).s.toFixed(2)} m; ${st.length} stations kept (tol ${TOL} m)`);
  console.log('     y m    LE m    TE m  chord  height  thick  t/c   cant');
  for (const r of st) console.log(`  ${r.s.toFixed(2).padStart(6)} ${(zMax - r.le).toFixed(2).padStart(7)} ${(zMax - r.te).toFixed(2).padStart(7)}` +
    ` ${(r.le - r.te).toFixed(2).padStart(6)} ${(r.z - axis).toFixed(3).padStart(7)} ${r.t.toFixed(3).padStart(6)} ${(r.t / (r.le - r.te) * 100).toFixed(1).padStart(4)}% ${r.cant.toFixed(1).padStart(5)}°`);
  /* the planform's area, both sides: the trapezoids of the projected chords, the root's
     chord carried in to the centreline */
  let A = rows[0].s * (rows[0].le - rows[0].te);
  for (let i = 1; i < rows.length; i++) A += (rows[i].s - rows[i - 1].s) * ((rows[i].le - rows[i].te) + (rows[i - 1].le - rows[i - 1].te)) / 2;
  console.log(`  span ${(2 * rows.at(-1).s).toFixed(2)} m, area ${(2 * A).toFixed(1)} m² (root chord carried to the centreline)`);
  const pods = measurePods(podRings);
  for (const p of pods) console.log(`  fairing at ${p.y.toFixed(2)} m out: ${(zMax - p.rings[0].z).toFixed(2)} → ${(zMax - p.rings.at(-1).z).toFixed(2)} m from the nose, ` +
    `${(2 * Math.max(...p.rings.map(r => r.hw))).toFixed(2)} m wide, down to ${(Math.min(...p.rings.map(r => r.bot)) - axis).toFixed(2)} m; ${p.rings.length} rings kept`);
  const L = wingLines(rows);
  const ail = measureAilerons(L);
  const flp = measureFlaps(L, ail.surfaces.length ? ail.surfaces[0]._s[0] : rows.at(-1).s);
  const spl = measureSpoilers(L, flp);
  const span = a => `${a._s[0].toFixed(2)} → ${a._s[1].toFixed(2)} m out, hinge at ${(a.hinge[0] * 100).toFixed(1)}% → ${(a.hinge[1] * 100).toFixed(1)}% chord`;
  for (const a of flp.surfaces) console.log(`  ${a.name}: ${span(a)}, swept ${a._sweep.toFixed(1)}°, straight within ${(a._resid * 100).toFixed(1)} cm`);
  if (!flp.surfaces.length) console.log('  no flap seam in the panel lines: no flaps');
  for (const a of spl.surfaces) console.log(`  ${a.name}: ${a._s[0].toFixed(2)} → ${a._s[1].toFixed(2)} m out, hinge ${(a.hinge[0] * 100).toFixed(1)}% → ${(a.hinge[1] * 100).toFixed(1)}%, ` +
    `trailing edge ${(a.te[0] * 100).toFixed(1)}% → ${(a.te[1] * 100).toFixed(1)}%`);
  for (const a of ail.surfaces) console.log(`  ${a.name}: ${span(a)}`);
  if (ail.surfaces.length) console.log(`  aileron hinge swept ${ail.sweep.toFixed(1)}°, straight within ${(ail.resid * 100).toFixed(1)} cm (line width included)`);
  else console.log('  no trailing-edge cuts in the panel lines: no ailerons');
  console.log(JSON.stringify({
    stations: st.map(r => ({ y: n7(r.s / NM), le: n7(vF(r.le)), te: n7(vF(r.te)), z: n7((r.z - axis) / NM), t: n7(r.t / NM),
                             ...(r.cant ? { cant: +r.cant.toFixed(2) } : {}) })),
    surfaces: [...flp.surfaces, ...spl.surfaces, ...ail.surfaces].map(a => ({ name: a.name, kind: a.kind, from: n7(a._s[0] / NM), to: n7(a._s[1] / NM),
                                                          hinge: a.hinge.map(f => +f.toFixed(4)), ...(a.te ? { te: a.te.map(f => +f.toFixed(4)) } : {}) })),
    fairings: pods.map(p => ({ y: n7(p.y / NM), rings: p.rings.map(r => ({ x: n7(vF(r.z)), hw: n7(r.hw / NM),
                                                                           top: n7((r.top - axis) / NM), bot: n7((r.bot - axis) / NM) })) })),
  }));
}

/* The panel lines on the wing's upper surface, in connected pieces: rows the wing's
   sections (span s, GLB z of LE/TE, chord-line height z). → { at, frac, span: the
   spanwise pieces [{ sa, sb, V: [[s, z]], f (mean chord fraction), slope (dz/ds) }],
   te: the trailing-edge cuts' spans (the chordwise pieces that reach the TE) } */
function wingLines(rows) {
  const flat = rows.filter(r => !r.cant);
  const at = s => {
    let i = 0; while (i < flat.length - 2 && flat[i + 1].s < s) i++;
    const a = flat[i], b = flat[i + 1], f = Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s)));
    return { le: a.le + f * (b.le - a.le), te: a.te + f * (b.te - a.te), z: a.z + f * (b.z - a.z) };
  };
  const frac = (s, z) => { const p = at(s); return (p.le - z) / (p.le - p.te); };
  const side = Math.sign(readGlbRings(glbPath, MESH)[0][0][0]) || -1;
  const s0 = flat[0].s, s1 = flat.at(-1).s;
  /* the lines on this wing: on its side, within its span, chord and thickness */
  const lines = readGlbTriangles(glbPath, LINES).filter(t => [0, 3, 6].every(k => {
    const x = t[k], s = Math.abs(x);
    if (Math.sign(x) !== side || s < s0 || s > s1) return false;
    const p = at(s);
    return t[k + 2] < p.le + 0.1 && t[k + 2] > p.te - 0.1 && Math.abs(t[k + 1] - p.z) < 1.2;
  }));
  const key = (t, k) => `${t[k].toFixed(4)},${t[k + 1].toFixed(4)},${t[k + 2].toFixed(4)}`;
  const par = new Map();
  const root = k => { while (par.get(k) !== k) { par.set(k, par.get(par.get(k))); k = par.get(k); } return k; };
  const tk = lines.map(t => [0, 3, 6].map(k => { const q = key(t, k); if (!par.has(q)) par.set(q, q); return q; }));
  for (const [a, b, c] of tk) { par.set(root(b), root(a)); par.set(root(c), root(a)); }
  const pieces = new Map();
  lines.forEach((t, i) => { const r = root(tk[i][0]); if (!pieces.has(r)) pieces.set(r, []); pieces.get(r).push(t); });
  const span = [], cuts = [], inner = [];
  for (const ts of pieces.values()) {
    const V = ts.flatMap(t => [0, 3, 6].map(k => [Math.abs(t[k]), t[k + 2]]));   // [s, GLB z]
    const sa = Math.min(...V.map(v => v[0])), sb = Math.max(...V.map(v => v[0]));
    const za = Math.min(...V.map(v => v[1])), zb = Math.max(...V.map(v => v[1]));
    if (sb - sa > zb - za) span.push({ sa, sb, V, f: V.reduce((q, v) => q + frac(v[0], v[1]), 0) / V.length, ...fitLine(V) });
    else {
      const sm = V.reduce((q, v) => q + v[0], 0) / V.length, fs = V.map(v => frac(v[0], v[1]));
      if (frac(V.find(v => v[1] === za)[0], za) > 0.97) cuts.push(sm);
      else inner.push({ s: sm, f0: Math.min(...fs), f1: Math.max(...fs) });   // a cut short of the TE (a spoiler's end)
    }
  }
  /* the trailing-edge cuts, a doubled line counted once */
  cuts.sort((a, b) => a - b);
  const te = cuts.filter((c, i) => i === 0 || c - cuts[i - 1] > 0.1);
  return { at, frac, span, te, inner };
}

/* The flap-track fairings: the pods' cross-sections (rings across the flow, one GLB z
   each) grouped by their span; each pod root → tail as rings { z, hw (half-width), top,
   bot (GLB y) }, the rings a straight line between their neighbours gives (within
   --tol) left out. → [{ y (span of its centre), rings }] root → tip */
function measurePods(podRings) {
  const R = podRings.map(r => {
    const xs = r.map(p => p[0]), ys = r.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    return { s: Math.abs((x0 + x1) / 2), z: r[0][2], hw: (x1 - x0) / 2, top: Math.max(...ys), bot: Math.min(...ys) };
  }).sort((a, b) => a.s - b.s);
  const groups = [];
  for (const r of R) { const g = groups.at(-1); if (g && r.s - g.at(-1).s < 0.5) g.push(r); else groups.push([r]); }
  return groups.map(g => {
    const rr = g.sort((a, b) => b.z - a.z);                 // nose → tail
    const kept = new Set([0, rr.length - 1]);
    const keepP = (a, b) => {
      let worst = -1, iw = -1;
      for (let i = a + 1; i < b; i++) {
        const f = (rr[i].z - rr[a].z) / (rr[b].z - rr[a].z);
        const d = Math.max(...['hw', 'top', 'bot'].map(k => Math.abs(rr[i][k] - (rr[a][k] + f * (rr[b][k] - rr[a][k])))));
        if (d > worst) { worst = d; iw = i; }
      }
      if (worst > TOL) { keepP(a, iw); kept.add(iw); keepP(iw, b); }
    };
    keepP(0, rr.length - 1);
    return { y: rr.reduce((q, r) => q + r.s, 0) / rr.length, rings: [...kept].sort((a, b) => a - b).map(i => rr[i]) };
  });
}

/* the least-squares line z = a + b·s through points [[s, z]]; its worst residual */
function fitLine(V) {
  const n = V.length, ms = V.reduce((q, v) => q + v[0], 0) / n, mz = V.reduce((q, v) => q + v[1], 0) / n;
  const b = V.reduce((q, v) => q + (v[0] - ms) * (v[1] - mz), 0) / V.reduce((q, v) => q + (v[0] - ms) ** 2, 0);
  const a = mz - b * ms;
  return { a, b, resid: Math.max(...V.map(v => Math.abs(v[1] - (a + b * v[0])))) };
}

/* The ailerons: the trailing-edge cuts cut the trailing edge into them (neighbours
   share a cut); one hinge through the spanwise lines aft of mid-chord between the
   outer cuts */
function measureAilerons(L) {
  const { frac, span, te } = L;
  if (te.length < 2) return { surfaces: [] };
  const run = span.filter(p => p.f > 0.5 && p.sa > te[0] - 0.1 && p.sb < te.at(-1) + 0.1).flatMap(p => p.V);
  const { a, b, resid } = fitLine(run);
  const names = te.length === 2 ? ['aileron'] : te.length === 3 ? ['aileron-in', 'aileron-out'] : te.slice(1).map((_, i) => `aileron-${i + 1}`);
  const surfaces = te.slice(1).map((c, i) => ({ name: names[i], kind: 'aileron', _s: [te[i], c],
    hinge: [frac(te[i], a + b * te[i]), frac(c, a + b * c)] }));
  return { surfaces, resid, sweep: Math.atan(Math.abs(b)) * 180 / Math.PI };
}

/* The flaps, inboard of the ailerons: their seam is the aft-most spanwise line aft of
   mid-chord (the spoilers' trailing edge over the flap; the line ahead of it is the
   spoilers' hinge). The seam's pieces, root → tip, split where its sweep turns by more
   than 10° (a flap's end; the spoiler panels kink it by a few degrees — the A350's by
   4.5° at 5.98 m, over one flap, as the photos confirm): one flap per run, a hinge
   fitted through each; neighbours meet where the seam turns. */
function measureFlaps(L, sOut) {
  const { frac, span } = L;
  const cand = span.filter(p => p.f > 0.5 && p.sb < sOut + 0.1);
  /* the seam: no other candidate overlaps it further aft */
  const seam = cand.filter(p => !cand.some(q => q !== p && q.f > p.f + 0.02 && q.sa < (p.sa + p.sb) / 2 && q.sb > (p.sa + p.sb) / 2))
    .sort((p, q) => p.sa - q.sa);
  if (!seam.length) return { surfaces: [] };
  const runs = [[seam[0]]];
  for (const p of seam.slice(1)) {
    const r = runs.at(-1), q = r.at(-1);
    const turn = Math.abs(Math.atan(p.b) - Math.atan(q.b)) * 180 / Math.PI;
    if (turn > 10 || p.sa - q.sb > 0.3) runs.push([p]); else r.push(p);
  }
  const fits = runs.map(r => ({ ...fitLine(r.flatMap(p => p.V)), s0: r[0].sa, s1: Math.max(...r.map(p => p.sb)) }));
  /* neighbours meet where the seam turns (the gap between their runs); there both take
     the mean of their lines */
  const cut = [];
  for (let i = 1; i < fits.length; i++) {
    const A = fits[i - 1], B = fits[i], sx = (A.s1 + B.s0) / 2;
    A.s1 = sx; B.s0 = sx; cut[i] = (frac(sx, A.a + A.b * sx) + frac(sx, B.a + B.b * sx)) / 2;
  }
  const names = fits.length === 1 ? ['flap'] : fits.length === 2 ? ['flap-in', 'flap-out'] : fits.map((_, i) => `flap-${i + 1}`);
  const surfaces = fits.map((f, i) => ({ name: names[i], kind: 'flap', _s: [f.s0, f.s1],
    hinge: [cut[i] ?? frac(f.s0, f.a + f.b * f.s0), cut[i + 1] ?? frac(f.s1, f.a + f.b * f.s1)], _resid: f.resid,
    _sweep: Math.atan(Math.abs(f.b)) * 180 / Math.PI }));
  return { surfaces, seam };
}

/* The spoilers over the flaps: panels between the seam's start and the last of the
   chordwise cuts short of the trailing edge (between the spoilers' hinge line and the
   seam; a staggered cut — two within 0.3 m — counted once, at their middle). Each
   panel: its hinge (the line ahead of the seam) and trailing edge (the seam), each a
   line fitted through the pieces over it; at a shared cut both panels take the mean. */
function measureSpoilers(L, flaps) {
  const { frac, span, inner } = L;
  if (!flaps.surfaces.length) return { surfaces: [] };
  const s0 = flaps.surfaces[0]._s[0], s1 = flaps.surfaces.at(-1)._s[1];
  const seam = new Set(flaps.seam);
  const cs = inner.filter(c => c.s > s0 + 0.3 && c.s < s1 + 0.3 && c.f0 > 0.5).map(c => c.s).sort((a, b) => a - b);
  const cuts = [];
  for (const c of cs) { const g = cuts.at(-1); if (g && c - g.at(-1) < 0.3) g.push(c); else cuts.push([c]); }
  const ends = [s0, ...cuts.map(g => g.reduce((q, v) => q + v, 0) / g.length)];
  const hingeLines = span.filter(p => p.f > 0.5 && !seam.has(p) && p.sb < s1 + 0.6);
  const fitIn = (P, a, b) => {
    const V = P.filter(p => (p.sa + p.sb) / 2 > a && (p.sa + p.sb) / 2 < b).flatMap(p => p.V);
    const { a: k0, b: k1 } = fitLine(V);
    return [frac(a, k0 + k1 * a), frac(b, k0 + k1 * b)];
  };
  const panels = ends.slice(0, -1).map((a, i) => {
    const b = ends[i + 1];
    return { name: `spoiler-${i + 1}`, kind: 'spoiler', _s: [a, b], hinge: fitIn(hingeLines, a, b), te: fitIn([...seam], a, b) };
  });
  for (let i = 1; i < panels.length; i++) for (const k of ['hinge', 'te']) {
    const m = (panels[i - 1][k][1] + panels[i][k][0]) / 2;
    panels[i - 1][k][1] = m; panels[i][k][0] = m;
  }
  return { surfaces: panels };
}
