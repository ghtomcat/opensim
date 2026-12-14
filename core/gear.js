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
