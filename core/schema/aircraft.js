/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/schema/aircraft.js
   Schema for aircraft/<id>.json — aircraft, rockets and robots.
   See core/schema/check.js for the rules.

   Everything the simulation reads is modelled key by key. The 3D model
   blocks that only display/outside*.js reads (nose, wing, geometry,
   doors, livery, rocketGeometry, …) are accepted as `open` for now —
   they get their own schema with the geometry work (issues.md:
   "Aircraft geometry is derived when authored").
   ═══════════════════════════════════════════════════════════════ */

import { str, num, bool, open, oneOf, arrayOf, mapOf, anyOf, object } from './check.js';
import { com } from './mission.js';
import { nacelle } from './engine.js';
import { ENGINE, ENGINE_TYPE, INSTRUMENT, INSTRUMENT_SIZE, PANEL, VEHICLE, ZONE_TOKEN, valuesOf } from '../vocab.js';

const GLASS_JET = [PANEL.AIRBUS, PANEL.E190];   // panels that drive the turbofan A/THR + N1 system

/* ── Engine, thrust, envelope ── */
const engine = object(
  { type: oneOf(...valuesOf(ENGINE_TYPE)), count: num, idleN1: num, thrustReverser: bool,
    startTime: num, stopTime: num,   // s — the start sequence and the run-down (core/engine.js)
    starter: oneOf('electric'),      // what turns the engine over: 'electric' needs BAT on; absent → no condition
    coreIdle: num, spools: num,      // turbofan core: % at idle (default 60); 3 → the core is N3 (core/engine.js)
    egtIdle: num, egtTakeoff: num, egtStart: num, ffMax: num,   // °C at idle / 100 % N1 / the start peak; kg/h at takeoff
    idleRpm: num, maxRpm: num,       // a piston or rotary engine's rpm at idle and at full throttle (the analog panel's stand-in)
    fuelPressure: object({ low: num, high: num }),   // kg/cm²: the supply and (a jet's) injector pressure — core/engine-gauges.js stand-ins
    /* the oil system's data, shaped as the engine catalogue's file will hold it (issues.md, "Engine values are generic"):
       the limits and the normal range from the manual (sourced), or a total-loss system (no pressure) */
    oil: object({ pressurePsi: object({ min: num, normal: arrayOf(num), max: num }), tempC: object({ normal: arrayOf(num), max: num }),
                  system: oneOf('total-loss'), source: str }),
    /* the aircraft × engine pair's design-optimum values for the thrust above Mach 0.2 (core/engine-thrust.js — Poll & Schumann 2024) */
    installation: object({ mDO: num, ctDO: num, sRefM2: num }, { required: ['mDO', 'ctDO', 'sRefM2'], doc: { source: str } }),
    /* the reverser is the nacelle's, often the airframe maker's: overrides the engine file's (core/schema/engine.js) */
    reverser: object({ netReverseFraction: num, maxN1: num, deployS: num }, { doc: { source: str } }),
    /* the nacelle's shape is the engine model's (core/schema/engine.js): the aircraft's overrides the engine file's */
    nacelle,
    chevrons: bool, nacellePaint: arrayOf(num) },   // last three: 3D model
  { doc: { model: str, description: str }, required: ['count'] },
);
/* The APU — an engine of its own (core/engine.js); startTime is its start-up recording's length */
const apu = object({ startTime: num }, { required: ['startTime'] });
/* The electrical layout (core/electrical.js) — sources and buses; absent → built from the engine count */
const elecSource = object(
  { id: str, type: oneOf('gen', 'ext', 'bat', 'rat'), label: str,
    driver: str,              // gen: 'eng1' … or 'apu'
    backup: bool,             // gen: a backup generator — on its engine's gearbox, no IDG, its own ON/OFF switch
    plug: oneOf('A', 'B'),    // ext
    battery: num, chargedBy: arrayOf(str),     // bat: 1 …; the buses that charge it
    switch: bool,             // bat: false — always connected, no cockpit switch
    deployWhenUnpowered: arrayOf(str),         // rat: deploys in flight when all these buses have lost power
    pos: arrayOf(num) },      // the ELEC page: [x, y] as fractions of the page — overrides the derived place
  { required: ['id', 'type'] },
);
const elecBus = object(
  { id: str, type: oneOf('ac', 'dc'), label: str, role: oneOf('main', 'battery'),
    feeds: arrayOf(str),      // in priority order: sources, or buses (a TR, the static inverter)
    ties: arrayOf(str),       // buses it may borrow from while BUS TIE is AUTO
    tieSwitch: str,           // the bus's own BUS TIE switch (its label) — both sides must be AUTO
    pos: arrayOf(num) },
  { required: ['id', 'type'] },
);
const elecLoad = object({ id: str, type: oneOf('load'), label: str }, { required: ['id', 'type'] });   // a switchable load (GALLEY) — no effect yet
const electrical = object({ batCount: num, extPwrB: bool,          // the default layout's options (no sources / buses given)
                           sources: arrayOf(elecSource), buses: arrayOf(elecBus), loads: arrayOf(elecLoad) },
                         { doc: { sources_doc: arrayOf(str) } });   // where the layout comes from

