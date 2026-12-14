/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/mission.js
   Loads aircraft + mission JSON. Sets initial state.
   Fetches live METAR if mission.weather.source === 'live'.
   ═══════════════════════════════════════════════════════════════ */

import { S, setState }   from './state.js';
import { initialEngine }  from './engine.js';
import { elecSwitch, electricalLayout, tickElectrical } from './electrical.js';
import { tickHydraulics } from './hydraulics.js';
import { tickFuelSystem } from './fuel-system.js';
import { runMissionResets } from './lifecycle.js';
import { setCrewLang }    from './crew.js';
import { resolveStart }   from './mission-start.js';
import { iasOfMach, oatC }  from './airdata.js';
import { maxFlapStage }   from './flaps.js';
import { levelTrim }      from './trim.js';
import { cruiseFor }      from './flightplan.js';
import { resolveAircraftConfig } from './aircraft-config.js';
import { resolveEngine } from './engine-catalog.js';
import { takeoffPlan } from './takeoff-plan.js';
import { check }          from './schema/check.js';
import { mission as missionSchema }   from './schema/mission.js';
import { aircraft as aircraftSchema } from './schema/aircraft.js';
import { unknownErrors }  from './schema/known.js';

/**
 * loadMission(missionPath, aircraftPath, setup)
 * Returns the loaded { mission, aircraft } objects after patching state.
 * setup — the pilot's scenario choices, applied to the mission before anything reads it:
 *   { weather: null | {source:'manual', manual}, failures: [...], crew: {role, pilotId, pilotName, pilotCallsign} }
 *   weather null/absent keeps the mission's own. A restart passes S.mission again without a setup
 *   — it already carries the choices.
 */
