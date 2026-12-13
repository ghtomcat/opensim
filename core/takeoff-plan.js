/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/takeoff-plan.js
   The takeoff plan of a mission — one source for the briefing page's
   Departure block, the kneeboard's TAKEOFF DATA page and, stored at the
   mission's load as S.takeoffData, for the crew's callouts, the PFD's
   speed marks and the "at V1" failure — so they never disagree.

   The speeds and the field length from core/takeoff-v1.js (stage 2 of
   *Takeoff performance*: V1 from the balanced field), for the mission's
   own weather — its manual weather or its recorded METAR, the live one not
   known yet (as a crew plans on the ATIS): the temperature and QNH, and
   the wind along the runway factored as the rules say — at most 50 % of a
   headwind, at least 150 % of a tailwind (14 CFR 25.105(d)(1)). The
   lineup (an intersection, the runway ahead — TORA = TODA = ASDA) from
   core/taxi.js. Thrust: TOGA — the sim has no FLEX yet.

   The aircraft needs its engine spec (core/engine-catalog.js — merged at
   the load; the briefing resolves it before) — without it the stage-1
   speeds (V1 = VR) and no field length.
   ═══════════════════════════════════════════════════════════════ */

import { takeoffSpeeds } from './takeoff-perf.js';
import { takeoffPerformance } from './takeoff-v1.js';
import { departureLineup } from './taxi.js';

const HEADWIND_FACTOR = 0.5, TAILWIND_FACTOR = 1.5;   // 25.105(d)(1)

/** The mission's planning weather: its manual weather, else its recorded METAR */
function _planWeather(mission) {
  const w = mission?.weather;
  return w?.manual ?? w?.fallback ?? null;   // as core/airdata.js reads the mission without a METAR
}

/** The wind along the runway (kt, + a headwind), factored for the takeoff data (25.105(d)(1)); 0 without a wind or heading */
export function factoredHeadwindKt(wx, rwyHdgDeg) {
  const spd = Number(wx?.wspd), dir = Number(wx?.wdir);
  if (!Number.isFinite(spd) || !Number.isFinite(dir) || rwyHdgDeg == null) return 0;
  const along = spd * Math.cos((dir - rwyHdgDeg) * Math.PI / 180);
  return along >= 0 ? HEADWIND_FACTOR * along : TAILWIND_FACTOR * along;
}

const _cache = new Map();

/**
 * The plan for a takeoff mission (it starts on the ground, `initialState.spd === 0`) of an aircraft with computed
 * speeds — or null. `{ rwy, at, aheadM, lengthM, massT, flaps, thrust, v1, vr, v2, fieldM, fits, headwindKt, … }`,
 * speeds in kt rounded; the lineup fields are null where the airport has no runway data (the runway then the
 * mission's, no field length check).
 */
export function takeoffPlan(mission, aircraft) {
  if (mission?.initialState?.spd !== 0) return null;
  const sp = takeoffSpeeds(aircraft);
  if (sp?.flaps == null) return null;
  const wx = _planWeather(mission);
  const key = JSON.stringify([mission.id, aircraft.id, !!aircraft.engineSpec, mission.start, mission.departure, wx]);
  if (_cache.has(key)) return _cache.get(key);

  let lu = null;
  try { lu = departureLineup(mission, aircraft); } catch (e) { console.warn('[takeoff-plan] lineup', e); }
  const f = aircraft.flaps?.[sp.flaps];
  const headwindKt = factoredHeadwindKt(wx, lu?.hdgDeg ?? null);
  let perf = null;
  if (aircraft.engineSpec) {
    try {
      perf = takeoffPerformance(aircraft, { air: { mission }, fieldFt: mission.departure?.elevation ?? 0, headwindKt,
                                            runwayM: lu?.aheadM ?? null });
    } catch (e) { console.warn('[takeoff-plan] performance', e); }
  }
  const s = perf ?? sp;
  const plan = {
    rwy:     lu?.rwy ?? mission.start?.runway ?? mission.departure?.runway ?? null,
    at:      lu?.at ?? null,
    aheadM:  lu?.aheadM ?? null,
    lengthM: lu?.lengthM ?? null,
    massT:   aircraft.performance?.mass != null ? aircraft.performance.mass / 1000 : null,
    flaps:   String(f?.label ?? f?.deg ?? sp.flaps),
    thrust:  'TOGA',
    v1: Math.round(s.v1), vr: Math.round(s.vr), v2: Math.round(s.v2),
    fieldM:  perf?.fieldM ?? null,
    fits:    perf?.fits ?? null,
    headwindKt,
    vmcg:    perf?.vmcg ?? null,
  };
  _cache.set(key, plan);
  return plan;
}