const hydPump = object(
  { id: str, type: oneOf('edp', 'acmp', 'adp', 'rat'), label: str,
    driver: str,              // edp: 'eng1' …
    bus: str,                 // acmp: an AC bus of the electrical layout (none — any AC power)
    role: oneOf('primary', 'demand', 'standby') },   // normally on · AUTO on demand · off until switched on
  { required: ['id', 'type'] },
);
const hydSystem = object({ id: str, label: str, psi: num, pumps: arrayOf(hydPump),
                          loPsi: num },   // below it the system has failed — the LO caution (default 1/6 of psi)
                        { required: ['id', 'psi', 'pumps'] });
const hydraulics = object({ systems: arrayOf(hydSystem) }, { required: ['systems'], doc: { sources_doc: arrayOf(str) } });

const fuelTank  = object({ id: str, label: str, capacityKg: num }, { required: ['id', 'capacityKg'] });
const fuelPumpE = object({ id: str, label: str, tank: str, feeds: oneOf('left', 'right'), bus: str,
                           role: oneOf('main', 'override') },          // override: the centre tank's — feeds first
                         { required: ['id', 'tank', 'feeds'] });
const fuelValveE = object({ id: str, label: str, type: oneOf('crossfeed') }, { required: ['id', 'type'] });
const fuelSystem = object({ tanks: arrayOf(fuelTank), pumps: arrayOf(fuelPumpE), engines: mapOf(oneOf('left', 'right')),
                            valves: arrayOf(fuelValveE), load: num, loLevelKg: num, imbalanceKg: num },
                          { required: ['tanks', 'pumps', 'engines'], doc: { sources_doc: arrayOf(str) } });

/* The aircraft's real limits (Markus, 2026-11-09): vne (kt IAS) — a propeller aircraft's never-exceed speed; vmo (kt IAS)
   and mmo (Mach) — a jet's maximum operating speed and Mach; vmo one value or by altitude ({ "0": 300, "8000": 300,
   "10000": 330 } — linear between, core/limits.js); limitsSource names the document (and section) they come from. The
   overspeed crash, the A/THR's cap and the PFD read them; maxSpd is the throttle scale's, not a limit. */
const envelope = object(
  { cruiseAlt: num, cruiseSpd: num, maxSpd: num, spdProfile: mapOf(num), vne: num, vmo: anyOf(num, mapOf(num)), mmo: num, limitsSource: str,
    /* a jet's cruise Mach — the manufacturer's typical cruise where published; cruiseMachSource names the document (or
       says it is a stand-in, carried over or derived). Managed speed's crossover reads it (core/managed-speed.js). */
    cruiseMach: num, cruiseMachSource: str },
  { doc: { maxAlt: num } },   // the service ceiling — a fact, nothing enforces it
);
/* The contact limits (core/crash.js): tailStrikeDeg — the pitch on the wheels at which the tail touches, main gear
   compressed (one value per type, as the manuals give it); tailStrikeSource names the document or the measurement. No
   value: no tail-strike check. */
const contactLimits = object({ tailStrikeDeg: num, tailStrikeSource: str });
/* a flap stage: its label, the flaps' angle (deg), the aero the physics reads, and — drawing only — a track flap's
   travel (a fraction of the flap's chord) and the spoilers' droop in degrees (display/wing-planform.js flapTravel;
   the mechanisms: docs/architecture.md) */
