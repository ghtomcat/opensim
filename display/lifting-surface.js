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
               The flap bay (when a flap carries `chord`, the whole flap nose → TE as a
               fraction of the local chord): kind 'spoiler' surfaces { from, to, hinge,
               te } are the panels over it, the wing is cut back at their hinge line,
               and flapBay() builds the spoilers, the cove lips under them and the full
               flaps — `noseBehind` keeps a flap's nose that far behind the spoiler hinge;
               `motion` { type: hinge | pivot { ahead, below } | track { dir } }
               (docs/architecture.md, flap mechanisms)
     fairings  [{ y, rings }] the flap-track pods (outside-wb.js builds them): their span
               positions are a pivoted flap's supports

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
   points, and root { up, lo }: the root section's points LE → TE (seated, as built);
   covered [{ face, by, side, flap? }]: faces seen only when a surface moves — inside the
   section while the surfaces `by` stand neutral (and, flap, the flap is in): a hinged
   surface's nose, the rear spar before it, its end caps and the faces they cover; the flap
   bay's faces under the spoilers and the cove;
   hinges [{ name, kind?, side, a, b, idx, rim, chord }]: the axis a → b (a positive turn
   about it moves the trailing edge down — a fin's to the left, −y), the vertices that
   turn, and rim { up, lo }: the surface's outline on each face (root hinge, root TE,
   tip TE, tip hinge; up = +z, a fin's +y; not on the bay's pieces); chord: hinge → TE
   (the ends' mean; a bay flap's nose → TE). A bay flap also carries motion, pivots
   [{ y, p, clamped }] (the pivot at each support) and track (its direction, a track
   flap's). Turn them with deflect(), move a flap with moveFlap().                    */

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

  /* the flap bay: flaps with their whole chord, and the spoilers over them. Without
     one, spoilers are not drawn and flaps are hinged surfaces as the ailerons */
  const bayFlaps = vertical ? [] : (spec.surfaces ?? []).filter(s => s.kind === 'flap' && s.chord);
  const spoilers = bayFlaps.length ? spec.surfaces.filter(s => s.kind === 'spoiler') : [];
  const ringSurfs = (spec.surfaces ?? []).filter(s => !bayFlaps.includes(s) && (s.kind !== 'spoiler' || spoilers.includes(s)));
  /* the control surfaces: span clamped to the stations, hinge line x(y) through the ends;
     a spoiler is open — the wing cut at its hinge, the bay fills what is behind */
  const surf = ringSurfs.map(s => {
    const p0 = at(s.from), p1 = at(s.to);
    const x0 = p0.le - s.hinge[0] * (p0.le - p0.te), x1 = p1.le - s.hinge[1] * (p1.le - p1.te);
    const hx = y => x0 + (y - s.from) / (s.to - s.from) * (x1 - x0);
    return { name: s.name, kind: s.kind, open: s.kind === 'spoiler', y0: Math.max(yR, s.from), y1: Math.min(yT, s.to), hx };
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

  const V = [], F = [], FC = [], E = [], hinges = [], outline = [], covered = [];
  /* a polygon, wound so its normal points along `out` (the canvas culls by winding) */
  const face = (idx, out, c = col) => {
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < idx.length; i++) {
      const p = V[idx[i]], q = V[idx[(i + 1) % idx.length]];
      nx += (p[1] - q[1]) * (p[2] + q[2]); ny += (p[2] - q[2]) * (p[0] + q[0]); nz += (p[0] - q[0]) * (p[1] + q[1]);
    }
    F.push(nx * out[0] + ny * out[1] + nz * out[2] < 0 ? [...idx].reverse() : idx); FC.push(c);
  };
  /* the face just made is seen only when one of the surfaces `by` moves (or, `flap`, the flap
     runs out): inside the section while they stand neutral — `covered`, for the canvas */
  const hidden = (by, sg, flap = false) => covered.push({ face: F.length - 1, by, side: sg, ...(flap ? { flap: true } : {}) });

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
      for (const s of p.surfs) if (!s.open) {   // each surface its own: neighbours turn apart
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
      for (const [s, U] of mu[0]) for (let k = kh; k <= K; k++) {   // (open surfaces have none)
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
      if (s?.open) {   // the bay behind: only the fixed part and its rear spar
        for (let k = 0; k < kEnd; k++) {
          face([up[i][k], up[i][k + 1], up[i + 1][k + 1], up[i + 1][k]], UP);
          face([lo[i][k], lo[i][k + 1], lo[i + 1][k + 1], lo[i + 1][k]], DN);
        }
        face([up[i][kh], up[i + 1][kh], lo[i + 1][kh], lo[i][kh]], AFT);   // under the spoiler's hinge
        hidden([s.name], sg, true);
        continue;
      }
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
        hidden([s.name], sg);
        face([U0[kh], U1[kh], L1[kh], L0[kh]], FWD);   // the surface's nose
        hidden([s.name], sg);
      }
    }
    /* a section's aft part (hinge → TE) as a polygon, of fixed or moving vertices */
    const aftPoly = (U, L, i) => [...U[i].slice(kh), ...L[i].slice(kh, K).reverse()];
    const muAll = mu, mlAll = ml;
    for (const s of surf) {
      const i0 = S.findIndex(p => Math.abs(p.y - s.y0) < 1e-9), i1 = S.findIndex(p => Math.abs(p.y - s.y1) < 1e-9);
      /* this surface's moving vertices, station by station */
      if (s.open) {   // a bay's end: the fixed neighbour's face it uncovers (none between two)
        if (i0 > 0 && !stripOf(i0 - 1)?.open) { face(aftPoly(up, lo, i0), OUT); hidden([s.name], sg, true); }
        if (i1 < S.length - 1 && !stripOf(i1)?.open) { face(aftPoly(up, lo, i1), IN); hidden([s.name], sg, true); }
        continue;
      }
      const mu = S.map((_, i) => muAll[i].get(s)), ml = S.map((_, i) => mlAll[i].get(s));
      /* the ends: the surface's own cap, and the fixed neighbour's face it uncovers */
      if (i0 > 0) { face(aftPoly(mu, ml, i0), IN); hidden([s.name], sg); face(aftPoly(up, lo, i0), OUT); hidden([s.name], sg); }
      if (i1 < S.length - 1) { face(aftPoly(mu, ml, i1), OUT); hidden([s.name], sg); face(aftPoly(up, lo, i1), IN); hidden([s.name], sg); }
      /* the hinge: its axis at mid-thickness through the end stations, oriented so a
         positive turn moves the trailing edge down; the vertices that turn */
      const mid = i => V[mu[i][kh]].map((v, n) => (v + V[ml[i][kh]][n]) / 2);
      let a = mid(i0), b = mid(i1);
      const idx = [];
      for (let i = i0; i <= i1; i++) for (let k = kh; k <= K; k++) { idx.push(mu[i][k]); if (k < K) idx.push(ml[i][k]); }
      const te = V[mu[(i0 + i1) >> 1][K]];
      if (rotate(te, a, b, 0.1)[TI] > te[TI]) [a, b] = [b, a];
      const rim = { up: [mu[i0][kh], mu[i0][K], mu[i1][K], mu[i1][kh]], lo: [ml[i0][kh], ml[i0][K], ml[i1][K], ml[i1][kh]] };
      /* its chord: hinge → TE, the mean of its ends (a flap's slide is a fraction of it) */
      const chord = (Math.abs(V[mu[i0][kh]][0] - V[mu[i0][K]][0]) + Math.abs(V[mu[i1][kh]][0] - V[mu[i1][K]][0])) / 2;
      hinges.push({ name: s.name, ...(s.kind ? { kind: s.kind } : {}), side: sg, a, b, idx, rim, chord });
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
    const teAt = i => (S[i].surf && !S[i].surf.open ? mu[i].get(S[i].surf)[K] : up[i][K]);
    for (let i = 0; i < n; i++) {
      const s = stripOf(i);
      E.push([up[i][0], up[i + 1][0]]);
      if (!s?.open) E.push(s ? [mu[i].get(s)[K], mu[i + 1].get(s)[K]] : [teAt(i), teAt(i + 1)]);   // the bay draws its own TE
    }
    if (bayFlaps.length) flapBay({ sg, V, E, F, face, hinges, covered, at, st0, bayFlaps, spoilers, fairings: spec.fairings ?? [], fine, col });
    for (let k = 0; k < K; k++) E.push([up[n][k], up[n][k + 1]], [lo[n][k], lo[n][k + 1]]);
    outline.push({ side: sg, rootLE: V[up[0][0]], rootTE: V[up[0][K]], tipLE: V[up[n][0]], tipTE: V[up[n][K]],
      root: { up: up[0].map(i => V[i].slice()), lo: lo[0].map(i => V[i].slice()) } });
  }
  return { V, F, FC, E, hinges, outline, covered };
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

/* Move a rigid piece: shifted by `shift` (NM, [x, y, z]; none: no shift), then turned by
   angle (rad, + = trailing edge down) about the hinge's axis shifted with it — from the
   rest positions `src`; `off` as deflect()'s. */
export function pose(verts, hinge, angle, shift = null, src = verts, off = 0) {
  if (!angle && !shift) return;
  const mv = shift ? p => [p[0] + shift[0], p[1] + shift[1], p[2] + shift[2]] : p => p;
  const a = mv(hinge.a), b = mv(hinge.b);
  for (const i of hinge.idx) verts[i + off] = angle ? rotate(mv(src[i + off]), a, b, angle) : mv(src[i + off]);
}

/* A flap at its travel t ({ deg, travel } — display/wing-planform.js flapTravel): turned
   by deg about its axis (its seam, its pivots' line, or its nose on a track), a track
   flap first run along the track by travel × its chord. */
export function moveFlap(verts, hinge, t, src = verts, off = 0) {
  const shift = hinge.track && t.travel ? hinge.track.map(v => v * t.travel * hinge.chord) : null;
  pose(verts, hinge, (t.deg ?? 0) * Math.PI / 180, shift, src, off);
}

/* The flap bay of one side (horizontal surfaces, cant 0 in the bay): the spoiler panels
   (upper-skin wedges, hinge → TE, hinged at the foot of their front), the cove lips
   under them (the lower skin from the spoiler hinge to just aft of the flap's nose, a
   thin plate) and the flaps (closed aerofoils, nose → TE: the wing's upper skin where
   seen, under the spoiler just below its underside, a rounded nose, the wing's lower
   skin from the lip back). Every piece is lofted through its own stations (its ends,
   the wing stations and spoiler cuts between) and capped. */
function flapBay({ sg, V, E, F, face, hinges, covered, at, st0, bayFlaps, spoilers, fairings, fine, col }) {
  const sp = [...spoilers].sort((a, b) => a.from - b.from);
  const lin = (s, k, y) => s[k][0] + (y - s.from) / (s.to - s.from) * (s[k][1] - s[k][0]);
  /* the panel over y (y clamped into the bay) and its hinge / TE fractions there */
  const panelAt = y => sp.find(s => y >= s.from - 1e-12 && y <= s.to + 1e-12) ?? (y < sp[0].from ? sp[0] : sp.at(-1));
  const cover = (y, s = panelAt(y)) => {
    const yc = Math.max(s.from, Math.min(s.to, y));
    return { fA: lin(s, 'hinge', yc), fB: lin(s, 'te', yc) };
  };
  /* the section at y: x, upper and lower skin heights at chord fraction f */
  const sec = y => {
    const p = at(y), c = p.le - p.te;
    return { p, c, X: f => p.le - f * c, Zu: f => p.z + halfT(f, p.t), Zl: f => p.z - halfT(f, p.t) };
  };
  const P3 = (x, y, z) => [x, sg * y, z];
  const dS = (q, fA) => 0.4 * halfT(fA, q.p.t);   // a spoiler's thickness at its hinge
  const noseOf = (fl, y) => {
    const { fA, fB } = cover(y);
    return Math.min(fB - 0.02, Math.max(1 - fl.chord, fA + (fl.noseBehind ?? 0)));
  };
  const lipOf = (fl, y) => { const { fA } = cover(y), fN = noseOf(fl, y); return fN + Math.min(0.15 * (1 - fN), 0.5 * (fN - fA)); };
  const flapAt = y => bayFlaps.find(f => y >= f.from - 1e-12 && y <= f.to + 1e-12) ?? bayFlaps[0];
  const stationsIn = (y0, y1, extra = []) => [...new Set([y0, y1, ...st0.map(s => s.y), ...extra].filter(y => y >= y0 - 1e-12 && y <= y1 + 1e-12)
    .map(y => +y.toFixed(12)))].sort((a, b) => a - b);
  const samp = (n, a, b) => Array.from({ length: n }, (_, i) => a + (b - a) * i / (n - 1));

  /* loft closed loops (same length) through stations; caps facing in / out along the span.
     hide(i, k, k1) → the spoiler panels whose closing covers the face between loop points
     k → k1 of strips i → i+1 (with the flap retracted), or null: a face seen only when the
     bay opens (covered, docs/architecture.md) */
  const loft = (loops, hide = null) => {
    const idx = loops.map(L => L.map(p => (V.push(p), V.length - 1)));
    const cen = L => L.reduce((q, i) => q.map((v, n) => v + V[i][n] / L.length), [0, 0, 0]);
    for (let i = 0; i < idx.length - 1; i++) {
      const A = idx[i], B = idx[i + 1], c = cen(A).map((v, n) => (v + cen(B)[n]) / 2);
      for (let k = 0; k < A.length; k++) {
        const k1 = (k + 1) % A.length, q = [A[k], A[k1], B[k1], B[k]];
        const m = q.reduce((s, j) => s.map((v, n) => v + V[j][n] / 4), [0, 0, 0]);
        face(q, m.map((v, n) => v - c[n]));
        const by = hide?.(i, k, k1);
        if (by) covered.push({ face: F.length - 1, by, side: sg, flap: true });
      }
    }
    face(idx[0], [0, -sg, 0]); face(idx.at(-1), [0, sg, 0]);
    return idx;
  };
  /* orient an axis so a positive turn moves `te` down */
  const orient = (a, b, te) => (rotate(te, a, b, 0.1)[2] > te[2] ? [b, a] : [a, b]);
  const nU = fine ? 5 : 3;

  /* the spoilers */
  for (const [pi, s] of sp.entries()) {
    const ys = stationsIn(s.from, s.to);
    const loops = ys.map(y => {
      const q = sec(y), { fA, fB } = cover(y, s), d = dS(q, fA);
      const us = samp(nU, 0, 1);
      const upper = us.map(u => { const f = fA + u * (fB - fA); return P3(q.X(f), y, q.Zu(f)); });
      const lower = us.slice(0, -1).map(u => { const f = fA + u * (fB - fA); return P3(q.X(f), y, q.Zu(f) - d * (1 - u)); }).reverse();
      return [...upper, ...lower];
    });
    /* its underside (and hinge face): under it, the flap — seen when it stands up or the flap runs out */
    const idx = loft(loops, (i, k, k1) => (k >= nU || k1 >= nU ? [s.name] : null));
    for (let i = 0; i < idx.length - 1; i++) E.push([idx[i][0], idx[i + 1][0]], [idx[i][nU - 1], idx[i + 1][nU - 1]]);
    for (const L of [idx[0], idx.at(-1)]) for (let k = 0; k < nU - 1; k++) E.push([L[k], L[k + 1]]);
    const foot = L => V[L.at(-1)];   // the lower face's front: the hinge
    const [a, b] = orient(foot(idx[0]), foot(idx.at(-1)), V[idx[idx.length >> 1][nU - 1]]);
    const chord = ys.reduce((q, y) => { const qq = sec(y), { fA, fB } = cover(y, s); return q + (fB - fA) * qq.c; }, 0) / ys.length;
    hinges.push({ name: s.name, kind: 'spoiler', panel: pi + 1, side: sg, a, b, idx: idx.flat(), chord });
  }

  /* the cove lips: under the whole bay */
  {
    const y0 = sp[0].from, y1 = sp.at(-1).to;
    const ys = stationsIn(y0, y1, sp.map(s => s.to));
    const loops = ys.map(y => {
      const q = sec(y), fl = flapAt(y), { fA } = cover(y), fL = lipOf(fl, y), d = dS(q, fA);
      const vs = samp(fine ? 3 : 2, fA, fL);
      return [...vs.map(f => P3(q.X(f), y, q.Zl(f))), ...vs.slice().reverse().map(f => P3(q.X(f), y, q.Zl(f) + d))];
    });
    /* all but its underside (the wing's lower skin) lies under the flap's nose and the spoilers */
    const m = fine ? 3 : 2;
    loft(loops, (i, k, k1) => (k < m && k1 < m && k1 > k ? null : [panelAt((ys[i] + ys[i + 1]) / 2).name]));
  }

  /* the flaps */
  for (const fl of bayFlaps) {
    const ys = stationsIn(fl.from, fl.to, sp.map(s => s.to));
    const nV = fine ? 5 : 3, nH = fine ? 3 : 1, nL = fine ? 4 : 2;
    const loops = ys.map(y => {
      const q = sec(y), { fA, fB } = cover(y), d = dS(q, fA) + 0.04 * q.p.t, fN = noseOf(fl, y), fL = lipOf(fl, y);
      const under = f => q.Zu(f) - d * (1 - (f - fA) / (fB - fA));   // just below the spoiler's underside
      const L = [P3(q.X(1), y, q.p.z)];                                      // the TE
      for (const f of samp(nV, 1, fB).slice(1)) L.push(P3(q.X(f), y, q.Zu(f)));   // the upper skin, seen
      for (const f of samp(nH + 2, fB, fN).slice(1, -1)) L.push(P3(q.X(f), y, under(f)));   // under the spoiler
      const zt = under(fN), zb = q.Zl(fL);
      if (fine) L.push(P3(q.X(fN + 0.25 * (fL - fN)), y, zt - 0.15 * (zt - zb)));
      L.push(P3(q.X(fN), y, (zt + zb) / 2));                                // the nose
      if (fine) L.push(P3(q.X(fN + 0.4 * (fL - fN)), y, zb + 0.12 * (zt - zb)));
      for (const f of samp(nL + 1, fL, 1).slice(0, -1)) L.push(P3(q.X(f), y, q.Zl(f)));   // the lower skin
      return L;
    });
    /* from the spoilers' trailing edge (point nV − 1) under them, round the nose, to the cove's
       lip (the first lower-skin point): covered while the flap is in and the panel above down */
    const iL = loops[0].length - nL;
    const idx = loft(loops, (i, k, k1) => (k >= nV - 1 && k1 <= iL && k1 > k ? [panelAt((ys[i] + ys[i + 1]) / 2).name] : null));
    for (let i = 0; i < idx.length - 1; i++) E.push([idx[i][0], idx[i + 1][0]]);   // the TE
    for (const L of [idx[0], idx.at(-1)]) for (let k = 0; k < nV - 1; k++) E.push([L[k], L[k + 1]]);
    const chord = ys.reduce((q, y) => q + (1 - noseOf(fl, y)) * sec(y).c, 0) / ys.length;
    const te = V[idx[idx.length >> 1][0]];
    const m = fl.motion ?? { type: 'hinge' };
    /* the axis: the seam (hinge), the pivots' line (pivot), the nose line (track) */
    const seamAt = y => { const q = sec(y), f = lin(fl, 'hinge', y); return P3(q.X(f), y, q.Zu(f)); };
    let a, b, pivots, track;
    if (m.type === 'pivot') {
      pivots = fairings.filter(f => f.y >= fl.from && f.y <= fl.to).map(f => {
        const q = sec(f.y), x = q.X(1) + m.ahead * q.c;
        let z = q.p.z - m.below * q.c, clamped = false;
        /* kept inside the pod: at least a tenth of its depth above its bottom */
        const R = f.rings;
        let j = 0; while (j < R.length - 2 && R[j + 1].x > x) j++;
        const r0 = R[j], r1 = R[j + 1], u = Math.max(0, Math.min(1, (x - r0.x) / (r1.x - r0.x)));
        const top = r0.top + u * (r1.top - r0.top), bot = r0.bot + u * (r1.bot - r0.bot), zMin = bot + 0.1 * (top - bot);
        if (z < zMin) { z = zMin; clamped = true; }
        return { y: f.y, p: P3(x, f.y, z), clamped };
      });
      if (pivots.length >= 2) { a = pivots[0].p; b = pivots.at(-1).p; }
      else if (pivots.length === 1) { const d = seamAt(fl.to).map((v, n) => v - seamAt(fl.from)[n]); a = pivots[0].p; b = a.map((v, n) => v + d[n]); }
    }
    if (m.type === 'track') {
      const noseP = y => { const q = sec(y), fN = noseOf(fl, y); return P3(q.X(fN), y, q.p.z); };
      a = noseP(fl.from); b = noseP(fl.to);
      const dr = (m.dir ?? 0) * Math.PI / 180;
      track = [-Math.cos(dr), 0, -Math.sin(dr)];   // aft, and down by dir to the chord
    }
    if (!a) { a = seamAt(fl.from); b = seamAt(fl.to); }
    [a, b] = orient(a, b, te);
    hinges.push({ name: fl.name, kind: 'flap', side: sg, a, b, idx: idx.flat(), chord, motion: m,
      ...(pivots ? { pivots } : {}), ...(track ? { track } : {}), ...(fl.deg ? { deg: fl.deg } : {}) });
  }
}
