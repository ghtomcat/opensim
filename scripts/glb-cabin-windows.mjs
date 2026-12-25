#!/usr/bin/env node
/* OpenSim — scripts/glb-cabin-windows.mjs
   Measure an aircraft's cabin windows — or, with --doors, its passenger doors — from a
   GLB (a model converted from the manufacturer's airport-planning drawing) and print
   them as `geometry.cabinWindows` / `geometry.cabinDoors`, which the builder places on
   the fuselage skin (display/outside-wb.js):
     z        the windows' centre height above the fuselage axis
     outline  their shared shape: corners [fore, up] along the skin from the centre
     at       each window's centre, vF — fore to aft
     seam     (doors) the width of the seam around the door; the outline is its outer edge
   all NM. One side (the right); the builder mirrors it. The drawing's windows (doors)
   are copies of one: the script takes the outline from the one on the widest section
   and reports how far any other's size or height strays from it, so one that differs shows. Read-only: prints, writes nothing.

     node scripts/glb-cabin-windows.mjs <model.glb> <aircraft.json>
          [--glass windows_glass] [--mesh fuselage_white] [--from 6] [--wtol 0.01]
          [--doors [--seams panel_lines] [--min-size 1]]

   --glass  the window glass meshes (the cockpit panes are among them: skipped by --from)
   --from   metres from the nose where the cabin windows begin
   --wtol   metres: how far the simplified outline may stray from the GLB's
   --doors  the doors: the seams (mesh *panel_lines*) on the skin that outline a piece
            at least --min-size metres tall — the passenger doors
   GLB convention: metres, y up, nose +z, x span. vF from the aircraft's nose.tipX.  */

import { readFileSync } from 'node:fs';
import { readGlbTriangles, slice3 } from './glb-read.mjs';

const NM = 1852;
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const GLASS = opt('--glass', 'windows_glass');
const MESH  = opt('--mesh', 'fuselage_white');
const FROM  = +opt('--from', 6);
const WTOL  = +opt('--wtol', 0.01);
const DOORS = (i => i >= 0 ? (args.splice(i, 1), true) : false)(args.indexOf('--doors'));
const SEAMS = opt('--seams', 'panel_lines');
const MINSZ = +opt('--min-size', 1);
const [glbPath, acPath] = args;
if (!glbPath || !acPath) { console.error('usage: glb-cabin-windows.mjs <model.glb> <aircraft.json> [--glass name] [--from m] [--wtol m]'); process.exit(1); }
const ac = JSON.parse(readFileSync(acPath, 'utf8'));
const tipX = ac.nose?.tipX;
if (tipX == null) { console.error('the aircraft JSON has no nose.tipX'); process.exit(1); }

/* The nose tip and the fuselage axis — the axis as glb-fuselage-rings.mjs and
   glb-nose-profile.mjs take it: the median equator height of the round mid-sections */
const tris = readGlbTriangles(glbPath, MESH);
let zMin = 1e9, zMax = -1e9;
for (const t of tris) for (const k of [2, 5, 8]) { zMin = Math.min(zMin, t[k]); zMax = Math.max(zMax, t[k]); }
const len = zMax - zMin;
const med = a => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
const mids = [];
for (let d = 0.05; d < len - 0.02; d += d < 6 ? 0.1 : d > len - 8 ? 0.2 : 0.5) {
  if (d <= 0.15 * len || d >= 0.85 * len) continue;
  const P = slice3(tris, 2, zMax - d).map(p => [p[0], p[1]]); if (P.length < 6) continue;
  const ry = Math.max(...P.map(p => Math.abs(p[0])));
  const eq = P.filter(p => Math.abs(p[0]) > ry * 0.985), cz = eq.reduce((s, p) => s + p[1], 0) / eq.length;
  const c = P.filter(p => Math.abs(p[0]) < ry * 0.15);
  const top = Math.max(...c.map(p => p[1])), bot = Math.min(...c.map(p => p[1]));
  if (Math.abs((top - cz) - (cz - bot)) < 0.03) mids.push(cz);
}
const axis = med(mids);

/* ── The windows: connected pieces of glass on one side, aft of FROM — or the doors:
      connected seams on the skin (within 0.5 m of the fuselage's radius) ── */
