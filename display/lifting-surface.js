/* OpenSim — display/lifting-surface.js
   One builder for every lifting surface — the stabiliser first, then the fin and the
   wing — from stations along the span, with the control surfaces as separate pieces
   cut at their hinge that turn about it.

   spec (NM, body frame: x forward, y right, z up)
     stations  [{ y, le, te, z, t, cant }]  root → tip: span position, leading and
               trailing edge x, the chord line's height, the section's thickness, and
               the section's tilt about the chord line (degrees, + = tip up: a
               winglet's; default 0, an upright section). A vertical
               surface (opts.vertical, the fin): [{ z, le, te, y, t }] — the span up z,
               the chord line off the centreline by y (default 0)
     surfaces  [{ name, kind, from, to, hinge: [f0, f1] }]  a control surface over the
               span from → to; its hinge a straight line through the chord fractions f0
               at `from` and f1 at `to` (beyond the stations, of the end station's
               chord); kind (optional: aileron …) passed on to its hinges. Neighbours
               may share an end — each turns on its own (their hinges should meet there)

   The section is the symmetric NACA four-digit thickness form with a closed trailing
   edge (the GLB sections are symmetric, thickest at ~30 % chord). Every station is cut
   at its hinge fraction: inside a control surface's span at the hinge line, elsewhere
   at the nearest surface end's fraction, so stations keep one layout and the strip
   between two stations is quads. Stations are added at the surfaces' ends.

   opts
     vertical  a fin: span along z, thickness along y, one side      default false
     mirror  build the left side too (y → −y; not for a vertical one) default true
     fine    more chord points (the WebGL view)                       default false
     seat    the body under the root: (x, z) → its half-width (a horizontal surface),
             (x, y) → its top (a vertical one). The root station is slid along the
             surface (each chord point's line from the next station) onto it
     col     colour slot of the surface                               default 3

   Returns { V, F, FC, E, hinges, outline } — outline per side the root and tip LE/TE
   points; hinges [{ name, kind?, side, a, b, idx, rim }]: the axis a → b (a positive turn
   about it moves the trailing edge down — a fin's to the left, −y), the vertices that
   turn, and rim { up, lo }: the surface's outline on each face (root hinge, root TE,
   tip TE, tip hinge; up = +z, a fin's +y). Turn them with deflect().                 */

/* the NACA 00xx half-thickness at chord fraction c for a section t thick, closed TE */
export const halfT = (c, t) => 5 * t * (0.2969 * Math.sqrt(c) - 0.1260 * c - 0.3516 * c * c + 0.2843 * c ** 3 - 0.1036 * c ** 4);

/* chord points before the hinge (0 = LE … 1 = hinge) and after it (0 = hinge … 1 = TE) */
const CHORD = {
  coarse: { fwd: [0, 0.06, 0.48, 1], aft: [0, 1] },
  fine:   { fwd: [0, 0.01, 0.04, 0.10, 0.20, 0.34, 0.50, 0.68, 0.85, 1], aft: [0, 0.35, 0.68, 1] },
};

