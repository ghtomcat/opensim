/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/ground-ref.js
   Where the aircraft is relative to the ground and the runways.

   fieldElevation(st) — "the ground": the field elevation of the NEARER airport
   (departure or arrival threshold). Still a flat plane (issues.md, "The ground is
   flat"); this is the one place that decides it.
   runwayOffset(rw, crs, lat, lon) — the position against a runway's threshold and
   centreline, read by the ILS and the runway-vacate detection.
   pavementAt(icaos, lat, lon) — on a runway, on a taxiway, or how far off the paved
   surface (for the overrun and veer-off rules — issues.md, *Contact without consequence*).
   ═══════════════════════════════════════════════════════════════ */

import { runwayThreshold } from './mission-start.js';
import { gcNm, bearingDeg } from './geo.js';
import { RUNWAYS } from '../data/runways-data.js';
import { TAXI_WAYS } from '../data/taxi-data.js';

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

/* ── The paved surface ──────────────────────────────────────────────────────────────────────────────────────────────
   Runways: rectangles from the bundled runway ends (OurAirports — the physical ends; stopways and clearways aren't in
   the data) and widths. Taxiways: the OSM centre lines (taxiways and the stands' lead-in lines), widened by
   TAXIWAY_HALF_WIDTH_M. Aprons are not in the data — a stand's lead-in line is the only apron surface known. */

/* Half of a code E taxiway's 23 m (ICAO Annex 14 — the A350's and the 777's code; code F is 25 m, code C 15 m).
   From general knowledge, not from a file in sources/ — to source. The OSM centre lines are good to a few metres;
   the rules reading pavementAt() carry their own margin. */
export const TAXIWAY_HALF_WIDTH_M = 11.5;

const CELL_M = 200;              // the taxiway grid's cell; offM is exact up to this distance from a taxiway
/* Beyond this from every runway and taxiway the point is off the airport, and the data doesn't know the ground there
   (a field, a frozen lake — the Wolfskopf's landing on the ice, any off-airport landing): null, not "off the pavement".
   An overrun or a veer-off happens within a few hundred metres. An assumption (2026-12-14). */
export const OFF_AIRPORT_M = 2000;
const _M_PER_DEG = 111320;
const _surfaces = new Map();     // icao → { lat0, lon0, cl, runways: [...], cells: Map<'i,j', seg[]> } | null

/* An airport's surfaces in local metres (x east, y north) about its first runway end, built once */
function _surfacesOf(icao) {
  if (_surfaces.has(icao)) return _surfaces.get(icao);
  const rws = RUNWAYS[icao];
  if (!rws?.length) { _surfaces.set(icao, null); return null; }
  const lat0 = rws[0].a[0], lon0 = rws[0].a[1], cl = Math.cos(lat0 * Math.PI / 180);
  const xy = (lat, lon) => [(lon - lon0) * _M_PER_DEG * cl, (lat - lat0) * _M_PER_DEG];
  const runways = rws.map(r => {
    const [ax, ay] = xy(r.a[0], r.a[1]), [bx, by] = xy(r.b[0], r.b[1]);
    const L = Math.hypot(bx - ax, by - ay);
    return { ref: r.ref, ax, ay, ux: (bx - ax) / L, uy: (by - ay) / L, L, halfW: (r.widthM ?? 45) / 2 };
  });
  const cells = new Map();
  for (const w of TAXI_WAYS[icao] ?? []) {
    for (let i = 0; i < w.g.length - 1; i++) {
      const [ax, ay] = xy(w.g[i][0], w.g[i][1]), [bx, by] = xy(w.g[i + 1][0], w.g[i + 1][1]);
      const seg = { ax, ay, bx, by, ref: w.r ?? '' };
      for (let ci = Math.floor(Math.min(ax, bx) / CELL_M); ci <= Math.floor(Math.max(ax, bx) / CELL_M); ci++)
        for (let cj = Math.floor(Math.min(ay, by) / CELL_M); cj <= Math.floor(Math.max(ay, by) / CELL_M); cj++) {
          const k = `${ci},${cj}`;
          if (!cells.has(k)) cells.set(k, []);
          cells.get(k).push(seg);
        }
    }
  }
  const s = { lat0, lon0, cl, runways, cells };
  _surfaces.set(icao, s);
  return s;
}

/* The distance (m) from (px, py) to the segment a–b */
function _segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
}

/**
 * pavementAt(icaos, lat, lon) → null (unknown: none of the airports has runway data, or the point is more than
 *   OFF_AIRPORT_M from all of their pavement), or
 *   { surface: 'runway' | 'taxiway' | null, ref, offM }
 * icaos: the airports to look at (the mission's departure and arrival). surface: what the point is on — a runway
 * first, then a taxiway; null: off the paved surface. ref: that runway's ("10/28") or taxiway's ("E") name, or off it
 * the nearest's. offM: the distance outside the nearest pavement edge, 0 on it — exact within CELL_M of a taxiway,
 * beyond that the distance to the nearest runway.
 */
export function pavementAt(icaos, lat, lon) {
  let best = null;
  for (const icao of new Set(icaos.filter(Boolean))) {
    const s = _surfacesOf(icao);
    if (!s) continue;
    const px = (lon - s.lon0) * _M_PER_DEG * s.cl, py = (lat - s.lat0) * _M_PER_DEG;
    for (const r of s.runways) {
      const along = (px - r.ax) * r.ux + (py - r.ay) * r.uy, xtk = Math.abs((px - r.ax) * r.uy - (py - r.ay) * r.ux);
      const offM = Math.hypot(Math.max(0, -along, along - r.L), Math.max(0, xtk - r.halfW));
      if (offM === 0) return { surface: 'runway', ref: r.ref, offM: 0 };
      if (!best || offM < best.offM) best = { surface: null, ref: r.ref, offM };
    }
    const ci = Math.floor(px / CELL_M), cj = Math.floor(py / CELL_M);
    for (let i = ci - 1; i <= ci + 1; i++)
      for (let j = cj - 1; j <= cj + 1; j++)
        for (const g of s.cells.get(`${i},${j}`) ?? []) {
          const offM = Math.max(0, _segDist(px, py, g.ax, g.ay, g.bx, g.by) - TAXIWAY_HALF_WIDTH_M);
          if (!best || offM < best.offM) best = { surface: offM === 0 ? 'taxiway' : null, ref: g.ref, offM };
        }
  }
  return best && best.offM <= OFF_AIRPORT_M ? best : null;
}
