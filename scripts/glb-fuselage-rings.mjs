#!/usr/bin/env node
/* OpenSim — scripts/glb-fuselage-rings.mjs
   Measure an aircraft's fuselage cross-sections from a GLB (a model converted from the
   manufacturer's airport-planning drawing) and print them as builder rings — the
   { vF, ry, rz, rzTop, cz } that buildTube() reads (display/outside-shared.js).
   Read-only: prints, writes nothing.

     node scripts/glb-fuselage-rings.mjs <model.glb> [aircraft.json] [--tol 0.05] [--mesh fuselage_white]

   GLB convention (as the converter writes it): metres, y up, nose +z, x span.
   Builder convention: NM, vF forward (nose tip at nose.tipX), cz up from the fuselage
   axis — the axis is the centre of the constant section, the widest ring's equator.   */

import { readFileSync } from 'node:fs';

const NM = 1852;
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : d; };
const TOL  = +opt('--tol', 0.05);                 // metres: max interpolation error between picked rings
const MESH = opt('--mesh', 'fuselage_white');
const [glbPath, acPath] = args;
if (!glbPath) { console.error('usage: glb-fuselage-rings.mjs <model.glb> [aircraft.json] [--tol m] [--mesh name]'); process.exit(1); }

/* ── GLB: JSON chunk + BIN chunk → world-space triangles of the named meshes ── */
const buf = readFileSync(glbPath);
const jsonLen = buf.readUInt32LE(12);
const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
const binOff = 20 + jsonLen + 8;
const COMP = { 5120: [Int8Array, 1], 5121: [Uint8Array, 1], 5122: [Int16Array, 2], 5123: [Uint16Array, 2], 5125: [Uint32Array, 4], 5126: [Float32Array, 4] };
const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function accessor(i) {
  const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView];
  const [T, sz] = COMP[a.componentType], n = NCOMP[a.type];
  const stride = v.byteStride ?? sz * n, start = binOff + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const out = new Float64Array(a.count * n);
  for (let k = 0; k < a.count; k++)
    for (let c = 0; c < n; c++) {
      const o = start + k * stride + c * sz;
      out[k * n + c] = T === Float32Array ? buf.readFloatLE(o) : T === Uint32Array ? buf.readUInt32LE(o)
                     : T === Uint16Array ? buf.readUInt16LE(o) : buf[o];
    }
  return out;
}
const mul = (A, B) => { const C = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) C[c * 4 + r] += A[k * 4 + r] * B[c * 4 + k]; return C; };
const I4 = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
function localMatrix(n) {
  if (n.matrix) return n.matrix;
  const [tx, ty, tz] = n.translation ?? [0, 0, 0], [qx, qy, qz, qw] = n.rotation ?? [0, 0, 0, 1], [sx, sy, sz] = n.scale ?? [1, 1, 1];
  return [ (1 - 2*(qy*qy + qz*qz)) * sx, 2*(qx*qy + qz*qw) * sx, 2*(qx*qz - qy*qw) * sx, 0,
           2*(qx*qy - qz*qw) * sy, (1 - 2*(qx*qx + qz*qz)) * sy, 2*(qy*qz + qx*qw) * sy, 0,
           2*(qx*qz + qy*qw) * sz, 2*(qy*qz - qx*qw) * sz, (1 - 2*(qx*qx + qy*qy)) * sz, 0, tx, ty, tz, 1 ];
}
const tris = [];   // [ax,ay,az, bx,by,bz, cx,cy,cz]
function walk(ni, parentM) {
  const n = gltf.nodes[ni], M = mul(parentM, localMatrix(n));
  if (n.mesh != null && (n.name ?? '').includes(MESH)) {
    for (const p of gltf.meshes[n.mesh].primitives) {
      if ((p.mode ?? 4) !== 4) continue;
      const P = accessor(p.attributes.POSITION);
      const idx = p.indices != null ? accessor(p.indices) : Float64Array.from({ length: P.length / 3 }, (_, i) => i);
      const W = k => { const x = P[k*3], y = P[k*3+1], z = P[k*3+2];
        return [M[0]*x + M[4]*y + M[8]*z + M[12], M[1]*x + M[5]*y + M[9]*z + M[13], M[2]*x + M[6]*y + M[10]*z + M[14]]; };
      for (let t = 0; t < idx.length; t += 3) tris.push([...W(idx[t]), ...W(idx[t+1]), ...W(idx[t+2])]);
    }
  }
  for (const c of n.children ?? []) walk(c, M);
}
for (const r of gltf.scenes[gltf.scene ?? 0].nodes) walk(r, I4);
if (!tris.length) { console.error(`no triangles in meshes named *${MESH}*`); process.exit(1); }

