#!/usr/bin/env node
/* OpenSim — scripts/glb-surface.mjs
   Measure a lifting surface (the horizontal stabiliser first) from a GLB — a model
   converted from the manufacturer's airport-planning drawing — and print it as the
   station form the lifting-surface builder reads (display/lifting-surface.js):

     stations  [{ y, le, te, z, t }]   y  out from the centreline
                                       le, te  the leading and trailing edge's vF
                                       z  the chord line's height above the fuselage axis
                                       t  the section's thickness
     surfaces  [{ name, from, to, hinge: [f0, f1] }]   a control surface: its span
               from → to and its hinge's chord fraction at each end (a straight hinge)

   all NM, body frame (vF from nose.tipX). The surface mesh is read row by row: the
   converter builds it as span rows of one aerofoil section each (cosine-spaced,
   symmetric). Rows inside the fuselage are dropped, rows a straight line between
   their neighbours would give (within --tol) are left out. The hinge is the straight
   spanwise run of the panel lines on the surface; its chordwise ends give the span.
   Prints the block; writes nothing.

     node scripts/glb-surface.mjs <model.glb> <aircraft.json>
          [--mesh horizontal_tail_right] [--lines panel_lines] [--fuselage fuselage_white]
          [--name elevator] [--tol 0.02]

   GLB convention: metres, y up, nose +z, x span (the right side at x < 0).            */

import { readFileSync } from 'node:fs';
import { readGlbTriangles, slice3 } from './glb-read.mjs';

const NM = 1852;
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const MESH = opt('--mesh', 'horizontal_tail_right');
const LINES = opt('--lines', 'panel_lines');
const FUS = opt('--fuselage', 'fuselage_white');
const NAME = opt('--name', 'elevator');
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
const vF = z => tipX - (zMax - z) / NM;   // GLB z → the body frame's vF

/* ── The surface, row by row: each distinct span position one aerofoil section ── */
const tris = readGlbTriangles(glbPath, MESH);
if (!tris.length) { console.error(`no triangles in meshes named *${MESH}*`); process.exit(1); }
const pts = new Map();
for (const t of tris) for (let k = 0; k < 9; k += 3) pts.set(t.slice(k, k + 3).map(v => v.toFixed(4)).join(','), t.slice(k, k + 3));
const P = [...pts.values()];
const side = Math.sign(P.reduce((s, p) => s + p[0], 0));   // which side of the centreline
const spans = [...new Set(P.map(p => Math.abs(p[0]).toFixed(2)))].map(Number).sort((a, b) => a - b);
let rows = spans.map(s => {
  const R = P.filter(p => Math.abs(Math.abs(p[0]) - s) < 0.006);
  const zs = R.map(p => p[2]), le = Math.max(...zs), te = Math.min(...zs);
  const ys = R.map(p => p[1]), top = Math.max(...ys), bot = Math.min(...ys);
  const yLE = R.find(p => p[2] === le)[1];
  return { s, le, te, z: yLE, t: top - bot, n: R.length };
});
/* drop the rows buried in the fuselage: inboard of the body side at their mid-chord */
const buried = r => r.s < fusHalfW((r.le + r.te) / 2, r.z);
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
const yLo = Math.min(...P.map(p => p[1])) - 0.05, yHi = Math.max(...P.map(p => p[1])) + 0.05;
const zLo = Math.min(...P.map(p => p[2])) - 0.05, zHi = Math.max(...P.map(p => p[2])) + 0.05;
const lines = readGlbTriangles(glbPath, LINES).filter(t => [0, 3, 6].every(k =>
  Math.sign(t[k]) === side && Math.abs(t[k]) > sMin && Math.abs(t[k]) < sMax &&
  t[k + 1] > yLo && t[k + 1] < yHi && t[k + 2] > zLo && t[k + 2] < zHi));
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
  const V = ts.flatMap(t => [[Math.abs(t[0]), t[2]], [Math.abs(t[3]), t[5]], [Math.abs(t[6]), t[8]]]);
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
console.log(`${glbPath}: *${MESH}* ${tris.length} triangles, ${rows.length + nBuried} rows (${nBuried} inside the fuselage), axis at y ${axis.toFixed(3)} m`);
console.log(`  root row ${rows[0].s.toFixed(2)} m out, tip ${rows[rows.length - 1].s.toFixed(2)} m; ${st.length} stations kept (tol ${TOL} m)`);
console.log('     y m    LE m    TE m  chord  height  thick  t/c');
for (const r of st) console.log(`  ${r.s.toFixed(2).padStart(6)} ${(zMax - r.le).toFixed(2).padStart(7)} ${(zMax - r.te).toFixed(2).padStart(7)}` +
  ` ${(r.le - r.te).toFixed(2).padStart(6)} ${(r.z - axis).toFixed(3).padStart(7)} ${r.t.toFixed(3).padStart(6)} ${(r.t / (r.le - r.te) * 100).toFixed(1).padStart(4)}%`);
if (surface) console.log(`  ${NAME}: ${surface._s[0].toFixed(2)} → ${surface._s[1].toFixed(2)} m out, hinge at ` +
  `${(surface.hinge[0] * 100).toFixed(1)}% → ${(surface.hinge[1] * 100).toFixed(1)}% chord, swept ${surface._sweep.toFixed(1)}°, ` +
  `straight within ${(surface._resid * 100).toFixed(1)} cm (line width included)`);
else console.log(`  no spanwise panel line on the surface: no control surface`);
console.log(JSON.stringify({
  stations: st.map(r => ({ y: n7(r.s / NM), le: n7(vF(r.le)), te: n7(vF(r.te)), z: n7((r.z - axis) / NM), t: n7(r.t / NM) })),
  surfaces: surface ? [{ name: NAME, from: n7(surface.from), to: n7(surface.to), hinge: surface.hinge.map(f => +f.toFixed(4)) }] : [],
}));
