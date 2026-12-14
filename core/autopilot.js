/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/autopilot.js
   The autopilot's control laws — what it commands each tick, when engaged in flight:
   a bank (lateral) and a pitch (vertical). core/physics.js flies them through the same
   attitude controller as the stick.

     lateral    bank toward a target heading: the captured localizer > managed NAV
                (LNAV) > the selected heading; proportional, 25° bank limit
     vertical   the glideslope (feed-forward + pull, the flare below 40 ft), or an
                altitude: managed VNAV's or the selected one, held or captured;
                selected V/S flies the dialled rate via a moving reference altitude.
                Outer loop alt → V/S (eased in), inner loop V/S → flight-path angle → pitch.

   Its state between ticks — the eased V/S command and the V/S reference altitude —
   starts fresh with each mission.

   The FCU — the autopilot's targets and their commands (the airliners' glareshield: the SPD, HDG,
   ALT and V/S knobs, AP1, A/THR; the QNH knob is core/baro.js's). Folded in from core/fcu.js
   (2026-12-14, the tickPhysics() split); the rules came from index.html unchanged (2026-11-12):

     turn SPD   ±1 kt (100 … 350) — or ±0.01 when     push SPD   managed ↔ selected
                the window shows a Mach (.10 … .99)
     SPD/MACH   the selected target's unit, kt ↔ Mach: converted at the present altitude (250 kt at FL350 ↔ .78) —
                only the pilot switches it (no changeover by itself at the crossover — Markus, 2026-11-15)
     turn HDG   ±1° (1 … 360), HDG mode                push HDG   managed NAV ↔ HDG
     turn ALT   ±100 ft a step (0 … 43 000), ALT       push ALT   managed VNAV ↔ ALT
     turn V/S   ±100 fpm a step (±6 000), V/S mode     push V/S   level off (V/S 0)
     AP1        engage / disengage — engaging holds the present state: a selected heading
                becomes the present one, a selected altitude the present indicated one
     A/THR      engage / disengage
   ═══════════════════════════════════════════════════════════════ */

import { S, setState } from './state.js';
import { registerCommand } from './commands.js';
import { machOf, iasOfMach } from './airdata.js';
import { lnavTargetHeading } from './lnav.js';
import { vnavTargetAlt } from './vnav.js';
import { indicatedAlt } from './baro.js';
import { trimAoADeg } from './trim.js';
import { onMissionReset } from './lifecycle.js';

let _apVsCmd  = null;   // rate-limited AP vertical-speed command — eases the descent in (no step → no VS spike)
let _vsRefAlt = null;   // moving reference altitude for selected V/S mode (position feedback → no porpoising)

export function resetAutopilot() { _apVsCmd = null; _vsRefAlt = null; }
onMissionReset(resetAutopilot);

/**
 * autopilotStep(ac, st, { dt, onGround, tasMs, q, dCL0, ils }) → { bank, pitch, patch }
 * bank / pitch: the commanded attitude (°), null when the AP isn't flying that axis (off, or on the ground);
 * patch: state to write now (the V/S mode's altitude capture ends V/S: { vsSelected: false }), or null.
 * st: ap, hdg, hdgT, navManaged, alt, altT, altManaged, vs, vsT, vsSelected, mission (the arrival's elevation);
 * tasMs: the true airspeed (m/s); q: the dynamic pressure (Pa, from IAS); dCL0: the smoothed flaps' lift at zero α;
 * ils: core/ils.js's { locCap, gsCap, locTgtHdg, gsAlt }.
 */
