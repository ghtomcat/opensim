/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/flightmodel.js
   The force-based flight model — one step of a winged aircraft (manualControl), from
   the state before the tick to the state after it. core/physics.js calls
   flightModelStep() each tick, then decides what follows from it (the FMA, the crash
   rules, the systems) and writes it all.

     thrustNow()       the engines' shares, the thrust available, TAC, the reverser
     attitudeStep()    roll and pitch toward their targets (stick or AP), the nose gear
     groundRollStep()  on the wheels: speed over the ground, brakes, steering, ground yaw
     airStep()         in the air: the flight path, the stall stand-in, the turn, yaw, gyro
     deadReckon()      the new position: the flight path (+ the wind in the air)

   The forces themselves are core/forces.js's, the yaw axis core/yaw.js's.
   Its state between ticks — the smoothed flap position — starts fresh with each mission.
   ═══════════════════════════════════════════════════════════════ */

import { engineAvailable } from './engine.js';
import { machOf, densityRatio } from './airdata.js';
import { maxThrustN, ratedThrustN, engineSpec } from './engine-thrust.js';
import { flapCoeffs, aero, groundSpoiler, wheelFriction, pitchStep, flightPathRates } from './forces.js';
import { vr as takeoffVr } from './takeoff-perf.js';
import { yawModel, yawStep, windmillDrag, groundYawStep, pedalYawRate, tacRudder } from './yaw.js';
import { autopilotStep } from './autopilot.js';
import { onMissionReset } from './lifecycle.js';

const DEG = Math.PI / 180;

let _flapActual = null;     // smoothed flap position (the AERO ramps to the selected stage over ~9 s/stage)

/* The state kept between frames starts fresh with each mission — until 2026-12-13 nothing reset it, and the smoothed
   flaps (and the AP's state, core/autopilot.js) followed into the next mission (an A350 approach at flaps 3, then the
   A220's FL350 start: flaps 3 in the aero, +110 ft and −10 kt in its first 10 s) */
export function resetFlightModel() {
  _flapActual = null;   // re-seeded from the mission's flap setting on the next tick
}
onMissionReset(resetFlightModel);

/**
 * flightModelStep(ac, st, { dt, groundFt, idleThr, wind, ils }) → the new state: { alt, spd, hdg, pitch, roll, vs,
 *   rollRate, pitchRate, beta, yawDev, latAccel, tacRudder, wow, touchdownVS, gs, abEngaged, flapPos, apPatch }
 * groundFt: the ground (core/ground-ref.js); idleThr: the levers at idle; wind: { N, E } m/s, the air's motion;
 * ils: core/ils.js's capture and targets, for the autopilot. gs: kt over the ground when the ground roll ran, else
 * null; apPatch: the autopilot's state change (the V/S mode's capture), or null.
 */