/* ── Slice at z = zs → section points (x, y) ── */
function slice(zs) {
  const pts = [];
  for (const t of tris) {
    const v = [[t[0], t[1], t[2]], [t[3], t[4], t[5]], [t[6], t[7], t[8]]];
    for (let e = 0; e < 3; e++) {
      const a = v[e], b = v[(e + 1) % 3];
      if ((a[2] - zs) * (b[2] - zs) > 0 || a[2] === b[2]) continue;
      const f = (zs - a[2]) / (b[2] - a[2]);
      pts.push([a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]);
    }
  }
  return pts;
}
/* A ring from a section: half-width, its equator height, top and bottom.
   floorY: ignore points below it for the width/equator (to measure the pressure hull
   above a belly fairing that is wider than the hull itself). */
function measure(pts, floorY = -Infinity) {
  if (pts.length < 6) return null;
  const up = pts.filter(([, y]) => y >= floorY);
  if (up.length < 3) return null;
  let ry = 0; for (const [x] of up) ry = Math.max(ry, Math.abs(x));
  const eq = up.filter(([x]) => Math.abs(x) > ry * 0.985);           // the widest points
  const cz = eq.reduce((s, p) => s + p[1], 0) / eq.length;
  let top = -1e9, bot = 1e9;
  for (const [x, y] of pts) if (Math.abs(x) < ry * 0.15) { top = Math.max(top, y); bot = Math.min(bot, y); }
  if (top < -1e8) for (const [, y] of pts) { top = Math.max(top, y); bot = Math.min(bot, y); }
  let wAll = 0; for (const [x] of pts) wAll = Math.max(wAll, Math.abs(x));
  return { ry, cz, rzTop: top - cz, rz: cz - bot, top, bot, wAll };
}

/* ── Sample along the fuselage ── */
let zMin = 1e9, zMax = -1e9;
for (const t of tris) for (const k of [2, 5, 8]) { zMin = Math.min(zMin, t[k]); zMax = Math.max(zMax, t[k]); }
const nose = zMax, len = zMax - zMin;
let samples = [];
for (let d = 0.05; d < len - 0.02; d += d < 6 ? 0.1 : d > len - 8 ? 0.2 : 0.5) {
  const m = measure(slice(nose - d));
  if (m) samples.push({ d, ...m });
}
/* Nose tip height: the foremost vertex */
let tipY = 0, best = -1e9;
for (const t of tris) for (const k of [0, 3, 6]) if (t[k + 2] > best) { best = t[k + 2]; tipY = t[k + 1]; }

/* Fuselage axis: the centre of the ROUND mid-sections (top = bottom), not the widest
   section — over the wing the belly fairing is wider than the hull. */
const med = a => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
const round = samples.filter(s => s.d > 0.15 * len && s.d < 0.85 * len && Math.abs(s.rzTop - s.rz) < 0.03);
const axisY = med(round.map(s => s.cz)), hullR = med(round.map(s => s.rzTop)), hullW = med(round.map(s => s.ry));
const widest = { d: round[0]?.d ?? 0, ry: hullW, rzTop: hullR, rz: hullR, top: axisY + hullR, bot: axisY - hullR };

/* Belly fairing: mid-fuselage sections wider than the hull or reaching below it.
   There the hull ring is measured from the points above the axis (symmetric hull),
   and the fairing is kept as its own profile. */
const fairing = [];
samples = samples.map(s => {
  if (s.d < 0.2 * len || s.d > 0.8 * len) return s;
  const below = (axisY - s.bot) - hullR;
  if (s.wAll < hullW + 0.01 && below < 0.03) return s;
  const h = measure(slice(nose - s.d), axisY - 0.05);
  const rTop = s.top - axisY;
  fairing.push({ d: s.d, width: 2 * s.wAll, belowHull: axisY - s.bot - rTop });
  return { ...s, ry: h?.ry ?? s.ry, cz: axisY, rzTop: rTop, rz: rTop };
});

/* ── Pick the fewest rings that keep every sample within TOL (greedy refinement) ── */
const lerp = (a, b, d, k) => a[k] + (b[k] - a[k]) * (d - a.d) / (b.d - a.d);
function worst(i, j) {
  let wi = -1, we = 0;
  for (let k = i + 1; k < j; k++) for (const key of ['ry', 'cz', 'rzTop', 'rz']) {
    const e = Math.abs(samples[k][key] - lerp(samples[i], samples[j], samples[k].d, key));
    if (e > we) { we = e; wi = k; }
  }
  return [wi, we];
}
const picked = new Set([0, samples.length - 1]);
for (;;) {
  const s = [...picked].sort((a, b) => a - b);
  let gi = -1, ge = TOL;
  for (let q = 0; q < s.length - 1; q++) { const [wi, we] = worst(s[q], s[q + 1]); if (we > ge) { ge = we; gi = wi; } }
  if (gi < 0) break;
  picked.add(gi);
}
const rings = [...picked].sort((a, b) => a - b).map(i => samples[i]);

