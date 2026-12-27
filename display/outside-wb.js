/* OpenSim — display/outside-wb.js
   Wide-body jet geometry (A220/A340/A350/B737/E190). */
import { fairingOutlineNM, radiusAlong, halfWidthAt } from './belly-fairing.js';
import { buildTube, buildWingSurface, computeFaceNormals } from './outside-shared.js';
import { buildLiftingSurface, rotate } from './lifting-surface.js';
import { wingPlanform } from './wing-planform.js';
import { nacelleLines, radiusAt } from './nacelle.js';

export const _r   = 0.0025;        // fuselage radius
export const _nr1 = _r * 0.3827;  // nose/tail ring radii (sin π/8, π/4, 3π/8)
export const _nr2 = _r * 0.7071;
export const _nr3 = _r * 0.9239;
export const _hs  = 0.0165;
export const _ey  = 0.0068;
export const _ez  = -0.0028;
export const _pz  = -0.0008;  // pylon top — wing underside at engine span station
export const _er  = 0.0013;
export const _e7  = _er  * 0.7071;
export const _efr = _er  * 1.20;   // fan cowl ring — 20% wider (turbofan bulge)
export const _ef7 = _efr * 0.7071;
export const _erc = 0.0008;
export const _e7c = _erc * 0.7071;
export const _wr  = _r * 0.7071;   // wing-root offset: on fuselage surface, lower-diagonal (45° from bottom)
export const _dh  = 0.0012;

/* ── Wing spec — defines planform, thickness, and surface-break fractions ──
   root/fuselage attachment position is NOT part of the spec (fuselage join is
   a separate element). All x values = body-frame forward (+x = nose).         */
export const _WB_WING_DEFAULT = {
  span:      0.0267,   // half-span (NM) — A330-style widebody, W/D ≈ 10.7
  rootLE:    0.005,
  rootTE:   -0.004,
  tipLE:    -0.0079,   // scaled to maintain 25.9° LE sweep
  tipTE:    -0.0103,   // maintains root taper ratio ~0.33
  dihedral:  0.0019,
  rootThick: 0.00090,
  tipThick:  0.00022,
  flapBreak: 0.60,
  flapHinge: 0.70,
};

/* ── Wide-body fallback profile — used for unknown aircraft IDs ────────────── */
export const _WB_NP = {
  default: {
    tipX: 0.021, tipCz: 0,
    noseRings: [
      { vF: 0.020, r: _nr1*0.55, col: 6 },
      { vF: 0.019, r: _nr1,      col: 0 },
      { vF: 0.017, r: _nr2,      col: 0 },
      { vF: 0.015, r: _nr3,      col: 5 },
      { vF: 0.013, r: _r,        col: 0 },
    ],
    windows: [
      [ 0.019,  0.0002,  0.0010],[ 0.015,  0.0004,  0.0020],
      [ 0.015,  0.0013,  0.0015],[ 0.019,  0.0007,  0.0007],
      [ 0.019, -0.0002,  0.0010],[ 0.015, -0.0004,  0.0020],
      [ 0.015, -0.0013,  0.0015],[ 0.019, -0.0007,  0.0007],
    ],
    wing: _WB_WING_DEFAULT,
  },
};

/* opts.cabinCuts: cut the cabin windows into the skin (the WebGL view); without it the
   windows are only located (geo.cabinWin) and the canvas draws them as 2D decals —
   a few hundred faces per side are too many for the canvas renderer.
   opts.fineSurfaces: more chord points on the lifting-surface builder's surfaces. */