export function flightModelStep(ac, st, { dt, groundFt, idleThr, wind, ils }) {
  const perf = ac.performance ?? {};
  const onGround = st.alt <= groundFt + 0.5;

  /* The day's density (core/airdata.js: the weather's temperature and QNH; ISA without weather) — the IAS → TAS
     conversion (a hot day runs a longer takeoff for the same IAS) and the engines' thrust */
  const rho    = 1.225 * densityRatio(st.alt);

  /* Airspeed and dynamic pressure */
  const spd_ms = Math.max(1, st.spd) * 0.5144;                          // IAS (m/s) — what the wing & gauge feel
  const tas_ms = spd_ms / Math.sqrt(Math.max(0.05, rho / 1.225));      // true airspeed (faster than IAS up high)
  const q      = 0.5 * 1.225 * spd_ms * spd_ms;                        // dynamic pressure from IAS (sea-level ρ)

  const thr  = thrustNow(ac, st, { rho, q, dt });
  const mass = perf.mass ?? 1157;

  /* ── Flap actuator ── st.flaps is a discrete selected stage; the AERO must RAMP to it over a
     few seconds, not snap, or each selection steps the drag/lift and punches the VS (≈−3000 fpm)
     before the AP recovers. Interpolate the flap coefficients toward the target stage. */
  const _flapsCmd = st.flaps ?? 0;
  if (_flapActual == null) _flapActual = _flapsCmd;
  const _flapRate = dt / 9;                                    // ~9 s of travel per stage — slow enough that the lift balloon stays small
  _flapActual += Math.max(-_flapRate, Math.min(_flapRate, _flapsCmd - _flapActual));
  const _flapC = flapCoeffs(ac, _flapActual);                 // core/forces.js

  /* The autopilot (core/autopilot.js) — engaged in flight it commands the bank and the pitch; null = the stick's */
  const ap  = autopilotStep(ac, st, { dt, onGround, tasMs: tas_ms, q, dCL0: _flapC.dCL_0, ils });
  const att = attitudeStep(ac, st, { onGround, dt, apBank: ap.bank, apPitch: ap.pitch });

  /* Deceleration onset — brakes/spoilers/reverser don't bite instantly on touchdown.
     grT accumulates seconds since weight-on-wheels (reset airborne), driving the ramps. */
  const grT    = st.wow ? (st.groundRollT ?? 0) : 0;
  const _sbRamp = Math.min(1, grT / 1.5);                            // spoilers deploy over ~1.5 s

  /* Ground spoilers (speedBrake = 2, deployed on touchdown): dump lift to plant the jet on
     its wheels + add drag to slow the roll-out. */
  const _sb     = ac.spoilers ? (st.speedBrake ?? 0) : 0;            // no spoilers in the aircraft data: none

  /* Aerodynamics (core/forces.js — the smoothed flaps, the gear, a dead propeller, the cooling flaps, the ground
     effect, the ground spoilers). The angle of attack is the pitch above the flight path, α = θ − γ (γ from the
     vertical speed and the true airspeed, as the flight-path equation; 0 on the ground): nose-down in a
     descent the wing still lifts */
  const gammaNow = onGround ? 0 : Math.asin(Math.max(-0.5, Math.min(0.5, ((st.vs ?? 0) / 196.85) / tas_ms)));
  const alpha = att.pitch * DEG - gammaNow;
  const _aero = aero(ac, { q, alphaRad: alpha, flap: _flapC, gear: st.gear, ePow: st.enginePower ?? 1.0, coolFlap: st.coolFlap ?? 1,
                           hAboveGroundFt: st.alt - groundFt, spoiler: groundSpoiler(ac, _sb >= 2, _sbRamp) });
  const L = _aero.L;
  const D = _aero.D + windmillDrag(thr.yawM, q, thr.engDead);       // + a dead engine's windmilling drag (measured airframes)
  const W = mass * 9.81;

  const forces = { T: thr.T, D, L, W, mass, rho, q, tasMs: tas_ms };
  const wowLatch = st.wow && (st.vs ?? 0) < -50;  // latch only when landing (descending), not takeoff
  const out = {
    alt: undefined, spd: undefined, hdg: undefined, vs: undefined,
    pitch: att.pitch, roll: att.roll, rollRate: att.rollRate, pitchRate: att.pitchRate,
    beta: 0, yawDev: 0, latAccel: 0, tacRudder: thr.tacRudder,             // the yaw axis — 0 without a measured tail; β 0 on the wheels
    gs: null, abEngaged: false, flapPos: _flapActual, apPatch: ap.patch,
  };
  if (onGround && (L < W || wowLatch)) {  // wow latch: stay on ground once down
    Object.assign(out, groundRollStep(ac, st, { ...forces, thr, wind, idleThr, grT, groundFt, dt }));
  } else {
    Object.assign(out, airStep(ac, st, { ...forces, thr, att, alpha, CL: _aero.CL, CL_max_e: _aero.CL_max_e, onGround, groundFt, dt }));
  }

  /* WoW — weight on wheels (squat switch) */
  out.wow = out.alt <= groundFt + 0.5;
  out.touchdownVS = !st.wow && out.wow ? out.vs : (st.touchdownVS ?? 0);   // record VS on touchdown
  return out;
}

/**
 * thrustNow(ac, st, { rho, q, dt }) → { isTurbofan, throttle, T, yawM, engDead, engThrust, tacRudder }
 * T: the thrust along the axis, all engines, the reverser in it (N); throttle: the lever's or N1's fraction (the rotary's
 * gyro reads it); yawM: the yaw model (core/yaw.js; null without a measured tail); engDead / engThrust(): per engine,
 * for the yaw axis; tacRudder: TAC's rudder this tick.
 */
