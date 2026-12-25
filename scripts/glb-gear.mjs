#!/usr/bin/env node
/* OpenSim — scripts/glb-gear.mjs
   Measure an aircraft's landing gear from a GLB (a model converted from the
   manufacturer's airport-planning drawing) and print it as the render `gear` block's
   positions and wheel layout (display/outside-gear-draw.js):
     nose  x (the axle's vF), tireR, tireW, wheelSpacing (centre to centre, across)
     main  x (the bogie's centre between its axles), y (the leg's centre, out from the
           centreline), tireR, tireW, wheelSpacing, axleSpacing (fore–aft, a bogie)
   all NM. Each wheel is a connected piece of the tyre meshes; the main gear is
   measured on one side (the builder mirrors it). The drawing may show the gear in
   its in-flight pose (struts extended, bogie tilted): stations and spacings hold,
   heights do not — the script reports them, prints no heights. Read-only.
   The physics' gear stations are `dimensions` (core/airframe.js), not these.

     node scripts/glb-gear.mjs <model.glb> <aircraft.json>
          [--nose landing_gear_nose_tyre] [--main landing_gear_main_left_tyre]
          [--mesh fuselage_white]

   GLB convention: metres, y up, nose +z, x span. vF from the aircraft's nose.tipX.  */

import { readFileSync } from 'node:fs';
import { readGlbTriangles } from './glb-read.mjs';

const NM = 1852;
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const NOSE = opt('--nose', 'landing_gear_nose_tyre');
const MAIN = opt('--main', 'landing_gear_main_left_tyre');
const MESH = opt('--mesh', 'fuselage_white');
const [glbPath, acPath] = args;
if (!glbPath || !acPath) { console.error('usage: glb-gear.mjs <model.glb> <aircraft.json> [--nose name] [--main name]'); process.exit(1); }
const ac = JSON.parse(readFileSync(acPath, 'utf8'));
const tipX = ac.nose?.tipX;
if (tipX == null) { console.error('the aircraft JSON has no nose.tipX'); process.exit(1); }

let zMax = -1e9;
for (const t of readGlbTriangles(glbPath, MESH)) for (const k of [2, 5, 8]) zMax = Math.max(zMax, t[k]);

/* The wheels of a tyre mesh: connected pieces, each with its centre (d aft of the
   nose, x across, h above the ground plane), diameter and width */
function wheels(name) {
  const tris = readGlbTriangles(glbPath, name);
  if (!tris.length) { console.error(`no triangles in meshes named *${name}*`); process.exit(1); }
  const key = (t, k) => `${t[k].toFixed(4)},${t[k + 1].toFixed(4)},${t[k + 2].toFixed(4)}`;
  const pos = new Map(), par = new Map();
  const root = k => { while (par.get(k) !== k) { par.set(k, par.get(par.get(k))); k = par.get(k); } return k; };
  const tk = tris.map(t => [0, 3, 6].map(k => { const s = key(t, k); pos.set(s, [t[k], t[k + 1], t[k + 2]]); if (!par.has(s)) par.set(s, s); return s; }));
  for (const [a, b, c] of tk) { par.set(root(b), root(a)); par.set(root(c), root(a)); }
  const C = new Map();
  for (const ks of tk) { const r = root(ks[0]); if (!C.has(r)) C.set(r, new Set()); ks.forEach(k => C.get(r).add(k)); }
  return [...C.values()].map(S => {
    const P = [...S].map(k => pos.get(k));
    const e = a => [Math.min(...P.map(p => p[a])), Math.max(...P.map(p => p[a]))];
    const [x0, x1] = e(0), [y0, y1] = e(1), [z0, z1] = e(2);
    return { d: zMax - (z0 + z1) / 2, x: (x0 + x1) / 2, h: (y0 + y1) / 2, dia: Math.max(y1 - y0, z1 - z0), w: x1 - x0 };
  });
}
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const spread = a => Math.max(...a) - Math.min(...a);
/* Group values that lie within `tol` of each other — the axles of a bogie, its wheel rows */
const groups = (a, tol) => { const s = [...a].sort((p, q) => p - q), g = [[s[0]]];
  for (let i = 1; i < s.length; i++) { if (s[i] - s[i - 1] > tol) g.push([]); g.at(-1).push(s[i]); } return g.map(mean); };

const N = wheels(NOSE), M = wheels(MAIN);
const nAx = groups(N.map(w => w.d), 0.2), mAx = groups(M.map(w => w.d), 0.2), mRow = groups(M.map(w => Math.abs(w.x)), 0.2);
const f3 = v => v.toFixed(3);
console.log(`nose gear: ${N.length} wheels, axle ${f3(mean(N.map(w => w.d)))} m from the nose, ` +
  `${f3(spread(N.map(w => w.x)))} m apart, tyre ⌀ ${f3(mean(N.map(w => w.dia)))} × ${f3(mean(N.map(w => w.w)))} m` +
  (nAx.length > 1 ? ` (${nAx.length} axles?)` : ''));
console.log(`main gear: ${M.length} wheels a side, ${mAx.length} axle${mAx.length > 1 ? 's' : ''} ${mAx.map(f3).join(' / ')} m → centre ` +
  `${f3(mean(mAx))} m from the nose, leg ${f3(mean(mRow))} m out, wheels ${f3(spread(mRow))} m apart, ` +
  `tyre ⌀ ${f3(mean(M.map(w => w.dia)))} × ${f3(mean(M.map(w => w.w)))} m`);
const hs = [...N, ...M].map(w => w.h - w.dia / 2);
console.log(`tyre bottoms ${hs.map(v => f3(v)).join(' ')} m above the ground plane` +
  (spread(hs) > 0.05 ? ' — not all on the ground: the in-flight pose, heights not taken' : ''));
const n7 = v => +(v / NM).toPrecision(7);
console.log(JSON.stringify({ gear: {
  nose: { x: +(tipX - mean(N.map(w => w.d)) / NM).toPrecision(8), tireR: n7(mean(N.map(w => w.dia)) / 2), tireW: n7(mean(N.map(w => w.w))),
          ...(N.length > 1 ? { wheelSpacing: n7(spread(N.map(w => w.x))) } : {}) },
  main: { x: +(tipX - mean(mAx) / NM).toPrecision(8), y: n7(mean(mRow)), tireR: n7(mean(M.map(w => w.dia)) / 2), tireW: n7(mean(M.map(w => w.w))),
          ...(mRow.length > 1 ? { wheelSpacing: n7(spread(mRow)) } : {}),
          ...(mAx.length > 1 ? { axleSpacing: n7((mAx.at(-1) - mAx[0]) / (mAx.length - 1)) } : {}) },
} }));