const rSkin = (() => { const P = slice3(tris, 2, zMax - len / 2); return Math.max(...P.map(p => Math.abs(p[0]))); })();
const onSkin = t => [0, 3, 6].every(k => Math.abs(Math.hypot(t[k], t[k + 1] - axis) - rSkin) < 0.5 * rSkin);
const glass = (DOORS ? readGlbTriangles(glbPath, SEAMS).filter(onSkin) : readGlbTriangles(glbPath, GLASS))
  .filter(t => t[0] + t[3] + t[6] > 0 && [2, 5, 8].every(k => zMax - t[k] > FROM));
const key = (t, k) => `${t[k].toFixed(4)},${t[k + 1].toFixed(4)},${t[k + 2].toFixed(4)}`;
const pos = new Map(), par = new Map();
const root = k => { while (par.get(k) !== k) { par.set(k, par.get(par.get(k))); k = par.get(k); } return k; };
const triKeys = glass.map(t => [0, 3, 6].map(k => { const s = key(t, k); pos.set(s, [t[k], t[k + 1], t[k + 2]]); if (!par.has(s)) par.set(s, s); return s; }));
for (const [a, b, c] of triKeys) { par.set(root(b), root(a)); par.set(root(c), root(a)); }
let comps = new Map();
for (const ks of triKeys) { const r = root(ks[0]); if (!comps.has(r)) comps.set(r, new Set()); ks.forEach(k => comps.get(r).add(k)); }
/* The seams come in separate pieces: join any whose boxes lie within 5 cm */
if (DOORS) {
  const C = [...comps.values()], box = S => { const P = [...S].map(k => pos.get(k));
    return [0, 1, 2].map(a => [Math.min(...P.map(p => p[a])), Math.max(...P.map(p => p[a]))]); };
  const B = C.map(box), up = C.map((_, i) => i), top = i => up[i] === i ? i : (up[i] = top(up[i]));
  for (let i = 0; i < C.length; i++) for (let j = i + 1; j < C.length; j++)
    if (B[i].every(([lo, hi], a) => B[j][a][0] <= hi + 0.05 && lo <= B[j][a][1] + 0.05)) up[top(j)] = top(i);
  const M = new Map();
  C.forEach((S, i) => { const r = top(i); if (!M.has(r)) M.set(r, new Set()); S.forEach(k => M.get(r).add(k)); });
  comps = M;
}

/* Each window in (d, s): d metres aft of the nose, s the arc along the skin down from
   the top (angle about the axis × the window's radius) — its centre, size and points */
const wins = [...comps.values()].map(S => {
  const P = [...S].map(k => pos.get(k));
  const R = med(P.map(([x, y]) => Math.hypot(x, y - axis)));
  const Q = P.map(([x, y, z]) => ({ d: zMax - z, s: Math.atan2(x, y - axis) * R }));
  const ext = k => [Math.min(...Q.map(q => q[k])), Math.max(...Q.map(q => q[k]))];
  const [d0, d1] = ext('d'), [s0, s1] = ext('s');
  const d = (d0 + d1) / 2, s = (s0 + s1) / 2;
  return { d, s, R, w: d1 - d0, h: s1 - s0, z: R * Math.cos(s / R), Q: Q.map(q => ({ x: q.d - d, y: q.s - s })) };
}).sort((a, b) => a.d - b.d);
/* Doors: tall pieces (≥ MINSZ); the drawing's doors are copies of one — the tall piece
   on the widest section — so a seam of another size or height (a panel, a fairing) is not one */
if (DOORS) {
  const tall = wins.filter(w => w.h >= MINSZ);
  const ref = tall.reduce((a, w) => w.R > a.R + 1e-3 ? w : a, tall[0]);
  wins.splice(0, wins.length, ...(ref ? tall.filter(w => Math.abs(w.h - ref.h) < 0.15 * ref.h && Math.abs(w.z - ref.z) < 0.3) : []));
}
if (!wins.length) { console.error(DOORS ? `no seams of ${MINSZ} m or more aft of ${FROM} m in meshes named *${SEAMS}*`
                                        : `no glass aft of ${FROM} m in meshes named *${GLASS}*`); process.exit(1); }

/* The shared outline: the convex hull in (fore, up), simplified, of the one on the
   widest section — where the skin is a cylinder, so arc and angle map exactly */
const first = wins.reduce((a, w) => w.R > a.R + 1e-3 ? w : a, wins[0]);
const P = first.Q.map(q => ({ x: -q.x, y: -q.y }))                 // fore = −d, up = −s
  .sort((a, b) => a.x - b.x || a.y - b.y);