export function thrustNow(ac, st, { rho, q, dt }) {
  const perf = ac.performance ?? {};
  /* Throttle — turbofan uses N1-derived fraction; the others their power lever: thrust = lever × power, linear
     (Markus, 2026-11-13) — the real curve comes with the supercharger (manifold pressure × rpm). */
  const isTurbofan = ac.engine?.type === 'turbofan';
  const throttle   = isTurbofan
    ? Math.pow(Math.max(0, (st.n1 ?? 0) / 100), 1.8)   // N1^1.8 → 22% N1 ≈ 5% T_max
    : Math.min(1, Math.max(0, st.lever ?? 0));

  /* Thrust, summed over the engines — the mean of each running engine's share:
     turbofan (N1/100)^1.8 — its power acts through N1 (core/engine.js caps N1 by the power
     available), so a failed engine gives nothing once its fan has run down; props the
     engine's power (× the lever below). The mean is taken as e₀ + Σ(eᵢ − e₀)/n, so identical
     engines give exactly the one-engine value. */
  const _engs  = st.engines?.length ? st.engines : [{ state: st.engineState, n1: st.n1 ?? 0, power: st.enginePower ?? 1 }];
  const _share = (e) => e.state !== 'running' || (isTurbofan && e.factors && engineAvailable(e) <= 0) ? 0   // a flamed-out fan only windmills
                      : isTurbofan ? Math.pow(Math.max(0, e.n1 / 100), 1.8)
                      : (e.power ?? 1);
  const _s0    = _share(_engs[0]);
  let engShare = _s0;
  for (let k = 1; k < _engs.length; k++) engShare += (_share(_engs[k]) - _s0) / _engs.length;

  /* The thrust available at full lever, all engines: a turbofan's from core/engine-thrust.js (its engine file — the
     sourced model with the lapse with speed and the flat rating — or the generic thrustMax × ρ/ρ₀); the
     others thrustMax × ρ/ρ₀. T_rated: the static sea-level rating, all engines (the TAC's scale). */
  const T_max    = perf.thrustMax ?? 1800;
  const _nEng    = st.engines?.length || ac.engine?.count || 1;   // the engines, also before st.engines is built
  const T_avail  = isTurbofan ? maxThrustN(ac, { altFt: st.alt, mach: machOf(st.spd, st.alt) }) * _nEng : T_max * (rho / 1.225);
  const T_rated  = isTurbofan ? ratedThrustN(ac) * _nEng : T_max;

  /* The yaw axis — only with a measured vertical tail (core/yaw.js): each engine's thrust and
     whether it is dead (windmilling) give the thrust moment. */
  const yawM      = yawModel(ac);
  const engDead   = yawM ? _engs.map(e => _share(e) === 0) : null;
  const engThrust = () => { const k = T_avail / _engs.length; return _engs.map(e => _share(e) * k); };

  /* TAC (core/yaw.js tacRudder): the rudder that cancels a thrust asymmetry, lagged — added to
     the pedals and the trim wherever the rudder acts. */
  let tac = 0;
  if (yawM?.tac) {
    const tgt = tacRudder(yawM, { thrust: engThrust(), rated: T_rated / _nEng, q, ias: st.spd,
                                  reverser: !!st.thrustReverser, off: !!st.tacOff });
    const cur = st.tacRudder ?? 0;
    tac = cur + (tgt - cur) * Math.min(1, dt / (yawM.tac.lagS ?? 1));
    if (Math.abs(tac) < 1e-6 && tgt === 0) tac = 0;
  }

  /* The thrust reverser (auto-out on the ground above 60 kt): each running engine's N1 thrust turns from forward to
     net reverse as the doors travel — × −netReverseFraction, which includes the core's exhaust (still pushing
     forward: a fan reverser turns only the fan's flow). The engine catalogue's (core/engine-catalog.js — generic
     until sourced). A failed engine gives nothing either way. Until 2026-12-13 the forward thrust stayed while a
     reverse force of 30 % of all engines' rated thrust was taken off — on a rejected takeoff the net pushed forward. */
  const _rev  = engineSpec(ac).reverser ?? { netReverseFraction: 0.30, maxN1: 78, deployS: 2.5 };
  const _revR = st.thrustReverser ? Math.min(1, Math.max(0, ((st.time ?? 0) - (st.reverserOnT ?? st.time ?? 0)) / (_rev.deployS || 1e-6))) : 0;
  const _revK = 1 - _revR * (1 + _rev.netReverseFraction);                // forward 1 → reverse −netReverseFraction
  const T     = (isTurbofan ? engShare * T_avail                            // the engines' mean N1 share (above) × the thrust available
                            : throttle * T_avail * engShare) * _revK;       // the lever × the engines' mean power
  return { isTurbofan, throttle, T, yawM, engDead, engThrust, tacRudder: tac };
}

