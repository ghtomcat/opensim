/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/takeoff-distance.js
   The takeoff distances, integrated ahead of time with the sim's own force
   model (core/forces.js — the same functions core/physics.js runs every
   frame) and thrust (core/engine-thrust.js): stage 2 of *Takeoff
   performance* (issues.md). V1 is found from these (the balanced field).

   One takeoff, frame by frame (1/60 s) as the physics flies it:
     · a standing start with the takeoff thrust set (14 CFR 25.109(a)(1)(i))
     · on the wheels: the speed over the ground changes with T − D − μ(W − L);
       the IAS is the ground speed plus the headwind through the day's air;
       the nose held at 0° below VR, then rotated toward the takeoff attitude
     · lift-off when the lift carries the weight (the physics' branch), then
       the flight path's equations to 35 ft
     · an engine failing at V_EF: its thrust gone at once (the physics: a
       turbofan with no power only windmills), its windmilling drag
     · a rejected takeoff: the first action at V1 — the thrust levers to idle
       (N1 down with the ground-idle time constant, 4 s — core/engine.js),
       full brakes, the ground spoilers; no reverse thrust (dry runway,
       25.109); plus the 2 s at V1 the rule adds.
   V1 for a failure at V_EF: the IAS RECOGNITION_S after it (25.107(a)(2)).
   The rules: 14 CFR 25.107, 25.109, 25.113, 25.149 —
   sources/ecfr-14cfr-25-takeoff-sections-2026-12-13.txt.

   The weather comes as an air state ({ mission, metar } — core/airdata.js),
   so the briefing can work it out before the mission is loaded.
   ═══════════════════════════════════════════════════════════════ */

import { aero, flapCoeffs, groundSpoiler, wheelFriction, pitchStep, flightPathRates, DEG } from './forces.js';
import { maxThrustN } from './engine-thrust.js';
import { densityRatio, pressureRatio, oatC, soundSpeedKt } from './airdata.js';
import { yawModel, windmillDrag } from './yaw.js';

const KT = 0.5144, G = 9.81;
export const RECOGNITION_S = 1;      // V_EF → the first action (25.107(a)(2): demonstrated in tests; 1 s the customary value — an assumption until sourced)
export const MARGIN_AT_V1_S = 2;     // 25.109(a)(1)(iv), (a)(2)(iii): a distance equivalent to 2 s at V1
const IDLE_SPOOL_TAU_S = 4;          // core/engine.js: N1 down at ground idle
const N1_SHARE_EXP = 1.8;            // core/physics.js: a turbofan's thrust share (N1/100)^1.8

/**
 * One takeoff, integrated. All speeds kt IAS.
 *   o.flapIdx, o.vrKt, o.pitchDeg (the takeoff attitude the pilot rotates to, default 10°)
 *   o.fieldFt, o.air ({ mission, metar }), o.headwindKt (along the runway; − a tailwind), o.massKg (default performance.mass)
 *   o.failAtKt: V_EF — one engine fails (null: none)
 *   o.rejectAtKt: the first action of a stop at this IAS (all engines) — or o.rejectAfterFail: the first action
 *     RECOGNITION_S after the failure
 * → { liftoffM, liftoffKt, at35M, at35Kt, stopM (incl. the 2 s at V1), v1Kt, peakKt, timedOut }
 */
export function simulateTakeoff(ac, o) {
  const perf = ac.performance ?? {}, eng = ac.engine ?? {};
  const isFan = eng.type === 'turbofan';
  const nEng = Math.max(1, eng.count ?? 1);
  const mass = o.massKg ?? perf.mass ?? 1157, W = mass * G;
  const dt = o.dt ?? 1 / 60;
  const flap = flapCoeffs(ac, o.flapIdx ?? 0);
  const yawM = yawModel(ac);
  const air = o.air ?? {};
  const field = o.fieldFt ?? 0;
  const hw = (o.headwindKt ?? 0) * KT;                              // m/s true, along the runway
  const muRoll = perf.muRoll ?? 0.05, muStatic = perf.muStatic ?? muRoll * 1.8, muBrake = perf.muBrake ?? 0.35;
  const idleN1 = eng.idleN1 ?? 22;
  const pitchDeg = o.pitchDeg ?? 10;

  const n1 = Array(nEng).fill(100);                                 // the takeoff thrust set
  const dead = Array(nEng).fill(false);
  let gs = 0, x = 0, alt = field, vs = 0, ias = 0, pitch = 0, rate = 0, t = 0;
  let airborne = false, failT = null, rejecting = false, v1Gs = 0;
  const res = { liftoffM: null, liftoffKt: null, at35M: null, at35Kt: null, stopM: null, v1Kt: null, peakKt: 0, timedOut: false };

  const thrust = (iasKt, altFt) => {
    const sig = Math.max(0.05, densityRatio(altFt, air));
    const per = isFan
      ? maxThrustN(ac, { altFt, mach: iasKt / Math.sqrt(sig) / soundSpeedKt(altFt, air), oatC: oatC(altFt, air), delta: pressureRatio(altFt, air) })
      : (perf.thrustMax ?? 1800) / nEng * sig;
    let T = 0;
    for (let k = 0; k < nEng; k++) if (!dead[k]) T += per * (isFan ? Math.pow(Math.max(0, n1[k] / 100), N1_SHARE_EXP) : 1);
    return T;
  };

  const maxSteps = Math.round((o.maxS ?? 240) / dt);
  for (let i = 0; i < maxSteps; i++, t += dt) {
    /* the events — an engine fails at V_EF; the first action of a stop (on the wheels only) */
    if (failT == null && o.failAtKt != null && ias >= o.failAtKt) { failT = t; dead[0] = true; }
    if (!rejecting && !airborne && ((o.rejectAtKt != null && ias >= o.rejectAtKt)
                                 || (o.rejectAfterFail && failT != null && t - failT >= RECOGNITION_S - 1e-9))) {
      rejecting = true; res.v1Kt = ias; v1Gs = gs;
    }
    if (rejecting) for (let k = 0; k < nEng; k++) if (!dead[k]) n1[k] = idleN1 + (n1[k] - idleN1) * Math.exp(-dt / IDLE_SPOOL_TAU_S);

    const sig = Math.max(0.05, densityRatio(alt, air));
    const iasMs = Math.max(1, ias) * KT;                             // the physics' q: from the IAS, at least 1 kt
    const q = 0.5 * 1.225 * iasMs * iasMs;
    const T = thrust(ias, alt);
    const onGround = !airborne;
    const target = onGround ? (ias < o.vrKt || rejecting ? 0 : Math.max(0, pitchDeg)) : pitchDeg;
    const ps = pitchStep(ac, { pitch, rate, target, onGround, dt });
    let newPitch = ps.pitch; rate = ps.rate;
    if (onGround && newPitch < Math.min(0, pitch)) { newPitch = Math.min(0, pitch); rate = Math.max(0, rate); }   // the nose gear
    const tasMs = iasMs / Math.sqrt(sig);
    const gamma = onGround ? 0 : Math.asin(Math.max(-0.5, Math.min(0.5, (vs / 196.85) / tasMs)));
    const alpha = newPitch * DEG - gamma;
    const a = aero(ac, { q, alphaRad: alpha, flap, gear: true, hAboveGroundFt: alt - field, spoiler: groundSpoiler(ac, rejecting, 1) });
    const D = a.D + windmillDrag(yawM, q, dead);

    if (onGround && a.L < W) {
      /* ── on the wheels ── */
      const mu = (isFan && gs < 1.0 ? muStatic : muRoll) + (rejecting ? muBrake : 0);
      gs = Math.max(0, gs + (T - D - wheelFriction({ W, L: a.L, mu })) / mass * dt);
      x += gs * dt;
      ias = Math.max(0, (gs + hw) * Math.sqrt(sig)) / KT;
      pitch = newPitch;
      if (rejecting && gs < 0.5) { res.stopM = x + MARGIN_AT_V1_S * v1Gs; return res; }
    } else {
      /* ── in the air: the physics' flight branch ── */
      if (!airborne) { airborne = true; res.liftoffM = x; res.liftoffKt = ias; }
      const { aLong, dGamma } = flightPathRates({ T, D, L: a.L, W, mass, alphaRad: alpha, gammaRad: gamma, tasMs });
      const newTas = Math.max(0, tasMs + aLong * dt);
      const newGamma = Math.max(-Math.PI / 3, Math.min(Math.PI / 3, gamma + dGamma * dt));
      ias = newTas * Math.sqrt(sig) / KT;
      vs = newTas * Math.sin(newGamma) * 196.85;
      if (a.CL > a.CL_max_e * 0.95) newPitch = Math.max(newPitch - 3 * Math.min(1, (a.CL / a.CL_max_e - 0.95) / 0.05) * dt, -15);
      alt = Math.max(onGround ? field + 1 : field, alt + vs * dt / 60);
      x += (ias * KT / Math.sqrt(Math.max(0.05, densityRatio(alt, air))) - hw) * dt;   // the dead reckoning: the TAS less the headwind
      pitch = newPitch;
      if (alt - field >= 35) { res.at35M = x; res.at35Kt = ias; return res; }
    }
    res.peakKt = Math.max(res.peakKt, ias);
    if (o.trace && i % 60 === 0) o.trace.push({ t: +t.toFixed(1), ias: +ias.toFixed(1), gs: +(gs / KT).toFixed(1), x: Math.round(x), T: Math.round(T), D: Math.round(D), L: Math.round(a.L), n1: n1.map(v => Math.round(v)) });
  }
  res.timedOut = true;
  return res;
}

/* ── The cases of the rules ── (o as simulateTakeoff, without the events) */

/** All engines, to 35 ft (25.113(a)(2): × 1.15 for the takeoff distance) */
export const goAllEngines = (ac, o) => simulateTakeoff(ac, { ...o, failAtKt: null, rejectAtKt: null, rejectAfterFail: false });

/** An engine failing at V_EF, the takeoff continued to 35 ft (25.113(a)(1)) */
export const goEngineOut = (ac, o, vefKt) => simulateTakeoff(ac, { ...o, failAtKt: vefKt, rejectAtKt: null, rejectAfterFail: false });

/** An engine failing at V_EF, stopped — the first action at V1, the recognition time after it (25.109(a)(1)) */
export const stopEngineOut = (ac, o, vefKt) => simulateTakeoff(ac, { ...o, failAtKt: vefKt, rejectAtKt: null, rejectAfterFail: true });

/** All engines, stopped — the first action at V1 (25.109(a)(2)) */
export const stopAllEngines = (ac, o, v1Kt) => simulateTakeoff(ac, { ...o, failAtKt: null, rejectAtKt: v1Kt, rejectAfterFail: false });