const cr = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const lo = [], up = [];
for (const p of P) { while (lo.length > 1 && cr(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
for (const p of [...P].reverse()) { while (up.length > 1 && cr(up.at(-2), up.at(-1), p) <= 0) up.pop(); up.push(p); }
const H = [...lo.slice(0, -1), ...up.slice(0, -1)];
const dist = (p, a, b) => { const L = Math.hypot(b.x - a.x, b.y - a.y) || 1e-12; return Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / L; };
const keep = new Set(H.map((_, i) => i));
for (let changed = true; changed && keep.size > 3;) {             // drop the corner that matters least
  changed = false; const K = [...keep]; let bi = -1, be = WTOL;
  K.forEach((i, j) => { const e = dist(H[i], H[K[(j + K.length - 1) % K.length]], H[K[(j + 1) % K.length]]); if (e < be) { be = e; bi = i; } });
  if (bi >= 0) { keep.delete(bi); changed = true; }
}
const outline = [...keep].map(i => H[i]);
/* The seam's width (doors): the outer edge is the hull; inside the seam, at mid-height
   on the fore edge, the nearest point that is not on it — the inner edge */
let seam = null;
if (DOORS) {
  const fore = first.Q.filter(q => Math.abs(q.y) < first.h / 4).map(q => -q.x);
  const edge = Math.max(...fore), inner = fore.filter(v => edge - v > 0.002 && edge - v < 0.1);
  seam = inner.length ? edge - Math.min(...inner) : null;
}

/* ── Report ── */
const f3 = x => x.toFixed(3);
const spread = k => Math.max(...wins.map(w => Math.abs(w[k] - first[k])));
const zMed = med(wins.map(w => w.z));
console.log(`fuselage axis ${f3(axis)} m · nose tip z ${f3(zMax)} m`);
console.log(`${wins.length} cabin ${DOORS ? 'doors' : 'windows'} (right side), ${f3(wins[0].d)}–${f3(wins.at(-1).d)} m from the nose`);
console.log(`size ${f3(first.w)} × ${f3(first.h)} m along the skin; centre ${f3(zMed)} m above the axis, ` +
  `${(first.s / first.R * 180 / Math.PI).toFixed(1)}° from the top`);
if (DOORS) console.log(`sill ${f3(zMed - first.h / 2 * Math.sin(first.s / first.R))} m, top ${f3(zMed + first.h / 2 * Math.sin(first.s / first.R))} m above the axis (vertical, approx.); seam ${seam != null ? f3(seam) + ' m' : 'not found'}`);
console.log(`strays from the reference ${DOORS ? 'door' : 'window'} (at ${f3(first.d)} m): size ${(1000 * Math.max(spread('w'), spread('h'))).toFixed(1)} mm, ` +
  `height ${(1000 * Math.max(...wins.map(w => Math.abs(w.z - zMed)))).toFixed(1)} mm`);
const gaps = wins.slice(1).map((w, i) => w.d - wins[i].d), pitch = med(gaps);
const runs = [[wins[0]]];
gaps.forEach((g, i) => { if (g > 2 * pitch) runs.push([]); runs.at(-1).push(wins[i + 1]); });
if (DOORS) console.log(`at ${wins.map(w => f3(w.d)).join(', ')} m from the nose (centres)`);
else console.log(`pitch ${f3(pitch)} m (${f3(Math.min(...gaps))}–${f3(Math.max(...gaps.filter(g => g < 2 * pitch)))}); ` +
  `runs between doors: ${runs.map(r => r.length).join(' · ')}` +
  (runs.length > 1 ? ` — gaps ${runs.slice(1).map((r, i) => f3(r[0].d - runs[i].at(-1).d)).join(', ')} m` : ''));
console.log(`outline: ${outline.length} corners within ${WTOL} m\n`);
const n7 = x => +(x / NM).toPrecision(7);
console.log(JSON.stringify({ [DOORS ? 'cabinDoors' : 'cabinWindows']: {
  z: n7(zMed),
  outline: outline.map(p => [n7(p.x), n7(p.y)]),
  ...(DOORS && seam != null ? { seam: n7(seam) } : {}),
  at: wins.map(w => +(tipX - w.d / NM).toPrecision(8)),
} }));