export function buildLiftingSurface(spec, opts = {}) {
  const { vertical = false, fine = false, seat = null, col = 3 } = opts;
  const mirror = !vertical && (opts.mirror ?? true);
  const ch = fine ? CHORD.fine : CHORD.coarse;
  if (!spec.stations?.length || spec.stations.length < 2) return null;
  /* in here every surface is horizontal-shaped: y the span, z the chord line's offset —
     a fin's stations are read across (z up the span, y off the centreline) */
  const st0 = vertical ? spec.stations.map(s => ({ y: s.z, le: s.le, te: s.te, z: s.y ?? 0, t: s.t })) : spec.stations;
  const SI = vertical ? 2 : 1, TI = vertical ? 1 : 2;   // the span and thickness axes of a vertex
  const yR = st0[0].y, yT = st0[st0.length - 1].y;

  const at = y => planformAt(st0, y);

  /* the control surfaces: span clamped to the stations, hinge line x(y) through the ends */
  const surf = (spec.surfaces ?? []).map(s => {
    const p0 = at(s.from), p1 = at(s.to);
    const x0 = p0.le - s.hinge[0] * (p0.le - p0.te), x1 = p1.le - s.hinge[1] * (p1.le - p1.te);
    const hx = y => x0 + (y - s.from) / (s.to - s.from) * (x1 - x0);
    return { name: s.name, kind: s.kind, y0: Math.max(yR, s.from), y1: Math.min(yT, s.to), hx };
  }).filter(s => s.y1 > s.y0);

  /* the stations, with one added at each surface end inside the span */
  const ys = new Set(st0.map(s => s.y));
  for (const s of surf) for (const y of [s.y0, s.y1]) if (![...ys].some(v => Math.abs(v - y) < 1e-9)) ys.add(y);
  const S = [...ys].sort((a, b) => a - b).map(at);
  const inS = (y, s) => y >= s.y0 - 1e-9 && y <= s.y1 + 1e-9;

  /* each station's hinge fraction: on a surface's hinge line inside its span, else
     the fraction at the nearest surface end (0.7 with no surfaces) */
  for (const p of S) {
    const frac = (s, y) => { const q = at(y); return (q.le - s.hx(y)) / (q.le - q.te); };
    const own = surf.filter(s => inS(p.y, s));   // two where neighbouring surfaces meet
    let h = 0.7;
    if (own.length) h = frac(own[0], p.y);
    else if (surf.length) {
      let best = Infinity;
      for (const s of surf) for (const y of [s.y0, s.y1]) if (Math.abs(y - p.y) < best) { best = Math.abs(y - p.y); h = frac(s, y); }
    }
    p.h = Math.max(0.3, Math.min(0.95, h));
    p.surfs = own;
    p.surf = own[0] ?? null;
    /* chord fractions: LE … hinge … TE */
    p.c = [...ch.fwd.map(u => u * p.h), ...ch.aft.slice(1).map(u => p.h + u * (1 - p.h))];
  }
  const K = S[0].c.length - 1;            // TE index
  const kh = ch.fwd.length - 1;           // hinge index

  const V = [], F = [], FC = [], E = [], hinges = [], outline = [];
  /* a polygon, wound so its normal points along `out` (the canvas culls by winding) */
  const face = (idx, out, c = col) => {
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < idx.length; i++) {
      const p = V[idx[i]], q = V[idx[(i + 1) % idx.length]];
      nx += (p[1] - q[1]) * (p[2] + q[2]); ny += (p[2] - q[2]) * (p[0] + q[0]); nz += (p[0] - q[0]) * (p[1] + q[1]);
    }
    F.push(nx * out[0] + ny * out[1] + nz * out[2] < 0 ? [...idx].reverse() : idx); FC.push(c);
  };

  for (const sg of mirror ? [1, -1] : [1]) {
    /* the section points of station p at chord index k: upper (+1) / lower (−1) */
    const pt = (p, k, ud) => {
      const c = p.c[k], x = p.le - c * (p.le - p.te), h = ud * halfT(c, p.t);
      if (vertical) return [x, p.z + h, p.y];
      const ca = p.cant * Math.PI / 180;   // the thickness tilted inboard as the section cants up
      return [x, sg * (p.y - h * Math.sin(ca)), p.z + h * Math.cos(ca)];
    };
    const up = [], lo = [];              // fixed vertices [station][k]
    const mu = [], ml = [];              // moving vertices [station] → surface → [k], k ≥ kh
    S.forEach((p, i) => {
      up[i] = []; lo[i] = [];
      for (let k = 0; k <= K; k++) {
        up[i][k] = V.length; V.push(pt(p, k, 1));
        lo[i][k] = (k === 0 || k === K) ? up[i][k] : (V.push(pt(p, k, -1)), V.length - 1);
      }
      mu[i] = new Map(); ml[i] = new Map();
      for (const s of p.surfs) {           // each surface its own: neighbours turn apart
        const U = [], L = [];
        for (let k = kh; k <= K; k++) {
          U[k] = V.length; V.push(V[up[i][k]].slice());
          L[k] = k === K ? U[k] : (V.push(V[lo[i][k]].slice()), V.length - 1);
        }
        mu[i].set(s, U); ml[i].set(s, L);
      }
    });

    /* the root onto the body: each root vertex slid along its line to the next station's */
    if (seat) {
      const slide = (i0, i1) => {
        const P = V[i0], Q = V[i1], dy = Q[SI] - P[SI];
        if (Math.abs(dy) < 1e-12) return;
        let f = 0;
        for (let n = 0; n < 4; n++) {
          const x = P[0] + f * (Q[0] - P[0]), th = P[TI] + f * (Q[TI] - P[TI]);
          f = (sg * seat(x, th) - P[SI]) / dy;
        }
        V[i0] = P.map((v, n) => v + f * (Q[n] - v));
      };
      const done = new Set();
      for (let k = 0; k <= K; k++) for (const [A, B] of [[up, up], [lo, lo]]) {
        if (!done.has(A[0][k])) { done.add(A[0][k]); slide(A[0][k], B[1][k]); }
      }
      for (const [s, U] of mu[0]) for (let k = kh; k <= K; k++) {
        V[U[k]] = V[up[0][k]].slice(); V[ml[0].get(s)[k]] = V[lo[0][k]].slice();
      }
    }

    /* the skin, strip by strip */
    const ax = (i, v) => [0, 1, 2].map(n => (n === i ? v : 0));
    const UP = ax(TI, 1), DN = ax(TI, -1), AFT = [-1, 0, 0], FWD = [1, 0, 0], OUT = ax(SI, sg), IN = ax(SI, -sg);
    /* the surface a strip belongs to: one both its stations carry */
    const stripOf = i => S[i].surfs.find(q => S[i + 1].surfs.includes(q)) ?? null;
    for (let i = 0; i < S.length - 1; i++) {
      const s = stripOf(i);
      const kEnd = s ? kh : K;
      for (let k = 0; k < kEnd; k++) {
        face([up[i][k], up[i][k + 1], up[i + 1][k + 1], up[i + 1][k]], UP);
        face([lo[i][k], lo[i][k + 1], lo[i + 1][k + 1], lo[i + 1][k]], DN);
      }
      if (s) {
        const U0 = mu[i].get(s), U1 = mu[i + 1].get(s), L0 = ml[i].get(s), L1 = ml[i + 1].get(s);
        for (let k = kh; k < K; k++) {
          face(k + 1 === K ? [U0[k], U0[K], U1[K], U1[k]] : [U0[k], U0[k + 1], U1[k + 1], U1[k]], UP);
          face(k + 1 === K ? [L0[k], L0[K], L1[K], L1[k]] : [L0[k], L0[k + 1], L1[k + 1], L1[k]], DN);
        }
        face([up[i][kh], up[i + 1][kh], lo[i + 1][kh], lo[i][kh]], AFT);   // the fixed part's rear spar
        face([U0[kh], U1[kh], L1[kh], L0[kh]], FWD);   // the surface's nose
      }
    }
    /* a section's aft part (hinge → TE) as a polygon, of fixed or moving vertices */
    const aftPoly = (U, L, i) => [...U[i].slice(kh), ...L[i].slice(kh, K).reverse()];
    const muAll = mu, mlAll = ml;
    for (const s of surf) {
      const i0 = S.findIndex(p => Math.abs(p.y - s.y0) < 1e-9), i1 = S.findIndex(p => Math.abs(p.y - s.y1) < 1e-9);
      /* this surface's moving vertices, station by station */
      const mu = S.map((_, i) => muAll[i].get(s)), ml = S.map((_, i) => mlAll[i].get(s));
      /* the ends: the surface's own cap, and the fixed neighbour's face it uncovers */
      if (i0 > 0) { face(aftPoly(mu, ml, i0), IN); face(aftPoly(up, lo, i0), OUT); }
      if (i1 < S.length - 1) { face(aftPoly(mu, ml, i1), OUT); face(aftPoly(up, lo, i1), IN); }
      /* the hinge: its axis at mid-thickness through the end stations, oriented so a
         positive turn moves the trailing edge down; the vertices that turn */
      const mid = i => V[mu[i][kh]].map((v, n) => (v + V[ml[i][kh]][n]) / 2);
      let a = mid(i0), b = mid(i1);
      const idx = [];
      for (let i = i0; i <= i1; i++) for (let k = kh; k <= K; k++) { idx.push(mu[i][k]); if (k < K) idx.push(ml[i][k]); }
      const te = V[mu[(i0 + i1) >> 1][K]];
      if (rotate(te, a, b, 0.1)[TI] > te[TI]) [a, b] = [b, a];
      const rim = { up: [mu[i0][kh], mu[i0][K], mu[i1][K], mu[i1][kh]], lo: [ml[i0][kh], ml[i0][K], ml[i1][K], ml[i1][kh]] };
      hinges.push({ name: s.name, ...(s.kind ? { kind: s.kind } : {}), side: sg, a, b, idx, rim });
      /* panel lines: the hinge on top (a fin: on both faces) and the surface's chordwise ends */
      for (let i = i0; i < i1; i++) {
        E.push([up[i][kh], up[i + 1][kh]]);
        if (vertical) E.push([lo[i][kh], lo[i + 1][kh]]);
      }
      for (const i of [i0, i1]) for (let k = kh; k < K; k++) {
        E.push([mu[i][k], mu[i][k + 1]]);
        if (vertical) E.push([ml[i][k], k + 1 === K ? mu[i][K] : ml[i][k + 1]]);
      }
    }
    /* the tip closed; outline edges: LE, TE (the moving TE where a surface is), tip */
    const n = S.length - 1, cT = (vertical ? 0 : S[n].cant) * Math.PI / 180;
    face([...up[n], ...lo[n].slice(1, K).reverse()], vertical ? OUT : [0, sg * Math.cos(cT), Math.sin(cT)]);
    const teAt = i => (S[i].surf ? mu[i].get(S[i].surf)[K] : up[i][K]);
    for (let i = 0; i < n; i++) {
      const s = stripOf(i);
      E.push([up[i][0], up[i + 1][0]], s ? [mu[i].get(s)[K], mu[i + 1].get(s)[K]] : [teAt(i), teAt(i + 1)]);
    }
    for (let k = 0; k < K; k++) E.push([up[n][k], up[n][k + 1]], [lo[n][k], lo[n][k + 1]]);
    outline.push({ side: sg, rootLE: V[up[0][0]], rootTE: V[up[0][K]], tipLE: V[up[n][0]], tipTE: V[up[n][K]] });
  }
  return { V, F, FC, E, hinges, outline };
}

