/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/takeoff-v1.js
   V1 from the balanced field, VMCG, VMCA, V2 and the field length for the
   takeoff about to be flown — stage 2 of *Takeoff performance* (issues.md),
   on the distances of core/takeoff-distance.js (the physics' own forces).

   The rules (14 CFR Part 25, sources/ecfr-14cfr-25-takeoff-sections-…):
     VMCG  25.149(e): an engine failing suddenly, the rudder alone — no
           nosewheel steering — holds the aircraft within 30 ft of the
           centreline. For now the static balance (full rudder against the
           thrust, β = 0) — the 30 ft needs the main gear's side force,
           which the ground yaw model lacks (vmcg() below). Only aircraft
           with a measured tail (the 777) — the others: none.
     V_EF  ≥ VMCG (25.107(a)(1)); V1 = the IAS after the recognition time on
           the remaining engines (25.107(a)(2)), V1 ≤ VR.
     V1    balanced: where the accelerate-stop distance (25.109(a): the
           greater of the engine-out stop and the all-engine stop at V1, each
           + 2 s at V1) equals the engine-out takeoff distance to 35 ft
           (25.113(a)(1)) — bounded by VMCG below and VR above.
     field the greater of the engine-out takeoff distance, 1.15 × the
           all-engine one (25.113(a)(2)) and the accelerate-stop distance —
           against the runway ahead (TORA = TODA = ASDA: the runway data
           has no stopway or clearway — Markus, 2026-12-13).
     VMCA  the yaw model's V_MC: full rudder against one engine's thrust at
           that speed, β = 0, wings level (vmcQ) — conservative (25.149
           allows up to 5° of bank).
     V2    the IAS at 35 ft in the engine-out continued takeoff from the
           balanced V_EF (25.107(c)(2)), ≥ 1.13 VS (25.107(b)(1)) and
           ≥ 1.1 VMCA (25.107(b)(3)).
   ═══════════════════════════════════════════════════════════════ */

import { takeoffSpeeds, liftoffPitchDeg } from './takeoff-perf.js';
import { goAllEngines, goEngineOut, stopEngineOut, stopAllEngines, RECOGNITION_S } from './takeoff-distance.js';
import { yawModel, vmcQ } from './yaw.js';
import { maxThrustN } from './engine-thrust.js';
import { densityRatio, pressureRatio, oatC, soundSpeedKt } from './airdata.js';

const KT = 0.5144;

/* One engine's takeoff thrust at an IAS on the runway (the day's air) */
function _thrustOne(ac, iasKt, o) {
  const air = o.air ?? {}, alt = o.fieldFt ?? 0, sig = Math.max(0.05, densityRatio(alt, air));
  return maxThrustN(ac, { altFt: alt, mach: iasKt / Math.sqrt(sig) / soundSpeedKt(alt, air), oatC: oatC(alt, air), delta: pressureRatio(alt, air) });
}

/**
 * VMCG, kt IAS — for now the static balance: the speed where full rudder alone, the sideslip 0 (the path follows the
 * nose on the wheels), holds one engine's takeoff thrust and the dead one's windmilling drag (core/yaw.js vmcQ, at the
 * thrust there). The rule's 30 ft (25.149(e)) needs the main gear's side force, which the ground yaw model lacks: with
 * the nosewheel's taken away (no nosewheel steering) nothing damps the swing before the rudder acts, and the path
 * drifts ~20 m in the recognition second even at 180 kt (issues.md, *The ground yaw model has no main-gear side force*).
 * In this model VMCG and VMCA are the same balance. null without a measured tail.
 */
export function vmcg(ac, o) { return vmca(ac, o); }

/** VMCA, kt IAS — the yaw model's V_MC (β = 0, wings level) at one engine's thrust there; null without a model */
export function vmca(ac, o) {
  const m = yawModel(ac);
  if (!m?.engineY) return null;
  let v = 120;
  for (let k = 0; k < 8; k++) {
    const q = vmcQ(m, _thrustOne(ac, v, o));
    if (q == null) return null;
    v = Math.sqrt(2 * q / 1.225) / KT;
  }
  return v;
}

/**
 * The takeoff performance for the takeoff about to be flown — kt IAS, m.
 *   o: { air, fieldFt, headwindKt, runwayM, massKg } (core/takeoff-distance.js), the flaps and VR from stage 1
 * → { flaps, vs, vr, vmcg, vmca, vef, v1, v2, balancedM, todEngineOutM, todAllEnginesM, asdM, fieldM, runwayM, fits }
 */
export function takeoffPerformance(ac, o) {
  const sp = takeoffSpeeds(ac);
  if (sp?.flaps == null) return null;                                 // a handbook Vr — not computed
  const base = { flapIdx: sp.flaps, vrKt: sp.vr, pitchDeg: o.pitchDeg ?? liftoffPitchDeg(ac), fieldFt: o.fieldFt ?? 0, air: o.air ?? {},
                 headwindKt: o.headwindKt ?? 0, massKg: o.massKg };
  const vMcg = vmcg(ac, base), vMca = vmca(ac, base);
  const asd = (vef) => {
    const eo = stopEngineOut(ac, base, vef);
    const all = stopAllEngines(ac, base, eo.v1Kt);
    return { m: Math.max(eo.stopM, all.stopM), v1: eo.v1Kt };
  };
  const tod = (vef) => goEngineOut(ac, base, vef);

  /* V_EF between VMCG (or a low speed) and the one whose V1 is VR; balanced where ASD = TOD */
  let lo = vMcg ?? 60, hi = sp.vr;
  while (hi > lo && asd(hi).v1 > sp.vr) hi -= 0.5;
  const f = (vef) => asd(vef).m - tod(vef).at35M;
  let vef;
  if (f(lo) >= 0) vef = lo;                                           // the stop already longer at the lowest V_EF
  else if (f(hi) <= 0) vef = hi;                                      // the continued takeoff longer even at VR
  else { for (let k = 0; k < 16; k++) { const mid = (lo + hi) / 2; if (f(mid) < 0) lo = mid; else hi = mid; } vef = (lo + hi) / 2; }

  const stop = asd(vef), go = tod(vef), all = goAllEngines(ac, base);
  const v2 = Math.max(go.at35Kt ?? 0, sp.vs != null ? 1.13 * sp.vs : 0, vMca != null ? 1.1 * vMca : 0);
  const todAll = 1.15 * all.at35M;
  const fieldM = Math.max(go.at35M, todAll, stop.m);
  return {
    flaps: sp.flaps, vs: sp.vs, vr: sp.vr, vmcg: vMcg, vmca: vMca,
    vef, v1: Math.min(stop.v1, sp.vr), v2,
    balancedM: Math.max(stop.m, go.at35M), todEngineOutM: go.at35M, todAllEnginesM: todAll, asdM: stop.m,
    fieldM, runwayM: o.runwayM ?? null, fits: o.runwayM == null ? null : fieldM <= o.runwayM,
  };
}
