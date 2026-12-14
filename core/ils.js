/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/ils.js
   The ILS — real LOC/GS deviations from the arrival runway's threshold, with
   capture. Computed once per tick, so the AP coupling and the PFD needles read the
   same. Once captured the AP couples: bank tracks the localizer, pitch flies the
   glideslope (core/physics.js).
   ═══════════════════════════════════════════════════════════════ */

import { runwayThreshold } from './mission-start.js';
import { runwayOffset } from './ground-ref.js';

/**
 * ilsStep(st) → { loc, gs, locCap, gsCap, locTgtHdg, gsAlt }
 * st: mission (arrival.ils, its runway and elevation), wow, lat, lon, hdg, alt; the last tick's ilsLoc, ilsGs,
 * locCaptured, gsCaptured. loc / gs: the needles in dots (± 2.5) — loc where the localizer lies, + = right of the aircraft (it is left of the
 * centreline, seen inbound); gs + = the aircraft above the slope —
 * kept from the last tick out of range; locTgtHdg: the heading that flies the localizer (null before LOC capture);
 * gsAlt: the glideslope's altitude here (null out of range). On the wheels or without an ILS: no capture.
 */
export function ilsStep(st) {
  let locCap = st.locCaptured ?? false, gsCap = st.gsCaptured ?? false;
  let loc = st.ilsLoc, gs = st.ilsGs, locTgtHdg = null, gsAlt = null;
  const _ils = st.mission?.arrival?.ils;
  if (_ils && !st.wow) {
    const _rw = runwayThreshold(st.mission.arrival.icao, st.mission.arrival.runway);
    if (_rw) {
      const crs    = _rw.hdg ?? _ils.course;                    // the runway's TRUE bearing — the published course is magnetic (~4° off → off the centerline)
      const { dNm, angOffDeg: angOff, alongNm: _along } = runwayOffset(_rw, crs, st.lat, st.lon);   // _along negative once past the threshold
      const hdgOff = ((st.hdg - crs + 540) % 360) - 180;
      if (dNm < 30 && Math.abs(hdgOff) < 90) {                  // inbound and within range
        loc   = Math.max(-2.5, Math.min(2.5, angOff));          // localizer dots (~1 dot/°)
        gsAlt = (st.mission.arrival.elevation ?? 0) + 50 + _along * 318;   // 3° glideslope, 50 ft threshold crossing → aims ~300 m past the threshold (TDZ), keeps descending past it
        gs    = Math.max(-2.5, Math.min(2.5, (st.alt - gsAlt) / 80));      // + = above the slope
        if (!locCap && Math.abs(loc) < 1.5 && Math.abs(hdgOff) < 35 && dNm < 18) locCap = true;
        if (locCap && !gsCap && gs < 0.4 && gs > -1.8) gsCap = true;
        if (locCap) {                                           // crab toward the centerline → null deviation flies the course
          const aglNow = st.alt - (st.mission.arrival.elevation ?? 0);
          locTgtHdg = (aglNow < 150) ? crs                      // near the ground the localizer is over-sensitive → just hold the runway heading (align)
                                     : crs + Math.max(-12, Math.min(12, loc * 8));
        }
      }
    }
  }
  if (!_ils || st.wow) { locCap = false; gsCap = false; }
  return { loc, gs, locCap, gsCap, locTgtHdg, gsAlt };
}