export function _buildWB(np, opts = {}) {
  const N = 16, N4 = 4, N2 = 8, N3 = 12;
  const nNose  = np.noseRings.length;  // variable: 5 (default/a220/e190) or 7 (a350)
  /* Per-aircraft overrides fall back to module globals so existing profiles are unchanged */
  const tailX  = np.tailX ?? -0.021;
  const ts     = tailX / -0.021;
  /* the fin in the station form (vstab.stations) is built by the lifting-surface builder
     below; its root and tip stations stand in for the legacy fields (the placeholder
     vertices, the outline anchors b+8..11, the dorsal fillet) */
  const _vsSt   = (np.vstab?.stations?.length ?? 0) >= 2 ? np.vstab.stations : null;
  const _vsNew  = !!_vsSt;
  const vstabZ  = _vsNew ? _vsSt.at(-1).z : np.vstab?.tipZ ?? np.vstabZ  ?? 0.008;  // V-stab tip height (z, above fuselage centre)
  const hstabY  = np.hstabY  ?? 0.008;  // H-stab tip half-span (y, from fuselage centre)
  const r   = np.r   ?? _r;
  const nr2 = r * 0.7071;
  const nr3 = r * 0.9239;
  const wr  = r * 0.7071;
  /* V-stab chord stations (x), root/tip × LE/hinge/TE. Absolute from np.vstab (data-
     driven from the DWG), else the legacy tail-relative defaults so other aircraft are
     unchanged. Used by the base quad, the airfoil surface, and the LE nose alike. */
  const _vs   = _vsNew ? (() => {
    const r0 = _vsSt[0], r1 = _vsSt.at(-1), h = np.vstab.surfaces?.[0]?.hinge ?? [0.7, 0.7];
    return { rootLE: r0.le, rootTE: r0.te, rootHinge: r0.le - h[0] * (r0.le - r0.te),
             tipLE: r1.le, tipTE: r1.te, tipHinge: r1.le - h[1] * (r1.le - r1.te) };
  })() : np.vstab;
  const _vsRL = _vs?.rootLE    ?? -0.013*ts;
  const _vsRH = _vs?.rootHinge ?? -0.017*ts;
  const _vsRT = _vs?.rootTE    ?? -0.019*ts;
  const _vsTL = _vs?.tipLE     ?? (np.vstabTipLE ?? -0.016)*ts;
  const _vsTH = _vs?.tipHinge  ?? -0.019*ts;
  const _vsTT = _vs?.tipTE     ?? tailX;
  /* Aft fuselage: measured rings (geometry.tailRings — every ring aft of the nose rings,
     e.g. from the DWG-derived GLB via scripts/glb-fuselage-rings.mjs) or, without them,
     the five legacy rings stretched to tailX. With data rings the fin and stabiliser
     roots sit on the measured fuselage (_fusAt); without, on the legacy full radius r. */
  const _tailData = Array.isArray(np.tailRings) && np.tailRings.length > 0;
  const _tailRings0 = _tailData ? np.tailRings : [
    { vF:        0.001, r: r,    col: 0 },              // ring nNose+0: wing-stn (fixed)
    { vF: -0.010 * ts,  r: r,    col: 0 },              // ring nNose+1: rear
    { vF: -0.014 * ts,  ry: r, rz: r*0.88, col: 0, cz: r*0.12 }, // ring nNose+2: full width, belly rises
    { vF: -0.017 * ts,  ry: r, rz: r*0.65,         cz: r*0.35 }, // ring nNose+3: full width, belly rises
    { vF: -0.0205 * ts, ry: r*0.28, rz: r*0.22, cz: r*0.70 }, // ring nNose+4: APU exhaust, belly risen
  ];
  /* The belly fairing in the station form is part of the fuselage (docs/architecture.md
     §3.4): a ring at each station — and a plain one at `from` and `to` — carrying the
     fuselage's ellipse there (so _fusAt, the windows and doors read the plain fuselage)
     plus `bfLine`, the fairing's outline; after the tube is built, each such ring's
     vertices move out to the outline where it lies outside the fuselage. */
  const _bf = np.bellyFairing?.stations?.length >= 2 ? np.bellyFairing : null;
  const tailRings = _bf ? (() => {
    const R0 = _tailRings0, M = 1852;
    const at = vF => {   // the plain fuselage ring at vF, interpolated between the data rings
      for (let i = 0; i < R0.length - 1; i++) {
        const a = R0[i], c = R0[i + 1];
        if (vF <= a.vF && vF >= c.vF) {
          const t = (a.vF - vF) / Math.max(a.vF - c.vF, 1e-12), L = (u, v) => u + (v - u) * t;
          const ry = L(a.ry ?? a.r, c.ry ?? c.r), rz = L(a.rz ?? a.r, c.rz ?? c.r);
          return { vF, ry, rz, rzTop: L(a.rzTop ?? a.rz ?? a.r, c.rzTop ?? c.rz ?? c.r), cz: L(a.cz ?? 0, c.cz ?? 0), col: a.col ?? 0 };
        }
      }
      return null;
    };
    const xs = [_bf.from, ..._bf.stations.map(st => st.x), _bf.to].filter(x => x != null);
    const add = xs.map(x => {
      const g = at(np.tipX - x / M);
      if (g && x !== _bf.from && x !== _bf.to) g.bfLine = fairingOutlineNM(_bf, np.tipX, g.vF, g);
      return g;
    }).filter(Boolean);
    return [...R0, ...add].sort((a, b) => b.vF - a.vF);
  })() : _tailRings0;
  const _allRings = [...np.noseRings, ...tailRings];   // nose → tail, vF decreasing
  /* The fuselage at station x, interpolated between rings: half-width, centre, top */
  const _ringP = g => ({ ry: g.ry ?? g.r, cz: g.cz ?? 0, top: (g.cz ?? 0) + (g.rzTop ?? g.rz ?? g.r), bot: (g.cz ?? 0) - (g.rz ?? g.r) });
  const _fusAt = x => {
    const R = _allRings;
    if (x >= R[0].vF) return _ringP(R[0]);
    for (let i = 0; i < R.length - 1; i++) {
      if (x <= R[i].vF && x >= R[i + 1].vF) {
        const a = _ringP(R[i]), c = _ringP(R[i + 1]);
        const t = (R[i].vF - x) / Math.max(R[i].vF - R[i + 1].vF, 1e-12);
        return { ry: a.ry + (c.ry - a.ry) * t, cz: a.cz + (c.cz - a.cz) * t, top: a.top + (c.top - a.top) * t, bot: a.bot + (c.bot - a.bot) * t };
      }
    }
    return _ringP(R[R.length - 1]);
  };
  /* Index of the ring nearest station x (wireframe joins only) */
  const _ringNear = x => _allRings.reduce((bi, g, i) => Math.abs(g.vF - x) < Math.abs(_allRings[bi].vF - x) ? i : bi, 0);
  /* Fin root height on the fuselage: its top at the root LE / hinge / TE stations */
  const _vsZL = _tailData ? _fusAt(_vsRL).top : r;
  const _vsZH = _tailData ? _fusAt(_vsRH).top : r;
  const _vsZT = _tailData ? _fusAt(_vsRT).top : r;
  /* Wing vertical position: by default the root lower surface sits on the 45°
     lower-diagonal (z = -wr). `wing.rootZ` overrides it (lower-surface z, from the
     DWG); the whole wing — break, tip, spoilers (via WV), pylons — shifts with it. */
  const wzShift = (np.wing?.rootZ ?? -wr) + wr;
  const ey  = np.ey  ?? _ey;
  let   ez  = np.ez  ?? _ez;
  /* a nacelle as a measured profile (engine.nacelle, display/nacelle.js): the five rings below
     are derived from it (the paintovers and the pylon read them); its lathe is the visible skin */
  const _nac = np.nacelle ? nacelleLines(np.nacelle) : null;
  const er  = _nac ? _nac.rings.r[0] : np.er ?? _er;
  const efr = _nac ? _nac.rings.r[1] : er * (np.fanCowlRatio ?? 1.20);   // fan-cowl bulge ratio (GE90 fat ~1.28, CFM56 lean ~1.15)
  const ef7 = efr * 0.7071;
  const e7  = er  * 0.7071;
  const erc = _nac ? _nac.rings.r[4] : np.erc ?? _erc;
  const e7c = erc * 0.7071;
  const pz  = (np.pz  ?? _pz) + wzShift;   // pylon top follows the wing underside

  /* Engine X offset — shifts all ring positions with wing rootLE (default rootLE=0.005 → exOff=0) */
  const exOff = (np.wing?.rootLE ?? 0.005) - 0.005;
  const eLen = np.eLen ?? 1.0;  // nacelle length scale (1.0 = default; shorter engines < 1.0)
  /* Nacelle profile — x-offsets (×eLen) from the intake for [fanCowl, TR-fwd, TR-aft,
     nozzle]. The nozzle offset (last) sets how far the core sticks out aft: a GE90
     has a long, tapered, visible nozzle; a CFM56 ends bluntly (nozzle near TR-aft). */
  const _nprof = np.nacelleProfile ?? [0.004, 0.006, 0.007, 0.008];
  const eA = np.engineX ?? (0.005 + exOff);   // intake ring face (wing rootLE, or explicit engineX)
  const _nx = _nac ? _nac.rings.x.slice(1) : _nprof.map(o => o * eLen);
  const eB = eA - _nx[0];  // fan cowl ring
  const eC = eA - _nx[1];  // TR forward ring / pylon aft
  const eD = eA - _nx[2];  // TR aft ring
  const eE = eA - _nx[3];  // nozzle ring
  const ePF = eA - 0.002 * eLen;     // pylon fwd attach
  const _rBody = np.nacelleBody ?? er;                 // body rings eC/eD radius (fat fan cowl on the 737)
  const _rC = _nac ? _nac.rings.r[2] : _rBody, _rD = _nac ? _nac.rings.r[3] : _rBody;
  const _flat  = np.nacelleFlatBottom ?? [0,0,0,0,0];  // per-ring flat-bottom amount [eA..eE], model units

  /* Derive all wing constants from the per-aircraft wing spec. A wing in the station
     form (wing.stations) is built by the lifting-surface builder below; the legacy
     fields it stands in for (display/wing-planform.js) place the legacy wing's vertices,
     kept as placeholders so every later index holds */
  const _wPl = wingPlanform(np.wing);
  const w    = _wPl ? { ...np.wing, ..._wPl.legacy(wr) } : np.wing;
  const hs   = w.span,     dh  = w.dihedral;
  const wtr  = w.rootThick, wtt = w.tipThick;
  const rLE  = w.rootLE,   rTE = w.rootTE;
  const tLE  = w.tipLE,    tTE = w.tipTE;
  const fb   = w.flapBreak, fh  = w.flapHinge;
  const wh   = wr + (hs - wr) * fb;             // Y at span-break station
  const wxhL = rLE + fb * (tLE - rLE);          // LE x at span-break
  const wxhT = rTE + fb * (tTE - rTE);          // TE x at span-break
  const wzh  = -wr + fb * (dh + wr);            // lower-surface z at span-break
  const wth  = wtr + fb * (wtt - wtr);          // thickness at span-break
  /* Engine vertical position: if `engineTopGap` (nacelle top below the wing
     underside, model units) is given, derive ez from the wing so the gap stays
     true as the wing moves; otherwise keep the literal engineZ. */
  if (np.engineTopGap != null || np.cowlTopToWingTop != null) {
    const _z0 = -wr + wzShift, _zB = wzh + wzShift, _zT = dh + wzShift;
    const _wczEy = ey <= wh
      ? _z0 + (ey - wr) / Math.max(wh - wr, 1e-9) * (_zB - _z0)
      : _zB + (ey - wh) / Math.max(hs - wh, 1e-9) * (_zT - _zB);
    if (np.cowlTopToWingTop != null) {
      // 737-style: fan-cowl top sits `gap` below the wing UPPER surface (lower + thickness at ey)
      const _thEy = ey <= wh
        ? wtr + (ey - wr) / Math.max(wh - wr, 1e-9) * (wth - wtr)
        : wth + (ey - wh) / Math.max(hs - wh, 1e-9) * (wtt - wth);
      ez = (_wczEy + _thEy) - np.cowlTopToWingTop - efr;
    } else {
      ez = _wczEy - np.engineTopGap - er;   // nacelle top below the wing underside
    }
  }
  const wfxR = rLE + fh * (rTE - rLE);          // x at root flap-hinge line
  const wfxH = wxhL + fh * (wxhT - wxhL);       // x at span-break flap-hinge
  const r_rt = -(rTE - wfxR);                   // root: dist from flap-hinge to TE
  const r_hs = -(wxhT - wfxH);                  // span-break: dist from flap-hinge to TE

  /* Derive aileron hinge positions and r_ail from buildWingSurface */
  const _ws = buildWingSurface({
    root: { y: wr,  z: -wr + wzShift, LE: rLE, TE: rTE, thick: wtr },
    brk:  { y: wh,  z: wzh + wzShift, LE: wxhL, TE: wxhT, thick: wth },
    tip:  { y: hs,  z: dh  + wzShift, LE: tLE,  TE: tTE,  thick: wtt },
    flapHinge: fh,
    ailHinge: 0.70,
  });
  const WV = _ws.verts;
  const r_ail = _ws.anim.r_ail;

  /* Winglet geometry — auto-derives X from tipLE/tipTE, height from winglet type.
     An explicit wingletGeom {lengthMM, cantDeg (from vertical), tipChordMM} from the DWG
     overrides the preset: the tip cants out+up by length·sin/cos, and the LE sweep is set
     so the winglet tip chord matches (TE stays aligned with the wing-tip TE). */
  const _wlType = np.winglet ?? 'classic';
  const _wsp  = np.wingletSplit;     // split (MAX AT) winglet — upper/lower {len (model), cant°}, derived from the DWG
  const _wlH  = { classic: 0.0030, sharklet: 0.0065, blended: 0.0055, raked: 0.0015, split: 0.0058, none: 0 }[_wlType] ?? 0.0030;
  const _wlSwP = { classic: 0.0012, sharklet: 0.0040, blended: 0.0008, raked: 0.0035, split: 0.0030, none: 0 }[_wlType] ?? 0.0012;
  const _wg   = np.wingletGeom;
  const _wlL  = _wsp?.upper ? _wsp.upper.len : ((_wg?.lengthMM != null) ? _wg.lengthMM / 1852000 : null);   // upper feather length (model) — DWG data wins
  const _wlCt = (_wsp?.upper ? _wsp.upper.cant : (_wg?.cantDeg ?? 0)) * Math.PI / 180;
  const wy    = (_wlL != null) ? hs + _wlL * Math.sin(_wlCt) : hs;
  const wz    = dh + ((_wlL != null) ? _wlL * Math.cos(_wlCt) : _wlH);
  const _wlSw = (_wlL != null && _wg?.tipChordMM != null) ? (tLE - tTE) - _wg.tipChordMM / 1852000 : _wlSwP;
  const _wgSb = (_wg?.rootSetbackMM ?? 0) / 1852000;   // winglet root LE set back aft of the wing-tip LE (nav-light notch)
  /* Winglet planform, anchored on its LEADING edge so its trailing edge floats forward of
     the wing TE (after-gap) instead of being pinned to it. Root LE = wing-tip LE + setback;
     root/tip chords laid aft from there; the tip rakes aft by continuing the wing's outboard
     LE sweep up over the winglet's outboard (y) extent (override with wingletGeom.rakeMM). */
  const _wgRC   = (_wg?.rootChordMM != null) ? _wg.rootChordMM / 1852000 : (tLE - tTE);
  const _wgWtc  = (_wg?.tipChordMM  != null) ? _wg.tipChordMM  / 1852000 : (tLE - tTE) * 0.3;
  const _wgOy   = (_wlL != null) ? _wlL * Math.sin(_wlCt) : 0;
  const _wgRake = (_wg?.rakeMM != null) ? _wg.rakeMM / 1852000
                : ((wxhL - tLE) / Math.max(hs - wh, 1e-9)) * _wgOy;   // +ve → tip rakes AFT
  /* Winglet tip LE x: explicit DWG measurement (tipOffsetMM = wing-tip LE → start of the
     top winglet chord, aft) when given; else the derived rake from the root LE. */
  const _wgTipLEx = (_wg?.tipOffsetMM != null) ? tLE - _wg.tipOffsetMM / 1852000
                  : (tLE - _wgSb) - _wgRake;
  const nTotal = nNose + tailRings.length;   // nose rings + tail rings (5 legacy, or the data's)
  const { V_, F_, FC_, E_, rb } = buildTube(N, _allRings);
  /* the belly fairing's rings: out to the fairing's outline where it lies outside the fuselage */
  _allRings.forEach((g, ri) => {
    if (!g.bfLine) return;
    const cz = g.cz ?? 0;
    for (let si = 0; si < N; si++) {
      const v = V_[rb[ri] + si], dy = v[1], dz = v[2] - cz, rho = Math.hypot(dy, dz);
      const rf = radiusAlong(g.bfLine, cz, dy, dz);
      if (rf > rho) { v[1] = dy * rf / rho; v[2] = cz + dz * rf / rho; }
    }
  });

  const noseTip = V_.length;  V_.push([np.tipX, 0, np.tipCz ?? 0]);
  const tailTip = V_.length;  V_.push([tailX, 0, _tailData ? (tailRings.at(-1).cz ?? 0) : r * 0.70]);

  /* Engine nacelle ring — 8 verts in the legacy hand-laid order (top, +y diag, +y,
     +y-z diag, bottom, -y-z diag, -y, -y+z diag). ys=+1 right engine / -1 left
     (mirrors the y diagonals so face winding is preserved). flat>0 raises the lower
     verts onto a horizontal clip line z = zc-rr+flat — the flat-bottom nacelle. */
  const _engRing = (x, yc, zc, rr, ys = 1, flat = 0) => {
    const r7 = rr * 0.7071;
    if (flat > 0) {   // flat bottom: repurpose verts 3 & 5 (lower diagonals) as the flat edges
      const zMin = zc - rr + flat;
      const hw = Math.sqrt(Math.max(rr*rr - (rr - flat)*(rr - flat), 0));  // half-width of the flat chord
      return [
        [x, yc,         zc + rr], [x, yc + ys*r7, zc + r7],
        [x, yc + ys*rr, zc     ], [x, yc + ys*hw, zMin   ],
        [x, yc,         zMin   ], [x, yc - ys*hw, zMin   ],
        [x, yc - ys*rr, zc     ], [x, yc - ys*r7, zc + r7],
      ];
    }
    return [
      [x, yc,         zc + rr], [x, yc + ys*r7, zc + r7],
      [x, yc + ys*rr, zc     ], [x, yc + ys*r7, zc - r7],
      [x, yc,         zc - rr], [x, yc - ys*r7, zc - r7],
      [x, yc - ys*rr, zc     ], [x, yc - ys*r7, zc + r7],
    ];
  };

  V_.push(  /* non-tube vertices — b+0..b+151 */
    WV[0], WV[1], WV[4], WV[5],    // b+0..3:  R root lower LE/TE, R tip lower LE/TE
    WV[22], WV[23], WV[26], WV[27], // b+4..7:  L root lower LE/TE, L tip lower LE/TE
    [_vsRL, 0, _vsZL  ],  //  b+8  V-stab root LE
    [_vsRT, 0, _vsZT  ],  //  b+9  V-stab root TE
    [_vsTL, 0, vstabZ ],  //  b+10 V-stab tip LE
    [_vsTT, 0, vstabZ ],  //  b+11 V-stab tip TE
    [-0.017*ts,  nr3,      0.0      ],  //  b+12 R h-stab root fwd
    [-0.0175*ts, nr2,      0.0      ],  //  b+13 R h-stab root aft
    [-0.019*ts,  hstabY,    0.001    ],  //  b+14 R h-stab tip fwd  (30° LE sweep)
    [-0.0175*ts, hstabY,    0.001    ],  //  b+15 R h-stab tip aft
    [-0.017*ts, -nr3,       0.0      ],  //  b+16 L h-stab root fwd
    [-0.0175*ts,-nr2,       0.0      ],  //  b+17 L h-stab root aft
    [-0.019*ts, -hstabY,    0.001    ],  //  b+18 L h-stab tip fwd
    [-0.0175*ts,-hstabY,    0.001    ],  //  b+19 L h-stab tip aft
    /* R engine rings (b+20..59) — intake er · fan-cowl efr · body _rBody · nozzle erc; flat-bottom per ring */
    ..._engRing(eA, ey, ez, er,     1, _flat[0]), ..._engRing(eB, ey, ez, efr,    1, _flat[1]),
    ..._engRing(eC, ey, ez, _rC, 1, _flat[2]), ..._engRing(eD, ey, ez, _rD, 1, _flat[3]),
    ..._engRing(eE, ey, ez, erc,    1, _flat[4]),
    /* L engine rings (b+60..99) */
    ..._engRing(eA, -ey, ez, er,     -1, _flat[0]), ..._engRing(eB, -ey, ez, efr,    -1, _flat[1]),
    ..._engRing(eC, -ey, ez, _rC, -1, _flat[2]), ..._engRing(eD, -ey, ez, _rD, -1, _flat[3]),
    ..._engRing(eE, -ey, ez, erc,    -1, _flat[4]),
    /* Winglets (262-265) */
    [_wgTipLEx,  wy, wz],[_wgTipLEx-_wgWtc,  wy, wz],   // b+100/101 R winglet tip LE/TE (raked, TE decoupled from wing TE)
    [_wgTipLEx, -wy, wz],[_wgTipLEx-_wgWtc, -wy, wz],   // b+102/103 L winglet tip LE/TE
    /* Cockpit windows (b+104..b+111) — explicit panels, manual coords, or ring-sampled */
    ...(() => {
      if (np.cockpitPanels) {
        const p = np.cockpitPanels[0];
        return [...p, ...p.map(v => [v[0], -v[1], v[2]])];
      }
      if (np.winFwdRi == null) return np.windows;   // other profiles: keep manual coords
      const fR = np.winFwdRi, aR = np.winAftRi;
      const sO = np.winSiOuter ?? 2;
      const sI = np.winSiInner ?? 0;  // inner corner: 0=shared top, 1=creates center post
      const ins = 0.975;   // 2.5% inset so windows always win depth sort over tube face
      const wv = (ri, si) => {
        const v = V_[rb[ri] + si % N];
        const cy = np.noseRings[ri].cy ?? 0, cz = np.noseRings[ri].cz ?? 0;
        return [v[0], cy + (v[1]-cy)*ins, cz + (v[2]-cz)*ins];
      };
      return [
        wv(fR,sI),   wv(aR,sI),   wv(aR,sO),   wv(fR,sO),    // R: inner-fwd, inner-aft, out-aft, out-fwd
        wv(fR,N-sI), wv(aR,N-sI), wv(aR,N-sO), wv(fR,N-sO),  // L: mirrored inner, mirrored outer
      ];
    })(),
    /* Engine pylons — top attach on wing underside at span station y=_ey */
    [ ePF,  ey, pz],[ eC,  ey, pz],                         // R pylon top fwd, aft
    [ ePF, -ey, pz],[ eC, -ey, pz],                         // L pylon top fwd, aft
    /* Wing upper surface (b+116…b+123) */
    WV[6],  WV[7],  WV[10], WV[11],  // b+116..119: R root upper LE/TE, R tip upper LE/TE
    WV[28], WV[29], WV[32], WV[33],  // b+120..123: L root upper LE/TE, L tip upper LE/TE
    /* Break station (b+124…b+131) */
    WV[2],  WV[3],  WV[8],  WV[9],   // b+124..127: R break lower LE/TE, upper LE/TE
    WV[24], WV[25], WV[30], WV[31],  // b+128..131: L break lower LE/TE, upper LE/TE
    /* Aileron decoupled TE (b+132…b+135) */
    WV[20], WV[21], WV[42], WV[43],  // b+132..135: R/L break lower/upper TE (aileron, decoupled)
    /* Flap hinge line (b+136…b+143) */
    WV[12], WV[14], WV[13], WV[15],  // b+136..139: R root lower/upper, break lower/upper flap hinge
    WV[34], WV[36], WV[35], WV[37],  // b+140..143: L root lower/upper, break lower/upper flap hinge
    /* Aileron hinge line (b+144…b+151) — new; animates via animHinge with r_ail */
    WV[16], WV[18], WV[17], WV[19],  // b+144..147: R break lower/upper, tip lower/upper ail hinge
    WV[38], WV[40], WV[39], WV[41],  // b+148..151: L break lower/upper, tip lower/upper ail hinge
  );
  /* Wing LE nose vertices (b+152..b+157) — midpoint of lower/upper LE, offset fwd by half-thickness */
  const _leN = (lo, hi) => [lo[0] + (hi[2]-lo[2])*0.5, lo[1], (lo[2]+hi[2])*0.5];
  V_.push(
    _leN(WV[0],  WV[6]),   // b+152 R root  LE nose
    _leN(WV[2],  WV[8]),   // b+153 R break LE nose
    _leN(WV[4],  WV[10]),  // b+154 R tip   LE nose
    _leN(WV[22], WV[28]),  // b+155 L root  LE nose
    _leN(WV[24], WV[30]),  // b+156 L break LE nose
    _leN(WV[26], WV[32]),  // b+157 L tip   LE nose
  );
  /* Fan face centers at intake plane — projected in _drawWireframe for _drawTurbofanFace */
  V_.push(
    [eA,  ey, ez],  // b+158 R intake center
    [eA, -ey, ez],  // b+159 L intake center
  );

  /* ── V-stab airfoil surface (b+160..b+171) ──────────────────────────────
     Span direction: Z (up).  Thickness direction: Y (lateral).
     6 span-line positions × 2 Y-sides = 12 vertices.
     Three chord stations per station: LE, hinge (65% chord), TE.              */
  const _vTr = (_vsRL - _vsRT) * 0.06;         // root half-thickness = 12% t/c of the root chord
  const _vTt = (_vsTL - _vsTT) * 0.045;        // tip  half-thickness = 9%  t/c of the tip  chord
  const _vTE = _vTt * 0.18;                    // closed TE half-gap (small, scales with the fin)
  V_.push(
    [_vsRL, +_vTr,       _vsZL    ], // b+160  root LE  +Y
    [_vsRL, -_vTr,       _vsZL    ], // b+161  root LE  -Y
    [_vsRH, +_vTr*0.70,  _vsZH    ], // b+162  root hinge +Y
    [_vsRH, -_vTr*0.70,  _vsZH    ], // b+163  root hinge -Y
    [_vsRT, +_vTE,        _vsZT    ], // b+164  root TE  +Y
    [_vsRT, -_vTE,        _vsZT    ], // b+165  root TE  -Y
    [_vsTL, +_vTt,        vstabZ   ], // b+166  tip  LE  +Y
    [_vsTL, -_vTt,        vstabZ   ], // b+167  tip  LE  -Y
    [_vsTH, +_vTt*0.70,   vstabZ   ], // b+168  tip  hinge +Y
    [_vsTH, -_vTt*0.70,   vstabZ   ], // b+169  tip  hinge -Y
    [_vsTT, +_vTE,         vstabZ   ], // b+170  tip  TE  +Y
    [_vsTT, -_vTE,         vstabZ   ], // b+171  tip  TE  -Y
  );

  /* ── H-stab airfoil surface (b+172..b+195) ──────────────────────────────
     Span direction: Y (lateral, same as main wing).  Thickness direction: Z.
     Three chord stations × 2 Z-sides × 2 span stations × 2 (R+L) = 24 verts.
     Hinge at 70% chord → elevator is rear 30%.
     Stations from the optional hstab block (absolute, data-driven from the DWG, like
     vstab), else the legacy tail-relative defaults so other aircraft are unchanged.
     With hstab the root sits on the fuselage side at the root's own height, each
     chord station at its own station's half-width.                              */
  const _hd  = np.hstab;
  /* the station form (hstab.stations) is built by the lifting-surface builder below;
     the 24 legacy vertices stay as placeholders so every later index holds */
  const _hsNew = (_hd?.stations?.length ?? 0) >= 2;
  const _hTr = _hd?.rootThick != null ? _hd.rootThick / 2 : 0.00040;  // root half-thickness
  const _hTt = _hd?.tipThick  != null ? _hd.tipThick  / 2 : 0.00025;  // tip half-thickness
  const _hTE = 0.00005;                           // TE gap
  const _hsRL = _hd?.rootLE    ?? -0.014*ts;
  const _hsRH = _hd?.rootHinge ?? -0.01645*ts;
  const _hsRT = _hd?.rootTE    ?? -0.0175*ts;
  const _hsTL = _hd?.tipLE     ?? -0.016*ts;
  const _hsTH = _hd?.tipHinge  ?? -0.01705*ts;
  const _hsTT = _hd?.tipTE     ?? -0.0175*ts;
  const _hsTY = _hd?.tipY      ?? hstabY;         // tip half-span
  const _hsTZ = _hd?.tipZ      ?? 0.001;          // tip height above the fuselage axis
  /* The fuselage half-width at station x and height z (elliptic section, measured rings) */
  const _fusHalfW = (x, z) => {
    const f = _fusAt(x), dz = z - f.cz, rz = dz >= 0 ? f.top - f.cz : f.cz - f.bot;
    const hw = f.ry * Math.sqrt(Math.max(0, 1 - (dz / Math.max(rz, 1e-9)) ** 2));
    const line = _bf && dz < 0 ? fairingOutlineNM(_bf, np.tipX, x, { ry: f.ry, rz: f.cz - f.bot, cz: f.cz }) : null;
    return line ? Math.max(hw, halfWidthAt(line, z)) : hw;   // the belly fairing where it is wider
  };
  let _hsRY, _hsRZ, _hsHY, _hsHZ, _hsTEY, _hsTEZ;
  if (_hd) {
    _hsRZ  = _hd.rootZ ?? (_tailData ? _fusAt(_hsRL).cz : r * 0.12);
    _hsHZ  = _hd.rootZ ?? (_tailData ? _fusAt(_hsRH).cz : r * 0.26);
    _hsTEZ = _hd.rootZ ?? (_tailData ? _fusAt(_hsRT).cz : r * 0.26);
    _hsRY  = _tailData ? _fusHalfW(_hsRL, _hsRZ)  : r;
    _hsHY  = _tailData ? _fusHalfW(_hsRH, _hsHZ)  : r;
    _hsTEY = _tailData ? _fusHalfW(_hsRT, _hsTEZ) : r;
  } else {
    /* Root LE at ring nNose+2 (cz=r*0.12), root hinge at ring nNose+3 (cz=r*0.26) */
    _hsRY  = _tailData ? _fusAt(_hsRL).ry : r;          // root LE y — ry-equator of ring nNose+2 (ry=r)
    _hsRZ  = _tailData ? _fusAt(_hsRL).cz : r * 0.12;   // root LE z center
    _hsHY  = _tailData ? _fusAt(_hsRH).ry : r;          // hinge/TE root y — ry-equator of ring nNose+3 (ry=r)
    _hsHZ  = _tailData ? _fusAt(_hsRH).cz : r * 0.26;   // hinge/TE root z center
    _hsTEY = _hsHY; _hsTEZ = _hsHZ;
  }
  V_.push(
    // R side (b+172..b+183)
    [_hsRL,  _hsRY,  _hsRZ+_hTr], [_hsRL,  _hsRY,  _hsRZ-_hTr],  // b+172/173 R root LE up/dn
    [_hsRH,  _hsHY,  _hsHZ+_hTr*0.5], [_hsRH, _hsHY, _hsHZ-_hTr*0.5],  // b+174/175 R root hinge up/dn
    [_hsRT,  _hsTEY, _hsTEZ+_hTE], [_hsRT, _hsTEY, _hsTEZ-_hTE],  // b+176/177 R root TE up/dn
    [_hsTL,  _hsTY, _hsTZ+_hTt], [_hsTL, _hsTY, _hsTZ-_hTt], // b+178/179 R tip LE up/dn
    [_hsTH,  _hsTY, _hsTZ+_hTt*0.5],[_hsTH,_hsTY,_hsTZ-_hTt*0.5],// b+180/181 R tip hinge up/dn
    [_hsTT,  _hsTY, _hsTZ+_hTE], [_hsTT, _hsTY, _hsTZ-_hTE],  // b+182/183 R tip TE up/dn
    // L side (b+184..b+195)
    [_hsRL, -_hsRY,  _hsRZ+_hTr], [_hsRL, -_hsRY,  _hsRZ-_hTr],  // b+184/185 L root LE up/dn
    [_hsRH, -_hsHY,  _hsHZ+_hTr*0.5],[_hsRH,-_hsHY, _hsHZ-_hTr*0.5],  // b+186/187 L root hinge up/dn
    [_hsRT, -_hsTEY, _hsTEZ+_hTE], [_hsRT, -_hsTEY, _hsTEZ-_hTE],  // b+188/189 L root TE up/dn
    [_hsTL, -_hsTY, _hsTZ+_hTt],[_hsTL,-_hsTY,_hsTZ-_hTt],  // b+190/191 L tip LE up/dn
    [_hsTH, -_hsTY, _hsTZ+_hTt*0.5],[_hsTH,-_hsTY,_hsTZ-_hTt*0.5],// b+192/193 L tip hinge up/dn
    [_hsTT, -_hsTY, _hsTZ+_hTE],[_hsTT,-_hsTY,_hsTZ-_hTE],  // b+194/195 L tip TE up/dn
  );
  /* With hstab, the legacy h-stab outline (b+12..19, a wireframe anchor) follows the data */
  if (_hd && !_hsNew) {
    const b = tailTip + 1;   // the non-tube base, as b below
    V_[b+12] = [_hsRL,  _hsRY,  _hsRZ];  V_[b+13] = [_hsRT,  _hsTEY, _hsTEZ];
    V_[b+14] = [_hsTL,  _hsTY,  _hsTZ];  V_[b+15] = [_hsTT,  _hsTY,  _hsTZ];
    V_[b+16] = [_hsRL, -_hsRY,  _hsRZ];  V_[b+17] = [_hsRT, -_hsTEY, _hsTEZ];
    V_[b+18] = [_hsTL, -_hsTY,  _hsTZ];  V_[b+19] = [_hsTT, -_hsTY,  _hsTZ];
  }

  /* ── Decoupled flap geometry (b+196..b+211) ─────────────────────────────────
     Separate vertices for flap panels — start coincident with wing hinge/TE so
     flap is flush when retracted, then slide aft + rotate independently.
     R flap LE: WV[12/14/13/15] = root lower/upper, break lower/upper hinge
     R flap TE: WV[1/7/3/9]    = root lower/upper, break lower/upper TE        */
  V_.push(
    WV[12], WV[14], WV[13], WV[15],  // b+196..199: R flap LE (root lo/up, break lo/up)
    WV[1],  WV[7],  WV[3],  WV[9],   // b+200..203: R flap TE (root lo/up, break lo/up)
    WV[34], WV[36], WV[35], WV[37],  // b+204..207: L flap LE
    WV[23], WV[29], WV[25], WV[31],  // b+208..211: L flap TE
  );

  /* Spoiler hinge line (b+212..b+215) — inner wing upper surface at 55% LE→flap-hinge
     Spoiler panel: from this hinge line aft to the flap hinge line (b+137/139/141/143).
     When deployed, the aft edge (= upper flap hinge) rotates upward.                  */
  const spF   = 0.55;
  const _shRx = WV[6][0]  + spF * (WV[14][0] - WV[6][0]);   // R root  SH x
  const _shRz = WV[6][2]  + spF * (WV[14][2] - WV[6][2]);   // R root  SH z
  const _shBx = WV[8][0]  + spF * (WV[15][0] - WV[8][0]);   // R break SH x
  const _shBz = WV[8][2]  + spF * (WV[15][2] - WV[8][2]);   // R break SH z
  const r_sp_rt = -(WV[14][0] - _shRx);   // spoiler chord arm at root
  const r_sp_hs = -(WV[15][0] - _shBx);   // spoiler chord arm at break
  V_.push(
    [_shRx,  wr, _shRz],  // b+212  R root  spoiler hinge (upper)
    [_shBx,  wh, _shBz],  // b+213  R break spoiler hinge (upper)
    [_shRx, -wr, _shRz],  // b+214  L root  spoiler hinge (upper)
    [_shBx, -wh, _shBz],  // b+215  L break spoiler hinge (upper)
  );
  /* Spoiler intermediate stations (b+216..b+227) — 3 spanwise stations, hinge+TE per side */
  const _spLerp = (v0, v1, t) => [v0[0]+(v1[0]-v0[0])*t, v0[1]+(v1[1]-v0[1])*t, v0[2]+(v1[2]-v0[2])*t];
  const _shR = [_shRx,  wr, _shRz], _shB = [_shBx,  wh, _shBz];
  const _shRL= [_shRx, -wr, _shRz], _shBL= [_shBx, -wh, _shBz];
  for (const t of [0.25, 0.5, 0.75]) {
    V_.push(_spLerp(_shR, _shB, t));            // R hinge intermediate
    V_.push(_spLerp(WV[14], WV[15], t));        // R TE intermediate (b+217/219/221)
  }
  for (const t of [0.25, 0.5, 0.75]) {
    V_.push(_spLerp(_shRL, _shBL, t));          // L hinge intermediate
    V_.push(_spLerp(WV[36], WV[37], t));        // L TE intermediate (b+223/225/227)
  }
  /* Spoiler panel root/break TE — separate from the wing-face corners b+137/139/141/143
     so the static wing face doesn't deform when spoilers deploy (b+228..b+231) */
  V_.push(WV[14].slice(), WV[15].slice(), WV[36].slice(), WV[37].slice());

  /* V-stab LE nose vertices (b+232/b+233) — rounded cap, mirrors wing _leN approach.
     Thickness in Y → nose sits at y=0, offset forward (more positive x) by half-thickness. */
  V_.push(
    [_vsRL + _vTr, 0, _vsZL  ],   // b+232  root LE nose
    [_vsTL + _vTt, 0, vstabZ ],   // b+233  tip  LE nose
  );

  /* Extra cockpit window panels (b+234+) — panels 2, 3, … for aircraft with cockpitPanels.
     Each panel: 4 R verts then 4 L verts (y negated). Panel pi-1 starts at b+234+(pi-1)*8. */
  if (np.cockpitPanels?.length > 1)
    for (let pi = 1; pi < np.cockpitPanels.length; pi++) {
      const p = np.cockpitPanels[pi];
      V_.push(...p, ...p.map(v => [v[0], -v[1], v[2]]));
    }

  /* Winglet root — set back aft of the wing-tip LE by np.wingletGeom.rootSetbackMM (nav-light
     notch). Each root vert is seated on the wing-tip UPPER surface at its own chordwise x
     (z interpolated LE→TE), so the root stays flush instead of floating up at the aft end.
     Dedicated verts (the wing keeps its own tip LE at b+118/b+122). R then L. */
  const _wtZ = (x, vLE, vTE) => {
    const f = Math.max(0, Math.min(1, (vLE[0] - x) / Math.max(vLE[0] - vTE[0], 1e-9)));
    return vLE[2] + f * (vTE[2] - vLE[2]);
  };
  const _wgRLEx = WV[10][0] - _wgSb,         _wgLLEx = WV[32][0] - _wgSb;
  const _wgRTEx = WV[10][0] - _wgSb - _wgRC, _wgLTEx = WV[32][0] - _wgSb - _wgRC;
  const _wgRLE = V_.length;
  V_.push(
    [_wgRLEx, WV[10][1], _wtZ(_wgRLEx, WV[10], WV[11])],   // _wgRLE+0  R winglet root LE
    [_wgLLEx, WV[32][1], _wtZ(_wgLLEx, WV[32], WV[33])],   // _wgRLE+1  L winglet root LE
    [_wgRTEx, WV[10][1], _wtZ(_wgRTEx, WV[10], WV[11])],   // _wgRLE+2  R winglet root TE
    [_wgLTEx, WV[32][1], _wtZ(_wgLTEx, WV[32], WV[33])],   // _wgRLE+3  L winglet root TE
  );

  /* Split (MAX AT) winglet — a shorter second feather canting DOWN from the wing tip (DWG data). */
  const _wgLo = V_.length;
  if (_wlType === 'split') {
    const _loL = _wsp?.lower ? _wsp.lower.len : 0.0040, _loC = (_wsp?.lower ? _wsp.lower.cant : 30) * Math.PI / 180;
    const _loY = hs + _loL * Math.sin(_loC), _loZ = dh - _loL * Math.cos(_loC);
    V_.push(
      [_wgTipLEx,        _loY, _loZ], [_wgTipLEx,        -_loY, _loZ],   // _wgLo+0/1 R/L lower-tip LE
      [_wgTipLEx-_wgWtc, _loY, _loZ], [_wgTipLEx-_wgWtc, -_loY, _loZ],   // _wgLo+2/3 R/L lower-tip TE
    );
  }

  /* Nose tris: noseTip → ring0 (outward normals) */
  for (let si = 0; si < N; si++) { F_.push([noseTip, rb[0]+(si+1)%N, rb[0]+si]); FC_.push(6); }
  /* Tail tris: last ring → tailTip (outward normals) */
  for (let si = 0; si < N; si++) { F_.push([tailTip, rb[nTotal-1]+si, rb[nTotal-1]+(si+1)%N]); FC_.push(0); }
  /* b = base index of the non-tube vertex block (was hardcoded 162 when nNose=5) */
  const b = nTotal * N + 2;  // nTotal*16 tube verts + noseTip(+0) + tailTip(+1) → non-tube at +2

  /* Engine interior caps + tube faces are built in the appended 16-vert nacelle skin. */

  /* Non-tube faces — indices expressed as b+offset (b=162 for nNose=5, b=194 for nNose=7) */
  F_.push(
    ...(_wPl ? [] : [
    /* R wing: inner upper (full, spoilers sit on top) + 4 spoiler panels + flap + lower; outer (aileron); tip cap */
    [b+116,b+126,b+139,b+137],                   // R inner fixed upper (LE→flap hinge, under spoilers)
    [b+212,b+216,b+217,b+228],                   // R spoiler panel 1 (root→0.25)
    [b+216,b+218,b+219,b+217],                   // R spoiler panel 2 (0.25→0.50)
    [b+218,b+220,b+221,b+219],                   // R spoiler panel 3 (0.50→0.75)
    [b+220,b+213,b+229,b+221],                   // R spoiler panel 4 (0.75→break)
    [b+197,b+199,b+203,b+201],                   // R flap upper         (decoupled hinge→TE)
    [b+0,b+136,b+138,b+124],                     // R inner fixed lower
    [b+196,b+200,b+202,b+198],                   // R flap lower         (decoupled)
    [b+126,b+118,b+147,b+145],                   // R outer fixed upper (break LE→tip LE→ail hinge)
    [b+145,b+147,b+119,b+133],                   // R aileron upper
    [b+124,b+144,b+146,b+2],                     // R outer fixed lower
    [b+144,b+132,b+3,b+146],                     // R aileron lower
    [b+2,b+146,b+147,b+118],                     // R tip LE cap (fixed)
    [b+146,b+3,b+119,b+147],                     // R aileron tip
    /* L wing */
    [b+120,b+141,b+143,b+130],                   // L inner fixed upper (LE→flap hinge, under spoilers)
    [b+214,b+230,b+223,b+222],                   // L spoiler panel 1 (root→0.25)
    [b+222,b+223,b+225,b+224],                   // L spoiler panel 2 (0.25→0.50)
    [b+224,b+225,b+227,b+226],                   // L spoiler panel 3 (0.50→0.75)
    [b+226,b+227,b+231,b+215],                   // L spoiler panel 4 (0.75→break)
    [b+205,b+209,b+211,b+207],                   // L flap upper         (decoupled)
    [b+4,b+128,b+142,b+140],                     // L inner fixed lower
    [b+204,b+206,b+210,b+208],                   // L flap lower         (decoupled)
    [b+130,b+149,b+151,b+122],                   // L outer fixed upper
    [b+149,b+135,b+123,b+151],                   // L aileron upper
    [b+128,b+6,b+150,b+148],                     // L outer fixed lower
    [b+148,b+150,b+7,b+134],                     // L aileron lower
    [b+6,b+122,b+151,b+150],                     // L tip LE cap (fixed)
    [b+150,b+151,b+123,b+7],                     // L aileron tip
    /* LE rounds: lower half + upper half, inner (root→break) + outer (break→tip) per side */
    [b+0,b+124,b+153,b+152],[b+152,b+153,b+126,b+116],    // R inner lower + upper
    [b+124,b+2,b+154,b+153],[b+153,b+154,b+118,b+126],    // R outer lower + upper
    [b+4,b+155,b+156,b+128],[b+155,b+120,b+130,b+156],    // L inner lower + upper
    [b+128,b+156,b+157,b+6],[b+156,b+130,b+122,b+157],    // L outer lower + upper
    [_wgRLE,_wgRLE+2,b+101,b+100],[_wgRLE,b+100,b+101,_wgRLE+2],  // R winglet (set-back root LE/TE, raked tip)
    [_wgRLE+1,_wgRLE+3,b+103,b+102],[_wgRLE+1,b+102,b+103,_wgRLE+3],  // L winglet
    ...(_wlType === 'split' ? [
      [_wgRLE,   _wgRLE+2, _wgLo+2, _wgLo+0], [_wgRLE,   _wgLo+0, _wgLo+2, _wgRLE+2],   // R split lower feather + back
      [_wgRLE+1, _wgRLE+3, _wgLo+3, _wgLo+1], [_wgRLE+1, _wgLo+1, _wgLo+3, _wgRLE+3],   // L split lower feather + back
    ] : []),
    ]),   // the legacy wing (the station form is built below)
    ...(_vsNew ? [] : [
    // V-stab airfoil (b+160..b+171)
    [b+166,b+233,b+232,b+160],[b+161,b+232,b+233,b+167],  // LE rounds +Y / -Y
    [b+160,b+162,b+168,b+166],[b+161,b+167,b+169,b+163],  // main body +Y/-Y
    [b+162,b+164,b+170,b+168],[b+163,b+169,b+171,b+165],  // rudder +Y/-Y
    [b+168,b+169,b+167,b+166],[b+170,b+171,b+169,b+168],  // tip cap fwd+aft
    ]),
    ...(_hsNew ? [] : [
    // R h-stab airfoil (b+172..b+183)
    [b+172,b+174,b+180,b+178],[b+173,b+179,b+181,b+175],  // main body up/dn
    [b+174,b+176,b+182,b+180],[b+175,b+181,b+183,b+177],  // elevator up/dn
    // L h-stab airfoil (b+184..b+195)
    [b+184,b+186,b+192,b+190],[b+185,b+191,b+193,b+187],  // main body up/dn
    [b+186,b+188,b+194,b+192],[b+187,b+193,b+195,b+189],  // elevator up/dn
    ]),
    /* engine tube faces moved to the appended 16-vert nacelle skin (above) */
  );
  /* FC_ order must match F_ push order: engine caps, then non-tube faces */
  FC_.push(
    ...(_wPl ? [] : [
    1,1,1,1, 1,1,1,1,                          // LE rounds R+L (8)
    1,1,1,1,1,1,1,1,1,1,1,1,1,1, 1,1,1,1,1,1,1,1,1,1,1,1,1,1, 9,9,9,9,  // R wing (14) + L wing (14) + winglets (4)
    ...(_wlType === 'split' ? [9,9,9,9] : []),                          // split lower feather (4)
    ]),
    ...(_vsNew ? [] : [2,2,2,2,2,2,2,2]),  // vstab airfoil (8), legacy
    ...(_hsNew ? [] : [3,3,3,3, 3,3,3,3]), // R hstab (4) + L hstab (4), legacy
  );   // engine tube/cap colours are pushed by the appended 16-vert nacelle skin
  /* Cockpit window faces — only for ring-sampled aircraft (no cockpitPanels).
     cockpitPanels aircraft are rendered by the post-painter pass; no depth-sorted faces needed. */
  if (!np.cockpitPanels && !np.profileWindows) {
    F_.push(
      [b+104,b+105,b+106,b+107],[b+104,b+107,b+106,b+105],  // R cockpit window
      [b+108,b+109,b+110,b+111],[b+108,b+111,b+110,b+109],  // L cockpit window
    );
    FC_.push(8, 8, 8, 8);
  }

  /* Longerons: noseTip ↔ all rings ↔ tailTip at 4 cardinal si */
  /* si=0 structural edge in the seam region (radomeRi→winFwdRi) is replaced
     by the kinked SL_ path — skip it here so the straight gray line doesn't show. */
  const _slRri = (np.winFwdRi != null && np.radomeRi != null) ? np.radomeRi : -1;
  const _slFR  = np.winFwdRi ?? -1;
  for (const si of [0, N4, N2, N3]) {
    E_.push([noseTip, rb[0]+si]);
    for (let ri = 0; ri < nTotal-1; ri++) {
      if (si === 0 && _slRri >= 0 && ri >= _slRri && ri < _slFR) continue;
      E_.push([rb[ri]+si, rb[ri+1]+si]);
    }
    E_.push([rb[nTotal-1]+si, tailTip]);
  }
  /* Radome seam: full-circumference circle at the radomeRi boundary (the seam sits
     after the tip rings — no spurious circle at the very tip). */
  const SE_ = [];
  if (np.radomeRi != null) {
    const rri = np.radomeRi;
    if (rb[rri]) for (let si = 0; si < N; si++) SE_.push([rb[rri]+si, rb[rri]+(si+1)%N]);
  }
  /* Nose panel seam lines: outer longitudinals (si=sO, N-sO) straight from radomeRi to
     winFwdRi, then center seam ring1:si0 → kink1 → kink2 → ring2:si0 (two kinks via
     custom intermediate vertices), then center post ring2:si0 → ring3:si0. */
  // (winSiInner/winSiOuter are used for window faces only, not the seam path)
  const SL_ = [];
  let _frontWin = null;
  if (np.winFwdRi != null && np.radomeRi != null) {
    const fR = np.winFwdRi, rri = np.radomeRi;
    const aR = np.winAftRi;
    const sI = np.winSiInner ?? 2, sO = np.winSiOuter ?? 4;
    /* Outer longitudinals: si=sO, si=N-sO straight from radome ring to fwd window ring */
    for (const si of [sO, N - sO]) {
      for (let ri = rri; ri < fR; ri++) SL_.push([rb[ri]+si, rb[ri+1]+si]);
    }
    /* Center seam: two kink vertices on the fuselage centreline (y=0), z follows a
       parabolic arch above the straight ring1→ring2 interpolation, creating two
       visible direction changes in the side-view seam while staying on the top seam. */
    const _cVF1 = np.noseRings[rri].vF, _cVF2 = np.noseRings[fR].vF;
    const _cR1  = np.noseRings[rri].r,  _cR2  = np.noseRings[fR].r;
    const _kBase = V_.length;
    const _mkKink = (t) => {
      const vFk = _cVF1 + t * (_cVF2 - _cVF1);
      const rk  = _cR1  + t * (_cR2  - _cR1);
      const bump = 4 * t * (1 - t) * 0.10 * (_cR2 - _cR1);  // parabolic arch, 10% peak at t=0.5
      return [vFk, 0, rk + bump];  // y=0: stays on fuselage top centreline
    };
    V_.push(_mkKink(0.33), _mkKink(0.67));  // _kBase: kink1 (t=0.33), _kBase+1: kink2 (t=0.67)
    SL_.push([rb[rri]+0, _kBase], [_kBase, _kBase+1], [_kBase+1, rb[fR]+0]);
    /* Cockpit front window diagonals — connect inner window corners to kink vertices,
       closing the windshield quad: ring1:sI → kink1 → kink2 → ring2:sI (and port mirror) */
    SL_.push([rb[rri]+sI,     _kBase    ]);  // ring1:sI  → kink1 (starboard fwd diagonal)
    SL_.push([_kBase+1, rb[fR]+sI      ]);  // kink2     → ring2:sI (starboard aft diagonal)
    SL_.push([rb[rri]+(N-sI), _kBase   ]);  // ring1:N-sI → kink1 (port fwd diagonal)
    SL_.push([_kBase+1, rb[fR]+(N-sI)  ]);  // kink2     → ring2:N-sI (port aft diagonal)
    /* Lower windshield dividers — true parallels to kink2→fR:sI / kink2→fR:N-sI.
       D = v(fR:sI) − kink2;  new endpoint = kink1 + D  (same displacement vector). */
    { const _k1   = V_[_kBase], _k2 = V_[_kBase + 1];
      const _angSI = Math.PI * 0.5 - (sI / N) * Math.PI * 2;
      const _rfR   = np.noseRings[fR].r;
      const _epx   = _k1[0] + (np.noseRings[fR].vF - _k2[0]);
      const _epy   =  _rfR * Math.cos(_angSI);          // Dy (kink2 has y=0)
      const _epz   = _k1[2] + (_rfR * Math.sin(_angSI) - _k2[2]);
      const _kPar  = V_.length;
      V_.push([_epx,  _epy, _epz], [_epx, -_epy, _epz]);
      SL_.push([_kBase,         _kPar    ], [_kBase,         _kPar + 1]);  // kink1 → new endpoints
      SL_.push([rb[fR] + sI,    _kPar    ], [rb[fR] + (N-sI), _kPar + 1]);  // 2:2/2:14 → new endpoints
      /* Expose corners for post-painter fill + silver outline (same path as cockpitPanels).
         Winding is CCW in screen space so cross-product cull keeps the front-facing side:
         starboard: kink2→2:sI→kPar→kink1  port: kink2→kink1→kPar+1→2:N-sI  */
      _frontWin = [
        [_kBase,   _kPar,        rb[fR]+sI,       _kBase+1],  // starboard — CCW from starboard
        [_kBase+1, rb[fR]+(N-sI), _kPar+1,        _kBase  ],  // port — CCW from port
      ];
    }
    /* Center post */
    if (aR != null) {
      SL_.push([rb[fR]+0, rb[aR]+0]);
    }
  }
  /* Fuselage ↔ non-tube connections */
  const wStn = rb[_tailData ? _ringNear(0.001) : nNose];
  const tail = rb[_tailData ? _ringNear(_vsRL) : nNose+2], tailAft = rb[_tailData ? _ringNear(_vsRT) : nNose+3];
  E_.push(
    ...(_wPl ? [] : [
    [wStn+6, b+0],[wStn+6, b+1],[wStn+10, b+4],[wStn+10, b+5],   // fuselage → lower wing root
    [wStn+6, b+116],[wStn+6, b+117],[wStn+10, b+120],[wStn+10, b+121],  // fuselage → upper wing root
    ]),
    [tail,         b+8],[tailAft, b+9],
    [tail+N4, b+12],[tail+N3, b+16],
  );
  /* Non-tube edges */
  E_.push(
    ...(_wPl ? [] : [
    // R wing lower: LE spanwise + TE spanwise (flap / aileron) + chords
    [b+0,b+124],[b+124,b+2], [b+1,b+125],[b+132,b+3],
    [b+0,b+136],[b+136,b+1], [b+124,b+138],[b+138,b+144],[b+144,b+132],
    [b+2,b+146],[b+146,b+3], [b+136,b+138],[b+144,b+146],
    // R wing upper
    [b+116,b+126],[b+126,b+118], [b+117,b+127],[b+133,b+119],
    [b+116,b+212],[b+212,b+137],[b+137,b+117], [b+126,b+213],[b+213,b+139],[b+139,b+145],[b+145,b+133],
    [b+212,b+216],[b+216,b+218],[b+218,b+220],[b+220,b+213],  // R spoiler hinge spanwise (4 segs)
    [b+216,b+217],[b+218,b+219],[b+220,b+221],                // R spoiler panel chords
    [b+118,b+147],[b+147,b+119], [b+137,b+217],[b+217,b+219],[b+219,b+221],[b+221,b+139],[b+145,b+147],
    // R wing LE+hinge thickness (LE routed through nose vertex)
    [b+116,b+152],[b+152,b+0],[b+126,b+153],[b+153,b+124],[b+118,b+154],[b+154,b+2],
    [b+152,b+153],[b+153,b+154],                           // R LE nose span
    [b+136,b+137],[b+138,b+139],[b+144,b+145],[b+146,b+147],
    [b+136,b+138],[b+137,b+139],
    // L wing lower
    [b+4,b+128],[b+128,b+6], [b+5,b+129],[b+134,b+7],
    [b+4,b+140],[b+140,b+5], [b+128,b+142],[b+142,b+148],[b+148,b+134],
    [b+6,b+150],[b+150,b+7], [b+142,b+143],[b+148,b+150],
    // L wing upper
    [b+120,b+130],[b+130,b+122], [b+121,b+131],[b+135,b+123],
    [b+120,b+214],[b+214,b+141],[b+141,b+121], [b+130,b+215],[b+215,b+143],[b+143,b+149],[b+149,b+135],
    [b+214,b+222],[b+222,b+224],[b+224,b+226],[b+226,b+215],  // L spoiler hinge spanwise (4 segs)
    [b+222,b+223],[b+224,b+225],[b+226,b+227],                // L spoiler panel chords
    [b+122,b+151],[b+151,b+123], [b+141,b+223],[b+223,b+225],[b+225,b+227],[b+227,b+143],[b+149,b+151],
    // L wing LE+hinge thickness (LE routed through nose vertex)
    [b+120,b+155],[b+155,b+4],[b+130,b+156],[b+156,b+128],[b+122,b+157],[b+157,b+6],
    [b+155,b+156],[b+156,b+157],                           // L LE nose span
    [b+140,b+141],[b+142,b+143],[b+148,b+149],[b+150,b+151],
    [b+140,b+142],[b+141,b+143],
    ]),   // the legacy wing
    ...(_vsNew ? [] : [
    // V-stab airfoil edges (b+160..b+171, b+232/233 LE nose)
    [b+160,b+232],[b+232,b+161],[b+162,b+163],[b+164,b+165],  // root: LE nose halves + hinge/TE
    [b+166,b+233],[b+233,b+167],[b+168,b+169],[b+170,b+171],  // tip:  LE nose halves + hinge/TE
    [b+232,b+233],                                             // LE nose spanwise
    [b+160,b+166],[b+161,b+167],                              // LE spanwise +Y/-Y
    [b+162,b+168],[b+163,b+169],                     // hinge spanwise
    [b+164,b+170],[b+165,b+171],                     // TE spanwise
    ]),
    ...(_hsNew ? [] : [
    // R h-stab airfoil edges (b+172..b+183)
    [b+172,b+173],[b+174,b+175],[b+176,b+177],       // R root thickness
    [b+178,b+179],[b+180,b+181],[b+182,b+183],       // R tip thickness
    [b+172,b+178],[b+173,b+179],                     // R LE spanwise
    [b+174,b+180],[b+175,b+181],                     // R hinge spanwise
    [b+176,b+182],[b+177,b+183],                     // R TE spanwise
    // L h-stab airfoil edges (b+184..b+195)
    [b+184,b+185],[b+186,b+187],[b+188,b+189],       // L root thickness
    [b+190,b+191],[b+192,b+193],[b+194,b+195],       // L tip thickness
    [b+184,b+190],[b+185,b+191],                     // L LE spanwise
    [b+186,b+192],[b+187,b+193],                     // L hinge spanwise
    [b+188,b+194],[b+189,b+195],                     // L TE spanwise
    ]),
    ...(_wPl ? [] : [
    [_wgRLE,b+100],[_wgRLE+2,b+101],[b+100,b+101],[_wgRLE,_wgRLE+2],   // R winglet (LE, TE, tip chord, root chord)
    [_wgRLE+1,b+102],[_wgRLE+3,b+103],[b+102,b+103],[_wgRLE+1,_wgRLE+3], // L winglet
    ...(_wlType === 'split' ? [
      [_wgRLE,_wgLo+0],[_wgRLE+2,_wgLo+2],[_wgLo+0,_wgLo+2],   // R split lower feather: LE, TE, tip chord
      [_wgRLE+1,_wgLo+1],[_wgRLE+3,_wgLo+3],[_wgLo+1,_wgLo+3], // L split lower feather
    ] : []),
    ]),
    /* R engine rings A-E */
    [b+20,b+21],[b+21,b+22],[b+22,b+23],[b+23,b+24],[b+24,b+25],[b+25,b+26],[b+26,b+27],[b+27,b+20],
    [b+28,b+29],[b+29,b+30],[b+30,b+31],[b+31,b+32],[b+32,b+33],[b+33,b+34],[b+34,b+35],[b+35,b+28],
    [b+36,b+37],[b+37,b+38],[b+38,b+39],[b+39,b+40],[b+40,b+41],[b+41,b+42],[b+42,b+43],[b+43,b+36],
    [b+44,b+45],[b+45,b+46],[b+46,b+47],[b+47,b+48],[b+48,b+49],[b+49,b+50],[b+50,b+51],[b+51,b+44],
    [b+52,b+53],[b+53,b+54],[b+54,b+55],[b+55,b+56],[b+56,b+57],[b+57,b+58],[b+58,b+59],[b+59,b+52],
    /* R engine longerons A→B→C→D→E */
    [b+20,b+28],[b+22,b+30],[b+24,b+32],[b+26,b+34],
    [b+28,b+36],[b+30,b+38],[b+32,b+40],[b+34,b+42],
    [b+36,b+44],[b+38,b+46],[b+40,b+48],[b+42,b+50],
    [b+44,b+52],[b+46,b+54],[b+48,b+56],[b+50,b+58],
    /* R engine pylon: fan cowl → pylon top fwd/aft + chord */
    [b+28,b+112],[b+28,b+113],[b+112,b+113],
    /* L engine rings A-E */
    [b+60,b+61],[b+61,b+62],[b+62,b+63],[b+63,b+64],[b+64,b+65],[b+65,b+66],[b+66,b+67],[b+67,b+60],
    [b+68,b+69],[b+69,b+70],[b+70,b+71],[b+71,b+72],[b+72,b+73],[b+73,b+74],[b+74,b+75],[b+75,b+68],
    [b+76,b+77],[b+77,b+78],[b+78,b+79],[b+79,b+80],[b+80,b+81],[b+81,b+82],[b+82,b+83],[b+83,b+76],
    [b+84,b+85],[b+85,b+86],[b+86,b+87],[b+87,b+88],[b+88,b+89],[b+89,b+90],[b+90,b+91],[b+91,b+84],
    [b+92,b+93],[b+93,b+94],[b+94,b+95],[b+95,b+96],[b+96,b+97],[b+97,b+98],[b+98,b+99],[b+99,b+92],
    /* L engine longerons */
    [b+60,b+68],[b+62,b+70],[b+64,b+72],[b+66,b+74],
    [b+68,b+76],[b+70,b+78],[b+72,b+80],[b+74,b+82],
    [b+76,b+84],[b+78,b+86],[b+80,b+88],[b+82,b+90],
    [b+84,b+92],[b+86,b+94],[b+88,b+96],[b+90,b+98],
    /* L engine pylon: fan cowl → pylon top fwd/aft + chord */
    [b+68,b+114],[b+68,b+115],[b+114,b+115],
  );

  /* winglet:"none" — drop the winglet faces/edges entirely (raked tips, e.g. 777).
     Zeroing height alone leaves a wing-thickness sliver that still reads as a winglet. */
  if (_wlType === 'none') {
    const _wlV = new Set([b+100, b+101, b+102, b+103]);
    for (let i = F_.length - 1; i >= 0; i--)
      if (F_[i].some(v => _wlV.has(v))) { F_.splice(i, 1); FC_.splice(i, 1); }
    for (let i = E_.length - 1; i >= 0; i--)
      if (E_[i].some(v => _wlV.has(v))) E_.splice(i, 1);
  }

  /* Face ranges by part, from here on (nothing after splices faces out): geo.parts
     [{ name, from }] — a face's part is the last mark at or before it; faces ahead of the
     first mark (the tube, the legacy faces) go by their colour. For display/sort-check.js. */
  const parts = [], _part = name => parts.push({ name, from: F_.length });
  _part('core nozzle');
  /* Core nozzle (data-driven stepped exhaust, e.g. GE90) — a concentric octagonal
     lofted tube behind the fan cowl, from np.coreNozzle = [[xOffsetFromIntake, radius]].
     Both engines; dark engine-interior colour (10). Appended (own vertex indices). */
  if (!_nac && np.coreNozzle && np.coreNozzle.length >= 2) {   // a nacelle profile lathes its own core
    for (const sgn of [1, -1]) {
      const ecy = sgn * ey, cnRows = [];
      for (const [xo, rr] of np.coreNozzle) {
        const x = eA - xo, r7r = rr * 0.7071, row = V_.length;
        V_.push(
          [x, ecy,     ez+rr ], [x, ecy+r7r, ez+r7r],
          [x, ecy+rr,  ez     ], [x, ecy+r7r, ez-r7r],
          [x, ecy,     ez-rr ], [x, ecy-r7r, ez-r7r],
          [x, ecy-rr,  ez     ], [x, ecy-r7r, ez+r7r],
        );
        cnRows.push(row);
      }
      for (let i = 0; i < cnRows.length - 1; i++) {
        const cnCol = i === 0 ? 17 : 10;   // section 1 silver (17); sections 2-3 + plug black (10)
        for (let s = 0; s < 8; s++) {
          const sj = (s + 1) % 8;
          F_.push([cnRows[i]+s, cnRows[i]+sj, cnRows[i+1]+sj, cnRows[i+1]+s]); FC_.push(cnCol);
        }
      }
    }
  }

  _part('spinner');
  /* Fan spinner — a forward-pointing cone at each engine intake (3-D, so it shows
     from the side where the 2-D fan face goes edge-on). Dark, sized off the fan. A nacelle
     profile lathes its own. */
  if (!_nac) {
    const spR = er * 0.16, spR7 = spR * 0.7071;
    for (const sgn of [1, -1]) {
      const scy = sgn * ey, base = V_.length;
      V_.push(   // base ring on the fan-disk plane (eB) so it co-centres with the 2-D fan face
        [eB, scy,     ez+spR ], [eB, scy+spR7, ez+spR7],
        [eB, scy+spR, ez     ], [eB, scy+spR7, ez-spR7],
        [eB, scy,     ez-spR ], [eB, scy-spR7, ez-spR7],
        [eB, scy-spR, ez     ], [eB, scy-spR7, ez+spR7],
      );
      const tip = V_.length;
      V_.push([eA, scy, ez]);   // tip forward at the intake plane
      for (let s = 0; s < 8; s++) { F_.push([tip, base + (s+1)%8, base + s]); FC_.push(4); }
    }
  }

  _part('belly fairing');
  /* Belly fairing (wing-to-body fairing) — its OWN structure built onto the lower
     fuselage (see DWG head-on cross-section): a wider, flatter-bottomed lobe that
     flares past the fuselage circle on both sides and drops below the belly, with
     its crest tucked up inside the fuselage (hidden by the painter's algorithm).
     Appended as separate rings so it doesn't disturb the tube's vertex indices.
       maxWidth = half-width at widest (> r);  maxDepth = drop below the belly.
     Cross-section is a super-ellipse (exponent > 2 ⇒ flat bottom + fuller sides);
     it morphs from the plain fuselage circle at the fore/aft ends to the full lobe
     across a flat-topped envelope so it sits along the whole wing box. */
  const bf = np.bellyFairing;
  if (!_bf && bf && bf.fromX != null && bf.toX != null) {   // the legacy lobe (no stations)
    const maxHW = bf.maxWidth ?? r, depth = bf.maxDepth ?? 0, nF = 16, ramp = 0.26;
    const fRows = [];
    for (let i = 0; i <= nF; i++) {
      const prog = i / nF, x = bf.fromX + (bf.toX - bf.fromX) * prog;
      // flat-topped envelope: smoothstep up over the first `ramp`, hold, down over the last
      let t;
      if (prog < ramp)          { const u = prog / ramp;       t = u * u * (3 - 2 * u); }
      else if (prog > 1 - ramp) { const u = (1 - prog) / ramp; t = u * u * (3 - 2 * u); }
      else                        t = 1;
      const halfW = r + t * (maxHW - r);
      const ztop  = r * (1 - 0.78 * t);      // crest tucks from +r (fuselage) up under the skin
      const zbot  = -(r + t * depth);        // keel drops below the belly
      const Vz = (ztop - zbot) * 0.5, czf = (ztop + zbot) * 0.5;
      const nExp = 2 + t * 1.1;              // 2 = circle (ends) → ~3 flat-bottomed lobe (mid)
      const p = 2 / nExp;
      const row = V_.length;
      for (let si = 0; si < N; si++) {
        const a = Math.PI * 0.5 - (si / N) * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        const y = halfW * Math.sign(ca) * Math.pow(Math.abs(ca), p);
        const z = czf + Vz * Math.sign(sa) * Math.pow(Math.abs(sa), p);
        V_.push([x, y, z]);
      }
      fRows.push(row);
    }
    // Only draw faces that poke OUT past the fuselage skin — the belly lobe.
    // Faces at/inside the skin (the crest tucked up inside, the fore/aft fade)
    // are skipped, so the fairing never wraps around the upper fuselage.
    for (let i = 0; i < nF; i++)
      for (let si = 0; si < N; si++) {
        const sj = (si + 1) % N;
        const q = [fRows[i]+si, fRows[i]+sj, fRows[i+1]+sj, fRows[i+1]+si];
        let rho = 0;
        for (const vi of q) rho += Math.hypot(V_[vi][1], V_[vi][2]);
        if (rho / 4 < r * 1.012) continue;   // inside/on the skin → not part of the lobe
        F_.push(q); FC_.push(0);   // fuselage colour
      }
  }

  _part('nacelle');
  /* ── High-resolution (16-vert) nacelle skin (appended last, after the belly fairing,
     so it doesn't disturb any other vertex indices) ────────────────────────────────
     The 8-vert engine rings (b+20..99) stay as anchors for the 2-D fan-face math and
     the TR/chevron overlays; this 16-gon skin is the visible cowl (replaces the 8-vert
     tube faces) for a rounder cross-section. */
  const fanDiscs = [];   // a nacelle profile's fan discs: { face (the forward one), ring, n }
  {
    const NE = 16;
    const _chevD = np.chevronDepth ?? 0;   // fan-cowl TE chevron tooth depth (aft), model units
    const ringHi = (x, yc, zc, rr, ys, flat) => {
      const zMin = zc - rr + flat, out = [];
      for (let k = 0; k < NE; k++) {
        const th = k / NE * Math.PI * 2;
        let zz = zc + Math.cos(th) * rr;
        if (flat > 0 && zz < zMin) zz = zMin;
        out.push([x, yc + Math.sin(th) * rr * ys, zz]);
      }
      return out;
    };
    const _rs = [er, efr, _rBody, _rBody, erc];
    const _gapCol = [4, 4, 7, 4];   // A→B, B→C, C→D (TR zone, col 7), D→E
    /* Engine span stations. Inboard pair at (ey, ez); the optional outboard pair (ey2)
       rides the wing higher (dihedral) and offset along x (LE sweep) — same wing-camber
       math the pylon + fan-face code in outside.js uses, so all four nacelles register. */
    const _xsIn  = [eA, eB, eC, eD, eE];
    const _engCfg = [
      { yc:  ey, ys:  1, ez, xs: _xsIn },
      { yc: -ey, ys: -1, ez, xs: _xsIn },
    ];
    if (np.ey2) {
      const ey2 = np.ey2;
      const _z0 = -wr + wzShift, _zB = wzh + wzShift, _zT = dh + wzShift;
      const _wCz = (y) => y <= wh
        ? _z0 + (y - wr) / Math.max(wh - wr, 1e-9) * (_zB - _z0)
        : _zB + (y - wh) / Math.max(hs - wh, 1e-9) * (_zT - _zB);
      const ez2     = _wCz(ey2) + (ez - _wCz(ey));
      const _exOff2 = (ey2 - ey) / Math.max(hs - wr, 1e-9) * (tLE - rLE);
      const _xsOut  = _xsIn.map(x => x + _exOff2);
      _engCfg.push({ yc:  ey2, ys:  1, ez: ez2, xs: _xsOut });
      _engCfg.push({ yc: -ey2, ys: -1, ez: ez2, xs: _xsOut });
    }
    const cap = (rbase, rev, n = NE) => { const f = []; for (let s = 0; s < n; s++) f.push(rbase + (rev ? n-1-s : s)); return f; };
    /* a nacelle profile: its lines lathed round the axis — the shell (duct, lip, outside), the core
       (cowl, nozzle exit, plug), the spinner — and the fan's disc, dark both ways (the 2-D fan face
       paints over it from the front; from behind it closes the duct) */
    const NL = opts.fineSurfaces ? 48 : NE;
    const _py = np.pylon;
    /* with a pylon, the shell and core rings get two more vertices where the pylon's walls meet
       them (half-width hw at that x): the faces under the pylon and beside it are separate faces,
       so each sorts by its own depth — one face half under, half beside the pylon can't */
    const _pyHW = _py ? (xm => radiusAt(_py.halfWidth, xm)) : null;
    const _angles = (x, rr, seam) => {
      const a = []; for (let k = 0; k < NL; k++) a.push(k / NL * Math.PI * 2);
      if (!seam || !_pyHW) return a;
      const t = Math.asin(Math.min(_pyHW(x * 1852) / Math.max(rr, 1e-12), Math.sin(0.8 * Math.PI * 2 / NL)));
      return [0, t, ...a.slice(1), Math.PI * 2 - t];
    };
    for (const _ec of _nac ? _engCfg : []) {
      const { yc, ys, xs: _xs } = _ec, zc = _ec.ez, x0 = _xs[0];
      const ring = (x, rr, seam = false) => {
        const r0 = V_.length;
        for (const th of _angles(x, rr, seam)) V_.push([x0 - x, yc + Math.sin(th) * rr * ys, zc + Math.cos(th) * rr]);
        return r0;
      };
      const lathe = (line, seam = false) => {
        const n = _angles(1, 1, seam).length;
        let a = ring(line[0][0], line[0][1], seam);
        for (let i = 1; i < line.length; i++) {
          const nb = ring(line[i][0], line[i][1], seam);
          for (let k = 0; k < n; k++) {
            const kj = (k + 1) % n;
            F_.push(ys > 0 ? [a+k, a+kj, nb+kj, nb+k] : [a+k, nb+k, nb+kj, a+kj]); FC_.push(line[i][2]);
          }
          a = nb;
        }
      };
      lathe(_nac.shell, true); lathe(_nac.core, true); lathe(_nac.spinner);
      const fd = ring(_nac.fan.x, _nac.innerAt(_nac.fan.x));
      F_.push(cap(fd, ys > 0, NL)); FC_.push(10);
      F_.push(cap(fd, ys < 0, NL)); FC_.push(10);
      /* the fan's blades are painted on the disc's forward face (outside-engines-draw.js
         collectFanFaces), so they take its place in the painter's order */
      const fwd = [F_.length - 2, F_.length - 1].find(fi => {
        const [a, b, c] = F_[fi].map(i => V_[i]);
        return (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]) > 0;   // the normal's x: forward
      });
      fanDiscs.push({ face: fwd, ring: fd, n: NL });
    }
    /* a measured pylon (aircraft.pylon — scripts/glb-engine.mjs): lofted through the stations of its
       top, bottom and half-width lines (metres, x aft of the lip, z above the engine's axis) — a box
       section, its corners chamfered in the fine build; both ends capped */
    _part('pylon');
    /* The pylon is clipped to what it meets, so none of it is buried (a buried face paints over
       what hides it — there's no depth buffer): its bottom to the nacelle's outside (behind the
       trailing edge, the core cowl and the plug), its top, from the wing's leading edge aft, to the
       wing's underside — each taken at the pylon's walls. Stations: the measured lines', the
       nacelle's, the trailing edge's step, the leading edge, the underside every half metre. */
    const _nm = np.nacelle;
    const _surf = _nm ? (xm => {   // the nacelle's surface height under the pylon's wall at xm (metres above the axis)
      const xTE = _nm.outer.at(-1)[0], xN = _nm.core.at(-1)[0];
      const r = xm <= xTE ? radiusAt(_nm.outer, xm) : xm <= xN ? radiusAt(_nm.core, xm) : radiusAt(_nm.plug, xm);
      const hw = radiusAt(_py.halfWidth, xm);
      return r > hw ? Math.sqrt(r * r - hw * hw) : -Infinity;
    }) : null;
    for (const _ec of _py ? _engCfg : []) {
      const { yc, ys, xs: _xs } = _ec, zc = _ec.ez, x0 = _xs[0], M = 1 / 1852;
      const xA = _py.halfWidth[0][0], xB = _py.halfWidth.at(-1)[0], inP = x => x > xA && x < xB;
      const pl = _wPl ? _wPl.at(yc) : null, xLE = pl ? (x0 - pl.le) / M : Infinity, xTEw = pl ? (x0 - pl.te) / M : Infinity;
      const wingLow = xm => {   // the wing's underside at the pylon's walls (metres above the axis), aft of its LE
        if (!pl || xm < xLE || xm > xTEw) return Infinity;
        const X = x0 - xm * M, hw = radiusAt(_py.halfWidth, xm) * M;
        return Math.min(...[yc - hw, yc + hw].map(y => (_wPl.lowerZ(y, _wPl.chordFrac(y, X)) - zc) / M));
      };
      const extra = [];
      if (_nm) { for (const L of [_nm.outer, _nm.core, _nm.plug]) for (const [x] of L) extra.push(x);
                 extra.push(_nm.outer.at(-1)[0] + 0.001, _nm.core.at(-1)[0] + 0.001); }
      if (pl) { extra.push(xLE - 0.001, xLE); for (let x = xLE + 0.5; x < Math.min(xB, xTEw); x += 0.5) extra.push(x); }
      const xsP = [...new Set([..._py.top, ..._py.bottom, ..._py.halfWidth].map(p => p[0]).concat(extra.filter(inP)))].sort((a, b) => a - b);
      const rings = xsP.map(x => {
        let bot = radiusAt(_py.bottom, x), tp = radiusAt(_py.top, x);
        if (_surf) bot = Math.max(bot, _surf(x));
        tp = Math.max(Math.min(tp, wingLow(x)), bot);
        const hw = radiusAt(_py.halfWidth, x) * M, zt = zc + tp * M, zb = zc + bot * M;
        const X = x0 - x * M, Y = s => yc + s * hw * ys, r0 = V_.length;
        if (opts.fineSurfaces) {   // chamfered: top → +y side → bottom → −y side, as the nacelle's rings run
          const c = Math.min(hw * 0.45, (zt - zb) * 0.25), cy = c / Math.max(hw, 1e-12);
          V_.push([X, Y(1 - cy), zt], [X, Y(1), zt - c], [X, Y(1), zb + c], [X, Y(1 - cy), zb],
                  [X, Y(cy - 1), zb], [X, Y(-1), zb + c], [X, Y(-1), zt - c], [X, Y(cy - 1), zt]);
        } else V_.push([X, Y(1), zt], [X, Y(1), zb], [X, Y(-1), zb], [X, Y(-1), zt]);
        return r0;
      });
      const NP = opts.fineSurfaces ? 8 : 4;
      for (let i = 1; i < rings.length; i++) {
        const a = rings[i - 1], nb = rings[i];
        for (let k = 0; k < NP; k++) {
          const kj = (k + 1) % NP;
          F_.push(ys > 0 ? [a+k, a+kj, nb+kj, nb+k] : [a+k, nb+k, nb+kj, a+kj]); FC_.push(0);
        }
      }
      F_.push(cap(rings[0], ys > 0, NP)); FC_.push(0);
      F_.push(cap(rings.at(-1), ys < 0, NP)); FC_.push(0);
    }
    _part('nacelle');
    for (const _ec of _nac ? [] : _engCfg) {
      const { yc, ys, xs: _xs } = _ec, _ecz = _ec.ez;
      const rbHi = [];
      for (let ri = 0; ri < 5; ri++) {
        rbHi.push(V_.length);
        for (const v of ringHi(_xs[ri], yc, _ecz, _rs[ri], ys, _flat[ri])) V_.push(v);
      }
      for (let g = 0; g < 4; g++) {           // tube faces — 4 gaps × NE quads, L winding mirrored
        const a = rbHi[g], nb = rbHi[g+1];
        for (let s = 0; s < NE; s++) {
          const sj = (s + 1) % NE;
          F_.push(ys > 0 ? [a+s, a+sj, nb+sj, nb+s] : [a+s, nb+s, nb+sj, a+sj]);
          FC_.push(_gapCol[g]);
        }
      }
      F_.push(cap(rbHi[0], ys > 0)); FC_.push(10);   // intake bore  (+x normal, dark)
      F_.push(cap(rbHi[4], ys < 0)); FC_.push(10);   // nozzle exit  (-x normal, dark)
      if (_chevD > 0) {   // fan-cowl TE chevrons — aft-pointing teeth on the eE (nozzle) ring
        const _eE = _xs[4], _eD = _xs[3];
        const NC = 16, taperR = (erc - _rBody) / (_eE - _eD);   // cowl boat-tail dr/dx near the TE
        const vAt = (xoff, ang) => {
          const rr = erc - taperR * xoff, zMin = _ecz - rr + _flat[4];   // radius follows the taper aft
          let zz = _ecz + Math.cos(ang) * rr;
          if (_flat[4] > 0 && zz < zMin) zz = zMin;
          return [_eE - xoff, yc + Math.sin(ang) * rr * ys, zz];
        };
        const rb0 = V_.length; for (let k = 0; k < NC; k++) V_.push(vAt(0,      k / NC * 2 * Math.PI));
        const tb0 = V_.length; for (let k = 0; k < NC; k++) V_.push(vAt(_chevD, (k + 0.5) / NC * 2 * Math.PI));
        for (let k = 0; k < NC; k++) {   // each tooth: base = root[k]→root[k+1], tip aft between them
          const kj = (k + 1) % NC;
          F_.push([rb0+k, rb0+kj, tb0+k]); FC_.push(4);
          F_.push([rb0+k, tb0+k, rb0+kj]); FC_.push(4);   // double-sided so teeth show from any angle
        }
      }
    }
  }

  _part('dorsal fillet');
  /* ── Dorsal fin fairing — the prominent triangular blend that extends the fin LE
     forward down onto the fuselage spine (data-driven via np.dorsalFillet + np.vstab):
     A = fillet LE on the spine, B = structural fin root LE on the spine, C = apex where
     the fillet LE merges into the fin LE at blendZ. Flat centreplane triangle, body-
     coloured, double-sided so it reads from either side. */
  if (np.dorsalFillet && _vs) {
    const _df = np.dorsalFillet;
    const _dfFrac  = Math.max(0, Math.min(1, (_df.blendZ - r) / (vstabZ - r)));
    const _dfApexX = _vsRL + (_vsTL - _vsRL) * _dfFrac;
    const _dfB = V_.length;
    V_.push([_df.leX, 0, _tailData ? _fusAt(_df.leX).top : r], [_vsRL, 0, _vsZL], [_dfApexX, 0, _df.blendZ]);
    F_.push([_dfB, _dfB + 1, _dfB + 2]); FC_.push(2);   // vtail colour (tail livery red)
    F_.push([_dfB, _dfB + 2, _dfB + 1]); FC_.push(2);
    E_.push([_dfB, _dfB + 2], [_dfB + 1, _dfB + 2]);   // LE ridge + aft edge as wireframe
  }

  _part('tail');
  /* The stabiliser and the fin in the station form: the lifting-surface builder, the
     roots seated on the measured fuselage; their control surfaces (elevator, rudder)
     turn about their hinges (geo.anim.surfaces, deflect() in display/lifting-surface.js).
     The legacy outline anchors follow root and tip (b+12..19 the stabiliser, b+8..11
     the fin, which the Swiss cross is drawn on); geo.rudderRim outlines the rudder on
     each face for the livery's gap line. */
  const surfaces = [];
  let rudderRim = null, finFaces = null;
  const covered = [];   // the flap bay's faces seen only when it opens (lifting-surface.js)
  const _addSurface = ls => {
    const o = V_.length, fo = F_.length;
    for (const c of ls.covered ?? []) covered.push({ ...c, face: c.face + fo });
    V_.push(...ls.V);
    for (let i = 0; i < ls.F.length; i++) { F_.push(ls.F[i].map(v => v + o)); FC_.push(ls.FC[i]); }
    for (const e of ls.E) E_.push([e[0] + o, e[1] + o]);
    for (const h of ls.hinges) surfaces.push({ ...h, idx: h.idx.map(v => v + o),
      ...(h.rim ? { rim: { up: h.rim.up.map(v => v + o), lo: h.rim.lo.map(v => v + o) } } : {}) });
  };
  if (_hsNew) {
    const ls = buildLiftingSurface(_hd, { fine: !!opts.fineSurfaces, col: 3, seat: _tailData ? _fusHalfW : null });
    _addSurface(ls);
    for (const ol of ls.outline) {
      const k = ol.side > 0 ? 12 : 16;
      V_[b+k] = ol.rootLE.slice(); V_[b+k+1] = ol.rootTE.slice(); V_[b+k+2] = ol.tipLE.slice(); V_[b+k+3] = ol.tipTE.slice();
    }
  }
  if (_vsNew) {
    const ls = buildLiftingSurface(np.vstab, { vertical: true, fine: !!opts.fineSurfaces, col: 2,
      seat: _tailData ? x => _fusAt(x).top : null });
    finFaces = [F_.length, F_.length + ls.F.length];   // the livery maps vtail decals onto these
    _addSurface(ls);
    /* the outline's tip at the top of the fin's control surface (below the rounded tip,
       whose last station has little chord left), else at the tip */
    const ol = ls.outline[0], zTop = Math.min(np.vstab.surfaces?.[0]?.to ?? Infinity, vstabZ);
    let j = 0; while (j < _vsSt.length - 2 && _vsSt[j + 1].z < zTop) j++;
    const s0 = _vsSt[j], s1 = _vsSt[j + 1], f = Math.max(0, Math.min(1, (zTop - s0.z) / (s1.z - s0.z)));
    const tLE = s0.le + f * (s1.le - s0.le), tTE = s0.te + f * (s1.te - s0.te);
    V_[b+8] = ol.rootLE.slice(); V_[b+9] = ol.rootTE.slice(); V_[b+10] = [tLE, 0, zTop]; V_[b+11] = [tTE, 0, zTop];
    const ru = surfaces.find(h => h.name === 'rudder');
    /* the livery's order: +y root hinge → root TE → tip TE → tip hinge, −y the reverse way round */
    if (ru) rudderRim = [ru.rim.up, [ru.rim.lo[0], ru.rim.lo[3], ru.rim.lo[2], ru.rim.lo[1]]];
  }

  _part('wing');
  /* The wing in the station form: the lifting-surface builder, the root seated on the
     measured fuselage; faces in the wing colour (1: the wing-root occlusion and the wing
     view go by it), the winglet — outboard of the last upright station — in the
     winglet's (9). Its control surfaces (the ailerons so far) join geo.anim.surfaces. The livery's winglet anchors (b+118/147/
     101/100 R, b+122/151/103/102 L: root LE, root TE, tip TE, tip LE) move onto the
     winglet's upright part: from its first station canted 45° or more to the tip. */
  let wingFaces = null, _wingRoot = null;
  if (_wPl) {
    const ls = buildLiftingSurface({ stations: np.wing.stations, surfaces: np.wing.surfaces, fairings: np.wing.fairings }, { fine: !!opts.fineSurfaces, col: 1,
      seat: _tailData ? _fusHalfW : null });
    const f0 = F_.length;
    _addSurface(ls);
    _wingRoot = _tailData ? ls.outline.find(o => o.side === 1)?.root : null;
    _part('flap-track pods');
    _wingFairings(np.wing, _wPl, V_, F_, FC_, surfaces);   // the flap-track pods, part of the wing
    wingFaces = [f0, F_.length];
    for (let i = f0; i < F_.length; i++)
      if (F_[i].every(v => Math.abs(V_[v][1]) >= _wPl.tipY - 1e-9)) FC_[i] = 9;
    const st = np.wing.stations, n = st.length - 1;
    const iUp = st.findIndex(s => (s.cant ?? 0) >= 45);
    const P = (s, side, c) => [s.le - c * (s.le - s.te), side * s.y, s.z];   // on the chord line
    const r0 = st[iUp >= 0 ? iUp : n - 1], r1 = st[n];
    for (const [side, k] of [[1, [118, 147, 101, 100]], [-1, [122, 151, 103, 102]]]) {
      V_[b+k[0]] = P(r0, side, 0); V_[b+k[1]] = P(r0, side, 1); V_[b+k[2]] = P(r1, side, 1); V_[b+k[3]] = P(r1, side, 0);
    }
  }

  _part('skin cuts');
  /* Windows as faces of the skin: the lofted nose's cockpit panes and surround
     (nose.profile.windows / .mask) and the cabin windows (geometry.cabinWindows) —
     every tube cell they touch is cut into pieces, glass and surround coloured. */
  const _cabin = opts.cabinCuts && np.cabinWindows?.at?.length ? _cabinWindowRegions(np.cabinWindows, _allRings) : [];
  const cabinWin = np.cabinWindows?.at?.length ? _cabinWindowSpots(np.cabinWindows, _allRings) : null;
  /* Doors (geometry.cabinDoors): the panel inside the seam keeps the skin's colour,
     the seam around it (outline → `seam` inside it) is cut in colour 18 */
  const _cd = np.cabinDoors;
  const _doorIn = opts.cabinCuts && _cd?.at?.length ? _cabinWindowRegions({ ..._cd, outline: _shrink(_cd.outline, _cd.seam ?? 0) }, _allRings) : [];
  const _doorOut = opts.cabinCuts && _cd?.at?.length ? _cabinWindowRegions(_cd, _allRings) : [];
  const cabinDoor = _cd?.at?.length ? _cabinWindowSpots(_cd, _allRings) : null;
  /* The wing root's footprint, cut out of the skin (CUT): the fuselage faces the wing passes
     through split into the pieces above and below it, so nothing of the fuselage lies inside
     the wing — the canvas has no depth buffer. The root section as seated, in (vF, the angle
     from the top toward +y about the ring's centre). */
  const _rootCut = _wingRoot ? [{ col: CUT, poly: [..._wingRoot.up, ..._wingRoot.lo.slice(1, -1).reverse()]
    .map(([x, y, z]) => [x, Math.atan2(y, z - _fusAt(x).cz) * 180 / Math.PI]) }] : [];
  if (np.profileWindows?.length || np.profileMask?.length || _cabin.length || _doorOut.length || _rootCut.length)
    _cutSkinRegions(V_, F_, FC_, rb, N, _allRings.map(g => g.vF), [
      ...(np.profileWindows ?? []).map(poly => ({ poly, col: 8 })),   // glass first: it wins
      ..._cabin.map(poly => ({ poly, col: 8 })),
      ..._doorIn.map(poly => ({ poly, col: SKIN })),                  // the door panel, then its seam
      ..._doorOut.map(poly => ({ poly, col: 18 })),
      ...(np.profileMask ? [{ poly: np.profileMask, col: 5 }] : []),  // the surround
      ..._rootCut,                                                     // where the wing is
    ]);

  /* The gear bays (gear.doors): the doors' seams on the skin and the leaves' panels */
  const _bays = np.gearDoors?.length ? _gearBays(np.gearDoors, V_, F_, FC_, parts) : null;
  const gearDoorSeams = _bays?.seams ?? null, gearDoorLeaves = _bays?.leaves ?? null;

  return { V_, F_, FC_, E_, SE_, SL_, b, r, rb, cabinWin, cabinDoor, rudderRim, finFaces, wingFaces, parts, covered, fanDiscs, gearDoorSeams, gearDoorLeaves, ey: np.ey, ez, wing: w, wzShift,
    winFwdRi: np.winFwdRi, winAftRi: np.winAftRi,
    winSiInner: np.winSiInner, winSiOuter: np.winSiOuter,
    cockpitPanels: np.cockpitPanels, cockpitPanelR: np.cockpitPanelR, cockpitMask: np.cockpitMask, frontWin: _frontWin,
    ey2: np.ey2, er: np.er, erc: np.erc, pz: np.pz, exOff, eLen, efr,
    eApos: eA, eBpos: eB, eCpos: eC, eDpos: eD, eEpos: eE, coreNozzle: _nac ? _nac.coreNozzle : np.coreNozzle,
    nacelle: _nac, fanScale: _nac?.fanScale, pylonBuilt: !!np.pylon,
    anim: { r_rt, r_hs, r_ail, r_sp_rt, r_sp_hs, surfaces } };
}

