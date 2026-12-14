/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/wind.js
   The wind at the aircraft — from the mission's weather source: its manual
   weather, the live METAR (S.metar — seeded with the recorded one, replaced by a
   fetch), or the recorded fallback. Surface wind everywhere: no wind aloft yet.
   ═══════════════════════════════════════════════════════════════ */

import { S } from './state.js';

/** windNow(st) → { dir, spd, turbulence } — the direction it blows FROM (°), kt, the turbulence level; zeros without weather */
export function windNow(st = S) {
  const w = st.mission?.weather;
  if (!w) return { dir: 0, spd: 0, turbulence: 0 };
  const src = w.source === 'manual' ? w.manual
            : w.source === 'live'   ? st.metar
            : w.fallback;
  if (!src) return { dir: 0, spd: 0, turbulence: 0 };
  /* Sanitise to finite numbers — a live METAR carries non-numeric fields (wdir "VRB" for
     variable wind, nulls), and `?? 0` lets them through, so "VRB"*DEG = NaN poisoned the
     wind → ground velocity → lat/lon went NaN (black terrain, frozen map). */
  const num = (v) => { const n = +v; return Number.isFinite(n) ? n : 0; };
  return {
    dir:        num(src.wdir ?? src.wind),
    spd:        num(src.wspd),
    turbulence: num(src.turbulence),
  };
}
