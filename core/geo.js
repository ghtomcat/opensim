/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/geo.js
   Spherical geometry on lat/lon in degrees — the great-circle distance and the
   initial bearing. Shared by the ground reference, the ILS and the runway checks.
   ═══════════════════════════════════════════════════════════════ */

const DEG = Math.PI / 180;

/** Great-circle distance from a to b, nm (haversine, R = 3,440.065 nm) */
export const gcNm = (aLat, aLon, bLat, bLon) => {
  const p1 = aLat*DEG, p2 = bLat*DEG, dp = (bLat-aLat)*DEG, dl = (bLon-aLon)*DEG;
  const h = Math.sin(dp/2)**2 + Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** Bearing from a to b, ° true (flat-earth approximation — fine over a runway's or an approach's distances) */
export const bearingDeg = (aLat, aLon, bLat, bLon) =>
  ((Math.atan2((bLon-aLon)*Math.cos(aLat*DEG), bLat-aLat) * 180/Math.PI) + 360) % 360;
