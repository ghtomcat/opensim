/* OpenSim — scripts/glb-read.mjs
   Read a GLB (as the DWG→GLB converter writes it: metres, y up, nose +z, x span) into
   world-space triangles, and slice them. Shared by the scripts/glb-*.mjs measurers.  */

import { readFileSync } from 'node:fs';

/** The world-space triangles [ax,ay,az, bx,by,bz, cx,cy,cz] of every mesh node whose
    name contains `meshName` (all meshes when empty). */
export function readGlbTriangles(glbPath, meshName = '') {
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
    if (n.mesh != null && (n.name ?? '').includes(meshName)) {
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
  return tris;
}

/** The section of `tris` by the plane coordinate[axis] = v → points (all three coordinates). */
export function slice3(tris, axis, v) {
  const out = [];
  for (const t of tris) {
    const P = [[t[0], t[1], t[2]], [t[3], t[4], t[5]], [t[6], t[7], t[8]]];
    for (let e = 0; e < 3; e++) {
      const p = P[e], q = P[(e + 1) % 3];
      if ((p[axis] - v) * (q[axis] - v) > 0 || p[axis] === q[axis]) continue;
      const f = (v - p[axis]) / (q[axis] - p[axis]);
      out.push([p[0] + f * (q[0] - p[0]), p[1] + f * (q[1] - p[1]), p[2] + f * (q[2] - p[2])]);
    }
  }
  return out;
}

/** The closed vertex rings of every mesh node whose name contains `meshName`, in the
    file's vertex order, world space: the converter writes a lofted surface as rings of
    one section each, a ring's last vertex repeating its first. → [[ [x,y,z], … ], …]
    (each ring without the repeated vertex; a run that never closes is left out). */
export function readGlbRings(glbPath, meshName = '') {
  const buf = readFileSync(glbPath);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binOff = 20 + jsonLen + 8;
  const rings = [];
  for (const n of gltf.nodes) {
    if (n.mesh == null || !(n.name ?? '').includes(meshName)) continue;
    if (n.matrix || n.translation || n.rotation || n.scale) throw new Error(`readGlbRings: node ${n.name} has a transform`);
    for (const p of gltf.meshes[n.mesh].primitives) {
      const a = gltf.accessors[p.attributes.POSITION], v = gltf.bufferViews[a.bufferView];
      const stride = v.byteStride ?? 12, start = binOff + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
      const P = [];
      for (let k = 0; k < a.count; k++) { const o = start + k * stride; P.push([buf.readFloatLE(o), buf.readFloatLE(o + 4), buf.readFloatLE(o + 8)]); }
      const same = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6 && Math.abs(p[2] - q[2]) < 1e-6;
      /* from each start, the first repeat of it closes the ring; a start that never
         repeats (an open run, as a tip cap's) is stepped over, one vertex at a time */
      for (let i0 = 0; i0 < P.length - 3;) {
        let k = i0 + 3; while (k < P.length && !same(P[k], P[i0])) k++;
        if (k < P.length) { rings.push(P.slice(i0, k)); i0 = k + 1; } else i0++;
      }
    }
  }
  return rings;
}
