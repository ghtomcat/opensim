/* OpenSim — display/wing-planform.js
   The wing's planform for everything that hangs on the wing — pylons, flap-track
   fairings, gear side-stays, wingtip lights — from the wing's station form
   (aircraft.wing.stations, the lifting-surface builder's spec: display/lifting-surface.js).
   An aircraft whose wing is still the legacy flat fields (span, rootLE … tipTE,
   dihedral) gets null and its readers keep their own root → break → tip formulas.

   wingPlanform(wing) → null | {
     tipY          the wing tip's span: the last upright station (a winglet canted up
                   from it is outboard of it)
     at(y)         the planform at span |y|: { le, te, z, t, cant } (z the chord line)
     lowerZ(y, c)  the lower surface's height at span |y|, chord fraction c
     upperZ(y, c)  the upper surface's
     chordFrac(y, x)  the chord fraction of station x at span |y|
     legacy(wr)    the legacy flat fields the station form stands in for — root at
                   span wr, tip at tipY — for the readers not yet on the planform; the
                   flap break and hinge are placeholders until the wing's flaps are
                   measured (the a350's old values)
   }                                                                                  */

import { planformAt, halfT } from './lifting-surface.js';

const _cache = new WeakMap();

export function wingPlanform(wing) {
  const st = wing?.stations;
  if (!st || st.length < 2) return null;
  if (_cache.has(wing)) return _cache.get(wing);
  const upright = st.filter(s => !(s.cant > 0));
  const tipY = (upright.length ? upright : st).at(-1).y;
  const at = y => planformAt(st, Math.abs(y));
  const pl = {
    tipY,
    at,
    lowerZ: (y, c = 0.3) => { const p = at(y); return p.z - halfT(Math.max(0, Math.min(1, c)), p.t); },
    upperZ: (y, c = 0.3) => { const p = at(y); return p.z + halfT(Math.max(0, Math.min(1, c)), p.t); },
    chordFrac: (y, x) => { const p = at(y); return (p.le - x) / Math.max(p.le - p.te, 1e-12); },
    legacy: wr => {
      const R = at(wr), T = at(tipY);
      return { span: tipY, rootLE: R.le, rootTE: R.te, tipLE: T.le, tipTE: T.te,
               rootThick: R.t, tipThick: T.t, dihedral: T.z - T.t / 2,
               flapBreak: wing.flapBreak ?? 0.58, flapHinge: wing.flapHinge ?? 0.72 };
    },
  };
  _cache.set(wing, pl);
  return pl;
}

/** The flaps' travel at flap position `pos` (S.flapPos, the stage index, smoothed —
    interpolated between the stages as core/forces.js flapCoeffs does): each stage's
    `deg` (the flap angle, trailing edge down), `travel` (along a track, a fraction of
    the flap's chord) and `droop` (the spoilers', degrees down) → { deg, travel, droop }.
    `own` — a flap's own angles per stage — stands in for the table's deg. */
export function flapTravel(flaps, pos, own = null) {
  const list = flaps ?? [];
  if (!list.length) return { deg: 0, travel: 0, droop: 0 };
  const fi = Math.max(0, Math.min(list.length - 1, Math.floor(pos))), ff = Math.min(1, Math.max(0, pos - fi));
  const f1i = Math.min(fi + 1, list.length - 1), f0 = list[fi], f1 = list[f1i];
  const lerp = k => (f0[k] ?? 0) + ((f1[k] ?? 0) - (f0[k] ?? 0)) * ff;
  const deg = own ? (own[fi] ?? 0) + ((own[f1i] ?? 0) - (own[fi] ?? 0)) * ff : lerp('deg');
  return { deg, travel: lerp('travel'), droop: lerp('droop') };
}

/** How far a spoiler panel stands up (degrees, before smoothing) — the aircraft's
    `spoilers` block: `panels` lists which panels (1 … n, root → tip) do each job,
    `maxDeg` how far each job raises them. st: { speedBrake (0 RET, 1 ARM, 2 FULL), wow,
    groundRollT (s on the wheels), rollCmd (−1 … 1, the roll rate over the full rate;
    + rolling right) }; side +1 the right wing.
    - ground: FULL on the wheels, ramped in over 1.5 s as the physics' lift dump
    - speedbrake: FULL in the air
    - roll: up on the wing rolling down, past a tenth of the full rate; on the other
      wing it takes away from the speed brake
    The highest job wins; never below 0, never past the largest maxDeg. */
export function spoilerUp(sp, panel, side, st) {
  const P = sp?.panels, M = sp?.maxDeg ?? {};
  if (!P) return 0;
  const has = k => (P[k] ?? []).includes(panel);
  const full = (st.speedBrake ?? 0) >= 2;
  const ground = full && st.wow && has('ground') ? (M.ground ?? 0) * Math.min(1, (st.groundRollT ?? 0) / 1.5) : 0;
  const brake = full && !st.wow && has('speedbrake') ? (M.speedbrake ?? 0) : 0;
  let roll = 0;
  if (has('roll')) {
    const r = side * (st.rollCmd ?? 0), mag = Math.max(0, Math.min(1, (Math.abs(r) - 0.1) / 0.9));
    roll = Math.sign(r) * mag * (M.roll ?? 0);
  }
  const top = Math.max(M.ground ?? 0, M.speedbrake ?? 0, M.roll ?? 0);
  return Math.max(0, Math.min(top, Math.max(ground, brake + roll)));
}
