/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/gear.js
   The landing gear's owner — the gear lever's command. Today the selected position
   only (S.gear; core/physics.js moves S.gearAnim toward it); later the gear system
   (hydraulics, the up and down locks, the emergency extension) comes here.

   The parking brake is the wheels' too: parkBrake(on) — set or released (physics.js reads it).

   gear('up' | 'down' | 'toggle'):
     refused on an aircraft with a fixed gear;
     squat lock — refused 'up' with weight on the wheels;
     refused when the gear is already there (nothing to record).
   ═══════════════════════════════════════════════════════════════ */

import { S, setState } from './state.js';
import { registerCommand } from './commands.js';

export function gear(arg = 'toggle') {
  if (S.aircraft?.fixedGear) return false;
  const down = arg === 'toggle' ? !S.gear : arg === 'down';
  if (arg !== 'toggle' && arg !== 'up' && arg !== 'down') { console.warn(`[gear] unknown position "${arg}"`); return false; }
  if (down === !!S.gear) return false;
  if (!down && S.wow) return false;                    // squat lock: no gear-up on the ground
  setState({ prevGear: !!S.gear, gear: down });
  return true;
}

registerCommand('gear', gear);

export function parkBrake(on) {
  if (!!on === !!S.parkBrake) return false;
  setState({ parkBrake: !!on });
  return true;
}
registerCommand('parkBrake', (on) => parkBrake(on));

/* The autobrake — OFF, LO, MED, MAX (the airliners'; core/physics.js brakes with it on the landing roll) */
export const AUTOBRAKE_LEVELS = ['OFF', 'LO', 'MED', 'MAX'];
export function autobrake(level) {
  if (!S.aircraft?.autobrake || !AUTOBRAKE_LEVELS.includes(level) || level === (S.autobrake ?? 'OFF')) return false;
  setState({ autobrake: level });
  return true;
}
registerCommand('autobrake', (level) => autobrake(level));

/* ── The base sequence of the gear and its doors — one for every aircraft; an aircraft's data says only which
   kind each door is (gear.doors[].leaves[].open — docs/architecture.md §3.4). Over the travel g (0 up … 1 down):
   the doors open over the first DOOR_PHASE, the legs travel, and the 'moving' doors close again over the last
   ('down' doors stay open while the gear is out); retraction runs it backwards. An aircraft without measured doors
   (no leaves) moves its legs over the whole travel, as before. ── */
export const DOOR_PHASE = 0.1;
/** Does the aircraft's gear have measured doors (bays with leaves)? */
export function hasDoorLeaves(ac) { return !!ac?.gear?.doors?.some(d => d.leaves?.length); }
/** A door leaf's opening at travel g: 0 closed … 1 open. */
export function leafOpen(open, g) {
  const opening = Math.min(1, Math.max(0, g / DOOR_PHASE));
  if (open === 'down') return opening;
  return Math.min(opening, Math.max(0, (1 - g) / DOOR_PHASE));
}
/** The legs' travel at travel g: 0 up … 1 down and locked — they wait for the doors. */
export function legTravel(ac, g) {
  return hasDoorLeaves(ac) ? Math.min(1, Math.max(0, (g - DOOR_PHASE) / (1 - 2 * DOOR_PHASE))) : g;
}

/* ── The gear's travel — 12 s between up and down (core/physics.js calls it each tick). gearAnimStep(ac, st, dt) →
   { gearAnim } (0 up … 1 down), {} on a fixed gear ── */
const GEAR_TIME = 12;
export function gearAnimStep(ac, st, dt) {
  if (ac.fixedGear) return {};
  const gearTarget = st.gear ? 1 : 0;
  const gearCur    = st.gearAnim ?? gearTarget;
  const gearDelta  = dt / GEAR_TIME;
  if (gearCur === gearTarget) return { gearAnim: gearTarget };   // there: it stays (before, down stepped back each tick — 1 ↔ 0.9986)
  return { gearAnim: gearTarget > gearCur ? Math.min(1, gearCur + gearDelta) : Math.max(0, gearCur - gearDelta) };
}