export function autopilotStep(ac, st, { dt, onGround, tasMs, q, dCL0, ils }) {
  const { locCap, gsCap, locTgtHdg: _locTgtHdg, gsAlt: _gsAlt } = ils;
  let bank = null, pitch = null, patch = null;
  if (!st.ap || onGround) return { bank, pitch, patch };

  /* Lateral — captured localizer > managed NAV (LNAV) > selected FCU bug */
  let tgtHdg = locCap ? _locTgtHdg : (st.navManaged ? lnavTargetHeading() : null);
  if (tgtHdg == null) tgtHdg = st.hdgT;                     // fall back to selected HDG (or if no route)
  if (tgtHdg != null) {
    const e = ((tgtHdg - st.hdg + 540) % 360) - 180;        // shortest heading error
    bank = Math.max(-25, Math.min(25, e * 1.2));            // proportional, AP bank limit 25°
  }

  /* Vertical — managed VNAV flies the flight-plan profile, else it holds the FCU altitude */
  const horizFpm = Math.max(120, tasMs * 196.85);                             // TRUE airspeed → ft/min (IAS understated the path angle up high → over-steep VS)
  /* Captured glideslope: feed-forward the nominal 3° rate so the aircraft tracks the beam
     without lag, plus a gentle pull toward it. Pure proportional on a moving target either
     lags high or oscillates (phugoid); the feed-forward fixes both. */
  let cmdVSraw;
  if (gsCap) {
    const gsRate = -horizFpm * 0.05241;                                       // nominal 3° descent rate at this TAS
    const aglFt  = st.alt - (st.mission?.arrival?.elevation ?? 0);
    if (aglFt < 40) {                                                         // FLARE — ease the sink to a gentle touchdown (else it hits at the full GS rate → hard-landing crash)
      const f = Math.max(0, aglFt / 40);
      cmdVSraw = gsRate * f - 130 * (1 - f);                                  // GS rate at 40 ft → ~-130 fpm at the ground
    } else {
      cmdVSraw = Math.max(-1400, Math.min(500, gsRate + (_gsAlt - st.alt) * 5));   // gentler deviation pull + tighter sink clamp → no violent dive recovering a flap balloon
    }
  } else {
    const altTgt = st.altManaged ? vnavTargetAlt() : st.altT;
    const altErr = altTgt - indicatedAlt(st.alt);                             // FCU target is indicated (baro)
    if (st.vsSelected && !st.altManaged) {
      /* Selected V/S — fly the dialled rate via a moving reference altitude. Feed-forward
         vsT plus a pull toward the reference (which advances at exactly vsT) gives the same
         position feedback that keeps ALT hold from porpoising. Capture the FCU altitude
         when the reference reaches it; dialling away from it just flies on. */
      const indA = indicatedAlt(st.alt);
      if (_vsRefAlt == null) _vsRefAlt = indA;
      _vsRefAlt += st.vsT * dt / 60;
      const reached = st.vsT <= 0 ? _vsRefAlt <= altTgt : _vsRefAlt >= altTgt;
      if (reached) {
        patch = { vsSelected: false };  _vsRefAlt = null;                     // ALT* capture
        cmdVSraw = Math.max(-1800, Math.min(1800, altErr * 3));
      } else {
        cmdVSraw = Math.max(-2000, Math.min(2000, st.vsT + (_vsRefAlt - indA) * 2));
      }
    } else {
      if (_vsRefAlt != null) _vsRefAlt = null;                                // left V/S → drop the reference
      cmdVSraw = Math.max(-1800, Math.min(1800, altErr * 3));                 // gentle gain → flares ~600 ft out
    }
  }
  if (_apVsCmd == null) _apVsCmd = st.vs ?? 0;
  const vsStep   = 550 * dt;                                                  // ease the command in (~3 s to full rate) so the descent doesn't step → no spike
  _apVsCmd = Math.max(_apVsCmd - vsStep, Math.min(_apVsCmd + vsStep, cmdVSraw));
  const cmdVS    = _apVsCmd;
  const gammaDeg = Math.asin(Math.max(-0.3, Math.min(0.3, cmdVS / horizFpm))) * 180 / Math.PI;
  const vsErr    = cmdVS - (st.vs ?? 0);                                      // close the loop on actual VS — the ramp keeps the start small, so damping can be firm
  /* Trim AoA from the lift the wing actually needs at this speed — a fixed 2.5° held at
     cruise but badly under-trimmed on a slow approach (a heavy jet needs ~10° at Vapp),
     so the AP sank through the glideslope. Derive it from CL = W/(q·S). */
  const trimAoA  = trimAoADeg(ac, q, dCL0);                                   // core/trim.js — the smoothed flap camber lift → less AoA at a given CL
  const _aglP    = st.alt - (st.mission?.arrival?.elevation ?? 0);
  const _flaring = gsCap && _aglP < 50;
  const _vsGain  = _flaring ? 0.0045 : 0.0032;                                // flare — arrest the sink, but capped so the camber lift doesn't balloon it
  pitch = Math.max(-8, Math.min(16, gammaDeg + trimAoA + vsErr * _vsGain));
  if (_flaring) pitch = Math.max(trimAoA - 1.0, Math.min(pitch, trimAoA + 4));   // flare: a touch below level..+4° — gentle settle (ground effect cushions), no balloon
  return { bank, pitch, patch };
}

