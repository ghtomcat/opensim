/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/state.js
   Single source of truth. All modules read from here.
   Never write to S directly from display modules — only from
   physics.js, input.js, and mission.js.
   ═══════════════════════════════════════════════════════════════ */

export const S = {

  /* ── Flight state ── */
  alt:   35000,   altT:  35000,   // ft (alt = true MSL; the altimeter shows indicated, see core/baro.js)
  baroSet: 1013,                  // altimeter subscale set by the pilot (hPa)
  baroStd: false,                 // STD (1013) selected vs QNH
  spd:   312,     spdT:  312,     // knots
  takeoffData: null,             // the takeoff plan stored at the mission's load (core/takeoff-plan.js) — V1, VR, V2, the field length
  reverserOnT: null,             // s (S.time) the thrust reverser's doors started to travel (core/physics.js)
  gs:    null,    gsFor: null,    // kt over the ground (core/physics.js) — the ND's GS; on the wheels the ground roll's state, gsFor the IAS it went with
  hdg:   360,     hdgT:  360,     // degrees
  vs:    0,                       // ft/min
  pitch: 2,       pitchT: 2,      // degrees
  roll:  0,       rollT:  0,      // degrees
  rollRate:  0,   pitchRate: 0,   // deg/s — angular momentum

  /* ── Systems ── */
  flaps:    0,    prevFlaps: 0,   // 0-3 (config)
  speedBrake: 0,                  // 0=RET, 1=ARM, 2=FULL
  autobrake: 'OFF',               // OFF | LO | MED | MAX — armed level; engages on touchdown with ground spoilers
  trim:     0,                    // pitch trim (-10 nose down … +10 nose up)
  gear:     false, prevGear: false,
  gearAnim: 0,    // 0 = fully retracted, 1 = fully extended
  braking:  false,                   // ground brakes held (momentary, B key)
  parkBrake: false,                  // parking brake (latched, pedestal switch)
  steer:    0,                       // nose-wheel steering, -1 (full left) … +1 (full right)
  rudder:   0,                       // rudder pedals, -1 (full left) … +1 (full right) — core/yaw.js
  rudderTrim: 0,                     // rudder trim, same scale, added to the pedals
  tacRudder: 0,                      // the rudder TAC adds (thrust asymmetry compensation, the 777) — core/yaw.js
  tacOff:   false,                   // the THRUST ASYM COMP switch off — through tacSwitch() (core/yaw.js)
  beta:     0,                       // sideslip, deg (+ = the air from the right) — core/yaw.js
  yawDev:   0,                       // yaw rate away from the coordinated turn, deg/s
  latAccel: 0,                       // lateral acceleration from the side force, m/s² — the slip indicator
  enginePower: 1.0,               // 0 = dead engine, 1 = full power — computed by core/engine.js (lifecycle × engineFactors)
  engineFactors: { failure: 1, ice: 1, seizure: 1, battery: 1, crash: 1 },   // 0–1 per cause — set via setEngineFactor() (core/engine.js)
  engines:     [],                // one per engine: { state, startT, stopT, n1, factors, power } — core/engine.js; the single fields below are derived from it
  engineState: 'off',             // 'off' | 'starting' | 'running' | 'shutdown' — owned by core/engine.js
  engineStartT: null,             // s since the start began ('starting'), else null — core/engine.js
  engineStopT:  null,             // s since the shutdown began ('shutdown'), else null — core/engine.js
  engineTemp:  0.0,               // 0=cold, 1=warm — increases after each start
  n1:          0,                 // turbofan N1 % (0-100); idle ~22%, TOGA 100%
  oilTempC:    15,                // °C — thermally lagged oil temperature (first-order)
  ambientTemp: 15,                // °C — controls cooling rate when off
  ap:       true,                 // autopilot engaged
  athr:     true,                 // autothrust
  navManaged: false,              // lateral managed NAV (LNAV) — follow the flight plan vs hold the FCU heading
  flightPlan: null,               // active flight plan — owned by core/flightplan.js ({ legs, …, activeIdx: LNAV's active waypoint })
  altManaged: false,              // vertical managed VNAV — fly the altitude profile vs hold the FCU altitude
  vsT:        0,                  // selected vertical-speed target (fpm) — used in V/S mode
  vsSelected: false,              // V/S mode: AP flies vsT until it captures the FCU altitude (ALT*)
  spdManaged: false,              // managed speed — A/THR flies the phase speed schedule vs hold the FCU speed
  spdMach:    false,              // the FCU's selected target is a Mach (SPD/MACH — core/autopilot.js), machT; else spdT in kt
  machT:      null,               // the selected Mach
  athrN1:     null,               // A/THR speed-loop integrator (N1 %); null while the A/THR is off → starts from N1 — core/thrust.js
  n1Cmd:      0,                  // N1 % asked of each running turbofan, one per engine (A/THR, or each engine's own lever) — core/thrust.js; the engine spools to it
  athrMode:   null,               // active A/THR thrust mode: 'SPEED' | 'MACH' | 'THR' (null when A/THR off) — FMA column 0
  athrDetent: null,               // thrust-lever detent the A/THR is rated to: IDLE/CLB/MCT/TOGA
  lever: 0,                       // the power (thrust) lever 0 idle … 1 full / TOGA — derived from S.engines[i].lever (core/engine.js); a turbofan's drives N1 when A/THR is off (spdT then is only the selected speed)
  wow:      false,                // weight on wheels (squat switch)
  touchdownVS: 0,                 // VS at last touchdown (fpm, negative)
  crashed:  false,                // bounds exceeded — physics frozen
  damage:   [],                   // the contact rules' damage events (core/crash.js) — { rule, reason, time }; effects to come
  pavementOffM: null,             // m off the paved surface on the wheels (core/ground-ref.js pavementAt); null in the air / no data

  /* ── ILS ── */
  ilsLoc:   1.2,  ilsLocT: 1.2,  // deviation dots
  ilsGs:   -0.8,  ilsGsT: -0.8,
  locCaptured: false,            // APP mode — localizer captured (AP banks to track it)
  gsCaptured:  false,            // APP mode — glideslope captured (AP pitches to fly it)
  vacated:  false,               // landing runway left (slow + laterally clear) — unlocks the taxi-to-gate request
  vacateAt: null,                // {lat,lon} where the runway was vacated — start point for the gate routing
  taxiCleared: false,            // Ground cleared the taxi-in → the arrival route (green line) is revealed
  arrivalGate: null,             // {ref,lat,lon,hdg} assigned by Ground from arrival.dock — the taxi-in goal

  /* ── FMA — 5 boxes ── */
  fma: [
    { sub: 'SPEED',     val: 'A/THR', col: 'white', flash: 0 },
    { sub: 'AUTOPILOT', val: 'AP1',   col: 'green', flash: 0 },
    { sub: 'LATERAL',   val: 'NAV',   col: 'green', flash: 0 },
    { sub: 'VERTICAL',  val: 'CRZ',   col: 'cyan',  flash: 0 },
    { sub: 'ALTITUDE',  val: 'ALT',   col: 'white', flash: 0 },
  ],

  /* ── Display mode ── */
  cockpitView: 'forward',  // 'forward' | 'overhead' | 'pedestal'

  /* ── Geographic position (dead reckoning from mission start) ── */
  lat:   48.13,   lon:   8.55,    // degrees

  /* ── Timing ── */
  time:    0,     // accumulated seconds
  prevAlt: 35000,
  calloutTimer: 0,

  /* ── Scripted events ── */
  niflheimVisible: false,              // T+112–116, Wolfskopf only

  /* ── C172 switches ── */
  magnetos:    'OFF',    // 'OFF' | 'R' | 'L' | 'BOTH' | 'START'
  avionicsOn:  false,
  masterBat:   false,
  masterAlt:   false,
  fuelPump:    false,
  lights: { nav: false, beacon: false, strobe: false, landing: false },

  /* ── Fuel system ── */
  fuelSelector: 'BOTH',  // 'LEFT' | 'RIGHT' | 'BOTH'  (OFF moved to fuelShutoff)
  fuelShutoff: false,     // fuel shutoff valve / cock closed → starves the engine
  fuelStarveT: null,      // run-down countdown (s) once fuel is cut; engine quits at 0
  fuelLeft:  null,        // litres — null = no fuel system on this aircraft
  fuelRight: null,

  /* ── Battery (electric aircraft) ── */
  batteryCharge: null,   // 0–100 % — null = not an electric aircraft

  /* ── Electrical system (turbofan aircraft) — core/electrical.js ── */
  elecCtl:    {},        // the elements' switches: { [id]: { on, idg } }, busTie: { on } — absent = the element type's default
  elecCharge: {},        // the batteries' charge: { [id]: % } — absent = 100
  elec:       null,      // the solution: { sources: {id: {on}}, buses: {id: {powered, fedBy}} }
  apuMasterOn: false,    // APU MASTER switch (latching)
  apuState:   'off',     // 'off' | 'starting' | 'running' — core/engine.js
  apuStartT:  null,      // s since the APU start began — core/engine.js
  apuBleedOn: false,     // APU bleed valve
  apuFireArmed: false,   // fire handle pulled — extinguisher armed
  apuRunning: false,     // derived from apuState — core/engine.js
  apuGenOn:   false,     // derived — APU feeding AC bus
  engGenOn:   [],        // derived bool[] — one per engine
  engFireArmed: [],      // bool[] — fire handle pulled per engine
  engAgents:   [],       // bool[] — flat: [eng1_a1, eng1_a2, eng2_a1, eng2_a2, ...]
  apuAgent:    false,    // APU extinguisher agent discharged
  engMasters: [],        // bool[] — ENG MASTER switch per engine (pedestal) — core/engine.js (engineMaster, reset at mission load)
  engMode:    'NORM',    // engine mode selector: 'NORM' | 'IGN+START' | 'CRANK'
  /* Per-AC-bus derived power states */
  acBus11:    false,     // AC BUS 1-1 (ENG 1 generator)
  acBus12:    false,     // AC BUS 1-2 (ENG 2 generator)
  acBus23:    false,     // AC BUS 2-3 (ENG 3 generator)
  acBus24:    false,     // AC BUS 2-4 (ENG 4 generator)
  acEssBus:   false,     // AC ESSENTIAL BUS
  dcBus1:     false,     // DC BUS 1 (TR1 from AC BUS 1-1)
  dcBus2:     false,     // DC BUS 2 (TR2 from AC BUS 2-4)
  dcEssBus:   false,     // DC ESSENTIAL BUS
  /* Generator display values (synthesized, updated each tick) */
  genVoltage: [],        // V per engine (115 VAC nominal)
  genFreq:    [],        // Hz per engine (400 Hz nominal)
  genLoad:    [],        // % per engine
  /* Backward-compat aggregate flags */
  essentialBusPowered: false,
  acBusPowered:        false,
  dcBusPowered:        false,

  /* ── Hydraulic system (turbofan aircraft) ── */
  hyd:      null,        // the hydraulic systems — core/hydraulics.js: { systems: {id: {psi, pumps}} }
  hydCtl:   {},          // the pump switches by pump id ('on' | 'off' | 'auto'), through hydPump()

  /* ── Airliner fuel system (turbofan aircraft) — core/fuel-system.js; light aircraft: fuelLeft … ── */
  fuelSys:  null,        // { tanks: {id: {kg}}, pumps, valves, feeds, suction, fob } — kg
  fuelCtl:  {},          // pumps on / valves open by element id, through fuelPump() / fuelValve()

  /* ── ECAM lower page ── */
  ecamPage: 'status',    // 'status' | 'elec' | 'hyd'

  /* ── Mixture (light pistons) ── */
  mixture:      1,       // 1=RICH, 0.5=LEAN, 0=ICO (idle cut-off)
  propPitch:    1,       // constant-speed prop lever 1=fine/high RPM … 0=coarse/low RPM (F4U quadrant)

  /* ── Carburettor heat ── */
  carbHeat:     false,   // true = carb heat lever ON
  carbIceLevel: 0,       // 0=clear, 1=fully iced
  carbIceActive: false,  // carb_ice failure has been triggered

  /* ── Cooling system ── */
  coolantState: 'ok',    // 'ok' | 'leaking' | 'failed' — liquid-cooled aircraft only
  coolFlap:     1,       // radiator/cowl flap 0=closed (hot, low drag) … 1=open (cool, more drag)
  coolantTemp:  15,      // °C — coolant (liquid) or CHT (air); heat balance, see physics.js

  /* ── Cockpit switches (electric aircraft) ── */
  switches: {
    master:   false,   // MASTER — gates all electrical
    battEn:   false,   // BATT EN — enables battery
    pwrEn:    false,   // PWR EN — enables motor output
    avionics: false,   // AVIONICS — gates NESIS display
  },

  /* ── Robot arm (SO-101) ── */
  armJoints:    null,   // [j1,j2,j3,j4,j5,j6] degrees — null = not a robot arm mission
  armGripper:   0,      // 0=open, 1=closed
  armTargetIdx: 0,      // index into mission.arm.targets

  /* ── Yertle quadruped dog ── */
  dogJoints:    null,   // [lf_sho,lf_thi,lf_shi, rf_..., lb_..., rb_...] degrees × 12

  /* ── Warning lights ── */
  warnings: {},           // { OIL_PRESS: bool, LOW_FUEL: bool, FUEL_SHUTOFF: bool }

  /* ── Emergency log (scored at debrief) ── */
  emergLog: [],   // { t, type: 'failure'|'tune'|'squawk7700'|'ptt', ... }

  /* ── Sim meta ── */
  role:    'PF',  // 'PF' | 'PM' | 'INSTRUCTOR'
  paused:      false,
  warpFactor:  1,    // time warp multiplier: 1 | 10 | 100 | 1000
  roomId:  null,  // WebSocket room

  /* ── Aircraft config (loaded from aircraft/*.json) ── */
  aircraft: null,

  /* ── Mission config (loaded from missions/*.json) ── */
  mission: null,

  /* ── Weather (from METAR API) ── */
  metar: null,

  /* ── G1000 overlay visibility ── */
  comPanelVisible: false,
};

/* Patch state — safe external write point */
export function setState(patch) {
  Object.assign(S, patch);
}