/**
 * attitudeStep(ac, st, { onGround, dt, apBank, apPitch }) → { roll, rollRate, pitch, pitchRate } (°, °/s)
 * The targets: the AP's (apBank / apPitch, null when it doesn't fly) or the stick's (rollT, pitchT).
 * On ground: snap back to level; in flight: fight inertia (AP overrides the stick). On the wheels the nose gear holds
 * the ground attitude (0° — the sim's for every aircraft): below VR the nose stays down, above it the pilot can only
 * rotate up about the main gear — pushing forward keeps the nose on the runway (until 2026-12-13 it went to −19°
 * with the wheels still rolling, and the 777 flew off at −10° on its flap lift)
 */
export function attitudeStep(ac, st, { onGround, dt, apBank, apPitch }) {
  const Vr          = takeoffVr(ac) ?? 55;       // the rotation gate: VR from core/takeoff-perf.js (the aircraft's own lift)
  const maxRollRate = ac.handling?.rollRate ?? 30;   // deg/s — roll and pitch rates have momentum
  const rollTarget  = onGround ? 0 : (apBank ?? st.rollT);
  const pitchTarget = onGround ? (st.spd < Vr ? 0 : Math.max(0, apPitch ?? st.pitchT)) : (apPitch ?? st.pitchT);
  const maxBank     = ac.handling?.maxBank  ?? 60;

  /* PD controller — proportional (attitude error) + derivative (damps oscillation)
     Without the D term the rate overshoots and the aircraft jitters.            */
  const curRollRate  = st.rollRate  ?? 0;
  const curPitchRate = st.pitchRate ?? 0;
  const desiredRollRate  = Math.max(-maxRollRate,  Math.min(maxRollRate,
    4.0 * (rollTarget  - st.roll)  - 0.7 * curRollRate));

  const tauRoll  = onGround ? 0.05 : 0.18;
  const rollRate = curRollRate + ((desiredRollRate - curRollRate) / tauRoll) * dt;
  const roll     = Math.max(-maxBank, Math.min(maxBank, st.roll + rollRate * dt));
  const _ps = pitchStep(ac, { pitch: st.pitch, rate: curPitchRate, target: pitchTarget, onGround, dt });   // core/forces.js
  let pitch = _ps.pitch, pitchRate = _ps.rate;
  /* the nose gear: on the wheels no lower than the ground attitude — or than now, after a nose-low touchdown (the
     target above brings it up, no step) */
  if (onGround && pitch < Math.min(0, st.pitch)) { pitch = Math.min(0, st.pitch); pitchRate = Math.max(0, pitchRate); }
  return { roll, rollRate, pitch, pitchRate };
}

/**
 * groundRollStep(ac, st, { T, D, L, W, mass, rho, q, tasMs, thr, wind, idleThr, grT, groundFt, dt })
 *   → { gs, spd, alt, vs, hdg, yawDev, abEngaged }
 * Forces: thrust, aerodynamic drag, rolling friction, brakes. Heading via nose wheel steering.
 * (Later: the damage state — a belly slide's friction, no brakes or steering — issues.md, *Contact without consequence*.)
 */
