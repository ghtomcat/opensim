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

     node scripts/glb-nose-profile.mjs <model.glb> [aircraft.json] [--tol 0.01] [--end 9.0] [--mesh fuselage_white]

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

const f3 = x => x.toFixed(3).padStart(7);
console.log(`${glbPath}: ${tris.length} triangles in *${MESH}*, axis at y ${axis.toFixed(3)} m, nose tip ${(tipY - axis).toFixed(3)} m from it`);
console.log(`sections are two half-ellipses within ${(Math.max(...samples.map(s => s.dev)) * 1000).toFixed(0)} mm (0.05–${END.toFixed(2)} m from the nose)`);
console.log(`\n${stations.length} stations, every curve within ${TOL} m:\n`);
console.log('  from nose     top     bot      hw      zw');
for (const s of stations) console.log(`  ${s.d.toFixed(2).padStart(7)} m ${f3(s.top)} ${f3(s.bot)} ${f3(s.hw)} ${f3(s.zw)}`);
if (tipX == null) console.log('\n(no aircraft JSON: vF counted from 0 at the nose tip)');
const n = x => +(x / NM).toPrecision(6);
const out = {
  tipCz: n(tipY - axis),
  profile: { stations: stations.map(s => ({ vF: +((tipX ?? 0) - s.d / NM).toPrecision(8), top: n(s.top), bot: n(s.bot), hw: n(s.hw), zw: n(s.zw) })) },
};
console.log('\nnose.tipCz and nose.profile (NM):');
console.log(JSON.stringify(out, null, 1));
