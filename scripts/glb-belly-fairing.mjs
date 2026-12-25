/* OpenSim — scripts/glb-belly-fairing.mjs
   Measure the belly fairing from a DWG-derived GLB: the shell below the fuselage at the
   wing box, as stations of its cross-section's bottom lobe — the part the GLB gets right.
   (Its upper edge stops against the fuselage in a ledge; the builder blends the lobe onto
   the fuselage instead, docs/architecture.md.)

   Per station, metres: x from the nose; keel (z of the lowest point, from the fuselage axis,
   negative); width (the widest half-width); and the lobe as a super-ellipse quadrant from the
   keel up to where its side turns vertical — |y/width|^n + |(z − wallZ)/(keel − wallZ)|^n = 1
   for z ≤ wallZ — wallZ and n fitted together to the outline. Above wallZ the GLB's side runs
   straight up and stops in its ledge; the builder carries it on to the fuselage.
   Stations are kept where linear interpolation between their neighbours misses by more than
   the tolerance (keel, width, wallZ, in metres).

   The GLB's fairing is not a node of its own: it is the part of the fuselage mesh outside the
   plain fuselage's ellipse (its half-width at the axis, its height above) by 3 %. Stations
   every 0.25 m.

   node scripts/glb-belly-fairing.mjs <file.glb> [--axis 6.498] [--nose 33.40] [--tol 0.03]  */

import { readGlbTriangles } from './glb-read.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? +args[i + 1] : d; };
const glbPath = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!glbPath) { console.error('usage: node scripts/glb-belly-fairing.mjs <file.glb> [--axis 6.498] [--nose 33.40] [--tol 0.03]'); process.exit(1); }
const AY = opt('--axis', 6.498), NOSE = opt('--nose', 33.40), TOL = opt('--tol', 0.03), STEP = 0.25;

const T = readGlbTriangles(glbPath, 'fuselage_white_paint');
/* the section at s metres from the nose: [y, z] on the right side (y ≥ 0), z from the axis */
const section = s => {
  const z0 = NOSE - s, P = [];
  for (const t of T) for (let e = 0; e < 3; e++) {
    const a = t.slice(e * 3, e * 3 + 3), b = t.slice(((e + 1) % 3) * 3, ((e + 1) % 3) * 3 + 3);
    if ((a[2] - z0) * (b[2] - z0) < 0) { const u = (z0 - a[2]) / (b[2] - a[2]); P.push([-(a[0] + u * (b[0] - a[0])), a[1] + u * (b[1] - a[1]) - AY]); }
  }
  return P.filter(p => p[0] >= -0.01);
};
/* the plain fuselage there: its half-width at the axis and its height above (the fairing is below) */
const plain = P => ({ ry: Math.max(...P.filter(p => Math.abs(p[1]) < 0.3).map(p => p[0])), rz: Math.max(...P.map(p => p[1])) });

const raw = [];
for (let s = 15; s <= 50; s += STEP) {
  const P = section(s);
  if (!P.length) continue;
  const { ry, rz } = plain(P);
  const shell = P.filter(p => p[1] < 0 && Math.hypot(p[0] / ry, p[1] / rz) > 1.03);
  if (shell.length < 12) continue;
  const keel = Math.min(...shell.map(p => p[1])), width = Math.max(...shell.map(p => p[0]));
  const top = Math.max(...shell.map(p => p[1]));
  /* wallZ and n: least squares over the outline (the lobe below wallZ, the wall above it at width) */
  let best = [top, 2, Infinity];
  for (let wz = keel + 0.2; wz <= top + 1e-9; wz += 0.02) {
    const depth = wz - keel;
    for (let n = 2; n <= 8; n += 0.1) {
      let e = 0;
      for (const [y, z] of shell) {
        if (z >= wz) { e += (y - width) ** 2; continue; }
        const v = (wz - z) / depth, want = width * Math.pow(Math.max(0, 1 - Math.pow(Math.min(1, v), n)), 1 / n);
        e += (y - want) ** 2;
      }
      if (e < best[2]) best = [wz, n, e];
    }
  }
  raw.push({ x: +s.toFixed(2), keel: +keel.toFixed(3), width: +width.toFixed(3), wallZ: +best[0].toFixed(3), n: +best[1].toFixed(1), top: +top.toFixed(2), rms: Math.sqrt(best[2] / shell.length) });
}
if (!raw.length) { console.error('no fairing found outside the fuselage'); process.exit(1); }

/* wallZ is loosely held by a vertical wall (±10 cm between neighbours): a running median over
   ±0.5 m, and the exponent with it, before the stations are picked */
const med = (k, h = 2) => raw.map((_, i) => { const w = raw.slice(Math.max(0, i - h), i + h + 1).map(r => r[k]).sort((a, b) => a - b); return w[w.length >> 1]; });
const mW = med('wallZ'), mN = med('n');
raw.forEach((r, i) => { r.wallZ = mW[i]; r.n = mN[i]; });
/* keep the stations interpolation needs (Douglas–Peucker on keel, width, wallZ together) */
const keep = new Set([0, raw.length - 1]);
const miss = (a, b, i) => { const t = (raw[i].x - raw[a].x) / (raw[b].x - raw[a].x);
  return Math.max(...['keel', 'width', 'wallZ'].map(k => Math.abs(raw[i][k] - (raw[a][k] + t * (raw[b][k] - raw[a][k]))))); };
const go = (a, b) => { let w = 0, iw = -1; for (let i = a + 1; i < b; i++) { const m = miss(a, b, i); if (m > w) { w = m; iw = i; } } if (w > TOL) { keep.add(iw); go(a, iw); go(iw, b); } };
go(0, raw.length - 1);
const stations = [...keep].sort((a, b) => a - b).map(i => { const { rms, top, ...st } = raw[i]; return st; });

console.log(`${glbPath}: belly fairing ${raw[0].x} → ${raw.at(-1).x} m from the nose; deepest keel ${Math.min(...raw.map(r => r.keel)).toFixed(2)} m, widest ${Math.max(...raw.map(r => r.width)).toFixed(2)} m`);
console.log(`  ${raw.length} sections every ${STEP} m → ${stations.length} stations (tol ${TOL} m); lobe fit rms ≤ ${Math.max(...raw.map(r => r.rms)).toFixed(3)} m`);
for (const s of stations) { const r = raw.find(q => q.x === s.x);
  console.log(`  x ${s.x.toFixed(2).padStart(6)}  keel ${s.keel.toFixed(2)}  width ${s.width.toFixed(2)}  wall from ${s.wallZ.toFixed(2)} (GLB stops it at ${r.top.toFixed(2)})  n ${s.n.toFixed(1)}  rms ${(r.rms * 100).toFixed(1)} cm`); }
/* where the plain fuselage is again: a step ahead of the first section with a shell, a step behind the last */
const from = +(raw[0].x - STEP).toFixed(2), to = +(raw.at(-1).x + STEP).toFixed(2);
console.log(`  plain fuselage ahead of ${from} m and behind ${to} m`);
console.log(JSON.stringify({ from, to, stations }));