export function groundRollStep(ac, st, { T, D, L, W, mass, rho, q, tasMs, thr, wind, idleThr, grT, groundFt, dt }) {
  const perf = ac.performance ?? {};
  const muRoll   = perf.muRoll   ?? 0.05;           // grass ≈ 0.05, tarmac ≈ 0.02
  const muStatic = perf.muStatic ?? muRoll * 1.8;   // breakaway: idle won't roll a parked jet
  const muBrake  = perf.muBrake  ?? 0.35;
  const engineDead = (st.enginePower ?? 1.0) < 0.05;
  /* The speed over the ground — what the wheels roll at and the forces change (F/m). The airspeed follows from it:
     along the nose the true airspeed is the ground speed plus the headwind (the wind along the nose; a crosswind
     doesn't drift the wheels), the IAS that through the day's air. Kept as st.gs from frame to frame; derived again
     from the IAS when someone else set the speed (a quick start, a test, the touchdown from the air). Standing
     still the IAS is the headwind — until 2026-12-13 the IAS itself was integrated and the wind did nothing here. */
  const sig       = Math.max(0.05, rho / 1.225);
  const headw_ms  = -(wind.N * Math.cos(st.hdg * DEG) + wind.E * Math.sin(st.hdg * DEG));
  const ownGs     = st.wow && st.gs != null && st.gsFor === st.spd;
  const spd_ms_gnd = ownGs ? st.gs * 0.5144
                   : st.spd < 1 ? 0                                                     // at rest (a tailwind reads 0 too)
                   : Math.max(0, st.spd * 0.5144 / Math.sqrt(sig) - headw_ms);
  /* Parking brake latches full braking (holds against thrust even at a standstill);
     momentary brakes / idle-stop only bite once actually rolling. */
  const braking = (st.parkBrake || ((idleThr || engineDead || st.braking) && spd_ms_gnd > 0.5)) ? 1 : 0;

  /* Static (breakaway) friction below taxi speed for jets, so idle thrust alone can't
     start a parked aircraft rolling — it takes a touch above idle to break away, then
     idle sustains the taxi once moving. */
  const muGround  = (thr.isTurbofan && spd_ms_gnd < 1.0) ? muStatic : muRoll;
  /* Brakes ramp in over ~3 s after a ~0.8 s delay — no instant slam on touchdown.
     Wheel braking comes from the selected AUTO BRK level (engages once the ground
     spoilers are out), unless the pilot brakes manually / sets the park brake → full. */
  const _brakeRamp  = st.parkBrake ? 1 : Math.min(1, Math.max(0, (grT - 0.8) / 3));   // park brake bites full at once (the ramp is landing anti-slam)
  const _manualBrk  = st.parkBrake || st.braking;
  let _brakeLevel, abEngaged = false;
  if (_manualBrk) {
    _brakeLevel = 1;                                              // pilot brake / park brake → full
  } else if (ac.autobrake) {
    /* Jet: the selected AUTO BRK level, engaging once the ground spoilers are out. */
    const _abMul = ({ OFF: 0, LO: 0.4, MED: 0.6, MAX: 1.0 })[st.autobrake ?? 'OFF'] ?? 0;
    abEngaged    = _abMul > 0 && (st.speedBrake ?? 0) >= 2;
    _brakeLevel  = abEngaged ? _abMul : 0;
  } else {
    _brakeLevel = 0.6;                                            // no autobrake (light aircraft): moderate idle braking, as before
  }
  /* The tyres' friction and the brakes act on the load the wheels carry — the weight less the wing's lift: at
     speed with the flaps out the wing still carries most of it, and dumping that lift onto the wheels is the ground
     spoilers' job (until 2026-12-13 it was μ · W — full brakes from 140 kt stopped as short without spoilers) */
  const F_net     = T - D - wheelFriction({ W, L, mu: muGround + braking * muBrake * _brakeLevel * _brakeRamp });   // T: the reverser in it
  let   newGs_ms  = Math.max(0, spd_ms_gnd + F_net / mass * dt);
  /* Park-brake latch — a set brake holds the aircraft at a standstill; idle/taxi thrust
     can't creep it forward (works for any type, incl. turbojets without static breakaway). */
  if (st.parkBrake && spd_ms_gnd < 1.0 && F_net > 0) newGs_ms = Math.min(newGs_ms, spd_ms_gnd);
  const newSpd_ms = newGs_ms;   // the wheels' speed — the nosewheel steering and the yaw below turn the path at it

  const gs  = newGs_ms / 0.5144;
  const spd = Math.max(0, (newGs_ms + headw_ms) * Math.sqrt(sig)) / 0.5144;   // the IAS: the airspeed along the nose

  /* Nose-wheel steering: yaw rate ∝ steer angle × ground speed, so it only
     turns while rolling (can't pivot a stationary aircraft). Capped at 30°/s. */
  const yawRate = Math.max(-30, Math.min(30, (st.steer ?? 0) * gs * 1.1));   // °/s — at the wheels' speed
  let hdg, yawDev = 0;
  if (thr.yawM) {
    /* Measured airframe (core/yaw.js): the pedals steer the nosewheel too; thrust asymmetry
       and the rudder turn the nose beyond that once the nosewheel can't hold it sideways. */
    const rud = (st.rudder ?? 0) + (st.rudderTrim ?? 0) + thr.tacRudder;
    const g = groundYawStep(thr.yawM, {
      yawDev: (st.yawDev ?? 0) * DEG, q, tas: tasMs, thrust: thr.engThrust(), dead: thr.engDead,
      rudder: rud, weightOnWheels: W - L,
      pedalRate: pedalYawRate(thr.yawM, rud - thr.tacRudder, newSpd_ms, mass, W - L),   // the nosewheel follows the pedals, not TAC's rudder
    }, dt);
    yawDev = g.yawDev / DEG;                                      // the pedals' turn and any swing
    hdg = (((st.hdg + (yawRate + yawDev) * dt) % 360) + 360) % 360;
  } else {
    /* No measured airframe: the pedals steer the nosewheel like the tiller (a light aircraft
       steers with its pedals); full pedal = full steering. */
    const rud = (st.rudder ?? 0) + (st.rudderTrim ?? 0);
    const steerYaw = rud === 0 ? yawRate
      : Math.max(-30, Math.min(30, Math.max(-1, Math.min(1, (st.steer ?? 0) + rud)) * gs * 1.1));
    hdg = (((st.hdg + steerYaw * dt) % 360) + 360) % 360;
  }
  return { gs, spd, alt: groundFt, vs: 0, hdg, yawDev, abEngaged };
}