const flapSetting = object({ label: str, deg: num, travel: num, droop: num, dCL_0: num, dCD_0: num, dCL_max: num }, { doc: { source: str } });
const thrustProfile = object({ label: str, lever: num }, { required: ['label', 'lever'] });   // a detent: the lever's position 0 … 1

/* ── Rockets ── */
const stage = object({
  name: str, thrustSL: num, thrustVac: num, isp: num, massWet: num, massDry: num,
  engineCount: num, burnDuration: num, velocityGateSECO: bool, orbitTargetSECO: bool,
});
const recovery = object({
  rtls: bool, asds: bool, catch: bool, landingLat: num, landingLon: num, flipDuration: num,
  boostbackEngines: num, boostbackThrottle: num, boostbackDuration: num,
  entryBurnAlt_m: num, entryBurnEngines: num, entryBurnThrottle: num, entryBurnDuration: num,
  landingBurnAlt_m: num, landingBurnEngines: num,
});
const performance = object({
  /* fixed-wing force model */
  mass: num, wingArea: num, wingSpan: num, Vr: num,
  thrustMax: num,   // N, all engines — a turbofan with its own engine file takes the file's (core/engine-thrust.js)
  takeoffFlaps: num,   // transport category: the takeoff flap stage (index into flaps) — VR, V2 computed by core/takeoff-perf.js instead of a fixed Vr
  liftoffPitchDeg: num, liftoffPitchSource: str,   // the type's liftoff attitude (° — below its tail-strike attitude); default 10 (core/takeoff-perf.js)
  CL_0: num, CL_alpha: num, CL_max: num, CD_0: num, inducedK: num,
  gearDrag: num, coolFlapDrag: num, muRoll: num, muBrake: num, muSide: num,
  /* rockets */
  massWet: num, payload: num, Cd: num, area: num, gLimit: num, qLimit: num, cegCutoffG: num,
  guidanceDuration: num, lesJettisonT: num, stages: arrayOf(stage),
  fpaProfile: arrayOf(arrayOf(num)), recovery,
  rollProgram: object({ startT: num, duration: num, angle: num }),
});

/* ── Systems ── */
const cooling = object(
  { type: oneOf('liquid', 'air'), ambient: num, normal: arrayOf(num), redline: num, critical: num, tMax: num,
    heat: num, vRef: num, coolBase: num, coolMin: num, flapMin: num, tau: num },
  { doc: { source: str },
    planned: { minOp: num, altLimit: mapOf(num) } },   // the cooling model doesn't use these yet
);

/* ── Crew, callouts, cockpit ── */
const altCallout  = object({ alt: num, speech: str });
const gpwsCallout = object({ alt: num, text: str, speech: str, red: bool });
const kneeboardPage = object(
  { type: oneOf('briefing', 'checklist', 'dsky', 'scratch'), title: str, items: arrayOf(str) },
  { required: ['type'] },
);
const checklist = object({
  flaps: arrayOf(object({ alt: num, config: num, pf: str, pm: str })),
  gear: object({ alt: num, pf: str, pm: str }),
});
const VIEW_ZONES = ['overhead', 'left', 'center', 'right', 'pedestal'];

/* The analog panel's content (docs/architecture.md §5.2): the real
   panel's parts as groups, each an ordered list — `rows` (the photo's row breaks, a hint the layout may
   reflow) or `perEngine` (repeated per engine.count, a fixed grid). Where they go is the layout's
   (display/panel_flow.js). `unconfirmed`: why the source leaves it open (drawn like any other). */
/* A dial's scale, in the dial's own unit (display/analog_panel.js, _scale): the ends, the numeral and tick
   spacing, how far round it runs, a 0 mark before the scale, the coloured arcs. Absent → the dial's default.
   unit: the airspeed dial's km/h / kt / mph; '%' on the rpm dial — the rpm as a share of engine.maxRpm (a turbine's tachometer). */
const dialScale = object({
  unit: oneOf('km/h', 'kt', 'mph', '%', 'gal'), major: num, min: num, max: num, step: num, tick: num, minor: num, div: num, sweep: num, start: num, zero: bool, zeroFigure: bool,
  red: anyOf(num, arrayOf(num)), yellow: arrayOf(num), green: arrayOf(num), redLine: anyOf(num, arrayOf(num)), yellowLine: anyOf(num, arrayOf(num)),
  figuresTo: num, endMark: bool,
}, { required: ['max', 'step'] });
/* `variant`: which build of an instrument (the registry lists each one's — tests/analog-registry.test.mjs):
   compass card | bubble (the older magnetic compass), alt standard | kmWindow (one turn per km, km in a window) */
