/* OpenSim — display/belly-fairing.js
   The belly fairing as part of the fuselage (docs/architecture.md §3.4, "The belly fairing
   is part of the fuselage"). The data — bellyFairing { from, to, stations: [{ x, keel,
   width, wallZ, n }] }, metres, x from the nose, z from the fuselage axis — gives the
   bottom lobe; the join onto the fuselage is made here:

     the lobe  |y/width|^n + |(z − wallZ)/(keel − wallZ)|^n = 1, from the keel up to wallZ
     the blend from (width, wallZ) straight up to the fuselage point where its half-width
               equals the wall's (its widest point if the wall is wider), a cubic Hermite
               ending on the fuselage's own tangent

   The outline is a polyline [[y, z]] on the right side, keel → join, z rising. The
   builder (display/outside-wb.js) turns each station into a fuselage ring and moves the
   ring's vertices out to the outline where it lies outside the fuselage. Any length unit,
   as long as the station and the fuselage share it. */

/** The fairing's station at x (interpolated), or null where the fuselage is plain:
    outside the stations (between `from` and the first, the last and `to`, a plain ring). */
export function fairingAt(bf, x) {
  const S = bf?.stations;
  if (!S?.length || x < S[0].x || x > S.at(-1).x) return null;
  let i = 0; while (i < S.length - 2 && S[i + 1].x < x) i++;
  const a = S[i], b = S[Math.min(i + 1, S.length - 1)], t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
  const L = k => a[k] + t * (b[k] - a[k]);
  return { x, keel: L('keel'), width: L('width'), wallZ: L('wallZ'), n: L('n') };
}

/** The fuselage ellipse's half-width at height z (below its centre: rz the lower radius) */
const ellipseHW = (f, z) => { const u = (z - f.cz) / f.rz; return Math.abs(u) >= 1 ? 0 : f.ry * Math.sqrt(1 - u * u); };

/** The outline: lobe then blend, [[y, z]] keel → join. st a station, f the fuselage there
    { ry, rz, cz } (rz its lower radius), both in one unit. */
export function fairingOutline(st, f, { lobe = 24, blend = 12 } = {}) {
  const { keel, width: w, wallZ, n } = st, D = wallZ - keel, e = 2 / n;
  const P = [];
  for (let k = 0; k <= lobe; k++) {
    const phi = k / lobe * Math.PI / 2;
    P.push([w * Math.pow(Math.sin(phi), e), wallZ - D * Math.pow(Math.cos(phi), e)]);
  }
  /* the join: where the fuselage is as wide as the wall, its tangent there (going up) */
  let J, TJ;
  if (w >= f.ry) { J = [f.ry, f.cz]; TJ = [0, 1]; }
  else {
    const s = -Math.sqrt(1 - (w / f.ry) ** 2), c = w / f.ry;   // the ellipse's angle there: cos = w/ry, sin < 0
    J = [w, f.cz + f.rz * s];
    const ty = -f.ry * s, tz = f.rz * c, tl = Math.hypot(ty, tz); TJ = [ty / tl, tz / tl];
  }
  if (J[1] <= wallZ + 1e-9) return P;   // the lobe already reaches the fuselage: the union joins it
  const L = Math.hypot(J[0] - w, J[1] - wallZ), P0 = [w, wallZ], T0 = [0, L], T1 = [TJ[0] * L, TJ[1] * L];
  for (let k = 1; k <= blend; k++) {
    const t = k / blend, t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    P.push([0, 1].map(i => h00 * P0[i] + h10 * T0[i] + h01 * J[i] + h11 * T1[i]));
  }
  return P;
}

/** How far from the ring's centre (0, cz) the outline lies along the direction (dy, dz)
    (|dy| — the left side mirrors the right); 0 where the ray misses it. */
export function radiusAlong(P, cz, dy, dz) {
  const l = Math.hypot(dy, dz); if (!l) return 0;
  const uy = Math.abs(dy) / l, uz = dz / l;
  let best = 0;
  for (let i = 0; i < P.length - 1; i++) {
    const [ay, az] = P[i], [by, bz] = P[i + 1];
    /* centre + s·u = a + t·(b − a) */
    const ey = by - ay, ez = bz - az, det = uy * (-ez) - uz * (-ey);
    if (Math.abs(det) < 1e-15) continue;
    const ry = ay, rz = az - cz;
    const s = (ry * (-ez) - rz * (-ey)) / det, t = (uy * rz - uz * ry) / det;
    if (s > 0 && t >= -1e-9 && t <= 1 + 1e-9) best = Math.max(best, s);
  }
  return best;
}