/* The flap-track fairings of a station-form wing (wing.fairings: [{ y, aft?, rings: [{ x,
   hw, top, bot }] }], measured — scripts/glb-surface.mjs --wing): each pod lofted through
   its rings (an 8-point ellipse each: half-width hw, from bot up to top — the top inside
   the wing), both sides, in the wing colour; nose and tail capped. Its back part moves
   as `aft` says (docs/architecture.md, flap mechanisms): from `split` (a fraction of the
   pod's length; left out: the pivot of the flap above, else that flap's seam) it joins
   the flap's moving vertices — `follows: 'flap'`, rigidly — or, with `ratio`, turns
   that share of the flap's angle about its own split (a hinge of its own,
   kind 'fairing'). No `aft`: a fixed pod. A split ring is doubled, each part capped. */
function _wingFairings(wing, pl, V_, F_, FC_, surfaces) {
  const NR = 8;
  for (const fd of wing.fairings ?? []) for (const side of [1, -1]) {
    const fl = (wing.surfaces ?? []).find(s => s.kind === 'flap' && fd.y >= s.from && fd.y <= s.to);
    const h = fl && surfaces.find(q => q.name === fl.name && q.side === side);
    const R = fd.rings, x0 = R[0].x, x1 = R.at(-1).x;
    /* where the back part starts */
    let sx = null;
    if (fd.aft && h) {
      if (fd.aft.split != null) sx = x0 + fd.aft.split * (x1 - x0);
      else {
        const pv = h.pivots?.find(q => Math.abs(q.y - fd.y) < 1e-9);
        if (pv) sx = pv.p[0];
        else { const t = (fd.y - fl.from) / (fl.to - fl.from), f = fl.hinge[0] + t * (fl.hinge[1] - fl.hinge[0]), p = pl.at(fd.y); sx = p.le - f * (p.le - p.te); }
      }
      if (!(sx < x0 && sx > x1)) sx = null;
    }
    /* the rings, with the split ring put in (twice: the fixed part's tail, the moving part's nose) */
    const rings = [];
    for (let i = 0; i < R.length; i++) {
      rings.push({ ...R[i], mov: sx != null && R[i].x < sx });
      if (sx != null && i < R.length - 1 && R[i].x > sx && R[i + 1].x < sx) {
        const u = (R[i].x - sx) / (R[i].x - R[i + 1].x), lr = k => R[i][k] + u * (R[i + 1][k] - R[i][k]);
        const r = { x: sx, hw: lr('hw'), top: lr('top'), bot: lr('bot') };
        rings.push({ ...r, mov: false, end: true }, { ...r, mov: true, start: true });
      }
    }
    const mv = [];
    const rows = rings.map(r => {
      const o = V_.length, cz = (r.top + r.bot) / 2, rz = (r.top - r.bot) / 2;
      for (let k = 0; k < NR; k++) { const a = k / NR * 2 * Math.PI; V_.push([r.x, side * fd.y + r.hw * Math.sin(a), cz + rz * Math.cos(a)]); }
      if (r.mov) for (let k = 0; k < NR; k++) mv.push(o + k);
      return { o, c: [r.x, side * fd.y, cz], r };
    });
    /* nothing inside the wing (the canvas has no depth buffer): a vertex above the wing's
       underside comes down onto it — at rest, where it is under the wing's chord (the moving
       part follows its flap, the flap's underside is the planform's there) — and a face
       whose every vertex came down lies on the underside, under the wing: left out. So is
       a face that faces up with every vertex under the chord: the wing hides it from above,
       and from below it faces away */
    const onWing = new Set(), underChord = new Set();
    for (const Rw of rows) for (let k = 0; k < NR; k++) {
      const v = V_[Rw.o + k], ay = Math.abs(v[1]), c = pl.chordFrac(ay, v[0]);
      if (c < 0 || c > 1) continue;
      underChord.add(Rw.o + k);
      const zl = pl.lowerZ(ay, c);
      if (v[2] >= zl) { v[2] = zl; onWing.add(Rw.o + k); }
    }
    if (mv.length) {
      if (fd.aft.ratio != null) {
        /* its own hinge across the pod at the split, turning ratio × the flap's angle */
        const sr = rows.find(q => q.r.start).c;
        let a = [sr[0], sr[1] - 1e-4, sr[2]], b = [sr[0], sr[1] + 1e-4, sr[2]];
        const tail = V_[rows.at(-1).o];
        if (rotate(tail, a, b, 0.1)[2] > tail[2]) [a, b] = [b, a];
        surfaces.push({ name: `${fl.name}-fairing`, kind: 'fairing', flap: fl.name, ratio: fd.aft.ratio, side, a, b, idx: mv });
      } else h.idx.push(...mv);
    }
    /* a face wound to face away from `c` (the canvas culls by winding) */
    const face = (idx, c, sgn = 1) => {
      let nx = 0, ny = 0, nz = 0, mx = 0, my = 0, mz = 0;
      for (let i = 0; i < idx.length; i++) {
        const p = V_[idx[i]], q = V_[idx[(i + 1) % idx.length]];
        nx += (p[1] - q[1]) * (p[2] + q[2]); ny += (p[2] - q[2]) * (p[0] + q[0]); nz += (p[0] - q[0]) * (p[1] + q[1]);
        mx += p[0] / idx.length; my += p[1] / idx.length; mz += p[2] / idx.length;
      }
      if (idx.every(v => onWing.has(v))) return;   // on the wing's underside: under the wing
      const out = sgn * (nx * (mx - c[0]) + ny * (my - c[1]) + nz * (mz - c[2]));
      if ((out < 0 ? -nz : nz) > 0 && idx.every(v => underChord.has(v))) return;   // faces up, under the wing
      F_.push(out < 0 ? [...idx].reverse() : idx); FC_.push(1);
    };
    const ring = Rw => Array.from({ length: NR }, (_, k) => Rw.o + k);
    const cap = (Rw, dir) => face(ring(Rw), [Rw.c[0] - dir, Rw.c[1], Rw.c[2]]);   // dir +1: facing forward
    for (let i = 0; i < rows.length - 1; i++) {
      const A = rows[i], B = rows[i + 1];
      if (A.r.end) { cap(A, -1); cap(B, 1); continue; }   // the split: the fixed tail and the moving nose
      const mid = A.c.map((v, n) => (v + B.c[n]) / 2);
      for (let k = 0; k < NR; k++) { const kj = (k + 1) % NR; face([A.o + k, A.o + kj, B.o + kj, B.o + k], mid); }
    }
    cap(rows[0], 1);        // nose cap, facing forward
    cap(rows.at(-1), -1);   // tail cap, facing aft
  }
}

