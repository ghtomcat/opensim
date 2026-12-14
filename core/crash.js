/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/crash.js
   The contact rules — a list, decided once per tick from the state before and after it.
   Each rule returns an event or nothing; each event has a severity: 'crash' (the flight
   ends) or 'damage' (it goes on — none yet). Today's rules, in order: a hard landing, a
   gear-up landing, an overspeed, flight into terrain — all crashes. Pure: core/physics.js
   applies the result (the crash state, the engines off, the black-box event). The plan for
   the cases still to come (tail / nacelle / wingtip strike, overrun): issues.md → *Contact
   without consequence*.
   ═══════════════════════════════════════════════════════════════ */

import { vmoAt } from './limits.js';
import { machOf } from './airdata.js';

export const CRASH_VS_FPM   = -800;    // hard landing: touchdown VS below this → crash
export const CRASH_OVERSPD  = 1.15;    // overspeed: above the limit (envelope.vne / vmo) × this factor → structural failure
export const CRASH_OVERMACH = 0.07;    // … or above envelope.mmo + this (Markus, 2026-11-13 — a stand-in for the design dive Mach)

/**
 * The rules, in their order. check(ac, before, after) → null, or { reason } — the crash screen's text —
 * and { log } — the black box's.
 *   before: { wow, gearAnim } — weight on wheels before this tick; the gear's travel (0 up … 1 down and locked)
 *   after:  { wow, vs, spd, alt, terrainFt, fieldElev } — vs ft/min; spd kt IAS; alt, terrainFt, fieldElev ft
 */
export const CONTACT_RULES = [
  {
    rule: 'hard-landing', severity: 'crash',
    // just touched down (WoW just went true) with excessive VS
    check: (ac, before, { wow, vs }) => !before.wow && wow && vs < CRASH_VS_FPM
      ? { reason: `HARD LANDING  ${Math.round(vs)} fpm`, log: `HARD LANDING ${Math.round(vs)} fpm` }
      : null,
  },
  {
    rule: 'gear-up-landing', severity: 'crash',
    // just touched down with a retractable gear not down and locked — up, or still travelling. A crash for now
    // (Markus, 2026-12-14): survivable in reality, but nothing in the sim can go on from it until damage has its
    // effects (the belly's friction, no brakes or steering — issues.md, *Contact without consequence* step 3).
    check: (ac, before, { wow }) => {
      if (ac.fixedGear || before.wow || !wow) return null;
      const pos = before.gearAnim ?? 1;
      if (pos >= 1) return null;
      const why = pos <= 0 ? 'GEAR UP' : `GEAR NOT LOCKED  (${Math.round(pos * 100)} % down)`;
      return { reason: `GEAR-UP LANDING  ${why}`, log: `GEAR-UP LANDING ${why.replace(/\s+/g, ' ')}` };
    },
  },
  {
    rule: 'overspeed', severity: 'crash',
    // structural failure above the sourced limit — VNE or VMO × 1.15, MMO + 0.07. No sourced limit: none
    // (envelope.maxSpd is no limit — issues.md, "envelope.maxSpd is three values at once").
    check: (ac, before, { spd, alt }) => {
      const env = ac.envelope, lim = env.vne ?? vmoAt(env, alt), limName = env.vne != null ? 'VNE' : 'VMO';   // VMO at the altitude (core/limits.js)
      const mach = env.mmo != null ? machOf(spd, alt) : 0;
      const overSpd = lim != null && spd > lim * CRASH_OVERSPD, overMach = env.mmo != null && mach > env.mmo + CRASH_OVERMACH;
      if (!overSpd && !overMach) return null;
      const why = overSpd ? `${Math.round(spd)} kt  (${limName} ${Math.round(lim)} kt)` : `M ${mach.toFixed(2)}  (MMO ${env.mmo})`;
      return { reason: `OVERSPEED  ${why}`, log: `OVERSPEED ${why.replace(/\s+/g, ' ')}` };
    },
  },
  {
    rule: 'terrain', severity: 'crash',
    // CFIT — flew into terrain (Mapbox DEM under the aircraft, core/elevation.js). Gated to terrain meaningfully above
    // the destination field so a normal landing on the runway (terrain ≈ field) goes through the touchdown rule.
    check: (ac, before, { wow, alt, terrainFt, fieldElev }) => !wow && terrainFt != null && terrainFt > fieldElev + 100 && alt <= terrainFt
      ? { reason: `TERRAIN  ${Math.round(terrainFt)} ft`, log: `CFIT — terrain ${Math.round(terrainFt)} ft` }
      : null,
  },
];

/**
 * contactCheck(ac, before, after) → [{ rule, severity, reason, log }] — every rule that fired this tick, in the
 * rules' order (empty: nothing happened). The caller acts on the first 'crash'.
 */
export function contactCheck(ac, before, after) {
  const events = [];
  for (const { rule, severity, check } of CONTACT_RULES) {
    const hit = check(ac, before, after);
    if (hit) events.push({ rule, severity, ...hit });
  }
  return events;
}
