/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/forces.js
   The fixed-wing force model as pure functions — one copy, read by the
   physics (core/physics.js, every frame) and by the takeoff calculation
   (core/takeoff-distance.js, which integrates the same takeoff ahead of
   time for V1). Moved out of physics.js unchanged (2026-12-13, stage 2 of
   *Takeoff performance*); physics.js keeps the state, the controls, the
   autopilot and the ground/air branching.
   ═══════════════════════════════════════════════════════════════ */

const DEG = Math.PI / 180;

/** The flap coefficients at a (smoothed, fractional) flap position — linear between the stages */
export function flapCoeffs(ac, flapPos) {
  const list = ac?.flaps ?? [];
  const fi = Math.max(0, Math.floor(flapPos)), ff = flapPos - fi;
  const f0 = list[fi] ?? {}, f1 = list[Math.min(fi + 1, list.length - 1)] ?? f0;
  const lerp = (k) => (f0[k] ?? 0) + ((f1[k] ?? 0) - (f0[k] ?? 0)) * ff;
  return { dCL_0: lerp('dCL_0'), dCD_0: lerp('dCD_0'), dCL_max: lerp('dCL_max') };
}

/** Ground effect within ~1 wingspan: the induced drag collapses (Wieselsberger), the lift rises a little */
export function groundEffect(ac, hAboveGroundFt) {
  const perf = ac?.performance ?? {};
  const span = perf.wingSpan ?? Math.sqrt(8.5 * (perf.wingArea ?? 16.2));     // estimate from area (AR ~8.5) if absent
  const hOverB = Math.max(0, hAboveGroundFt) / span;
  return {
    geK:    hOverB < 1.1 ? ((16 * hOverB) ** 2) / (1 + (16 * hOverB) ** 2) : 1,   // induced-drag factor → ~0.4 at touchdown
    geLift: hOverB < 1.1 ? 1 + 0.04 * (1 - Math.min(1, hOverB)) : 1,            // up to +3 % CL near the ground
  };
}

/**
 * The wing's coefficients and forces (N): CL_b the wing's own (capped at CL_max), CL with the ground effect and the
 * spoilers' lift dump, CD with the flaps, gear, propeller, cooling flaps, spoilers and the induced drag.
 *   q: dynamic pressure from the IAS (sea-level ρ); alphaRad: pitch above the flight path;
 *   flap: flapCoeffs(); gear: down (a retractable gear's drag); ePow: the engine power (a dead propeller's drag);
 *   coolFlap: 0…1; hAboveGroundFt; spoiler: { cd, lift } — the ground spoilers' drag and lift factor (none: 0, 1)
 */
export function aero(ac, { q, alphaRad, flap, gear = false, ePow = 1, coolFlap = 1, hAboveGroundFt = 1e6, spoiler = { cd: 0, lift: 1 } }) {
  const perf = ac?.performance ?? {};
  const S_wing = perf.wingArea ?? 16.2;
  const CL_max_e = (perf.CL_max ?? 1.9) + flap.dCL_max;
  const CL_0_e   = (perf.CL_0 ?? 0.2) + flap.dCL_0;            // camber lift — more CL at the same AoA
  const CD_0_e   = (perf.CD_0 ?? 0.028) + flap.dCD_0;
  const gearDrag = (!ac.fixedGear && gear) ? (perf.gearDrag ?? 0) : 0;   // retractable only; fixed gear is in CD_0
  const propDrag = (1 - ePow) * 0.022;                          // a seized propeller / battle damage as the engine dies
  const coolDrag = (perf.coolFlapDrag ?? 0) * coolFlap;          // an open radiator / cowl flap
  const CD_0_eff = CD_0_e + propDrag + gearDrag + coolDrag;
  const { geK, geLift } = groundEffect(ac, hAboveGroundFt);
  const CL_b = Math.min(CL_max_e, Math.max(-0.5, CL_0_e + (perf.CL_alpha ?? 5.0) * alphaRad));
  const CL   = CL_b * geLift * spoiler.lift;                     // ground effect lifts, spoilers dump …
  const CD   = CD_0_eff + spoiler.cd + (perf.inducedK ?? 0.055) * CL_b * CL_b * geK;   // … spoilers + induced (cut near the ground)
  return { CL_b, CL, CD, CL_max_e, L: q * S_wing * CL, D: q * S_wing * CD };
}

/** The ground spoilers deployed (speedBrake 2), ramped in over ~1.5 s: their drag and the lift they leave */
export function groundSpoiler(ac, deployed, ramp = 1) {
  if (!ac?.spoilers || !deployed) return { cd: 0, lift: 1 };
  return { cd: (ac.spoilers.drag ?? 0.06) * ramp, lift: 1 - 0.5 * ramp };   // spoil up to ~50 % of the lift
}

/** The tyres' friction and the brakes (N): on the load the wheels carry, the weight less the lift */
export function wheelFriction({ W, L, mu }) {
  return mu * Math.max(0, W - L);
}

/**
 * One step of the attitude's pitch: a PD controller toward the target with a first-order rate lag (the momentum),
 * capped at the aircraft's pitch rate — faster on the wheels. → { pitch, rate } in deg, deg/s
 */
export function pitchStep(ac, { pitch, rate, target, onGround, dt }) {
  const maxRate  = ac?.handling?.pitchRate ?? 5;
  const maxPitch = ac?.handling?.maxPitch ?? 30;
  const want = Math.max(-maxRate, Math.min(maxRate, 2.5 * (target - pitch) - 0.8 * rate));
  const tau  = onGround ? 0.05 : 0.30;
  const r = rate + ((want - rate) / tau) * dt;
  return { pitch: Math.max(-maxPitch, Math.min(maxPitch, pitch + r * dt)), rate: r };
}

/**
 * The flight path's rates in the air (point mass, wind axes): the true airspeed's acceleration (m/s²) and the flight
 * path's turn (rad/s) — its damping is in the lift (α = θ − γ); the trim shifts the pitch equilibrium.
 */
export function flightPathRates({ T, D, L, W, mass, alphaRad, gammaRad, tasMs, trim = 0 }) {
  return {
    aLong:  (T * Math.cos(alphaRad) - D - W * Math.sin(gammaRad)) / mass,
    dGamma: (L - W * Math.cos(gammaRad)) / (mass * Math.max(10, tasMs)) + trim * 0.0015,
  };
}

export { DEG };