const analogItem = object({ id: oneOf(...valuesOf(INSTRUMENT)), size: oneOf(...valuesOf(INSTRUMENT_SIZE)), scale: dialScale,
                            variant: oneOf('card', 'bubble', 'gyro', 'remote', 'standard', 'kmWindow', 'vd15', 'threePointer', 'dualBaro', 'dualBaro3', 'winter', 'kus', 'twoTurn', 'agk47', 'sperry', 'var75', 'climb6',
                                     'turnAndHalf', 'achkho', '24h', 'mig'),
                            below: num,   // a lamp's threshold (fuelLow: litres)
                            tank: oneOf('left', 'right'),   // a fuel gauge reading one tank (the F4U: the main tank)
                            unconfirmed: str },
                          { required: ['id', 'size'] });
const analogPanel = object({
  groups: arrayOf(object({ name: str, rows: arrayOf(arrayOf(analogItem)), perEngine: arrayOf(analogItem) }, { required: ['name'] })),
  absent:     arrayOf(str),   // what the type did not have (sources/*-panel-notes.md)
  decorative: arrayOf(str),   // real instruments left out because nothing in the sim could drive them
}, { required: ['groups'] });

export const aircraft = object(
  {
    id: str, name: str, manufacturer: str, family: str, icaoType: str, registration: str, callsign: str,
    vehicleType: oneOf(...valuesOf(VEHICLE)), manualControl: bool, panel: oneOf(...valuesOf(PANEL)),
    panelStyle: oneOf('luftwaffe', 'soviet', 'soviet-1956', 'usn', 'wood'),   // panel 'analog': the look, language and units of display/analog_panel.js
    analogPanel,                                                // panel 'analog': the instruments, in groups and in order
    engine, apu, sound: object({ engineType: oneOf(...valuesOf(ENGINE)) }), ignitionTime: num, staging: oneOf('hot'),
    envelope, contactLimits, performance, handling: object({ rollRate: num, pitchRate: num, maxBank: num, maxPitch: num, rudderMaxDeg: num, rudderLimitKt: num, pedalSteerDeg: num,
      tac: object({ thresholdFrac: num, minKt: num, lagS: num }) }),
    inertia: object({ Izz: num }),                   // kg·m² — overrides core/yaw.js's estimate from mass, span and length
    flaps: arrayOf(flapSetting), thrustProfiles: arrayOf(thrustProfile), approachSpeed: num,
    autobrake: bool, fixedGear: bool, gridFins: bool, landingLegs: bool,
    /* spoilers / speed brake (RET · ARM · FULL, ground spoilers) — absent: none. drag: the ground spoilers' (physics);
       panels: which spoiler panels (1 … n, root → tip, the wing's kind 'spoiler' surfaces) do which job, maxDeg how far
       each job raises them (drawing only: display/wing-planform.js spoilerUp) */
    spoilers: object({ drag: num, panels: object({ ground: arrayOf(num), speedbrake: arrayOf(num), roll: arrayOf(num) }),
                       maxDeg: object({ ground: num, speedbrake: num, roll: num }) }, { doc: { source: str } }),
    /* systems */
    tanks: object({ left: num, right: num, unit: oneOf('L'), density: num, labels: object({ left: str, right: str }), selector: arrayOf(str) }), fuelBurn: num, hasCarbHeat: bool,   // tanks.labels: the two tanks' names (the status bar)
    battery: object({ capacityKwh: num, powerDrawKw: num }), electrical, hydraulics, fuelSystem,
    balance: object({ noseGearLoadShare: num }),     // nominal CG (core/airframe.js) until weight and balance
    cooling, coolingSystem: oneOf('liquid', 'air'),
    /* crew and callouts */
    crewLang: str, gpws: arrayOf(gpwsCallout), pmCallouts: arrayOf(altCallout),
    takeoffCallouts: arrayOf(object({ spd: num, at: oneOf('v1', 'vr', 'v2'), speech: str, voice: str },   // at: a takeoff speed from core/takeoff-perf.js
      { required: ['speech'], check: c => (c.spd == null) === (c.at == null) ? ['a takeoff callout needs spd or at, not both'] : [] })),
    checklist, kneeboard: arrayOf(kneeboardPage),
    situations: arrayOf(object({ label: str, alt: num, altT: num, spd: num, spdT: num, hdg: num })),
    keyLabels: mapOf(str),   // a key's text in the key map, by action id (core/keymap.js) — e.g. in the crew's language
    /* cockpit */
    clock: oneOf('analog', 'digital', 'met'), map: bool, com,
    views: arrayOf(oneOf(...VIEW_ZONES)),
    left: arrayOf(oneOf(...Object.keys(ZONE_TOKEN.left))), right: arrayOf(oneOf(...Object.keys(ZONE_TOKEN.right))), pedestal: arrayOf(oneOf(...Object.keys(ZONE_TOKEN.pedestal))),   // a zone's tokens — core/vocab.js
    displays: arrayOf(object({ id: str, screen: num, spec: str, pages: arrayOf(str) })),
    /* robots */
    joints: arrayOf(object({ name: str, axis: oneOf('X', 'Y', 'Z'), min: num, max: num, home: num })),
    /* 3D model — open until the geometry work (see the header) */
    render: str, chaseCamOrbit: open, nose: open, wing: open, geometry: open, gear: open, doors: open,
    cabinWindows: open, overwingExits: open, windowGaps: open, windowGapSize: open, windowEndX: open,
    windowsToEngineLip: open, flapTracks: open, bellyFairing: open, cheatline: open, dorsalFillet: open,
    /* the pylon, measured (scripts/glb-engine.mjs): lines in metres in the engine's frame — x aft of the
       lip, z above its axis — lofted per engine by display/outside-wb.js; absent → the drawn stand-in */
    pylon: object({ top: arrayOf(arrayOf(num)), bottom: arrayOf(arrayOf(num)), halfWidth: arrayOf(arrayOf(num)) },
                  { required: ['top', 'bottom', 'halfWidth'], doc: { source: str } }),
    vstab: open, hstab: open, winglet: oneOf('none', 'classic', 'blended', 'split'), wingletGeom: open, wingletSplit: open,
    livery: open, propplane: open, rocketGeometry: open,
    rotaryEngine: object(
      { gyroscopicTorque: bool },
      { doc: { note: str }, planned: { leftTurnFaster: bool, castoroilRange: str } },
    ),
  },
  {
    required: ['id', 'name'],
    doc: {
      model: str, era: str, subtype: str,
      specs: open, links: open,       // robot hardware data
      dimensions: open,               // DWG measurement record — read by scripts/rescale-aircraft.py; core/airframe.js reads a few (checked below)
    },
    planned: {
      landSurfaces: arrayOf(str),
      gearRuggedness: num,
      ambient: object({ type: str, freqMin: num, freqMax: num, detune: num, gainMin: num, gainMax: num }),
      crewCallouts: object({ instructor: str, atc: str }),
      externalSensor: object({ type: str, mapping: mapOf(str) }, { doc: { note: str } }),
    },
    check: (a) => {
      const errs = [];
      if (!a.id.length) errs.push('empty "id"');
      if (a.envelope?.maxSpd !== undefined && !(a.envelope.maxSpd > 0)) errs.push('envelope.maxSpd must be > 0');
      /* the engine's oil data names its source; a normal range is [low, high] */
      if (a.engine?.oil && !a.engine.oil.source) errs.push('engine.oil: needs its source');
      for (const k of ['pressurePsi', 'tempC']) { const n = a.engine?.oil?.[k]?.normal;
        if (n && !(n.length === 2 && n[0] < n[1])) errs.push(`engine.oil.${k}.normal: [low, high]`); }
      /* a limit names its source — no invented numbers */
      const _lim = ['vne', 'vmo', 'mmo'].filter(k => a.envelope?.[k] !== undefined);
      if (_lim.length && !a.envelope.limitsSource) errs.push(`envelope.${_lim.join(', ')}: a limit needs envelope.limitsSource`);
      for (const k of _lim) {
        const v = a.envelope[k], vals = typeof v === 'object' ? Object.values(v) : [v];   // vmo may be a schedule by altitude
        if (!vals.length || !vals.every(x => x > 0)) errs.push(`envelope.${k} must be > 0`);
      }
      if (a.envelope?.vne !== undefined && a.envelope?.vmo !== undefined) errs.push('envelope: vne (a propeller aircraft) or vmo / mmo (a jet), not both');
      if (a.contactLimits?.tailStrikeDeg !== undefined) {
        if (!a.contactLimits.tailStrikeSource) errs.push('contactLimits.tailStrikeDeg: needs contactLimits.tailStrikeSource');
        if (!(a.contactLimits.tailStrikeDeg > 0)) errs.push('contactLimits.tailStrikeDeg must be > 0');
      }
      const turbofan = a.engine?.type === 'turbofan';
      /* every winged aircraft declares its engines (rockets and robots have their own models) */
      if (a.vehicleType === undefined && !a.engine) errs.push('an aircraft needs an engine block');
      if (a.engine && !(Number.isInteger(a.engine.count) && a.engine.count >= 1)) errs.push('engine.count must be an integer >= 1');
      if (a.engine && !a.engine.type) errs.push('engine.type: every engine declares its kind (turbofan, turbojet, turboprop, piston, electric)');
      /* the electrical layout's references: every feed, tie and charging bus names an element, every driver an engine */
      const el = a.electrical;
      if (el?.buses) {
        const ids = new Set([...(el.sources ?? []), ...el.buses].map(x => x.id));
        const busIds = new Set(el.buses.map(b => b.id));
        for (const b of el.buses) {
          for (const f of b.feeds ?? []) if (!ids.has(f)) errs.push(`electrical: bus ${b.id} feeds from unknown "${f}"`);
          for (const t of b.ties ?? [])  if (!busIds.has(t)) errs.push(`electrical: bus ${b.id} ties to unknown bus "${t}"`);
        }
        for (const src of el.sources ?? []) {
          for (const c of [...(src.chargedBy ?? []), ...(src.deployWhenUnpowered ?? [])])
            if (!busIds.has(c)) errs.push(`electrical: ${src.id} names unknown bus "${c}"`);
          const m = /^eng(\d+)$/.exec(src.driver ?? '');
          if (src.type === 'gen' && src.driver !== 'apu' && !(m && +m[1] >= 1 && +m[1] <= (a.engine?.count ?? 0)))
            errs.push(`electrical: ${src.id} driver "${src.driver}" is not an engine of this aircraft`);
        }
      }
      /* the measurements the physics reads (core/airframe.js): positive mm, and a tail that fits together */
      const d = a.dimensions ?? {};
      for (const k of ['length', 'wingSpan', 'fuselageDiameter', 'fanCowlDiameter', 'noseTipToNoseGear', 'noseTipToMainGear', 'engineCenterlineToAircraftCenterline', 'vstabRootChord', 'vstabTipChord',
                       'vstabHeight', 'noseTipToVstabRootLE', 'noseTipToVstabTipLE', 'vstabRudderRootChord', 'vstabRudderTopChord', 'vstabRudderTopHeight'])
        if (d[k] !== undefined && !(typeof d[k] === 'number' && d[k] > 0)) errs.push(`dimensions.${k} must be a positive number (mm)`);
      if (d.noseTipToNoseGear >= d.noseTipToMainGear) errs.push('dimensions: the nose gear must be ahead of the main gear');
      if (d.noseTipToVstabTipLE < d.noseTipToVstabRootLE) errs.push('dimensions: the fin tip leading edge must not be ahead of its root');
      if (d.vstabRudderRootChord >= d.vstabRootChord || d.vstabRudderTopHeight > d.vstabHeight) errs.push('dimensions: the rudder must fit inside the vertical tail');
      const share = a.balance?.noseGearLoadShare;
      if (share !== undefined && !(share > 0 && share < 0.5)) errs.push('balance.noseGearLoadShare must be between 0 and 0.5');
      /* the hydraulic layout's references: unique pump ids, every EDP on an engine, every ACMP bus in the electrical layout */
      const hy = a.hydraulics;
      if (hy?.systems) {
        const seen = new Set(), busIds = new Set((a.electrical?.buses ?? []).map(b => b.id));
        for (const sys of hy.systems) for (const p of sys.pumps) {
          if (seen.has(p.id)) errs.push(`hydraulics: pump id "${p.id}" used twice`);
          seen.add(p.id);
          const m = /^eng(\d+)$/.exec(p.driver ?? '');
          if (p.type === 'edp' && !(m && +m[1] >= 1 && +m[1] <= (a.engine?.count ?? 0)))
            errs.push(`hydraulics: ${p.id} driver "${p.driver}" is not an engine of this aircraft`);
          if (p.bus && a.electrical?.buses && !busIds.has(p.bus)) errs.push(`hydraulics: ${p.id} names unknown bus "${p.bus}"`);
        }
      }
      /* the fuel layout's references: every pump in a tank, every engine of the aircraft, buses in the electrical layout */
      const fs = a.fuelSystem;
      if (fs?.tanks) {
        const tankIds = new Set(fs.tanks.map(t => t.id)), busIds = new Set((a.electrical?.buses ?? []).map(b => b.id));
        for (const p of fs.pumps ?? []) {
          if (!tankIds.has(p.tank)) errs.push(`fuelSystem: pump ${p.id} in unknown tank "${p.tank}"`);
          if (p.bus && a.electrical?.buses && !busIds.has(p.bus)) errs.push(`fuelSystem: pump ${p.id} names unknown bus "${p.bus}"`);
        }
        for (const eng of Object.keys(fs.engines ?? {})) {
          const m = /^eng(\d+)$/.exec(eng);
          if (!(m && +m[1] >= 1 && +m[1] <= (a.engine?.count ?? 0))) errs.push(`fuelSystem: "${eng}" is not an engine of this aircraft`);
        }
        if (fs.load !== undefined && !(fs.load >= 0 && fs.load <= 1)) errs.push('fuelSystem.load must be between 0 and 1');
      }
      /* a declared turbofan needs a sane idle */
      if (turbofan && a.engine.idleN1 !== undefined && !(a.engine.idleN1 >= 0 && a.engine.idleN1 <= 100)) errs.push('engine.idleN1 out of range 0…100');
      /* the A/THR detents read thrustProfiles: each a lever position 0 … 1, the last detent at the lever's end (1). Only a turbofan's
         thrust lever has detents — a propeller's throttle has none (Markus, 2026-11-13); a real gate comes as data of its own */
      if (a.thrustProfiles && !turbofan) errs.push('thrustProfiles: only a turbofan\'s thrust lever has detents');
      if (a.thrustProfiles) {
        if (!a.thrustProfiles.length) errs.push('thrustProfiles must not be empty');
        if (a.thrustProfiles.some(p => !(p.lever >= 0 && p.lever <= 1))) errs.push('thrustProfiles: every lever must be within 0 … 1');
        if (a.thrustProfiles.length && Math.max(...a.thrustProfiles.map(p => p.lever)) !== 1) errs.push('thrustProfiles: the last detent sits at the lever\'s end (lever 1)');
      }
      /* every aircraft has a panel (rockets and robots pick their display by vehicleType) — there
         is no fallback display any more; the analog panel needs its style */
      if (!a.vehicleType && !a.panel) errs.push('panel is required (an aircraft without one draws no instruments)');
      if (a.panel === PANEL.ANALOG && !a.panelStyle) errs.push('panel "analog" needs a panelStyle');
      if (a.panel === PANEL.ANALOG && !a.analogPanel) errs.push('panel "analog" needs an analogPanel (its instruments)');
      for (const [i, g] of (a.analogPanel?.groups ?? []).entries()) {
        if (!!g.rows === !!g.perEngine) errs.push(`analogPanel.groups[${i}]: rows or perEngine, one of them`);
        if ((g.rows ?? []).some(r => !r.length) || (g.rows ?? g.perEngine ?? [1]).length === 0) errs.push(`analogPanel.groups[${i}]: an empty row or group`);
      }
      /* glass-cockpit jets must declare a turbofan, or N1/N2 stay 0 forever */
      if (GLASS_JET.includes(a.panel)) {
        if (!turbofan) errs.push(`glass jet (panel ${a.panel}) needs engine.type "turbofan"`);
        if (!a.thrustProfiles?.length) errs.push(`glass jet (panel ${a.panel}) needs thrustProfiles for the A/THR detents`);
      }
      return errs;
    },
  },
);
