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