/* Convert full aircraft JSON to the np-form _buildWB expects.
   baseNp supplies fallback values for any field absent from JSON.
   Priority: aircraft JSON > baseNp > _buildWB hardcoded defaults. */
export function _acGeoFromJson(aircraft, baseNp) {
  const nose = aircraft.nose ?? {};
  const jGeo = aircraft.geometry ?? {};
  const r    = jGeo.r ?? nose.r ?? baseNp.r ?? _r;
  /* nose.profile (the lofted nose, sampled here) replaces noseRings; the ring-index
     fields (radomeRi, winFwdRi, …) index noseRings and don't apply to it. */
  const _prof = nose.profile?.stations?.length ? nose.profile : null;
  const rings = _prof ? sampleNoseProfile(_prof, nose.tipX ?? baseNp.tipX)
    : (nose.noseRings ?? baseNp.noseRings ?? []).map(rg => ({
    ...rg, r: rg.rFrac != null ? r * rg.rFrac : rg.r,
    ...(rg.rzTopFrac != null ? { rzTop: r * rg.rzTopFrac } : {}),
  }));
  return {
    ...baseNp,
    tipX:          nose.tipX          ?? baseNp.tipX,
    tipCz:         nose.tipCz         ?? baseNp.tipCz ?? 0,
    noseRings:     rings,
    r,
    radomeRi:      _prof ? undefined : nose.radomeRi ?? baseNp.radomeRi,
    winFwdRi:      _prof ? undefined : nose.winFwdRi ?? baseNp.winFwdRi,
    winAftRi:      _prof ? undefined : nose.winAftRi ?? baseNp.winAftRi,
    winSiInner:    _prof ? undefined : nose.winSiInner ?? baseNp.winSiInner,
    winSiOuter:    _prof ? undefined : nose.winSiOuter ?? baseNp.winSiOuter,
    profileWindows: _prof?.windows,
    profileMask:   _prof?.mask,
    cabinWindows:  jGeo.cabinWindows ?? null,
    cabinDoors:    jGeo.cabinDoors ?? null,
    gearDoors:     aircraft.gear?.doors ?? null,
    cockpitPanels: _prof?.windows ? undefined : nose.cockpitPanels ?? baseNp.cockpitPanels,
    cockpitPanelR: nose.cockpitPanelR ?? baseNp.cockpitPanelR,
    cockpitMask:   _prof?.windows ? null : nose.cockpitMask ?? baseNp.cockpitMask ?? null,
    windows:       nose.windows       ?? baseNp.windows,
    tailX:         jGeo.tailX         ?? baseNp.tailX,
    tailRings:     (jGeo.tailRings ?? baseNp.tailRings)?.map(rg => ({
                     ...rg, ...(rg.rFrac != null ? { r: r * rg.rFrac } : {}) })),
    vstabZ:        jGeo.vstabZ        ?? baseNp.vstabZ,
    hstabY:        jGeo.hstabY        ?? baseNp.hstabY,
    vstabTipLE:    jGeo.vstabTipLE    ?? baseNp.vstabTipLE,
    ey:            jGeo.engineY       ?? baseNp.ey,
    ey2:           jGeo.engineY2      ?? baseNp.ey2,
    ez:            jGeo.engineZ       ?? baseNp.ez,
    er:            jGeo.engineR       ?? baseNp.er,
    erc:           jGeo.engineRC      ?? baseNp.erc,
    engineTopGap:  jGeo.engineTopGap  ?? baseNp.engineTopGap,
    pz:            jGeo.pylonZ        ?? baseNp.pz,
    wing:          aircraft.wing      ?? baseNp.wing,
    vstab:         aircraft.vstab     ?? baseNp.vstab,
    hstab:         aircraft.hstab     ?? baseNp.hstab,
    dorsalFillet:  aircraft.dorsalFillet ?? baseNp.dorsalFillet,
    winglet:       aircraft.winglet   ?? baseNp.winglet,
    wingletGeom:   aircraft.wingletGeom ?? baseNp.wingletGeom,
    wingletSplit:  aircraft.wingletSplit ?? baseNp.wingletSplit,
    eLen:          jGeo.engineLen     ?? baseNp.eLen ?? 1.0,
    fanCowlRatio:  jGeo.fanCowlRatio  ?? baseNp.fanCowlRatio,
    nacelleProfile: jGeo.nacelleProfile ?? baseNp.nacelleProfile,
    coreNozzle:    jGeo.coreNozzle    ?? baseNp.coreNozzle,
    fanCowlLen:    jGeo.fanCowlLen    ?? baseNp.fanCowlLen,
    engineX:       jGeo.engineX       ?? baseNp.engineX,
    nacelleBody:   jGeo.nacelleBody   ?? baseNp.nacelleBody,
    nacelleFlatBottom: jGeo.nacelleFlatBottom ?? baseNp.nacelleFlatBottom,
    cowlTopToWingTop:  jGeo.cowlTopToWingTop  ?? baseNp.cowlTopToWingTop,
    chevronDepth:      jGeo.chevronDepth      ?? baseNp.chevronDepth,
    nacelle:       aircraft.engine?.nacelle ?? baseNp.nacelle,   // the engine model's shape (display/nacelle.js)
    pylon:         aircraft.pylon ?? baseNp.pylon,               // the airframe's, measured (scripts/glb-engine.mjs)
    bellyFairing:  aircraft.bellyFairing ?? baseNp.bellyFairing,
  };
}