/** The planform at span y over stations [{ y, le, te, z, t, cant? }] (root → tip): linear
    between stations, the end station's beyond them → { y, le, te, z, t, cant }. */
export function planformAt(stations, y) {
  const st = stations;
  let i = 0; while (i < st.length - 2 && st[i + 1].y < y) i++;
  const a = st[i], b = st[i + 1], f = Math.max(0, Math.min(1, (y - a.y) / (b.y - a.y)));
  const L = k => (a[k] ?? 0) + f * ((b[k] ?? 0) - (a[k] ?? 0));
  return { y, le: L('le'), te: L('te'), z: L('z'), t: L('t'), cant: L('cant') };
}

/* p turned by angle (rad) about the axis a → b (right-handed) */
export function rotate(p, a, b, angle) {
  let ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const l = Math.hypot(ux, uy, uz); ux /= l; uy /= l; uz /= l;
  const vx = p[0] - a[0], vy = p[1] - a[1], vz = p[2] - a[2];
  const c = Math.cos(angle), s = Math.sin(angle), d = (ux * vx + uy * vy + uz * vz) * (1 - c);
  return [a[0] + vx * c + (uy * vz - uz * vy) * s + ux * d,
          a[1] + vy * c + (uz * vx - ux * vz) * s + uy * d,
          a[2] + vz * c + (ux * vy - uy * vx) * s + uz * d];
}

/* Turn a hinge's vertices in `verts` by angle (rad, + = trailing edge down), from the
   rest positions `src` (default verts itself); `off` shifts the hinge's indices (the
   surface's first vertex in a larger mesh). */
export function deflect(verts, hinge, angle, src = verts, off = 0) {
  if (!angle) return;
  for (const i of hinge.idx) verts[i + off] = rotate(src[i + off], hinge.a, hinge.b, angle);
}
