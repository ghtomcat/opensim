/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/crash.js
   The contact rules — a list, decided once per tick from the state before and after it.
   Each rule returns an event or nothing; each event has a severity: 'crash' (the flight
   ends) or 'damage' (it goes on — logged; its effects to come). Today's rules, in order: a
   hard landing, a gear-up landing, a tail strike (damage), a runway excursion (by the speed:
   damage or a crash), an overspeed, flight into terrain. Pure: core/physics.js applies the
   result (a crash: the crash state, the engines off, the black-box event; damage: S.damage
   and the black box). The plan for the cases still to come (nacelle / wingtip strike):
   issues.md → *Contact without consequence*.
   ═══════════════════════════════════════════════════════════════ */

import { vmoAt } from './limits.js';
import { machOf } from './airdata.js';
import { legTravel } from './gear.js';

export const CRASH_VS_FPM   = -800;    // hard landing: touchdown VS below this → crash
export const CRASH_OVERSPD  = 1.15;    // overspeed: above the limit (envelope.vne / vmo) × this factor → structural failure
export const CRASH_OVERMACH = 0.07;    // … or above envelope.mmo + this (Markus, 2026-11-13 — a stand-in for the design dive Mach)
/* A runway excursion — off the paved surface on the wheels (core/ground-ref.js pavementAt): the end (an overrun), the
   side (a veer-off), or a touchdown short of it. Two tiers (Markus, 2026-12-14), both assumptions until sourced — the
   outcome depends on what lies beyond the runway (grass, a safety area, an arrestor bed, a fence, a ravine) more than
   on the speed: */
export const EXCURSION_DAMAGE_KT = 15;   // leaving the pavement at this ground speed or more → damage
export const EXCURSION_CRASH_KT  = 60;   // off it above this → a crash
export const EXCURSION_MARGIN_M  = 5;    // off by more than this — the OSM taxiway centre lines are good to a few metres

/**
 * The rules, in their order. check(ac, before, after) → null, or { reason } — the crash screen's text —
 * and { log } — the black box's; a rule without a fixed severity names it in the result ({ severity }).
 *   before: { wow, gearAnim, pitch, offM } — weight on wheels before this tick; the gear's travel (0 up … 1 down and
 *           locked); pitch °; offM: m off the paved surface (null: in the air, or no runway data)
 *   after:  { wow, vs, spd, gs, alt, pitch, terrainFt, fieldElev, offM } — vs ft/min; spd kt IAS; gs kt over the ground;
 *           alt, terrainFt, fieldElev ft; pitch, offM as before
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
      const pos = legTravel(ac, before.gearAnim ?? 1);   // the legs: locked before measured doors close
      if (pos >= 1) return null;
      const why = pos <= 0 ? 'GEAR UP' : `GEAR NOT LOCKED  (${Math.round(pos * 100)} % down)`;
      return { reason: `GEAR-UP LANDING  ${why}`, log: `GEAR-UP LANDING ${why.replace(/\s+/g, ' ')}` };
    },
  },
  {
    rule: 'tail-strike', severity: 'damage',
    // On the wheels, the pitch above the type's tail-strike attitude (contactLimits.tailStrikeDeg — main gear
    // compressed, one value per type as the manuals give it): a rotation too far, or a touchdown too nose-high. Once,
    // on the tick it passes the limit. No value for the type: no check.
    check: (ac, before, { wow, pitch }) => {
      const lim = ac.contactLimits?.tailStrikeDeg;
      if (lim == null || !wow || !(pitch > lim)) return null;
      if (before.wow && before.pitch > lim) return null;   // already on the tail
      const why = `${pitch.toFixed(2)}°  (limit ${lim}°)`;   // two decimals: it fires just past the limit
      return { reason: `TAIL STRIKE  ${why}`, log: `TAIL STRIKE ${why.replace(/\s+/g, ' ')}` };
    },
  },
  {
    rule: 'runway-excursion', severity: null,   // by the speed — the check names it
    // Above EXCURSION_CRASH_KT off the pavement: a crash, whenever (also after leaving it slowly and speeding up). Leaving
    // it at EXCURSION_DAMAGE_KT or more: damage, once — on the tick it leaves (or touches down off it).
    check: (ac, before, { wow, gs, offM }) => {
      if (!wow || offM == null || offM <= EXCURSION_MARGIN_M) return null;
      const kt = gs ?? 0, why = `${Math.round(kt)} kt  (${Math.round(offM)} m off the pavement)`;
      const text = { reason: `RUNWAY EXCURSION  ${why}`, log: `RUNWAY EXCURSION ${why.replace(/\s+/g, ' ')}` };
      if (kt > EXCURSION_CRASH_KT) return { severity: 'crash', ...text };
      const left = before.offM == null || before.offM <= EXCURSION_MARGIN_M;
      return left && kt >= EXCURSION_DAMAGE_KT ? { severity: 'damage', ...text } : null;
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
    if (hit) events.push({ rule, ...hit, severity: hit.severity ?? severity });
  }
  return events;
}