/* ── Nose regions: windows and surround cut into the nose cells ─────────────────
   Regions are polygons in (vF, t): t the angle around the section in degrees, 0 at the
   top, 90 at the widest point (right, +y), 180 at the keel — the right side; the left
   is mirrored (t → 360 − t). A cell spans two nose rings and two sides (22.5° for 16);
   each region is cut into convex parts (ear clipping, then merged), each cell clipped
   against the parts (the first region to claim a piece keeps it), and the pieces mapped onto the cell
   bilinearly — so they lie on the cell's own facet, crack-free with its neighbours.  */
const _area2 = P => { let s = 0; for (let i = 0; i < P.length; i++) { const a = P[i], c = P[(i + 1) % P.length]; s += a[0] * c[1] - c[0] * a[1]; } return s; };
function _earClip(poly) {
  let P = _area2(poly) < 0 ? [...poly].reverse() : [...poly];   // counter-clockwise
  const tris = [], cross = (o, a, c) => (a[0] - o[0]) * (c[1] - o[1]) - (a[1] - o[1]) * (c[0] - o[0]);
  const inTri = (q, a, c, d) => cross(a, c, q) >= 0 && cross(c, d, q) >= 0 && cross(d, a, q) >= 0;
  let guard = P.length * P.length;
  while (P.length > 3 && guard-- > 0) {
    let cut = false;
    for (let i = 0; i < P.length; i++) {
      const a = P[(i + P.length - 1) % P.length], c = P[i], d = P[(i + 1) % P.length];
      if (cross(a, c, d) <= 1e-18) continue;                             // reflex
      if (P.some(q => q !== a && q !== c && q !== d && inTri(q, a, c, d))) continue;
      tris.push([a, c, d]); P.splice(i, 1); cut = true; break;
    }
    if (!cut) break;
  }
  if (P.length === 3) tris.push(P);
  return tris;
}
/* Clip polygon S by the half-plane left of edge a→c (keep = +1) or right of it (−1) */
function _clipHalf(S, a, c, keep) {
  const side = q => keep * ((c[0] - a[0]) * (q[1] - a[1]) - (c[1] - a[1]) * (q[0] - a[0]));
  const out = [];
  for (let i = 0; i < S.length; i++) {
    const p = S[i], q = S[(i + 1) % S.length], sp = side(p), sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp >= 0) !== (sq >= 0)) { const f = sp / (sp - sq); out.push([p[0] + f * (q[0] - p[0]), p[1] + f * (q[1] - p[1])]); }
  }
  return out;
}
/* Merge the ear-clip triangles back into a few convex pieces (Hertel–Mehlhorn): drop a
   shared edge whenever the union of its two pieces stays convex. */
