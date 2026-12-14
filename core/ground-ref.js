/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/ground-ref.js
   Where the aircraft is relative to the ground and the runways.

   fieldElevation(st) — "the ground": the field elevation of the NEARER airport
   (departure or arrival threshold). Still a flat plane (issues.md, "The ground is
   flat"); this is the one place that decides it.
   runwayOffset(rw, crs, lat, lon) — the position against a runway's threshold and
   centreline, read by the ILS and the runway-vacate detection (later the overrun).
   ═══════════════════════════════════════════════════════════════ */

import { runwayThreshold } from './mission-start.js';
import { gcNm, bearingDeg } from './geo.js';

/**
 * The field the aircraft is AT, chosen by the NEARER airport (ft). On an arrival the departure field (e.g. KBZN
 * 4473 ft) must NOT be the ground, or the aircraft "lands" in mid-air over a high-elevation departure and the AP shuts
 * off / it can't descend. Falls back to departure ?? arrival when a runway can't be resolved.
 */
export function fieldElevation(st) {
  const _dep = st.mission?.departure, _arr = st.mission?.arrival;
  let elev = _dep?.elevation ?? _arr?.elevation ?? st.aircraft?.situations?.[0]?.alt ?? 0;
  if (_dep?.elevation != null && _arr?.elevation != null && st.lat != null) {
    const _dt = runwayThreshold(_dep.icao, _dep.runway), _at = runwayThreshold(_arr.icao, _arr.runway);
    if (_dt && _at)
      elev = gcNm(_at.thr[0], _at.thr[1], st.lat, st.lon) < gcNm(_dt.thr[0], _dt.thr[1], st.lat, st.lon)
           ? _arr.elevation : _dep.elevation;
  }
  return elev;
}

/**
 * runwayOffset(rw, crs, lat, lon) → { dNm, angOffDeg, alongNm, xtkM }
 * rw: a runwayThreshold() result; crs: the runway's course (° true — its rw.hdg). dNm: distance from the threshold;
 * angOffDeg: the position's angle off the extended centreline seen from the threshold (+ = left of it seen inbound);
 * alongNm: the signed distance to the threshold along the course (negative once past it); xtkM: the perpendicular
 * distance from the centreline (m).
 */
export function runwayOffset(rw, crs, lat, lon) {
  const dNm       = gcNm(rw.thr[0], rw.thr[1], lat, lon);
  const angOffDeg = ((bearingDeg(rw.thr[0], rw.thr[1], lat, lon) - (crs + 180) + 540) % 360) - 180;
  const aOff      = angOffDeg * Math.PI / 180;
  return { dNm, angOffDeg, alongNm: dNm * Math.cos(aOff), xtkM: Math.abs(dNm * 1852 * Math.sin(aOff)) };
}