/**
 * airStep(ac, st, { T, D, L, W, mass, rho, q, tasMs, thr, att, alpha, CL, CL_max_e, onGround, groundFt, dt })
 *   → { spd, vs, pitch, alt, hdg, beta, yawDev, latAccel }
 * Point-mass wind axes. VS integrated across frames via st.vs.
 */
export function airStep(ac, st, { T, D, L, W, mass, rho, q, tasMs, thr, att, alpha, CL, CL_max_e, onGround, groundFt, dt }) {
  const vz_ms  = (st.vs ?? 0) / 196.85;
  const gamma  = Math.asin(Math.max(-0.5, Math.min(0.5, vz_ms / tasMs)));

  /* The flight path bends with the lift's excess over the weight's normal part. Its damping is in the lift itself:
     α = θ − γ, so a path below the attitude's raises α and the lift, and bends it back (no −k·γ pull toward level).
     core/forces.js; the trim shifts the pitch equilibrium */
  const { aLong: a_long, dGamma } = flightPathRates({ T, D, L, W, mass, alphaRad: alpha, gammaRad: gamma, tasMs, trim: st.trim ?? 0 });

  const newTas_ms = Math.max(0, tasMs + a_long * dt);   // integrate TAS (forces are real); display IAS
  const newGamma  = Math.max(-Math.PI / 3, Math.min(Math.PI / 3, gamma + dGamma * dt));

  const spd = newTas_ms * Math.sqrt(Math.max(0.05, rho / 1.225)) / 0.5144;   // TAS → IAS for the gauge
  const vs  = newTas_ms * Math.sin(newGamma) * 196.85;
  let pitch = att.pitch;

  /* High-alpha stall: CL at CL_max — the lift can't grow, so the force balance lets it mush down (α = θ − γ); the
     nose drops (a stand-in until the stall is modelled — issues.md, *Stall handling*). No extra sink: pushed on top
     of the force balance it fed itself (the steeper path raised α, which pushed again) */
  if (CL > CL_max_e * 0.95) {
    const sf = Math.min(1, (CL / CL_max_e - 0.95) / 0.05);
    pitch = Math.max(pitch - 3 * sf * dt, -15);
  }

  /* Liftoff: bump clear of ground to release WoW next frame */
  const alt = Math.max(onGround ? groundFt + 1 : groundFt, st.alt + vs * dt / 60);

  /* Coordinated turn — rate uses true airspeed */
  const turnRate = 9.81 * Math.tan(att.roll * DEG) / Math.max(10, newTas_ms);
  let hdg = (st.hdg + turnRate * dt * 180 / Math.PI + 360) % 360;

  /* Yaw away from the coordinated turn (core/yaw.js): thrust asymmetry, a dead engine's drag,
     the rudder, the fin and the fuselage turn the nose off the flight path (sideslip β). The
     heading stays the nose; the aircraft moves along heading + β (dead reckoning). */
  let beta = 0, yawDev = 0, latAccel = 0;
  if (thr.yawM) {
    const y = yawStep(thr.yawM, {
      beta: (st.beta ?? 0) * DEG, yawDev: (st.yawDev ?? 0) * DEG, q, tas: newTas_ms,
      thrust: thr.engThrust(), dead: thr.engDead,
      rudder: (st.rudder ?? 0) + (st.rudderTrim ?? 0) + thr.tacRudder,
    }, dt, mass);
    beta     = Math.max(-30, Math.min(30, y.beta / DEG));
    yawDev   = y.yawDev / DEG;
    latAccel = y.latAccel;
    hdg      = (hdg + yawDev * dt + 360) % 360;
  }

  /* ── Rotary engine gyroscopic precession ──
     Le Rhône spins clockwise seen from pilot.
     Pitch-up → yaw right. Left bank → pitch-down assist. Right bank → pitch-up resistance.
     All effects scale with throttle (engine spin speed).                                  */
  if (ac.rotaryEngine?.gyroscopicTorque) {
    const maxPitch = ac.handling?.maxPitch ?? 30;
    const gyro = thr.throttle * 0.6;                      // strength scales with power
    hdg   = (hdg + att.pitchRate * gyro * dt * 1.5 + 360) % 360;   // pitch → yaw
    pitch = Math.max(-maxPitch, Math.min(maxPitch,
      pitch - att.rollRate * gyro * dt * 0.4));            // roll → pitch couple
  }
  return { spd, vs, pitch, alt, hdg, beta, yawDev, latAccel };
}