export async function loadMission(missionPath, aircraftPath, setup = null) {
  const _fetch = (p) => fetch(`${p}?v=${Date.now()}`).then(r => r.json());
  const mission = typeof missionPath === 'object' ? missionPath : await _fetch(missionPath);
  /* Check the data against its schema — fresh loads and inline missions (live flight); a restart
     passes the already-checked S.mission / S.aircraft again (which by then carry runtime additions). */
  if (mission !== S.mission) _checkData(`missions/${mission.id}.json`, mission, missionSchema);
  if (setup) _applySetup(mission, setup);   // after the check: the schema describes the file as authored
  /* The mission JSON is the source of truth for the aircraft: its "aircraft" field wins over
     the caller's path (the catalog's aircraftId, which is only the picker label + a fallback).
     So changing a mission's aircraft actually swaps the model — no catalog edit needed. */
  /* mission.aircraft may be an id ("f4u1a") or a full path ("aircraft/f4u1a.json") — normalise both */
  const _acId   = mission.aircraft ? String(mission.aircraft).replace(/^aircraft\//, '').replace(/\.json$/, '') : null;
  const _acPath = _acId ? `aircraft/${_acId}.json` : aircraftPath;
  const aircraft = typeof _acPath === 'object' ? _acPath : await _fetch(_acPath);
  if (aircraft !== S.aircraft) _checkData(`aircraft/${aircraft.id}.json`, aircraft, aircraftSchema);   // before cockpitCfg is added

  aircraft.cockpitCfg = await resolveAircraftConfig(aircraft);   // deep-merged lineage config (comm placement, …)
  aircraft.engineSpec = await resolveEngine(aircraft);           // the engine catalogue: generic → engines/<model>.json → the aircraft's block

  /* Apply initial state from mission. A named start ("start":{runway,at}) derives the
     exact lat/lon/hdg from bundled OurAirports data — overriding the hand-typed coords. */
  let { alt, spd, hdg, pitch, roll, lat, lon } = mission.initialState;
  spd = startSpeed(spd, alt, aircraft, mission);
  const _start = resolveStart(mission, aircraft);
  if (_start) { lat = _start.lat; lon = _start.lon; hdg = _start.hdg; }

  /* Weight-on-wheels: true when starting at or below departure/arrival elevation */
  const groundElev = mission.departure?.elevation ?? mission.arrival?.elevation ?? 0;
  const startOnGround = spd === 0 && alt <= groundElev + 2;
  const startAirborne = !startOnGround && spd > 0;

  /* Oil temperature: warm if already airborne (engine running since before mission start); on the ground the outside air
     — the mission's surface temperature (manual, else its recorded METAR; the live one is not fetched yet), at the
     start's altitude (core/airdata.js, as core/engine.js) */
  const startOilTempC = startAirborne ? 75 : oatC(alt, { mission });
  /* Coolant/CHT: ambient on ground, mid-normal if airborne (engine already warm) */
  const startCoolantTemp = startAirborne ? (aircraft.cooling?.normal?.[0] ?? 85)
                                         : (aircraft.cooling?.ambient ?? 15);

  /* The start's configuration — the mission's overrides (initialState.gear, .flaps) where given; the named
     configuration per mission will give the default for the phase (issues.md). On the ground and with fixed gear
     the gear is down; the flap stage must be one of the aircraft's own. */
  const _startGear  = aircraft.fixedGear || startOnGround ? true : (mission.initialState.gear ?? false);
  const _flapsMax   = maxFlapStage(aircraft);
  let   _startFlaps = mission.initialState.flaps ?? 0;
  if (!Number.isInteger(_startFlaps) || _startFlaps < 0 || _startFlaps > _flapsMax) {
    console.warn(`[data] missions/${mission.id}.json: initialState.flaps ${_startFlaps} is not a flap stage of ${aircraft.id} (0 … ${_flapsMax}) — 0`);
    _startFlaps = 0;
  }

  /* An airborne start is trimmed — the pitch and the thrust that hold its speed in level flight in its configuration
     (core/trim.js; level, γ = 0, so the pitch is the angle of attack); initialState.pitch, where given, overrides it. */
  const _trim = startAirborne ? levelTrim(aircraft, { iasKt: spd, altFt: alt, flaps: _startFlaps, gear: _startGear }) : null;
  pitch = mission.initialState.pitch ?? (_trim ? _trim.pitchDeg : 0);
  /* A turbofan with the A/THR on: its levers in the CLB detent — the A/THR's ceiling is the detent the lever sits in
     (core/thrust.js), so the trim's manual-thrust lever (e.g. 0.24, nearest IDLE) would pin it at idle; N1 starts at
     the trim's. With the A/THR off the lever is the trim's — the manual thrust for the speed. */
  const _athrOn  = mission.initialState.athr ?? !aircraft.manualControl;
  const _clb     = aircraft.thrustProfiles?.find(p => p.label === 'CLB');
  const _thrTrim = _trim && _athrOn && aircraft.engine?.type === 'turbofan' && _clb ? { ..._trim, lever: _clb.lever } : _trim;

  /* Engine: cold on the ground for engines with a start sequence, running otherwise
     (the rules live with the engine owner, core/engine.js); in the air at the trim's thrust */
  const _engine = initialEngine(aircraft, { onGround: startOnGround, spd, trim: _thrTrim, onRunway: !!mission.start?.runway, oilTemp: startOilTempC,
                                            conditionKey: `${mission.id}|${aircraft.id}` });   // each engine's character (core/engine.js)

  /* Barometric altimeter init — set the subscale to the field QNH (live METAR or mission
     weather), and start on STD above the transition altitude. altT is held in INDICATED
     terms so the AP doesn't jump on engage (see core/baro.js). */
  const _qnhField = mission.weather?.manual?.altim ?? mission.weather?.fallback?.altim ?? 1013;
  const _baroStd  = (alt ?? 0) > (mission.transitionAlt ?? 10000);
  const _baroSet  = _qnhField;
  const _subscale = _baroStd ? 1013.25 : _baroSet;
  const _altInd   = Math.round(((alt ?? 0) + (_subscale - _qnhField) * 27.3) / 100) * 100;   // FCU step

  setState({
    aircraft,
    mission,
    alt,   altT:  _altInd,        // alt = true MSL; altT = indicated FCU target
    baroSet: _baroSet, baroStd: _baroStd,
    vsT: 0, vsSelected: false,    // V/S mode off at start
    spd,   spdT:  Math.round(spd ?? 0),   // the FCU's target is whole knots (a "cruise" start's exact IAS of its Mach → 250)

    hdg,   hdgT:  hdg,
    pitch, pitchT: pitch,
    roll,  rollT:  roll,
    rollRate: 0, pitchRate: 0,
    vs:    0,
    lat:   lat ?? 48.13,
    lon:   lon ?? 8.55,
    flaps: _startFlaps, prevFlaps: _startFlaps,
    gear:     _startGear, prevGear: _startGear,
    gearAnim: _startGear ? 1 : 0,
    ap:    mission.initialState.ap   ?? !aircraft.manualControl,   // airborne missions may start on the AP
    athr:  _athrOn,
    navManaged: mission.initialState.navManaged ?? false,         // managed lateral/vertical/speed (else selected/held)
    altManaged: mission.initialState.altManaged ?? false,
    spdManaged: mission.initialState.spdManaged ?? false,
    spdMach: false, machT: null,                                  // the FCU shows knots at the start (SPD/MACH — core/autopilot.js)
    autobrake:  mission.initialState.autobrake  ?? 'OFF',          // armed AUTO BRK level (jets); approach missions arm it
    speedBrake: mission.initialState.speedBrake ?? 0,              // 0=RET 1=ARM 2=FULL; approach missions arm the ground spoilers
    autobrakeActive: false,
    vacated:  false,            // landing runway not yet left
    vacateAt: null,
    taxiCleared: false,         // taxi-in not yet cleared by Ground
    arrivalGate: null,          // gate assigned on the taxi-in clearance
    wow:   startOnGround,
    parkBrake: startOnGround,   // parked on the ground → brake set; airborne → released
    trim:  0,
    ..._engine,                   // engines[] and the fields derived from it, ENG MASTERs, APU (core/engine.js)
    coolFlap:    1,
    coolantTemp: startCoolantTemp,
    propPitch:   1,
    mixture:     1,
    ilsLoc: 1.2, ilsLocT: 1.2,
    ilsGs: -0.8, ilsGsT: -0.8,
    time:  0,
    paused: false,
    warpFactor: 1,
    role: 'PF', pilotId: null, pilotName: null, pilotCallsign: null,   // the crew is this mission's: setup.crew sets it below
    metar: null,
    gs: null, gsFor: null,      // the ground speed starts from the mission's speed (core/physics.js)
    reverserOnT: null,
    crashed: false,
    crashReason: null,
    damage: [], pavementOffM: null,   // the contact rules' damage (core/crash.js) and the paved surface (core/physics.js)
    comPanelVisible: false,
    cockpitView: 'forward',
    pushbackStart: null,        // set (S.time, s) when pushback requested → retracts the gate's bridge
    pushbackDone: false,        // motion complete → release the pose override so the aircraft can taxi
    pushbackFrom: null,         // captured stand pose at pushback start {lat,lon,hdg}
    pushbackTo:   null,         // target taxiway pose {lat,lon,hdg} from the taxi route
    crossedRunways: [],         // refs of runways already cleared to cross during taxi-out
  });

  /* G1000 (C172) cockpit switches — cold and dark */
  if (aircraft.panel === 'g1000') {
    setState({
      magnetos:   'OFF',
      masterBat:  false,
      masterAlt:  false,
      avionicsOn: false,
      fuelPump:   false,
      lights:     { nav: false, beacon: false, strobe: false, landing: false },
    });
  } else if (aircraft.panel === 'airbus' || aircraft.panel === 'e190') {
    setState({ lights: { nav: true, beacon: true, strobe: true, landing: false } });
  }

  /* Live METAR — seed S.metar with the mission's fallback (a recorded METAR, same fields) so
     wind, QNH, OAT, clouds and ATIS have real values while the fetch runs, or if it fails
     (offline, service down); a successful fetch replaces it. Test mode never fetches:
     the same weather on every run. */
  if (mission.weather?.source === 'live' && mission.weather.icao) {
    if (mission.weather.fallback) setState({ metar: { ...mission.weather.fallback } });
    if (_liveWeather) fetchMetar(mission.weather.icao).catch(() => {});
  }
  /* Manual weather at a station (a scenario preset replacing live weather) — the preset is the
     station's report, so the METAR strip, ATIS and tower read the same weather the flight flies. */
  if (mission.weather?.source === 'manual' && mission.weather.icao && mission.weather.manual) {
    setState({ metar: { ...mission.weather.manual } });
  }

  /* The takeoff plan (core/takeoff-plan.js — V1 from the balanced field, the field length), once, for the mission's own
     weather — as a crew plans on the ATIS: a live METAR arriving later doesn't move V1 under the takeoff roll. The
     crew's callouts, the PFD's marks, the "at V1" failure and the kneeboard read it; null when not a takeoff. */
  setState({ takeoffData: aircraft.vehicleType === 'rocket' ? null : takeoffPlan(mission, aircraft) });

  /* Rocket-specific state init */
  if (aircraft.vehicleType === 'rocket') {
    setState({
      rocketMass:          aircraft.performance?.massWet ?? 28000,
      rocketStage:         1,
      rocketCoast:         false,
      rocketCoastT:        0,
      rocketStageIgnitionT: aircraft.ignitionTime ?? 0,
      rocketSECO:   false,
      rocketG:            0,
      rocketDynQ:         0,
      rocketActiveEngines: aircraft.performance?.stages?.[0]?.engineCount ?? 1,
      rocketFailedEngines: [],
      rocketCECO:          false,
      rocketCECOEngines:   [],
      rocketRoll:          0,
      rocketTLI:           false,
      rocketTLIBurnEnd:    0,
      rocketMCC1:          false,
      mcc1DvX:             0,
      mcc1DvY:             0,
      mcc1DvMag:           0,
      rocketLOI:           false,
      loiActualT:          0,
      rocketTEI:           false,
      sivbSep:             false,
      lesJettisoned:       false,
      cislunarTrail:       [],
      rocketMECO:          false,
      rocketS2Ignition:    false,
      rocketMECO2:         false,
      rocketS3Ignition:    false,
      orbitVec:            null,
      rocketOrbit:         false,
      booster:             null,
      dragonSep:           false,
      s2Vec:               null,
      s2Lat:               0,
      s2Lon:               0,
      s2Alt:               0,
      dragonDeorbit:       false,
      dragonReentry:       false,
      dragonBlackout:      false,
      dragonSignal:        false,
      dragonDrogue:        false,
      dragonMains:         false,
      dragonSplashdown:    false,
      starshipSplashdown:  false,
      starshipReentry:     false,
      starshipBankAngle:   0,
      starshipBodyPitch:   null,
      starshipFlipStartT:  null,
    });
  }

  runMissionResets();      // failures, fuel, battery, electrical, hydraulics, display lag, the A/THR speed loop — each module registers its own

  /* Electrical switches set at the start (initialState.elec, e.g. ground power at the stand) — through
     the owner's command; then the systems settle once (dt 0), so the first frame is already powered.
     A stand-in for the named starting configurations (issues.md). */
  _applyElecStart(mission.initialState.elec, aircraft);

  /* Reset cockpit switches — all off at mission start */
  S.switches.master   = false;
  S.switches.battEn   = false;
  S.switches.pwrEn    = false;
  S.switches.avionics = false;
  setCrewLang(aircraft.crewLang ?? null);
  if (setup?.crew) setState({ ...setup.crew });
  return { mission, aircraft };
}

/* The scenario setup → the mission: weather replaces the mission's (keeping its station),
   failures are added to the scripted ones. */
function _applySetup(mission, { weather = null, failures = [] }) {
  if (weather) mission.weather = mission.weather?.icao ? { ...weather, icao: mission.weather.icao } : { ...weather };
  if (failures.length) mission.failures = [...(mission.failures ?? []), ...failures];
}

/* Live weather on/off — off in test mode (?test=1) so runs are reproducible */
let _liveWeather = true;
export function setLiveWeather(on) { _liveWeather = on; }

/* Data that doesn't match its schema (core/schema/): players get a console warning and the mission
   still loads; with strict data on (test mode) the load fails, so a broken file can't pass a test.
   Violations logged in issues.md (core/schema/known.js) pass in both modes. */
let _strictData = false;
export function setStrictData(on) { _strictData = on; }

function _applyElecStart(elec, aircraft) {
  if (!elec || aircraft.engine?.type !== 'turbofan') return;
  const ids = new Set(electricalLayout(aircraft).sources.map(e => e.id));
  for (const [id, on] of Object.entries(elec)) {
    if (!ids.has(id)) { console.warn(`[data] missions/${S.mission?.id}.json: initialState.elec "${id}" is not a source of ${aircraft.id}'s electrical layout`); continue; }
    elecSwitch(id, on);
  }
  tickElectrical(0); tickHydraulics(0); tickFuelSystem(0);
}

function _checkData(file, value, schema) {
  const errors = unknownErrors(file, check(value, schema));
  if (!errors.length) return;
  const msg = `[data] ${file} doesn't match its schema (core/schema/):\n  ${errors.join('\n  ')}`;
  if (_strictData) throw new Error(msg);
  console.warn(msg);
}

export async function fetchMetar(icao) {
  /* Try direct first, fall back to CORS proxy for static hosting (e.g. GitHub Pages) */
  const direct = `https://aviationweather.gov/api/data/metar?ids=${icao}&format=json`;
  const proxy  = `https://corsproxy.io/?${encodeURIComponent(direct)}`;

  for (const url of [direct, proxy]) {
    try {
      const res  = await fetch(url);
      const data = await res.json();
      if (data && data[0]) { setState({ metar: data[0] }); return; }
    } catch { /* try next */ }
  }
}

/* The start speed, kt IAS: the mission's number, or "cruise" — the IAS of the cruise Mach at the start altitude, so an
   airborne start in cruise flies its Mach, below its MMO (the flight's cruise Mach — the mission's `cruise.mach`, else
   the aircraft's envelope.cruiseMach). Without one: its cruiseSpd, with a warning. */
function startSpeed(spd, alt, aircraft, mission) {
  if (spd !== 'cruise') return spd;
  const mach = cruiseFor(mission, aircraft).mach;   // the flight's cruise Mach (core/flightplan.js)
  if (mach != null) return iasOfMach(mach, alt ?? 0);
  console.warn(`[data] missions/${mission.id}.json: initialState.spd "cruise" — no cruise Mach (the mission's or ${aircraft.id}'s); its cruiseSpd instead`);
  return aircraft.envelope?.cruiseSpd ?? 250;
}