function _convexParts(poly) {
  let parts = _earClip(poly);
  const convex = P => P.every((p, i) => { const a = P[(i + P.length - 1) % P.length], c = P[(i + 1) % P.length];
    return (p[0] - a[0]) * (c[1] - a[1]) - (p[1] - a[1]) * (c[0] - a[0]) >= -1e-18; });
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
      const A = parts[i], B = parts[j];
      for (let ai = 0; ai < A.length; ai++) {
        const a0 = A[ai], a1 = A[(ai + 1) % A.length], bi = B.indexOf(a1);
        if (bi < 0 || B[(bi + 1) % B.length] !== a0) continue;          // shared edge a0→a1 / a1→a0
        const U = [...A.slice(0, ai + 1)];
        for (let k = 2; k < B.length; k++) U.push(B[(bi + k) % B.length]);
        U.push(...A.slice(ai + 1));
        if (!convex(U)) continue;
        parts[i] = U; parts.splice(j, 1); merged = true; break outer;
      }
    }
  }
  return parts;
}
/* Split S by convex CCW polygon T → { inside, outside[] }; a piece wholly outside or
   inside isn't cut at all */
function _splitByTri(S, T) {
  const side = (a, c, q) => (c[0] - a[0]) * (q[1] - a[1]) - (c[1] - a[1]) * (q[0] - a[0]);
  for (let e = 0; e < T.length; e++)
    if (S.every(q => side(T[e], T[(e + 1) % T.length], q) <= 0)) return { inside: null, outside: [S] };
  if (S.every(q => T.every((a, e) => side(a, T[(e + 1) % T.length], q) >= 0))) return { inside: S, outside: [] };
  const outside = []; let rest = S;
  for (let e = 0; e < T.length && rest.length >= 3; e++) {
    const a = T[e], c = T[(e + 1) % T.length];
    if (rest.every(q => side(a, c, q) >= 0)) continue;
    const o = _clipHalf(rest, a, c, -1);
    if (o.length >= 3 && Math.abs(_area2(o)) > 1e-22) outside.push(o);
    rest = _clipHalf(rest, a, c, +1);
  }
  return { inside: rest.length >= 3 && Math.abs(_area2(rest)) > 1e-22 ? rest : null, outside };
}
/* geometry.cabinWindows → one polygon in (vF, t) per window, right side. The data:
   `z` the windows' centre height above the fuselage axis, `outline` the shared shape
   as corners [fore, up] along the skin from the centre, `at` each window's vF — all NM.
   At each window the section is the tube's (rings linear between stations, as the
   cells are): its upper half-ellipse gives the centre's angle and the arc length per
   degree there, so the outline keeps its size on the skin wherever the fuselage narrows. */