/* ── The FCU: the targets' commands ── */

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function fcuSpeed({ step = 0 } = {}) {
  if (S.spdMach) setState({ machT: clamp(Math.round(((S.machT ?? 0.78) + step * 0.01) * 100) / 100, 0.10, 0.99), spdManaged: false });
  else           setState({ spdT: clamp((S.spdT ?? 0) + step, 100, 350), spdManaged: false });
  return true;
}
/** SPD/MACH — the selected target in knots or in Mach: the present one converted at the present altitude */
export function fcuSpeedMach() {
  const alt = S.alt ?? 0;
  if (S.spdMach) setState({ spdMach: false, spdT: clamp(Math.round(iasOfMach(S.machT ?? 0.78, alt)), 100, 350) });
  else           setState({ spdMach: true,  machT: clamp(Math.round(machOf(S.spdT ?? 250, alt) * 100) / 100, 0.10, 0.99) });
  return true;
}
/** The selected speed target, kt IAS — the selected Mach's IAS at the present altitude when the FCU shows a Mach */
export const selectedSpeedKt = () => S.spdMach ? iasOfMach(S.machT ?? 0.78, S.alt ?? 0) : S.spdT;
export function fcuHeading({ step = 0 } = {})  { setState({ hdgT: (((Math.round(S.hdgT ?? 360) + step - 1) % 360) + 360) % 360 + 1, navManaged: false }); return true; }
export function fcuAltitude({ step = 0 } = {}) {
  setState({ altT: clamp(Math.round((S.altT ?? 0) / 100) * 100 + step * 100, 0, 43000), altManaged: false });
  return true;
}
export function fcuVs({ step = 0 } = {})       { setState({ vsSelected: true, altManaged: false, vsT: clamp(Math.round((S.vsT ?? 0) / 100) * 100 + step * 100, -6000, 6000) }); return true; }

export function autopilot(on = 'toggle') {
  const next = on === 'toggle' ? !S.ap : !!on;
  if (next === !!S.ap) return false;
  const sync = next ? {                                                    // engaging → hold the present state
    ...(S.navManaged ? {} : { hdgT: ((Math.round(S.hdg ?? 0) + 359) % 360) + 1 }),
    ...(S.altManaged ? {} : { altT: Math.round(indicatedAlt(S.alt ?? 0) / 100) * 100 }),
  } : {};
  setState({ ap: next, ...sync });
  return true;
}
export function autothrust(on = 'toggle') {
  const next = on === 'toggle' ? !S.athr : !!on;
  if (next === !!S.athr) return false;
  setState({ athr: next });
  return true;
}

registerCommand('fcuSpeed',        (a) => fcuSpeed(a));
registerCommand('fcuSpeedPush',    () => { setState({ spdManaged: !S.spdManaged }); return true; });
registerCommand('fcuSpeedMach',    () => fcuSpeedMach());
registerCommand('fcuHeading',      (a) => fcuHeading(a));
registerCommand('fcuHeadingPush',  () => { setState({ navManaged: !S.navManaged }); return true; });
registerCommand('fcuAltitude',     (a) => fcuAltitude(a));
registerCommand('fcuAltitudePush', () => { setState({ altManaged: !S.altManaged }); return true; });
registerCommand('fcuVs',           (a) => fcuVs(a));
registerCommand('fcuVsPush',       () => { setState({ vsSelected: true, altManaged: false, vsT: 0 }); return true; });   // level off
registerCommand('autopilot',       (on) => autopilot(on));
registerCommand('autothrust',      (on) => autothrust(on));