/**
 * deadReckon(st, { alt, spd, hdg, beta, gs, wind, dt }) → { lat, lon, gs }
 * Ground velocity = TAS vector + wind. On the ground the wheels hold the aircraft, so no wind drift — it only tracks
 * along its heading (a parked aircraft doesn't get blown across the apron). "On the ground" = a tick the ground roll
 * ran (gs given): the touchdown tick still flies — its WoW reads true, but dropping the wind there moved it a tick at
 * the TAS (30 kt too fast in a 30 kt headwind). Returns the kt over the ground — the ND's GS, the ground roll's state.
 */
export function deadReckon(st, { alt, spd, hdg, beta, gs, wind, dt }) {
  const _rolled = gs != null;
  const hdgRad = (hdg + beta) * DEG;           // the flight path: the nose + sideslip
  const cosLat = Math.cos(st.lat * DEG);
  const _rhoRatio = densityRatio(alt);                                                  // ρ/ρ₀ at the new altitude (the day's)
  const _tasMs    = _rolled ? gs * 0.5144                                               // on the wheels: the ground roll's speed
                  : spd * 0.5144 / Math.sqrt(Math.max(0.05, _rhoRatio));                // in the air: TAS (IAS→TAS), the wind added below
  const acN_ms = _tasMs * Math.cos(hdgRad);
  const acE_ms = _tasMs * Math.sin(hdgRad);
  const gndN_ms = acN_ms + (_rolled ? 0 : wind.N);
  const gndE_ms = acE_ms + (_rolled ? 0 : wind.E);
  return { lat: st.lat + gndN_ms / 1852 / 60 * dt,
           lon: st.lon + gndE_ms / 1852 / 60 / cosLat * dt,
           gs:  Math.hypot(gndN_ms, gndE_ms) / 0.5144 };
}