const SKIN = -1;   // a region colour: the piece is claimed but keeps the cell's colour
const CUT = -2;    // a region colour: the piece is cut away (the wing root's footprint)
/* An outline pulled in by `by` on every side (its box shrunk about the centre) — the
   inner edge of a door's seam */
function _shrink(outline, by) {
  const fo = outline.map(p => p[0]), up = outline.map(p => p[1]);
  const hw = (Math.max(...fo) - Math.min(...fo)) / 2, hh = (Math.max(...up) - Math.min(...up)) / 2;
  return outline.map(([f, u]) => [f * (hw - by) / hw, u * (hh - by) / hh]);
}
function _cabinSection(cw, rings, x) {
  let i = 0; while (i < rings.length - 2 && rings[i + 1].vF > x) i++;
  const a = rings[i], b = rings[i + 1], f = Math.max(0, Math.min(1, (a.vF - x) / (a.vF - b.vF)));
  const g = (R, k) => k === 'ry' ? (R.r ?? R.ry) : k === 'rzTop' ? (R.rzTop ?? R.r ?? R.rz) : (R.cz ?? 0);
  const [ry, rzTop, cz] = ['ry', 'rzTop', 'cz'].map(k => g(a, k) + f * (g(b, k) - g(a, k)));
  const th = Math.acos(Math.max(-1, Math.min(1, (cw.z - cz) / rzTop)));
  return { ry, rzTop, cz, th, perRad: Math.hypot(ry * Math.cos(th), rzTop * Math.sin(th)) };   // arc length per radian
}
function _cabinWindowRegions(cw, rings) {
  return cw.at.map(x => {
    const { th, perRad } = _cabinSection(cw, rings, x);
    return cw.outline.map(([fore, up]) => [x + fore, (th - up / perRad) * 180 / Math.PI]);
  });
}
/* Where each window sits on the skin, for a renderer that draws them as decals: the
   centre {x, y, z} (right side) and the half-length / half-height of the outline's box,
   the height as it stands on the slanting side (arc × sin of the angle from the top). */
function _cabinWindowSpots(cw, rings) {
  const fo = cw.outline.map(p => p[0]), up = cw.outline.map(p => p[1]);
  const hw = (Math.max(...fo) - Math.min(...fo)) / 2, hArc = (Math.max(...up) - Math.min(...up)) / 2;
  const upMid = (Math.max(...up) + Math.min(...up)) / 2;
  return cw.at.map(x => {
    const { ry, th, perRad } = _cabinSection(cw, rings, x);
    const t = th - upMid / perRad;
    return { x, y: ry * Math.sin(t), z: cw.z + upMid * Math.sin(th), hw, hh: hArc * Math.sin(th) };
  });
}
/* The gear bays (gear.doors): each bay's opening as the DWG's side view draws it — its edge
   on the skin, (x, z), the ends on the belly line — put onto the skin on both sides: at
   station x, the outermost point of the skin's lower half at height z. The drawing's belly
   and ours differ by centimetres: the outline's ends lie on the belly line, so their offset
   to our keel is spread along it. Skin: the tube's (and the skin cuts') fuselage and radome
   faces. A bay with `inboard` (NM from the centreline) holds one of a pair of doors that
   don't meet under the keel: its edges stop there and its inboard edge runs along it;
   without it the two sides' doors meet on the centreline (a joint along it).
   `leaves` divide a bay fore and aft (`to`: where a leaf ends, x) — each a door per side,
   hinged on the drawn edge or on the inboard line (`hinge`), `open` 'moving' or 'down'.
   Returns { seams: [{ name, side, pts: [{ p, fi }] }] — every sample on the skin face it
   lies on, for the canvas to paint it with that face —, leaves: [{ name, leaf, side, open,
   grid (rows fore → aft of points inner → edge, closed), hinge [p, p], free (the grid
   column of the free edge), under (the skin faces beneath) }] }. */
