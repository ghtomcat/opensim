/* ═══════════════════════════════════════════════════════════════
   OpenSim — display/outside-gear-mesh.js
   The airliners' landing gear as a mesh — vertices and faces in the
   builder's frame (NM, [vF fwd, y right, z up], like outside-wb.js),
   each face with its own colour — for a renderer that draws meshes
   (the WebGL view). The canvas draws the same gear itself, animated,
   in outside-gear-draw.js; this is the extended pose only.

   From the aircraft's `gear` block, placed as the canvas places it:
   the nose leg hangs from the bottom of the fuselage at gear.nose.x,
   each main leg from the belly's lower surface (the belly fairing
   where there is one) at gear.main.x, ±gear.main.y; a leg is `len`
   long, the axle at its foot. A leg: dark upper cylinder, collar,
   polished piston. A main leg carries `axles` axles (a bogie,
   axleSpacing apart) of two tyres each (wheelSpacing apart).
   ═══════════════════════════════════════════════════════════════ */

const TYRE = [40, 45, 55], HUB = [176, 183, 196];
const STRUT = [70, 80, 96], PISTON = [200, 212, 226], COLLAR = [50, 58, 72];

/** The lower surface of the body at station x, lateral y (NM): the fuselage circle,
    or the belly fairing's super-ellipse where x is inside it — as the canvas's gear
    (outside-gear-draw.js, _bodyLowerZ) takes it. */
export function bodyLowerZ(ac, r, x, y) {
  let z = -Math.sqrt(Math.max(0, r * r - y * y));
  const bf = ac?.bellyFairing;
  if (bf && bf.fromX != null && x <= bf.fromX && x >= bf.toX) {
    const prog = (bf.fromX - x) / (bf.fromX - bf.toX), ramp = 0.26;
    let t = prog < ramp ? prog / ramp : prog > 1 - ramp ? (1 - prog) / ramp : 1;
    t = t < 1 ? t * t * (3 - 2 * t) : 1;
    const maxHW = bf.maxWidth ?? r, depth = bf.maxDepth ?? 0;
    const halfW = r + t * (maxHW - r);
    const ztop = r * (1 - 0.78 * t), zbot = -(r + t * depth);
    const Vz = (ztop - zbot) * 0.5, czf = (ztop + zbot) * 0.5, nExp = 2 + t * 1.1;
    const yn = Math.min(1, Math.abs(y) / halfW);
    const zf = czf - Vz * Math.pow(Math.max(0, 1 - Math.pow(yn, nExp)), 1 / nExp);
    if (zf < z) z = zf;
  }
  return z;
}

/** The gear, extended: { V_, F_, COL_ (an [r, g, b] per face), wheels: [{ c, r }] } —
    or null for an aircraft whose gear is not the procedural airliner gear (fixed gear,
    or tyres at model vertices). `r` is the fuselage radius (the builder's geo.r). */
