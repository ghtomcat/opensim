/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/crash.js
   The crash rules — decided once per tick from the new flight state, in order:
   a hard landing, an overspeed, flight into terrain. Pure: core/physics.js applies
   the result (the crash state, the engines off, the black-box event).
   ═══════════════════════════════════════════════════════════════ */

import { vmoAt } from './limits.js';
import { machOf } from './airdata.js';

export const CRASH_VS_FPM   = -800;    // hard landing: touchdown VS below this → crash
export const CRASH_OVERSPD  = 1.15;    // overspeed: above the limit (envelope.vne / vmo) × this factor → structural failure
export const CRASH_OVERMACH = 0.07;    // … or above envelope.mmo + this (Markus, 2026-11-13 — a stand-in for the design dive Mach)

/**
 * crashCheck(ac, { wasWow, wow, vs, spd, alt, terrainFt, fieldElev }) → null, or
 *   { reason } — the crash state's text — and { log } — the black box's.
 * wasWow / wow: weight on wheels before and after this tick; vs ft/min; spd kt IAS; alt, terrainFt, fieldElev ft.
 */
export function crashCheck(ac, { wasWow, wow, vs, spd, alt, terrainFt, fieldElev }) {
  // Hard landing: just touched down (WoW just went true) with excessive VS
  if (!wasWow && wow && vs < CRASH_VS_FPM)
    return { reason: `HARD LANDING  ${Math.round(vs)} fpm`, log: `HARD LANDING ${Math.round(vs)} fpm` };
  // Overspeed: structural failure above the sourced limit — VNE or VMO × 1.15, MMO + 0.07. No sourced limit: none
  // (envelope.maxSpd is no limit — issues.md, "envelope.maxSpd is three values at once").
  const env = ac.envelope, lim = env.vne ?? vmoAt(env, alt), limName = env.vne != null ? 'VNE' : 'VMO';   // VMO at the altitude (core/limits.js)
  const mach = env.mmo != null ? machOf(spd, alt) : 0;
  const overSpd = lim != null && spd > lim * CRASH_OVERSPD, overMach = env.mmo != null && mach > env.mmo + CRASH_OVERMACH;
  if (overSpd || overMach) {
    const why = overSpd ? `${Math.round(spd)} kt  (${limName} ${Math.round(lim)} kt)` : `M ${mach.toFixed(2)}  (MMO ${env.mmo})`;
    return { reason: `OVERSPEED  ${why}`, log: `OVERSPEED ${why.replace(/\s+/g, ' ')}` };
  }
  // CFIT — flew into terrain (Mapbox DEM under the aircraft, core/elevation.js). Gated to
  // terrain meaningfully above the destination field so a normal landing on the runway
  // (terrain ≈ field) goes through the WoW/touchdown path, not a terrain hit.
  if (!wow && terrainFt != null && terrainFt > fieldElev + 100 && alt <= terrainFt)
    return { reason: `TERRAIN  ${Math.round(terrainFt)} ft`, log: `CFIT — terrain ${Math.round(terrainFt)} ft` };
  return null;
}