function _gearBays(doors, V_, F_, FC_, parts) {
  const tubeEnd = parts.length ? parts[0].from : F_.length;
  const cutsFrom = parts.find(p => p.name === 'skin cuts')?.from ?? F_.length;
  const skin = [];
  for (let i = 0; i < F_.length; i++) {
    if (i >= tubeEnd && i < cutsFrom) continue;
    if (FC_[i] !== 0 && FC_[i] !== 6) continue;
    const f = F_[i];
    if (f.length < 3 || (f[0] === f[1] && f[1] === f[2])) continue;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity;
    for (const v of f) { const q = V_[v]; x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); z0 = Math.min(z0, q[2]); }
    if (z0 < 0) skin.push({ i, f, x0, x1 });
  }
  /* the section of the skin's lower half at x on one side: segments [ya, za, yb, zb, fi] */
  const section = (x, side) => {
    const segs = [];
    for (const { i, f, x0, x1 } of skin) {
      if (x < x0 || x > x1) continue;
      const hit = [];
      for (let k = 0; k < f.length; k++) {
        const a = V_[f[k]], b = V_[f[(k + 1) % f.length]];
        if ((a[0] - x) * (b[0] - x) > 0 || a[0] === b[0]) continue;
        const t = (x - a[0]) / (b[0] - a[0]);
        hit.push([a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
      }
      if (hit.length < 2) continue;
      const [p, q] = hit;
      if (side * p[0] < -1e-9 && side * q[0] < -1e-9) continue;
      if (p[1] > 0 && q[1] > 0) continue;
      segs.push([p[0], p[1], q[0], q[1], i]);
    }
    return segs;
  };
  const keel = segs => segs.reduce((m, s) => Math.min(m, s[1], s[3]), Infinity);
  /* the skin point at height z: the outermost crossing, or the lowest point below the keel */
  const onSkin = (x, z, side, segs) => {
    let best = null;
    for (const [ya, za, yb, zb, fi] of segs) {
      if ((za - z) * (zb - z) > 0 || za === zb) continue;
      const y = ya + (z - za) / (zb - za) * (yb - ya);
      if (!best || side * y > side * best.p[1]) best = { p: [x, y, z], fi };
    }
    if (best) return best;
    return lowest(segs, x);
  };
  const lowest = (segs, x) => {
    let best = null;
    for (const [ya, za, yb, zb, fi] of segs)
      for (const [y, zz] of [[ya, za], [yb, zb]])
        if (!best || zz < best.p[2]) best = { p: [x, y, zz], fi };
    return best;
  };
  /* the skin point of the lower half at lateral y (|y| = w on this side) */
  const atY = (x, w, side, segs) => {
    let best = null;
    for (const [ya, za, yb, zb, fi] of segs) {
      const y = side * w;
      if ((ya - y) * (yb - y) > 0 || ya === yb) continue;
      const z = za + (y - ya) / (yb - ya) * (zb - za);
      if (!best || z < best.p[2]) best = { p: [x, y, z], fi };
    }
    return best;
  };
  const step = 0.1 / 1852;   // a sample every 10 cm along the outline
  const seams = [], leaves = [];
  const along = (x0, x1, w, side, name) => {   // a seam along |y| = w from x0 to x1
    const n = Math.max(1, Math.ceil(Math.abs(x1 - x0) / step)), pts = [];
    for (let j = 0; j <= n; j++) {
      const x = x0 + (x1 - x0) * j / n, q = atY(x, w, side, section(x, side));
      if (q) pts.push(q);
    }
    if (pts.length > 1) seams.push({ name, side, pts });
  };
  for (const bay of doors) {
    if (bay.on === 'wing') { _wingDoor(bay, V_, F_, parts, seams, leaves); continue; }
    if (bay.on === 'leg') continue;   // fixed to a leg: the gear pass draws it
    const { name, outline, inboard } = bay;
    if (!(outline?.length >= 2)) continue;
    const inner = inboard ?? 0;
    for (const side of [1, -1]) {
      const e0 = outline[0], e1 = outline[outline.length - 1];
      const off0 = e0[1] - keel(section(e0[0], side)), off1 = e1[1] - keel(section(e1[0], side));
      const offAt = x => e1[0] === e0[0] ? off0 : off0 + (off1 - off0) * Math.min(1, Math.max(0, (x - e0[0]) / (e1[0] - e0[0])));
      const pts = [];
      for (let k = 0; k < outline.length - 1; k++) {
        const [xa, za] = outline[k], [xb, zb] = outline[k + 1];
        const n = Math.max(1, Math.ceil(Math.hypot(xb - xa, zb - za) / step));
        for (let j = k === 0 ? 0 : 1; j <= n; j++) {
          const x = xa + (xb - xa) * j / n, z = za + (zb - za) * j / n, segs = section(x, side);
          let q = onSkin(x, z - offAt(x), side, segs);
          if (q && inboard != null && side * q.p[1] < inboard) q = atY(x, inboard, side, segs) ?? q;
          if (q) pts.push(q);
        }
      }
      if (!pts.length) continue;
      const edge = pts.slice();
      if (inboard != null) {   // the inboard edge, from the outline's end back to its start
        const xs = pts[pts.length - 1].p[0], xe = pts[0].p[0];
        const n = Math.max(1, Math.ceil(Math.abs(xe - xs) / step));
        for (let j = 1; j <= n; j++) {
          const x = xs + (xe - xs) * j / n, q = atY(x, inboard, side, section(x, side));
          if (q) pts.push(q);
        }
      }
      seams.push({ name, side, pts });
      const xF = Math.max(...edge.map(q => q.p[0])), xA = Math.min(...edge.map(q => q.p[0]));
      if (inboard == null && side === 1) along(xF, xA, 0, side, name + ' centreline');
      if (!bay.leaves?.length) continue;
      /* the edge's outermost point at x, between the samples either side of it */
      const edgeAt = x => {
        let best = null;
        for (let k = 0; k < edge.length - 1; k++) {
          const a = edge[k], b = edge[k + 1];
          if ((a.p[0] - x) * (b.p[0] - x) > 0) continue;
          const t = a.p[0] === b.p[0] ? 0 : (x - a.p[0]) / (b.p[0] - a.p[0]);
          const y = a.p[1] + t * (b.p[1] - a.p[1]), z = a.p[2] + t * (b.p[2] - a.p[2]);
          if (!best || side * y > side * best.p[1]) best = { p: [x, y, z], fi: t < 0.5 ? a.fi : b.fi };
        }
        return best;
      };
      let x0 = xF;
      bay.leaves.forEach((leaf, li) => {
        const x1 = leaf.to ?? xA;
        if (leaf.to != null) {   // the joint to the next leaf, across from the edge to the inner line
          const e = edgeAt(x1), segs = section(x1, side), jp = [];
          if (e) for (let j = 0; j <= 8; j++) {
            const w = Math.abs(e.p[1]) + (inner - Math.abs(e.p[1])) * j / 8, q = atY(x1, w, side, segs);
            if (q) jp.push(q);
          }
          if (jp.length > 1) seams.push({ name: name + ' joint', side, pts: jp });
        }
        const nx = Math.max(2, Math.ceil(Math.abs(x0 - x1) / (0.25 / 1852))), nu = 4, grid = [], under = new Set();
        for (let i = 0; i <= nx; i++) {
          /* the edge read a hair inside the leaf: at a step or the bay's end the edge is upright */
          const x = x0 + (x1 - x0) * i / nx, xi = x + (x1 - x0) * (i === 0 ? 1e-3 : i === nx ? -1e-3 : 0);
          const ei = edgeAt(xi), e = ei && { p: [x, ei.p[1], ei.p[2]], fi: ei.fi }, segs = section(x, side), row = [];
          if (!e) return;
          for (let j = 0; j <= nu; j++) {
            const q = j === nu ? e : atY(x, inner + (Math.abs(e.p[1]) - inner) * j / nu, side, segs) ?? e;
            row.push(q.p); under.add(q.fi);
          }
          grid.push(row);
        }
        for (const q of pts) if (q.p[0] <= x0 && q.p[0] >= x1) under.add(q.fi);
        /* the hinge runs fore and aft, parallel to the centreline: at the inboard line, or at
           the edge's median distance out (the outline curves in at the bay's ends) — on the
           skin at the leaf's two ends */
        const inb = bay.hinge === 'inboard';
        const ys = grid.map(r => Math.abs(r[nu][1])).sort((p, q) => p - q), wH = inb ? inner : ys[ys.length >> 1];
        const hp = (row, x) => atY(x, wH, side, section(x, side))?.p ?? row[inb ? 0 : nu];
        leaves.push({ name, leaf: li, side, open: leaf.open, grid, under: [...under],
          hinge: [hp(grid[0], grid[0][0][0]), hp(grid[nx], grid[nx][0][0])], free: inb ? nu : 0 });
        x0 = x1;
      });
    }
  }
  return { seams, leaves };
}

/* A door hinged in the wing's lower skin (gear.doors[] with on: 'wing'): its hinge runs fore
   and aft at |y| = hingeY from x[0] to x[1]; closed, the door lies on the skin inboard of
   the hinge, depth wide; open it hangs below the hinge, splayed outboard of the upright by
   the leaf's splayDeg — the turn from closed to open is that angle, not a right angle.
   Pushes its seams (the closed outline, each sample on the wing face it lies on) and a
   leaf per side, in _gearBays' shapes. */
function _wingDoor(bay, V_, F_, parts, seams, leaves) {
  const wi = parts.findIndex(p => p.name === 'wing');
  if (wi < 0) return;
  const from = parts[wi].from, to = parts[wi + 1]?.from ?? F_.length;
  const inPoly = (f, x, y) => {
    let c = false;
    for (let i = 0, j = f.length - 1; i < f.length; j = i++) {
      const [xi, yi] = V_[f[i]], [xj, yj] = V_[f[j]];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  /* the wing's lower skin at (x, y): the lowest face above the point in plan */
  const skinAt = (x, y) => {
    let best = null;
    for (let i = from; i < to; i++) {
      const f = F_[i];
      if (f.length < 3 || !inPoly(f, x, y)) continue;
      const a = V_[f[0]], b = V_[f[1]], c = V_[f[2]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      if (Math.abs(n[2]) < 1e-15) continue;
      const z = a[2] - (n[0] * (x - a[0]) + n[1] * (y - a[1])) / n[2];
      if (!best || z < best.p[2]) best = { p: [x, y, z], fi: i };
    }
    return best;
  };
  const [xF, xA] = bay.x, wH = bay.hingeY, wI = bay.hingeY - bay.depth;
  const step = 0.1 / 1852, splay = (bay.leaves?.[0]?.splayDeg ?? 0) * Math.PI / 180;
  for (const side of [1, -1]) {
    /* the closed outline: hinge (fore → aft), aft edge, inner edge (aft → fore), fore edge */
    const corners = [[xF, wH], [xA, wH], [xA, wI], [xF, wI], [xF, wH]], pts = [];
    for (let k = 0; k < corners.length - 1; k++) {
      const [xa, wa] = corners[k], [xb, wb] = corners[k + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(xb - xa, wb - wa) / step));
      for (let j = k === 0 ? 0 : 1; j <= n; j++) {
        const q = skinAt(xa + (xb - xa) * j / n, side * (wa + (wb - wa) * j / n));
        if (q) pts.push(q);
      }
    }
    if (pts.length > 1) seams.push({ name: bay.name, side, pts });
    if (!bay.leaves?.length) continue;
    const nx = Math.max(2, Math.ceil(Math.abs(xF - xA) / (0.25 / 1852))), nu = 4, grid = [], under = new Set();
    for (let i = 0; i <= nx; i++) {
      const x = xF + (xA - xF) * i / nx, row = [];
      for (let j = 0; j <= nu; j++) {
        const q = skinAt(x, side * (wI + (wH - wI) * j / nu));
        if (!q) return;
        row.push(q.p); under.add(q.fi);
      }
      grid.push(row);
    }
    const hinge = [grid[0][nu], grid[nx][nu]];
    /* the turn: from the closed door's direction (hinge → inner edge, across the hinge) to the
       open one (down, splayed outboard) */
    const h = grid[nx >> 1][nu], m = grid[nx >> 1][0];
    const ax = [hinge[1][0] - hinge[0][0], hinge[1][1] - hinge[0][1], hinge[1][2] - hinge[0][2]];
    const al = Math.hypot(...ax), k = ax.map(v => v / al);
    const perp = v => { const d = v[0] * k[0] + v[1] * k[1] + v[2] * k[2]; const r = v.map((c, i) => c - d * k[i]); const l = Math.hypot(...r) || 1; return r.map(c => c / l); };
    const dc = perp([m[0] - h[0], m[1] - h[1], m[2] - h[2]]), dO = perp([0, side * Math.sin(splay), -Math.cos(splay)]);
    const angle = Math.acos(Math.max(-1, Math.min(1, dc[0] * dO[0] + dc[1] * dO[1] + dc[2] * dO[2])));
    leaves.push({ name: bay.name, leaf: 0, side, open: bay.leaves[0].open, grid, under: [...under], hinge, free: 0, angle });
  }
}

function _cutSkinRegions(V_, F_, FC_, rb, N, ringVF, regions) {
  const dT = 360 / N;
  const sides = [], vid = new Map();   // a (vF, t) point's vertex, shared by its pieces
  for (const { poly, col } of regions) {
    for (const m of [false, true]) {                     // right, then the mirrored left
      const P = poly.map(([vF, t]) => [vF, m ? 360 - t : t]);
      for (const T of _convexParts(P)) sides.push({ T, col });
    }
  }
  for (let ri = 0; ri < ringVF.length - 1; ri++) {
    const x0 = ringVF[ri], x1 = ringVF[ri + 1];
    for (let si = 0; si < N; si++) {
      const t0 = si * dT, t1 = t0 + dT;
      const tris = sides.filter(({ T }) =>
        Math.min(...T.map(p => p[0])) < x0 && Math.max(...T.map(p => p[0])) > x1 &&
        Math.max(...T.map(p => p[1])) > t0 && Math.min(...T.map(p => p[1])) < t1);
      if (!tris.length) continue;
      const fi = ri * N + si, body = FC_[fi];
      /* the cell in (vF, t), in the tube face's own vertex order */
      let pieces = [{ P: [[x0, t0], [x0, t1], [x1, t1], [x1, t0]], col: null }];
      for (const { T, col } of tris) {
        const next = [];
        for (const pc of pieces) {
          if (pc.col != null) { next.push(pc); continue; }
          const { inside, outside } = _splitByTri(pc.P, T);
          if (inside) next.push({ P: inside, col });
          for (const o of outside) next.push({ P: o, col: null });
        }
        pieces = next;
      }
      if (pieces.length === 1 && pieces[0].col == null) continue;   // touched only by bounding box
      const A = V_[rb[ri] + si], B = V_[rb[ri] + (si + 1) % N], C = V_[rb[ri + 1] + (si + 1) % N], D = V_[rb[ri + 1] + si];
      const map = ([x, t]) => {
        const a = (x0 - x) / (x0 - x1), c = (t - t0) / dT;
        return [0, 1, 2].map(k => (1 - a) * ((1 - c) * A[k] + c * B[k]) + a * ((1 - c) * D[k] + c * C[k]));
      };
      /* CUT pieces are left out; a cell cut away whole keeps its slot as a zero-area face */
      const kept = pieces.filter(pc => pc.col !== CUT);
      if (!kept.length) { F_[fi] = [rb[ri] + si, rb[ri] + si, rb[ri] + si]; continue; }
      kept.forEach((pc, k) => {
        const idx = pc.P.map(q => {
          const key = `${q[0].toPrecision(9)},${(q[1] % 360).toPrecision(9)}`;
          if (!vid.has(key)) { vid.set(key, V_.length); V_.push(map(q)); }
          return vid.get(key);
        });
        const col = pc.col == null || pc.col === SKIN ? body : pc.col;   // SKIN: claimed, the cell's own colour
        if (k === 0) { F_[fi] = idx; FC_[fi] = col; }
        else { F_.push(idx); FC_.push(col); }
      });
    }
  }
}

/** Monotone cubic interpolation (PCHIP, Fritsch–Carlson) through (xs, ys), xs
    increasing → f(x); clamped to the end values outside. No overshoot between points. */
export function pchip(xs, ys) {
  const n = xs.length;
  if (n === 1) return () => ys[0];
  const h = [], dl = [];
  for (let i = 0; i < n - 1; i++) { h[i] = xs[i + 1] - xs[i]; dl[i] = (ys[i + 1] - ys[i]) / h[i]; }
  const m = new Array(n);
  m[0] = dl[0]; m[n - 1] = dl[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (dl[i - 1] * dl[i] <= 0) { m[i] = 0; continue; }
    const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
    m[i] = (w1 + w2) / (w1 / dl[i - 1] + w2 / dl[i]);
  }
  return x => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
    const t = (x - xs[i]) / h[i], t2 = t * t, t3 = t2 * t;
    return (2*t3 - 3*t2 + 1) * ys[i] + (t3 - 2*t2 + t) * h[i] * m[i] + (-2*t3 + 3*t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1];
  };
}

/** The lofted nose: nose.profile's four curves (crown `top`, keel `bot`, half-width `hw`,
    height of the widest points `zw` — absolute NM, at stations `vF` from the tip aft)
    interpolated in √(distance from the tip) — the nose's half-width grows like a
    square root there — and sampled into `nRings` rings of two half-ellipses each (the
    buildTube ring format). Rings are spaced evenly in √distance: dense at the tip. */
export function sampleNoseProfile(profile, tipX, nRings = profile.rings ?? 12) {
  const st = [...profile.stations].sort((a, b) => b.vF - a.vF);
  const us = st.map(s => Math.sqrt(Math.max(0, tipX - s.vF)));
  const f = Object.fromEntries(['top', 'bot', 'hw', 'zw'].map(k => [k, pchip(us, st.map(s => s[k]))]));
  const u0 = us[0], u1 = us[us.length - 1], rings = [];
  for (let i = 0; i < nRings; i++) {
    const u = u0 + (u1 - u0) * i / Math.max(1, nRings - 1);
    const zw = f.zw(u);
    rings.push({ vF: tipX - u * u, ry: f.hw(u), rzTop: f.top(u) - zw, rz: zw - f.bot(u), cz: zw, col: 0 });
  }
  return rings;
}

/* Build default geometry at startup; per-aircraft profiles are built on first load via _acGeoFromJson */
export const _wbCache = {};
{ const geo = _buildWB(_WB_NP.default); geo.FN_ = computeFaceNormals(geo.V_, geo.F_); _wbCache.default = geo; }

/* Static aliases for the default profile (used as fallbacks + for non-WB aircraft selector) */
export const { V_: _V, F_: _F, FC_: _FC, E_: _E } = _wbCache.default;
export const _FN = _wbCache.default.FN_;

/* ── Landing gear (body frame, NM) — struts only ─────────────── */
export const _GV = [
  /* 0 */ [ 0.009,  0,      -_r         ],  // nose strut top
  /* 1 */ [ 0.009,  0,      -_r - 0.0022],  // nose wheel
  /* 2 */ [-0.001,  0.0020, -_r         ],  // R main top
  /* 3 */ [-0.001,  0.0020, -_r - 0.0032],  // R main wheel
  /* 4 */ [-0.001, -0.0020, -_r         ],  // L main top
  /* 5 */ [-0.001, -0.0020, -_r - 0.0032],  // L main wheel
];
export const _GE = [[0,1],[2,3],[4,5]];

/* Wide-body jet light positions — body frame [fwd, right, up] */
export const _LIGHTS_wb = [
  { pos: [-0.003,  _hs,  _dh    ], col: [  0, 210,  80], key: 'nav'     },  // R wingtip green
  { pos: [-0.003, -_hs,  _dh    ], col: [220,  40,  40], key: 'nav'     },  // L wingtip red
  { pos: [-0.020,  0,    0.007  ], col: [255, 255, 255], key: 'nav'     },  // tail white
  { pos: [ 0.001,  0,    _r     ], col: [220,  50,  50], key: 'beacon'  },  // rotating beacon (fuselage top)
  { pos: [-0.003,  _hs,  _dh    ], col: [255, 255, 255], key: 'strobe'  },  // R wingtip strobe
  { pos: [-0.003, -_hs,  _dh    ], col: [255, 255, 255], key: 'strobe'  },  // L wingtip strobe
  { pos: [ 0.013,  0,    0      ], col: [255, 248, 220], key: 'landing' },  // nose landing lights
];

/* ── Door outlines (body frame, NM) ──────────────────────────── */
export const _DOOR = [
  [ 0.009,  _r, 0 ], [ 0.009, -_r, 0 ],  // pair 1 (fwd)
  [ 0.001,  _r, 0 ], [ 0.001, -_r, 0 ],  // pair 2
  [-0.006,  _r, 0 ], [-0.006, -_r, 0 ],  // pair 3
  [-0.011,  _r, 0 ], [-0.011, -_r, 0 ],  // pair 4 (aft)
];