/* ── Compare with the aircraft JSON, if given ── */
let ac = null, tipX = null;
if (acPath) { ac = JSON.parse(readFileSync(acPath, 'utf8')); tipX = ac.nose?.tipX ?? null; }
const vF = d => (tipX ?? len / NM / 2) - d / NM;
const r4 = x => +x.toFixed(4), n7 = x => +(x / NM).toPrecision(5);

console.log(`${glbPath}: ${tris.length} triangles in *${MESH}*, fuselage ${len.toFixed(2)} m (nose z ${nose.toFixed(2)})`);
console.log(`constant section at ${widest.d.toFixed(1)} m from the nose: width ${(2 * widest.ry).toFixed(3)} m, ` +
            `height ${(widest.top - widest.bot).toFixed(3)} m (top ${widest.rzTop.toFixed(3)} / bottom ${widest.rz.toFixed(3)} from the axis)`);
console.log(`nose tip ${(tipY - axisY).toFixed(3)} m from the axis → tipCz ${n7(tipY - axisY)}`);
if (ac) {
  const r = ac.geometry?.r ?? ac.nose?.r;
  console.log(`${acPath}: r ${(r * NM).toFixed(3)} m (width ${(2 * r * NM).toFixed(3)}), dimensions.length ${ac.dimensions?.length} mm, ` +
              `fuselageDiameter ${ac.dimensions?.fuselageDiameter} mm, tipCz ${((ac.nose?.tipCz ?? 0) * NM).toFixed(3)} m`);
}
console.log(`\n${rings.length} rings within ${TOL} m (of ${samples.length} sections)\n`);
console.log('  from nose    width   top↑    bot↓    centre');
for (const s of rings)
  console.log(`  ${s.d.toFixed(2).padStart(7)} m ${(2 * s.ry).toFixed(3).padStart(7)} ${s.rzTop.toFixed(3).padStart(7)} ${s.rz.toFixed(3).padStart(7)} ${(s.cz - axisY).toFixed(3).padStart(8)}`);

if (ac) {
  /* Today's nose rings, at the same stations, from the JSON */
  const r = ac.geometry?.r ?? ac.nose?.r;
  console.log('\n  today (a350.json nose.noseRings):');
  console.log('  from nose    width   top↑    bot↓    centre   ← GLB at that station');
  for (const g of ac.nose?.noseRings ?? []) {
    const d = (tipX - g.vF) * NM;
    const ry = (g.ry ?? (g.rFrac != null ? r * g.rFrac : g.r)) * NM;
    const rz = (g.rz ?? (g.rFrac != null ? r * g.rFrac : g.r)) * NM, rzT = g.rzTop != null ? g.rzTop * NM : rz;
    const m = measure(slice(nose - d));
    console.log(`  ${d.toFixed(2).padStart(7)} m ${(2 * ry).toFixed(3).padStart(7)} ${rzT.toFixed(3).padStart(7)} ${rz.toFixed(3).padStart(7)} ${((g.cz ?? 0) * NM).toFixed(3).padStart(8)}` +
      (m ? `   ← ${(2 * m.ry).toFixed(3)} ${m.rzTop.toFixed(3)} ${m.rz.toFixed(3)} ${(m.cz - axisY).toFixed(3)}` : ''));
  }
}

if (fairing.length) {
  const f0 = fairing[0], f1 = fairing[fairing.length - 1], deep = fairing.reduce((a, b) => (b.belowHull > a.belowHull ? b : a));
  console.log(`\nbelly fairing (not in the rings): ${f0.d.toFixed(1)}–${f1.d.toFixed(1)} m from the nose, ` +
              `up to ${deep.belowHull.toFixed(3)} m below the hull at ${deep.d.toFixed(1)} m, ` +
              `widest ${Math.max(...fairing.map(f => f.width)).toFixed(3)} m`);
}
console.log('\nbuilder rings (NM; vF from nose.tipX' + (tipX == null ? ' — none given, centred' : '') + '):');
console.log(JSON.stringify(rings.map(s => ({ vF: +vF(s.d).toPrecision(6), ry: n7(s.ry), rz: n7(s.rz), rzTop: n7(s.rzTop), cz: n7(s.cz - axisY) }))));