/** The outline's half-width at height z (z rises along it), 0 outside its range */
export function halfWidthAt(P, z) {
  if (z < P[0][1] || z > P.at(-1)[1]) return 0;
  for (let i = 0; i < P.length - 1; i++) {
    const [ay, az] = P[i], [by, bz] = P[i + 1];
    if (z >= az && z <= bz) return bz === az ? Math.max(ay, by) : ay + (z - az) / (bz - az) * (by - ay);
  }
  return 0;
}

export { ellipseHW };

const M = 1852;   // metres per NM: the data is in metres, the body frame in NM

/** The outline at body station x (NM), in NM, or null where there is no fairing.
    bf the aircraft's bellyFairing (station form), tipX the nose's x (NM), fus the
    fuselage there in NM { ry, rz (lower radius), cz }. */
export function fairingOutlineNM(bf, tipX, x, fus) {
  const st = fairingAt(bf, (tipX - x) * M);
  if (!st) return null;
  const P = fairingOutline({ keel: st.keel, width: st.width, wallZ: st.wallZ, n: st.n },
    { ry: fus.ry * M, rz: fus.rz * M, cz: fus.cz * M });
  return P.map(([y, z]) => [y / M, z / M]);
}

/** The legacy lobe (fromX, toX, maxWidth, maxDepth — NM) at station x: its lower z at y, or null */
function legacyLowerZ(bf, r, x, y) {
  if (!(bf && bf.fromX != null && x <= bf.fromX && x >= bf.toX)) return null;
  const prog = (bf.fromX - x) / (bf.fromX - bf.toX), ramp = 0.26;
  let t = prog < ramp ? prog / ramp : prog > 1 - ramp ? (1 - prog) / ramp : 1;
  t = t < 1 ? t * t * (3 - 2 * t) : 1;
  const maxHW = bf.maxWidth ?? r, depth = bf.maxDepth ?? 0;
  const halfW = r + t * (maxHW - r);
  const ztop = r * (1 - 0.78 * t), zbot = -(r + t * depth);
  const Vz = (ztop - zbot) * 0.5, czf = (ztop + zbot) * 0.5, nExp = 2 + t * 1.1;
  const yn = Math.min(1, Math.abs(y) / halfW);
  return czf - Vz * Math.pow(Math.max(0, 1 - Math.pow(yn, nExp)), 1 / nExp);
}

/** The lower surface of the body at station x, lateral y (NM): the fuselage circle of
    radius r, or the belly fairing below it where x is inside it. The gear (its doors, its
    mesh, its height) sits on this. The legacy numbers (fromX, toX, maxWidth, maxDepth) win
    where they are given: outboard of the lobe they clamp to its middle height, which
    stands in for the wing's underside the main gear really hangs from — the A350 keeps
    them for the gear alone until the gear moves onto the wing (docs/issues.md). Otherwise
    the stations: the lobe, and its wall height outboard of it. */
/* The main leg's top (its trunnion) at (x, y): gear.main.trunnionZ where measured, else the
   lower skin there (the legacy seat). The leg's length runs from it to the axle. */
export function mainLegTopZ(ac, r, x, y) {
  return ac?.gear?.main?.trunnionZ ?? bodyLowerZ(ac, r, x, y);
}
export function bodyLowerZ(ac, r, x, y) {
  let z = -Math.sqrt(Math.max(0, r * r - y * y));
  const bf = ac?.bellyFairing;
  if (bf?.fromX != null) {
    const zf = legacyLowerZ(bf, r, x, y);
    if (zf != null && zf < z) z = zf;
  } else if (bf?.stations?.length) {
    const st = fairingAt(bf, ((ac.nose?.tipX ?? 0) - x) * M);
    if (st) {
      const u = Math.min(1, Math.abs(y) * M / st.width);
      const zf = (st.wallZ - (st.wallZ - st.keel) * Math.pow(1 - Math.pow(u, st.n), 1 / st.n)) / M;
      if (zf < z) z = zf;
    }
  }
  return z;
}

/** The fairing's widest half-width at station x (NM) — where the wing meets it — or null */
export function fairingHalfWidth(ac, x) {
  const bf = ac?.bellyFairing;
  if (bf?.maxWidth != null) return bf.maxWidth;
  if (bf?.stations?.length) { const st = fairingAt(bf, ((ac.nose?.tipX ?? 0) - x) * M); return st ? st.width / M : null; }
  return null;
}