export function buildGearMesh(ac, r, { sides = 16 } = {}) {
  const g = ac?.gear ?? {};
  if (g.fixed || g.tires) return null;
  const V_ = [], F_ = [], COL_ = [], wheels = [];
  const add = p => (V_.push(p), V_.length - 1);
  const face = (idx, col) => { F_.push(idx); COL_.push(col); };
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const nrm = a => { const m = Math.hypot(...a) || 1; return a.map(c => c / m); };
  /* Two unit vectors across an axis */
  const frame = ax => { const a = nrm(ax), t = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u = nrm(crs(a, t)); return [a, u, crs(a, u)]; };
  const ring = (c, ax, rad, n) => { const [, u, v] = frame(ax);
    return Array.from({ length: n }, (_, k) => { const t = k / n * 2 * Math.PI, cu = Math.cos(t) * rad, sv = Math.sin(t) * rad;
      return add([c[0] + u[0] * cu + v[0] * sv, c[1] + u[1] * cu + v[1] * sv, c[2] + u[2] * cu + v[2] * sv]); }); };
  /* A tube from p0 to p1, closed at both ends */
  const tube = (p0, p1, r0, r1, col, n = 10) => {
    const ax = sub(p1, p0), A = ring(p0, ax, r0, n), B = ring(p1, ax, r1, n);
    for (let k = 0; k < n; k++) { const j = (k + 1) % n; face([A[k], A[j], B[j], B[k]], col); }
    face([...A].reverse(), col); face(B, col);
  };
  /* A tyre centred at c on axle ax: tread (shoulder → crown → shoulder), sidewalls, hubs —
     the canvas's tyre (pushTire), hw its half-width */
  const tyre = (c, ax, tR, hubR, hw) => {
    const a = nrm(ax), at = d => [c[0] + a[0] * d, c[1] + a[1] * d, c[2] + a[2] * d];
    const n = sides, rS = tR * 0.86, hR = hubR ?? tR * 0.20;
    const rO = ring(at(hw), a, rS, n), rM = ring(c, a, tR, n), rI = ring(at(-hw), a, rS, n);
    const hO = ring(at(hw), a, hR, n), hI = ring(at(-hw), a, hR, n);
    const cO = add(at(hw)), cI = add(at(-hw));
    for (let k = 0; k < n; k++) { const j = (k + 1) % n;
      face([rO[k], rO[j], rM[j], rM[k]], TYRE); face([rM[k], rM[j], rI[j], rI[k]], TYRE);
      face([hO[k], hO[j], rO[j], rO[k]], TYRE); face([hI[k], rI[k], rI[j], hI[j]], TYRE);
      face([cO, hO[j], hO[k]], HUB); face([cI, hI[k], hI[j]], HUB); }
    wheels.push({ c, r: tR });
  };
  /* A leg from top down to the axle at foot: upper cylinder to 3/4, collar, piston */
  const leg = (top, foot, rU) => {
    const at = f => top.map((v, i) => v + (foot[i] - v) * f);
    tube(top, at(0.75), rU, rU, STRUT);
    tube(at(0.67), at(0.75), rU * 1.41, rU * 1.41, COLLAR);
    tube(at(0.75), foot, rU * 0.676, rU * 0.676, PISTON);
  };
  /* Two tyres across an axle at c (the axle along y), and the axle between them */
  const pair = (c, tR, hubR, lay) => {
    const hw = lay.width != null ? lay.width / 2 : tR * 0.40, h = lay.spacing != null ? lay.spacing / 2 : tR * 0.55;
    tyre([c[0], c[1] + h, c[2]], [0, 1, 0], tR, hubR, hw);
    tyre([c[0], c[1] - h, c[2]], [0, 1, 0], tR, hubR, hw);
    tube([c[0], c[1] - h + hw, c[2]], [c[0], c[1] + h - hw, c[2]], tR * 0.16, tR * 0.16, STRUT, 8);
  };

  /* the defaults are the canvas's (outside-gear-draw.js) */
  const nx = g.nose?.x ?? 0.009, nl = g.nose?.len ?? 0.0022, nTR = g.nose?.tireR ?? r * 0.12;
  const mx = g.main?.x ?? -0.001, my = g.main?.y ?? 0.0020, ml = g.main?.len ?? 0.0032, mTR = g.main?.tireR ?? r * 0.16;
  const axles = g.main?.axles ?? (g.main?.type === 'bogie' ? 2 : 1);
  const pitch = g.main?.axleSpacing ?? mTR * 1.7;
  const rU = g.main?.strutR ?? mTR * 0.266, rN = g.nose?.strutR ?? nTR * 0.18;

  const nTop = [nx, 0, -r], nFoot = [nx, 0, -r - nl];
  leg(nTop, nFoot, rN);
  pair(nFoot, nTR, g.nose?.hubR, { spacing: g.nose?.wheelSpacing, width: g.nose?.tireW });

  for (const s of [1, -1]) {
    const top = [mx, s * my, bodyLowerZ(ac, r, mx, s * my)], foot = [mx, s * my, top[2] - ml];
    leg(top, foot, rU);
    const lay = { spacing: g.main?.wheelSpacing, width: g.main?.tireW };
    for (let k = 0; k < axles; k++) pair([foot[0] + (k - (axles - 1) / 2) * pitch, foot[1], foot[2]], mTR, g.main?.hubR, lay);
    if (axles > 1)                                                        // the bogie beam, axle to axle
      tube([foot[0] + (axles - 1) / 2 * pitch, foot[1], foot[2]], [foot[0] - (axles - 1) / 2 * pitch, foot[1], foot[2]], rU * 0.6, rU * 0.6, STRUT);
  }
  return { V_, F_, COL_, wheels };
}
