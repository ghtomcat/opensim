/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/physics.js
   One tick of a winged aircraft, in order: where it is (the ground, the ILS, the runway
   it left), the flight model (core/flightmodel.js — with the autopilot), what follows
   from the new state (the FMA, turbulence, the position, the crash rules, the systems,
   the pushback), and one setState() with all of it. Called each frame by loop.js.
   ═══════════════════════════════════════════════════════════════ */

import { S, setState } from './state.js';
import { bbEvent } from './blackbox.js';
import { setEngineFactor, throttle as setThrottle } from './engine.js';
import { pushbackStep } from './pushback.js';
import { fmaFor } from './fma.js';
import { random } from './random.js';
import { windNow } from './wind.js';
import { contactCheck } from './crash.js';
import { coolantStep } from './cooling.js';
import { gearAnimStep } from './gear.js';
import { spoilersAuto } from './flaps.js';
import { reverserAuto } from './thrust.js';
import { fieldElevation, pavementAt } from './ground-ref.js';
import { ilsStep } from './ils.js';
import { vacateCheck } from './taxi.js';
import { flightModelStep, deadReckon } from './flightmodel.js';

const DEG = Math.PI / 180;

export function tickPhysics(dt) {
  const ac = S.aircraft;
  if (!ac || S.paused || S.crashed) return;
  if (!ac.envelope || !ac.manualControl) return;  // non-flight vehicles (robot-arm, robot-dog, etc.) and stubs (dc8)

  /* The ground — the nearer airport's field elevation (core/ground-ref.js) */
  const _grdElev = fieldElevation(S);

  /* Throttle-at-idle: the power (thrust) levers (spdT is the A/THR selected speed, not the throttle) — a turbofan's
     IDLE detent within 0.05. Used for auto-brake / reverser / speedbrake. */
  const _idleThr = (S.lever ?? 0) < ((ac.engine?.type === 'turbofan') ? 0.05 : 0.005);

  /* The turbofans' N1 is not here: core/thrust.js (tickThrust) computes the thrust command — the A/THR speed loop or
     the lever — and core/engine.js (tickEngine) spools N1 toward it, both right before this tick. */

  /* ── ILS (core/ils.js) — the LOC/GS deviations and capture, once for the AP coupling and the PFD needles ── */
  const _ilsNow = ilsStep(S);
  const locCap = _ilsNow.locCap, gsCap = _ilsNow.gsCap;

  /* ── Vacate detection (core/taxi.js) — off the landing runway at taxi speed: the taxi-in trigger ── */
  const _vacate = vacateCheck(S);
  if (_vacate) setState(_vacate);

  /* ── Wind (core/wind.js) — the air's motion, m/s north and east (it blows FROM wx.dir) ── */
  const wx = windNow();
  const windSpd_ms  = wx.spd * 0.5144;
  const windDir_rad = wx.dir * DEG;
  const wind = { N: windSpd_ms * Math.cos(windDir_rad + Math.PI), E: windSpd_ms * Math.sin(windDir_rad + Math.PI) };

  /* ── The flight model (core/flightmodel.js) — forces, attitude, the ground roll or the flight path, the autopilot ── */
  const m = flightModelStep(ac, S, { dt, groundFt: _grdElev, idleThr: _idleThr, wind,
                                     ils: { locCap, gsCap, locTgtHdg: _ilsNow.locTgtHdg, gsAlt: _ilsNow.gsAlt } });
  if (m.apPatch) setState(m.apPatch);                        // the V/S mode's altitude capture
  const newWow = m.wow, newAlt = m.alt, newSpd = m.spd;
  let vs = m.vs;

  /* ── FMA ── (core/fma.js) the glass airliners'; the other panels have none — S.fma stays as it is ── */
  const fma = fmaFor(ac, S, { wow: newWow, vs, alt: newAlt, fieldElev: _grdElev, locCap, gsCap }) ?? S.fma;

  /* ── Turbulence — vertical buffeting only; roll noise causes terrain jitter ── */
  const turb = wx.turbulence ?? 0;
  if (turb > 0 && !newWow) {
    vs += (random() - 0.5) * turb * 300;
  }

  /* ── The position (core/flightmodel.js) — the flight path, the wind in the air ── */
  const pos = deadReckon(S, { alt: newAlt, spd: newSpd, hdg: m.hdg, beta: m.beta, gs: m.gs, wind, dt });

  /* ── The paved surface (core/ground-ref.js) — on the wheels, m off it (null: in the air, or no runway data) ── */
  const _offM = newWow ? (pavementAt([S.mission?.departure?.icao, S.mission?.arrival?.icao], pos.lat, pos.lon)?.offM ?? null) : null;

  /* ── The contact rules (core/crash.js): a hard landing, a gear-up landing, a tail strike, a runway excursion, an overspeed, terrain —
     the first crash ends the flight; damage is logged (S.damage — its effects to come) ── */
  const _contact = contactCheck(ac, { wow: S.wow, gearAnim: S.gearAnim, pitch: S.pitch, offM: S.pavementOffM ?? null },
                                { wow: newWow, vs, spd: newSpd, gs: pos.gs, alt: newAlt, pitch: m.pitch, terrainFt: S.terrainElevFt,
                                  fieldElev: _grdElev, offM: _offM });
  for (const d of _contact.filter(e => e.severity === 'damage')) {
    setState({ damage: [...(S.damage ?? []), { rule: d.rule, reason: d.reason, time: S.time }] });
    bbEvent({ type: 'damage', rule: d.rule, reason: d.log });
  }
  const _crash = _contact.find(e => e.severity === 'crash');
  if (_crash) {
    setState({ crashed: true, crashReason: _crash.reason, spdT: 0 });
    setEngineFactor('crash', 0);
    setThrottle(0);
    bbEvent({ type: 'crash', reason: _crash.log });
    return;
  }

  /* The systems this tick moves (each its owner's): the coolant / CHT temperature (core/cooling.js), the thrust
     reverser's and the ground spoilers' automatics (core/thrust.js, core/flaps.js), the gear's travel (core/gear.js) */
  const _coolPatch = coolantStep(ac, S, { alt: newAlt, spd: newSpd, dt });
  const _trPatch   = reverserAuto(ac, S, { wow: newWow, spd: newSpd, idle: _idleThr });
  const justTouched = !S.wow && newWow;
  const _sbPatch   = spoilersAuto(ac, S, { wow: newWow });
  const _gearPatch = gearAnimStep(ac, S, dt);

  /* ── Pushback (core/pushback.js): while the tug pushes, it sets the pose ── */
  const { lat: pbLat, lon: pbLon, hdg: pbHdg, patch: pbPatch } = pushbackStep(ac, { lat: pos.lat, lon: pos.lon, hdg: m.hdg });

  /* gs: kt over the ground; gsFor: the IAS a ground-roll frame went with — the next frame carries S.gs on (else derived again) */
  setState({ alt: newAlt, spd: newSpd, gs: pos.gs, gsFor: m.gs != null ? newSpd : null, hdg: pbHdg, pitch: m.pitch, roll: m.roll,
             beta: m.beta, yawDev: m.yawDev, latAccel: m.latAccel,     // the yaw axis (core/yaw.js), deg · deg/s · m/s²
             tacRudder: m.tacRudder,                                     // TAC's rudder (core/yaw.js tacRudder)
             rollRate: m.rollRate, pitchRate: m.pitchRate, fieldElev: _grdElev,   // nearer airport — drives the shadow's AGL gate (outside.js), all panels
             flapPos: m.flapPos,                                         // smoothed flap position — visual reads this so flaps & aero move together
             vs, ilsLoc: _ilsNow.loc, ilsGs: _ilsNow.gs, locCaptured: locCap, gsCaptured: gsCap, fma, lat: pbLat, lon: pbLon,
             prevAlt: S.alt, time: S.time + dt,
             wow: newWow, touchdownVS: m.touchdownVS, pavementOffM: _offM,
             groundRollT: newWow ? (S.groundRollT ?? 0) + dt : 0,   // seconds since touchdown → brake/spoiler/reverser ramp
             autobrakeActive: m.abEngaged,                          // DECEL — panel/ECAM annunciation
             ...(S.braking && newWow && ac.autobrake && (S.autobrake ?? 'OFF') !== 'OFF' ? { autobrake: 'OFF' } : {}),  // manual braking disarms autobrake
             ..._coolPatch, ..._trPatch, ..._gearPatch, ..._sbPatch, ...pbPatch });
  if (justTouched && ac.engine?.type === 'turbofan') setThrottle(0);   // levers to idle on touchdown (no spool-up to hold speed)
}
