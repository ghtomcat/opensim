# OpenSim Architecture

This document describes OpenSim **bottom-up**: first where things live on disk, then
the data that defines every vehicle and mission, then the simulation core that runs it,
then the displays that draw it, and finally the page that wires it all together. It is
written so that a new contributor — human or agent — can build a correct mental model
before opening any code.

**The one-paragraph version.** OpenSim is a static, build-free browser application.
`index.html` loads plain ES modules from `core/` (state, physics, systems, sound) and
`display/` (instruments, 3D outside view, maps). Everything that varies between
vehicles or missions is JSON data (`aircraft/`, `missions/`, `config/`, `panels/`).
Real-world reference data (runways, taxiways, navaids, procedures …) is pre-baked by
Python scripts in `scripts/` into JS modules under `data/`. Serve the repo
root with any static web server (`python3 -m http.server 8080`) and open it in a browser.
An optional Node WebSocket hub in `server/` connects multiple browsers or hardware.

---

## 1. Directory Structure

The layout follows the layering of the system. Read it top to bottom:
data → simulation → presentation → shell → tooling.

```
OpenSim/
│
│   ── DATA: what to simulate (no code) ─────────────────────────────
├── aircraft/          One JSON per vehicle: aircraft, rockets, robots
├── missions/          One JSON per mission + catalog.json (the mission picker list)
├── config/            Cockpit-config cascade: defaults.json → manufacturers/*.json
├── panels/            Data-driven glass-panel layouts (PFD/ND/ECAM/G1000/DR400/E190)
│   └── styles/        Per-family visual styles (colours, fonts) for those panels
├── data/              Generated reference data as JS modules: runways, navaids,
│                      airways, procedures, taxiways, stands, terminals, towers …
│
│   ── SIMULATION: the engine (no DOM drawing) ──────────────────────
├── core/              State, main loop, physics, aircraft systems, navigation,
│                      crew/ATC voice, sound synthesis, input, telemetry
│
│   ── PRESENTATION: everything the user sees ───────────────────────
├── engines/           The engine catalogue: one file per engine model (engines/<model>.json),
│                      shared by the aircraft that carry it — core/engine-catalog.js
├── display/           Canvas instruments, cockpit panels, 3D outside view, maps,
│   │                  kneeboard
│   └── svg/           Vector art (Falcon 9 stages, Dragon) used by rocket displays
│
│   ── SHELL: the application entry point ───────────────────────────
├── index.html         The single page: HTML/CSS layout, mission picker, and the
│                      module script that imports core/ + display/ and wires them
├── app/               Application layer pulled out of index.html: the mission
│                      session (session.js)
│
│   ── MEDIA: binary assets loaded at runtime ───────────────────────
├── assets/            GPWS callouts, archival mission audio (Apollo), terrain-colour
│                      and night-lights textures, STL meshes (SO-101 arm, Yertle)
├── audio/             Per-mission radio/voice clips (gitignored — not in the repo)
├── images/            Briefing images shown in the mission picker
├── sounds/            Reference recordings used for engine-sound calibration
│
│   ── OPTIONAL SERVICES ────────────────────────────────────────────
├── server/            Node WebSocket hub (multi-crew rooms) + hardware bridge
│
│   ── TOOLING: never loaded by the sim ─────────────────────────────
├── scripts/           Python data builders (→ data/*.js) and audio analysis
├── tools/             Node dev tools: headless state probe, scratch simulations
├── tests/             Unit tests (node --test, *.test.mjs) + Playwright specs (*.spec.js)
├── test/              Standalone diagnostics (no browser)
│
│   ── DOCUMENTATION ────────────────────────────────────────────────
├── docs/              Developer documentation (this file, testing, creating-aircraft, creating-missions, lessons, …)
├── README.md          Project overview, feature tour, how to run
├── MANIFEST.md        Project values ("realism as respect")
├── posts/             Writing about the project (drafts, published posts)
│
│   ── PROJECT FILES ────────────────────────────────────────────────
├── package.json       npm scripts: test, calibrate, hub; deps: ws, @playwright/test
└── playwright.config.js  Browser tests; auto-starts python http.server on :8080
```

### 1.1 Data directories

| Directory | Contents | Read by |
|---|---|---|
| `aircraft/` | Vehicle definitions: identity, envelope, performance/aero, handling, engines, fuel, gear, cooling, sound, cockpit views, checklists. `vehicleType` selects the physics model (aircraft, rocket, robot). | `core/mission.js` at mission load |
| `missions/` | Scenario definitions: aircraft reference, departure/arrival, initial state, weather, ATC/narrative timeline, failures, debrief. `catalog.json` is the mission-picker list (titles, briefings, roles). | `core/mission.js`, `core/catalog.js` |
| `config/` | Cockpit configuration cascade. `defaults.json` is the base layer; `manufacturers/{airbus,boeing,embraer}.json` override it; the aircraft's own `cockpit` block overrides last. | `core/aircraft-config.js` |
| `panels/` | Layout specs for the data-driven glass displays (`airbus-pfd/nd/ecam`, `e190-pfd/nd`, `g1000`, `dr400`); `styles/` holds the per-family look. | `display/panel_renderer.js` |
| `data/` | Real-world reference data as plain ES modules: `runways-data.js`, `navdata.js`, `navaids-data.js`, `airways-data.js`, `taxi-data.js`, `stands-data.js`, `terminals-data.js`, `satellites-data.js`, `towers-data.js`, `procedures-data-xp.js` (gitignored, optional) — all produced by `scripts/build-*.py`; `windsocks-data.js` is hand-maintained, and so is `coastlines.js` apart from its generated `COAST_50M` block. Generated files are not edited by hand; each names its source script in its header comment. They are scoped to the airports referenced in `missions/`, so adding a mission airport means re-running the relevant builders. See §4.1. | `core/` and `display/` |

### 1.2 `core/` — simulation

Pure simulation logic. Modules mutate the shared state object `S` (`state.js`) and do
not draw. Grouped by role:

| Group | Modules |
|---|---|
| State & loop | `state.js` (single source of truth `S` + `setState`), `loop.js` (requestAnimationFrame loop; `tickSim(dt)`, the one simulation step), `lifecycle.js` (mission reset registry), `random.js` (simulation random numbers, seeded in test mode), `mission.js` / `mission-start.js` (load JSON, set initial state, weather), `catalog.js` (mission list) |
| World | `elevation.js` (Mapbox Terrain-RGB DEM: one tile cache, `elevM(lat, lon)`, and `tickElevation()` → `S.terrainElevFt`) |
| Data contract | `vocab.js` (the names data and code share — vehicle types, panels, engine sounds, triggers, rocket events, failures, comm profiles; a misspelled name throws), `schema/` (`check.js` validator; `mission.js`, `catalog.js`, `aircraft.js` schemas; `known.js`: logged violations) |
| Engine | `engine.js` (start and shutdown lifecycle — the owner of `engineState`) |
| Physics | `physics.js` (one tick of a winged aircraft — the order of the calls, §7.1), `flightmodel.js` (the force-based flight model: thrust, attitude, the ground roll, the flight path, the position — §7.2), `ground-ref.js` (the ground — the nearer airport's elevation — the position against a runway, and the paved surface: `pavementAt()` — on a runway, on a taxiway, or how far off it), `geo.js` (great-circle distance and bearing), `wind.js` (the wind from the mission's weather), `crash.js` (the contact rules — a list, each returning an event with a severity; pure), `cooling.js` (the coolant / CHT heat balance), `forces.js` (the force model as pure functions — the aerodynamic coefficients, flaps, ground effect, ground spoilers, the wheels' friction on W − L, the pitch controller, the flight-path rates — read by the physics and by `takeoff-distance.js`), `takeoff-distance.js` (the takeoff integrated ahead of time with those forces: the rules' four cases — 14 CFR 25.109/25.113), `takeoff-v1.js` (V1 from the balanced field, VMCG, VMCA, V2, the field length against the runway ahead), `airframe.js` (the geometry the physics reads from `dimensions`: nominal CG, engine positions, vertical tail and rudder), `yaw.js` (the yaw axis: sideslip `beta` and the yaw away from the coordinated turn `yawDev`, from thrust asymmetry, windmilling drag, fin, rudder and fuselage — only for a measured tail), `trim.js` (the trim — the angle of attack and the thrust for level flight at a speed, solved from physics.js's force model: an airborne start, a situation, the AP's trim angle), `takeoff-perf.js` (takeoff speeds: VR and V2 from the aircraft's own lift for the transport category — `performance.takeoffFlaps`; the handbook's `Vr` for the rest; V1 = VR for now; read by the physics' rotation gate, the callouts, the "at V1" failure and the PFD), `rocket.js` (launch, staging, orbit, booster recovery), `thrust.js`, `pushback.js` |
| Aircraft systems | `fuel.js`, `fuel-system.js` (airliners), `electrical.js`, `battery.js`, `hydraulics.js`, `alerts.js` (the warning/caution levels in `S.warnings`, published per owner), `baro.js`, `failures.js`, `aircraft-config.js` |
| Navigation & automation | `autopilot.js` (the AP's control laws — the bank and pitch it commands — and the FCU's targets and commands), `ils.js` (LOC/GS deviations and capture), `route.js` (full route: SID/airways/STAR/approach), `lnav.js`, `vnav.js`, `managed-speed.js`, `fma.js`, `airway-graph.js`, `taxi-graph.js`, `taxi.js` (the active taxi route + clearance; the runway-vacate detection), `flightplan.js` (the active flight plan) |
| Crew, radio, sound | `crew.js` (PF/PM/ATC/GPWS voice dispatch), `radio.js` (comm-chain filtering), `audio.js` (the one AudioContext + worklet loading), `sound.js` (Web Audio engine synthesis), `*-processor.js` (AudioWorklet engine/crackle synthesizers: DB 605, Le Rhône 9J, Lycoming, R-2800) |
| I/O | `keymap.js` (the one key map: which key does what, on which vehicle; the dispatcher; generates the key map and `docs/keybindings.md`), `input.js` (what the flight keys do; mouse and gamepad), `telemetry.js` + `blackbox.js` (recording/export), `hil.js` (hardware-in-the-loop), `liveflight.js` (live ADS-B lookup) |

### 1.3 `display/` — presentation

Everything that draws. Three kinds of files live here:

| Kind | Files |
|---|---|
| Instruments & cockpit panels | `pfd_instruments.js`, `panel_renderer.js` (data-driven, reads `panels/`), `g1000.js`, `com.js`, `clock.js`, `smooth.js` (display-lag smoothing); type-specific panels `analog_panel.js` (the analog gauges, styled per aircraft: Bf 109, MiG-15, F4U, Tu-95, An-225, Avro 504, DC-8), `velis_epsi.js`, `rocket_display.js`, `dragon.js`, `lm_display.js`, `dsky.js`; cockpit zones `overhead.js`, `pedestal.js`, `leftconsole.js`, `rightconsole.js`, `centerconsole.js`, `pushbutton.js` |
| World & views | `outside.js` (3D outside view entry) with `outside-*.js` (per-type airframes, engines, gear, livery, rockets, space), `terrain.js`, `terrain-color.js`, `night-lights.js`, `map.js`, `cislunar.js`, `earthrise.js`, `kneeboard.js`, `robot_arm.js`, `yertle_quadruped.js` |
| Helpers | `stands-util.js` (stand lookups over `data/stands-data.js`) |

### 1.4 Tooling

| Directory | Contents |
|---|---|
| `scripts/` | `build-*.py`: download OurAirports / OpenStreetMap / X-Plane / FAA CIFP data and write `data/*.js`. Download caches (`ourairports/`, `xplane-nav/`, `faa-cifp/`) are gitignored. `analyze-*.py` / `render-*.mjs`: engine and radio audio analysis. `rescale-aircraft.py`: geometry rescaling. |
| `tools/` | `probe.mjs` runs a snippet inside the sim in headless Chromium (used to reproduce issues in `docs/issues.md`); `booster-descent-sim.mjs` is a scratch guidance simulation. |
| `tests/` | `*.test.mjs` — Node unit tests on pure modules. `*.spec.js` — Playwright tests against the running page. `calibrate_*.spec.js` tune JSON data and only run via `npm run calibrate`. See `docs/testing.md`. |
| `test/` | Self-contained diagnostics run with plain `node` (e.g. cislunar trajectory). |

### 1.5 Not in the repository

Gitignored and created locally: `node_modules/`, `test-results/` (Playwright output),
`audio/` (mission clips), the `scripts/` download caches, `data/procedures-data-xp.js`
(proprietary-licensed source), and `posts/private/`. `index.html` imports
`procedures-data-xp.js` dynamically and carries on without it if the file is absent.

---

## 2. The Mission

A **mission** is the top-level unit of data: *which vehicle, where, when, in what
weather, and what happens around it*. Everything the simulation does starts from one
mission file; the aircraft is pulled in by reference from it. (Authoring guide:
[creating-missions.md](creating-missions.md).)

### 2.1 Two files per mission

| File | Role | Read by |
|---|---|---|
| `missions/<id>.json` | The scenario itself — loaded when the mission starts. | `core/mission.js` → `S.mission` |
| `missions/catalog.json` | The picker card — title, aircraft label, era, accent colour, briefing text, crew roles. One entry per mission, same `id`. | `core/catalog.js` → `MISSIONS` |

The catalog is presentation only. The mission file is the source of truth: its
`aircraft` field decides which vehicle loads, overriding the catalog's `aircraft`
(which is just the picker label and a fallback if the mission names none).

### 2.2 Load lifecycle

```
picker click / ?mission=<id>
  └─ index.html  init(missionId, aircraftId)
       └─ core/mission.js  loadMission("missions/<id>.json", fallbackAircraftPath)
            1. fetch mission JSON
            2. fetch aircraft/<mission.aircraft>.json
               check both against their schemas (core/schema/) — a console
               warning for players; in test mode the load fails (§6.4)
            3. resolve cockpit config cascade        (core/aircraft-config.js)
            4. resolve start position                (core/mission-start.js)
                 "start": {runway, at} | {stand}  → exact lat/lon/hdg from bundled
                 runway / stand data; otherwise initialState lat/lon/hdg is used
            5. derive initial conditions from the start:
                 on ground?  (spd 0, alt ≤ field elevation) → gear down, park brake,
                             cold engine ('off') for types that need a manual start —
                             except an airliner lined up on the runway (start.runway):
                             engines running at idle (core/engine.js initialEngine)
                 airborne?   → engine 'running', warm oil/coolant, N1 set
                 altimeter subscale → field QNH, or STD above transitionAlt
            6. setState({...})  — S.mission and S.aircraft now hold the full JSON
            7. seed S.metar from weather.fallback; fetch live METAR unless ?test=1
            8. runMissionResets()                    (core/lifecycle.js)
                 each module with per-mission state registered its reset once
                 (onMissionReset): failures, fuel, battery, electrical,
                 hydraulics, fuel system, taxi, flight plan; the shell registers
                 display smoothing
            9. initialState.elec: the electrical sources switched on at the start,
                 then the electrical, hydraulic and fuel systems settle once (dt 0)
```

After loading, nothing copies mission data any further: modules read `S.mission.*`
directly, every frame, for as long as the mission runs.

A mission can also be built in code instead of fetched. The live-flight feature
(`core/liveflight.js`) builds a minimal mission object from an ADS-B position and
passes it to `init()` inline.

### 2.3 Field groups and their consumers

Grouped by what each field controls. "Consumer" is the module that reads it at run time.

| Group | Fields | Consumer |
|---|---|---|
| **Identity** | `id`, `title`, `description`, `author` | picker / HUD (`index.html`) |
| **Vehicle** | `aircraft` — id (`"a350"`) or path (`"aircraft/a350.json"`) | `core/mission.js` |
| **Place** | `departure {icao, name, runway, elevation}`, `arrival {icao, name, runway, elevation, ils {freq, course}, dock, surface, rwy*}`; `cruise {level, mach, source}` — the flight's own cruise (the FMS's INIT / PERF: a flight level, a Mach; each absent → the aircraft's `cruiseAlt` / `cruiseMach`), `cruiseFor()` in `core/flightplan.js` | start resolution, route building (`core/flightplan.js` → `core/route.js`), COM/ATC (`display/com.js`), terrain & airport scenery, arrival-gate assignment (`dock`) |
| **Start** | `phase` (`ground`/`cruise`/`approach`), `start {runway, at}` or `start {stand}`, `initialState {lat, lon, alt, spd, hdg, pitch, roll, gear?, flaps?, ap?, athr?, …Managed?, autobrake?, speedBrake?, elec?}` (`spd`: kt IAS, or `"cruise"` — the IAS of the flight's cruise Mach at the start altitude; `gear` / `flaps`: an airborne start's configuration — the gear down or up, a flap stage of the aircraft; `pitch`: absent → 0 on the ground, the trim in the air — given, it overrides the trim), `transitionAlt` | `core/mission.js`, `core/mission-start.js`; `phase` also feeds ATC check-ins |
| **Environment** | `weather {source: live\|manual, icao, manual, fallback}`, `timeOfDay`, `water` | `core/mission.js` (METAR), `display/terrain.js`, `display/outside.js`, `display/clock.js`, `display/map.js` |
| **Radio & voice** | `com {title, active, standby, freqs, loops, xpdrLabel}`, `commProfile`, `characters {<speaker>: {commProfile}}`, `atcClearances [...]`, `approachBrief [...]` | `display/com.js`, `core/crew.js`, `core/radio.js` |
| **Scripted events** | `failures [...]`, `engineFailures [...]` (rockets), `events [{t, label}]` (timeline markers) | `core/failures.js`, `core/rocket.js`, rocket displays |
| **Crew aids** | `kneeboard [...]`, `waypoints [...]`, `debrief [...]` | `display/kneeboard.js`, `display/map.js` / `pfd_instruments.js`, `index.html` (post-flight) |
| **Vehicle-specific** | Spaceflight: `dragonSepT`, `dragonSeats`, `targetOrbitKm`, `deorbitT/Dv`, `tliT/Dv/Duration`, `sivbSepT`, `mcc*T`, `loiT/Dv`, `teiT/Dv`, `pc2T/Dv`, `noLOI`, `hasLM`, `moonRefAngle`, `crew`, `reentryGuidance`. Others: `arm` (robot-arm targets) | `core/rocket.js`, rocket/Dragon/Apollo displays; `index.html` |

Units follow the aviation convention used throughout `S`: feet, knots, degrees,
hPa, seconds of mission time. `timeOfDay` is in hours (0–24); values below 1 are
read as a fraction of a day (older rocket missions).

### 2.4 The timeline: `atcClearances`

`atcClearances` is the mission's script. It holds every ATC call, crew exchange,
narration and ambient audio cue. `core/crew.js` checks each entry every frame and
fires it **once** when its trigger is met:

| Trigger form | Fires when |
|---|---|
| `t: <s>` | mission time ≥ t |
| `alt: <ft>` | descending through the altitude |
| `event: "<name>"` | named rocket event (supersonic, maxq, stagesep, …); `uid` separates repeated events |
| `trigger: {type, …}` | structured: `time`, `after` (n s after another entry finished), `airborne`, `alt_ft`, `alt_km`, `velocity`, `gload`, `com_active` (radio just powered), and rocket milestones `meco`, `meco_s2`, `s2_ignition`, `s3_ignition`, `seco`, `ceco`, `tli`, `loi`, `tei` |

What plays is chosen by the entry's shape:

| Shape | Result |
|---|---|
| `audio` + `voice: "ambient"` | Background audio straight to the output (`volume`, `startTime`, `duration`); skipped during time warp |
| `audio` (+ `speaker`) | Recording played through the radio chain; falls back to `text` via TTS if the file is missing (e.g. `audio/` not present) |
| `text` + `voice` | Single TTS line in that voice |
| `pm` / `atc` / `ack` (+ `*Audio`) | Three-step exchange: PM calls, ATC replies over the radio, PM reads back. Needs the COM radio powered. |

The radio profile (how a voice is filtered) resolves most-specific first:
entry `commProfile` → `characters[speaker].commProfile` → mission `commProfile` →
`vhf-aviation`.

### 2.5 Failures

`failures` entries carry a `trigger` (`{type: "time", t}`, `{type: "alt", alt}`, or `{type: "v1"}` —
once on the takeoff roll at V1 — the plan's, `S.takeoffData.v1` (the balanced field, `core/takeoff-plan.js`), else stage 1's = VR)
and a `type`, handled by `core/failures.js`: `engine_power` (ramp to `value` over
`rampTime`; on ENG `engine` only — `engine: 1` is ENG 1 — or on all engines), `engine_bang`, `engine_gunfire`, `carb_ice` (needs `hasCarbHeat` on the
aircraft), `coolant_leak` (needs a liquid cooling system). Entries **without** a
`trigger` are spacecraft system failures (`{t, id, affects[], masterAlarm}`), handled
by `core/rocket.js`; they light warnings rather than change engine power.

### 2.6 The schema: what a file may contain

Every mission, catalog entry and aircraft has a schema in `core/schema/`, checked by
`npm test` (`tests/data-schema.test.mjs`) and again at load (§2.2). An unknown key or
an unknown name (trigger type, rocket event, engine sound, panel, comm profile, …)
fails. Two kinds of fields are allowed although the sim doesn't read them:

- **Documentation only** — for people: mission `author`, `description`, `narrative`,
  `fiction_note`, `book`; aircraft `model`, `era`, `subtype`, `specs`, `links`,
  `envelope.maxAlt`, and `dimensions` (the DWG measurement record — except the few
  `core/airframe.js` reads, §3.4, which the schema checks). Keys starting
  with `_` are comments, allowed anywhere.
- **Planned** — data for a feature that isn't built yet, listed so it stays visible:
  e.g. `landSurfaces`, `gearRuggedness`, `ambient`, the robot arm's `scoring`, manual
  weather `visib` and `snow`.

The briefing text the user sees comes from `catalog.json` (`briefing.*`), not the
mission file. The catalog card holds labels (short titles); the one fact it shares
with the mission, `aircraft`, must match. The aircraft's 3D-model blocks are accepted
as `open` until the geometry work gives them a schema.

---

## 3. The Aircraft (Vehicle)

An **aircraft file** describes one vehicle: what it is, how it flies, what its cockpit
looks like, how it sounds, and what it looks like from outside. "Aircraft" is used
loosely. The same format covers rockets and robots. The file is pulled in
by the mission's `aircraft` field (§2.2) and lives in `S.aircraft` for the whole flight.

### 3.1 Selector fields: which code runs

A small set of fields does not describe the vehicle so much as **choose the code path**
that simulates and draws it. Read these first when opening an unfamiliar aircraft file.

| Field | Chooses | Values in use | Read by |
|---|---|---|---|
| `vehicleType` | Physics model | `vehicleType: "rocket"` → `tickRocket()`; `vehicleType: "robot-arm"` → no physics (kinematics in the display); anything else → `tickPhysics()` | `core/loop.js` |
| `manualControl` | `tickPhysics()` flies only aircraft that set it (the force-based model); without it, nothing — the kinematic model that converged on the autopilot targets was removed on 2026-12-13, unreachable (its one aircraft, the `dc8` stub, has no `envelope`) | `true` on every flyable aircraft; absent only on `dc8` (stub) | `core/physics.js` |
| `panel` | Cockpit instrument panel — required on every aircraft (rockets and robots go by `vehicleType`) | glass: `airbus` (also used by the Boeings), `e190`, `g1000`, `dr400`; analog: `analog` (with `panelStyle` and `analogPanel`); hand-drawn: `velis-epsi` | `index.html`, `display/panel_renderer.js`, `display/analog_panel.js`, many `core/` modules (see issues) |
| `panelStyle` | The look of the analog panel: palette, labels, unit system | `luftwaffe`, `soviet`, `usn`, `wood` | `display/analog_panel.js` |
| `analogPanel` | The analog panel's instruments: `groups` (the real panel's parts), each `rows` (ordered, the photo's row breaks) or `perEngine`; items `{id, size}`; `absent`, `decorative` | every `panel: "analog"` aircraft | `display/analog_panel.js`, `display/panel_flow.js` |
| `displays` | Glass screens and their page specs from `panels/` | Airbus-family aircraft | `display/panel_renderer.js` |
| `views` | Which cockpit zones exist and which keys toggle them | `overhead`, `left`, `center`, `right`, `pedestal` | `index.html`, `display/*console.js`, `overhead.js`, `pedestal.js` |
| `render` | 3D outside model builder, when not the generic airliner builder | `bf109`, `f4u`, `mig15`, `propplane` (C172), `c172` (DR400), `falcon1`, `falcon9`, `saturn-v`, `starship` | `display/outside.js` |
| `sound.engineType` | Engine sound synthesizer | `v12-supercharged`, `radial-2000hp`, `lycoming-o360`, `rotary-9`, `turbojet-vk1`, `nk12-turboprop`, `high-bypass`, `geared-turbofan` (default when absent), `electric`, `none` | `index.html` → `core/sound.js` |
| `engine.type` | Turbofan systems (N1 spool, start sequence, reversers, ECAM) | `"turbofan"` selects code; `turboprop`, `turbojet`, `piston`, `electric` only describe the engine for now (`ENGINE_TYPE` in `core/vocab.js`); absent on the An-225 and DC-8 | `core/physics.js`, `thrust.js`, `sound.js`, `electrical.js`, `mission.js`, displays |
| `manufacturer`, `family` | Config cascade layers (§3.3) | `airbus`, `boeing`, `embraer` have layer files | `core/aircraft-config.js` |

### 3.2 Field groups and their consumers

| Group | Fields | Consumer |
|---|---|---|
| **Identity** | `id`, `name`, `manufacturer`, `family`, `model`, `subtype`, `registration`, `callsign`, `icaoType`, `crewLang` | picker, COM/ATC (`callsign`), `core/crew.js` (`crewLang`) |
| **Flight model** | `performance {mass, wingArea, thrustMax (a turbofan with its own engine file: the file's), CL_0, CL_alpha, CL_max, CD_0, …}` (also solved for the trim — `core/trim.js`), `envelope {cruiseAlt, maxAlt, cruiseSpd, cruiseMach, maxSpd, spdProfile, vne | vmo, mmo, limitsSource}` (the limits: `core/limits.js` — the maximum operating speed, the lower of VMO and MMO's IAS, for the A/THR's cap, the PFD's barber pole and master warning, and the crash), `handling {rollRate, pitchRate, maxBank, maxPitch, rudderMaxDeg, rudderLimitKt}`, `inertia {Izz}`, `flaps [{label, dCL_0, dCL_max, dCD_0}]`, `thrustProfiles` (a turbofan's thrust-lever detents only — a propeller's throttle has none), `approachSpeed`, `autobrake`, `rotaryEngine`; `balance {noseGearLoadShare}` (nominal CG) and the `dimensions` below that `core/airframe.js` reads | `core/physics.js`, `airframe.js`, `thrust.js`, `managed-speed.js`, `vnav.js`, `input.js`, pedestal/levers |
| **Rocket model** | `performance {massWet, stages[], payload, fpaProfile[], recovery{}, …}`, `ignitionTime`, `staging`, `gridFins`, `landingLegs` | `core/rocket.js`, rocket displays |
| **Other vehicle models** | `specs` (robot), `joints`, `links` (robot arm/dog) | `display/robot_arm.js`, `display/yertle_quadruped.js` |
| **Systems** | `tanks`, `fuelBurn`, `hasCarbHeat`; `cooling {type, ambient, normal, redline, …}` + `coolingSystem`; `electrical`; `hydraulics`; `fuelSystem`; `battery` | `core/fuel.js`, `core/physics.js` (heat balance), `core/failures.js`, `core/electrical.js`, `core/hydraulics.js`, `core/fuel-system.js`, `core/battery.js` |
| **Cockpit** | `panel`, `displays`, `views`, `clock`, `left` / `right` / `pedestal` (control lists per zone), `com`, `cockpit` (config override, §3.3), `map` | `display/*`, `index.html` |
| **Crew & procedures** | `pmCallouts`, `takeoffCallouts`, `gpws`, `checklist` (flap schedule callouts), `kneeboard`, `situations` (quick-start states), `keyLabels` (a key's text in the key map, by action — `core/keymap.js`) | `core/crew.js`, `display/kneeboard.js`, `core/physics.js`, `index.html` |
| **Sound** | `sound {engineType}` | `core/sound.js` |
| **Outside geometry** | `dimensions` (real measurements, mm), `nose`, `wing`, `geometry`, `gear`, `engine` (nacelle fields), `winglet`, `wingletGeom`, `vstab`, `dorsalFillet`, `bellyFairing`, `flapTracks`, `doors`, `cabinWindows`, `window*`, `overwingExits`, `cheatline`, `livery`, `propplane`, `rocketGeometry` | `display/outside*.js`; `gear` also `core/physics.js`, `core/mission-start.js` |

### 3.3 Cockpit config cascade

Some cockpit properties are shared by a whole manufacturer or family (for example,
where the radio panel sits). They are not repeated in each aircraft. At load,
`core/aircraft-config.js` deep-merges four layers, each overriding only what it changes:

```
config/defaults.json
  → config/manufacturers/<manufacturer>.json     (airbus, boeing, embraer)
    → config/families/<family>.json               (none exist yet; optional)
      → aircraft JSON "cockpit" block              (none use it yet)
= S.aircraft.cockpitCfg
```

Objects merge; arrays and scalars replace. Missing layer files contribute nothing.
Today the cascade carries only `comPanel` placement.

### 3.4 Geometry: data-driven from real dimensions

Airliners are **data-driven**: their shape comes from real measurements, never from
placing parts by eye. The method (reference build: `a340`; also `a350`, `b737max9`,
`b777-300er`):

1. **Source.** The manufacturer's *airport-planning* drawings (published so airports can
   plan gates and taxiways) are measured in real millimetres.
2. **`dimensions` block.** Every measurement goes into the aircraft JSON in mm:
   `length`, `fuselageDiameter`, `noseTipToNoseGear`, `noseTipToMainGear`,
   `mainGearHalfTrack`, `mainGearStrutLength`, `noseTipToWingRoot`,
   `engineTopBelowWing`, … This block is the **source of truth**.
3. **Derived geometry.** The render fields (`nose`, `wing`, `geometry`, `gear`, `engine`,
   `bellyFairing`, …) are computed from `dimensions` at true scale. The outside view's
   world unit is the nautical mile, so 1 mm = 1/1,852,000 model units. Dependent parts
   are parametric: move the wing root and the engines, pylons and flap-track fairings
   follow; pylons are shaped to fit between nacelle and wing. The fuselage is a list of
   rings: `nose.noseRings` (or the rings sampled from the optional `nose.profile`, below), then the optional `geometry.tailRings` (every ring aft of
   the nose, same format; without it, five fixed rings stretched to `tailX`). With
   `tailRings` the fin and stabiliser roots sit on the measured fuselage.
   The optional `vstab` and `hstab` blocks give the fin's and the stabiliser's root and
   tip stations (LE, hinge, TE); `hstab` also its tip half-span and height, root height
   and thicknesses. Without them, tail-relative defaults.
   `hstab` and `vstab` may instead be in the station form the lifting-surface builder
   reads (`display/lifting-surface.js`, one builder for stabiliser, fin and wing in
   turn): `stations` root → tip — [{ y, le, te, z, t }] for the stabiliser, [{ z, le,
   te, t }] for the fin (span up z) — and `surfaces` [{ name, from, to, hinge: [f0,
   f1] }], each control surface a span range with a straight hinge through those chord
   fractions. The section is the symmetric NACA four-digit form; the root slides onto
   the measured fuselage (its side, its top); each control surface is its own piece,
   cut at the hinge, listed in `geo.anim.surfaces` (axis + vertices) and turned by
   `deflect()` in both renderers. The A350's elevator follows the pitch acceleration
   (the stabiliser trims, so it stands near neutral in steady flight), its rudder
   what the yaw model turns it by (pedals + trim + TAC, to `handling.rudderMaxDeg`).
   A station-form fin includes its dorsal fillet (no `dorsalFillet` block); `vtail`
   livery decals map onto its faces (`geo.finFaces`, the hinge's edge-on faces left
   out) and turn with the rudder — the A350's Swiss tail is one: the fin white, the red
   band and the cross as SVG in centimetres on a placement in the fin's plane; the
   outline anchors (b+8..11, up to the rudder's top) remain for the screen-drawn cross
   of the other fins, the livery's gap line follows `geo.rudderRim`. `scripts/glb-surface.mjs` measures the
   block from a GLB (`--vertical` for a fin): the span rows, and the hinge from the
   panel lines.
   `wing` may be in the station form too: `stations` [{ y, le, te, z, t, cant }] — z the
   chord line's height (the dihedral, station by station), `cant` the section's tilt
   about its chord line in degrees (+ tip up; the winglet's rows, 0 when left out).
   The A350's is measured (`glb-surface.mjs --wing`, the section rings in the file's
   order, so the winglet's turned sections and not the fairing pods). Its `surfaces`
   carry a `kind`: the ailerons (two, from the panel lines — the chordwise cuts that
   run to the trailing edge, one hinge fitted through both, so the neighbours share a
   station and each turns on its own) follow the roll rate, full travel
   (`handling.aileronMaxDeg`, 25°) at the aircraft's full rate (`handling.rollRate`):
   in a steady bank they stand near neutral. The flaps, the spoilers over them and
   the flap-track pods follow the mechanism data below. Slats come in their own
   step. The legacy wing's vertices stay as placeholders (their faces and
   edges are not drawn); the livery's winglet anchors move onto the winglet. Pylons,
   flap-track fairings, gear side-stays and wingtip lights read the measured planform
   through `display/wing-planform.js` (`wingPlanform(wing)`: `at(y)`, the underside
   along the chord, the last upright station as the tip, and the legacy fields the
   stations stand in for); a legacy wing gets null and keeps its own formulas.

   **Flap mechanisms as data.** A flap is a rigid body: at any flap position its pose
   is one turn plus one shift in the wing section's plane. The mechanisms differ only
   in how the shift follows the turn, so the code knows one driver (`flapPose(h, pos)`
   → turn about an axis + shift) and the data says which mechanism:

   | `motion.type` | the flap | e.g. |
   |---|---|---|
   | `hinge` (default) | turns about its own seam (`hinge`), as the ailerons | plain flaps |
   | `pivot` | turns about an axis outside it, below the wing: the shift follows from the turn | A350 adaptive dropped-hinge flaps; near-circular tracks |
   | `track` | slides along a straight track (`dir`, degrees to the chord, its `from` point riding on it); the angle scheduled apart | Fowler flaps on tracks |

   The data sits in three places:
   - **The flap table** (per stage, beside the aero the physics reads): `deg` the flap
     angle, `travel` the distance along a track (a fraction of the flap chord; track
     only), `droop` the spoilers' droop (where they droop). The drawing interpolates
     them at the smoothed `S.flapPos` (as the physics interpolates the aero) and only
     then applies the mechanism, so a pivoted flap moves on its true arc between
     stages. A flap may carry its own `deg` list over the table's (inboard and outboard
     flaps that differ).
   - **The flap surface** (`wing.surfaces`, `kind: flap`): `hinge` the visible seam (a
     plain flap's turning line); `chord` the whole flap, nose to trailing edge, as a
     fraction of the local chord (left out: only what is seen); `noseBehind` keeps the
     nose at least that fraction of the chord behind the spoiler hinge (inboard, where
     19 % would reach under the fixed wing, the flap is shortened); `motion` the
     mechanism — a pivot `{ ahead, below }` of the trailing edge in fractions of the
     local chord. The axis runs through the pivots at the flap's supports (the pods
     under it); with one support, through that pivot parallel to the seam. A pivot that
     would leave its pod is raised to a tenth of the pod's depth above its bottom
     (the hinge records it: `pivots[].clamped` — the A350's inboard one, by 7 cm).
   - **Spoilers and pods**: spoilers are surfaces `{ kind: spoiler, from, to, hinge, te }`
     — upper-skin panels over the flap's nose, numbered 1 … n root → tip, turned down by
     the stage's `droop`; without a bay they are not drawn. What stands them up is the
     aircraft's `spoilers` block (beside the `drag` the physics reads): `panels` lists
     which panels do each job — `ground`, `speedbrake`, `roll` — and `maxDeg` how far
     (`display/wing-planform.js` `spoilerUp`). Ground spoilers: the lever at FULL on the
     wheels, on the physics' 1.5 s ramp; speed brake: FULL in the air; roll: up on the
     wing rolling down past a tenth of the full roll rate (the ailerons' roll command),
     on the other wing taking away from the speed brake. The highest job wins; each
     panel is eased (`display/smooth.js`) and its angle comes off the droop. The A350's
     allocation (ground 1–8 at 50°, speed brake 2–7 at 35°, roll 3–8 at 35°) is a
     stand-in. The physics adds spoiler drag only on the ground: FULL in flight is drawn
     but does not slow the aircraft yet. A pod's back
     part moves as `aft: { split, follows: 'flap' }` (rigidly with the flap above it,
     from that fraction of its length; `split` left out: from the flap's pivot) or
     `aft: { split, ratio }` (hinged at the split, turning that share of the flap
     angle); no `aft`: a fixed pod. `scripts/glb-surface.mjs --wing` measures the flaps
     (the seam split where its sweep turns by more than 10°) and the spoilers (the
     chordwise cuts short of the trailing edge); chord, motion and stage values are
     added by hand.
     Nothing of a pod lies inside the wing (2026-12-25, the canvas's painter's order):
     the measured pods rise into the wing, so a pod vertex above the wing's underside
     (the planform's `lowerZ`, at rest, under the chord) comes down onto it; a face whose
     every vertex came down is left out (it lies on the underside), and so is a face that
     faces up with every vertex under the chord — the wing hides it from above and from
     below it faces away. The moving part is clipped at rest and moves with its flap.
     The flap bay's faces under the spoilers are drawn only when the bay opens (2026-12-27):
     the flap's surface from the spoilers' trailing edge round its nose to the cove's lip,
     the cove lip's upper side and edges, and each spoiler's underside lie 5–20 cm under
     the closed spoilers, and the canvas painted them over the spoilers. The builder lists
     them (`covered` [{ face, by, side, flap }] — for each, the spoiler panels whose closing
     covers it); the canvas leaves a face out while the flap is in and none of its panels
     stands up (> 0.5°). The geometry is unchanged: the WebGL view draws them all.
     The same rule holds for every hinged surface (ailerons, elevator, rudder; 2026-12-27):
     its nose, the rear spar before it, its end caps and the neighbour's faces they cover
     sit inside the section at neutral; the canvas painted the stabiliser's rear spar over
     the elevator from the chase view. They go into `covered` with the surface's name (`by`;
     `flap: true` marks the bay's, which the flap opens too) and are left out while that
     surface stands within 0.5° of neutral — for the spoilers how far they stand up, for the
     others the commanded deflection.

   The builder makes the flap a closed aerofoil from its nose to the trailing edge, cuts
   the wing back to a cove where the nose sits, and lays the spoiler panels over it. The
   physics reads only the aero. The A350 (two flaps a side, confirmed in photos):
   pivot motion, `chord` 0.19 (ICAS 2014, as cited — 19 % of the local chord; spoiler
   droop at most 12°), pivot 0.193 ahead / 0.089 below (one workable point, 1.40 m /
   0.65 m at 12.60 m — a model value, not Airbus data), stages 16/22/31° with droop
   2.5/5/9° (assumed: no published A350 values found). Multi-slotted flaps (a main flap
   and vanes) would add elements to the same flap, each posed relative to the main one.
   The optional `nose.profile` is the lofted nose: four curves along the fuselage, as the
   drawing's side and top views give them — crown `top`, keel `bot`, half-width `hw` and
   the height of the widest points `zw` (NM, at stations `vF` from the tip aft). The
   builder interpolates them (monotone cubic, in √distance from the tip) and samples
   `profile.rings` rings (default 12) of two half-ellipses each, dense at the tip; they
   replace `noseRings`, and the ring-index fields (`radomeRi`, `winFwdRi`, …) don't apply.
   `profile.windows` (the cockpit panes) and `profile.mask` (the dark surround) are
   polygons of corners [vF, t] — t the angle around the section in degrees, 0 at the top,
   90 at the widest point, 180 at the keel; right side, mirrored. The builder cuts the
   nose cells they touch into pieces of glass (colour 8), surround (5) and skin, mapped
   onto each cell's own facet: the windows are faces of the skin in any renderer, and
   `cockpitPanels` / `cockpitMask` (the overlay pass) are dropped.
   `scripts/glb-nose-profile.mjs` measures the profile and the panes from a DWG-derived
   GLB, ending where the tail rings take over.
   `geometry.cabinWindows` cuts the cabin windows into the fuselage skin the same way:
   `z` their centre height above the axis, `outline` the one shape all share (corners
   [fore, up] along the skin from the centre), `at` each window's vF — all NM. At each
   window the builder takes the tube's section there, so a window keeps its size where
   the fuselage narrows. The cut is the WebGL view's (`_buildWB(np, { cabinCuts: true })`):
   the canvas renderer keeps 2D decals, drawn at the spots the builder locates
   (`geo.cabinWin`: centre, half-length, half-height). `scripts/glb-cabin-windows.mjs`
   measures them from the GLB's window glass.
   `geometry.cabinDoors` has the same form plus `seam`, the width of the seam round the
   door (the outline is its outer edge): WebGL cuts the seam (colour 18) round a panel
   that keeps the skin's colour; the canvas draws its door decal at `geo.cabinDoor`. It
   replaces the old `doors` list of vF. `glb-cabin-windows.mjs --doors` measures them
   from the GLB's panel lines: tall seams, as tall as the door on the widest section.
   The gear (`gear` block) is drawn by the canvas itself, animated
   (`outside-gear-draw.js`); `outside-gear-mesh.js` builds the same gear, extended, as a
   mesh (vertices, faces, a colour per face) for the WebGL view. `scripts/glb-gear.mjs`
   measures its stations and wheel layout.
   `scripts/glb-fuselage-rings.mjs` measures both lists from a DWG-derived GLB.

   **The belly fairing is part of the fuselage (built 2026-12-25).** The canvas renderer
   has no depth buffer: it paints faces farthest first by their mean depth. Two surfaces
   that cross — a fairing shell laid over the fuselage, a pylon buried in a nacelle — get
   painted in the wrong order wherever they cross, and no sort key fixes that for every
   view. So the rule for parts that meet: nothing buried, nothing overlapping — one skin,
   or parts clipped to what they meet (the pylon is clipped to the nacelle and the wing's underside). The check is
   `display/sort-check.js` (the real frame, rasterized in painter's order and with a depth
   buffer; `checkViews` runs eight fixed views through `setOutsideView`). Without the sim:
   `drawAircraft(canvas, { pitch, roll, view })` (outside.js) draws the aircraft alone;
   `tools/aircraft-bench.html` sets the state it reads (pose, flaps, gear, spoilers) and checks
   every view at once; `tests/sort-order.test.mjs` draws each data-built airliner in Node
   (`tests/canvas-stub.mjs`: a context that does nothing — what is checked is the sorted face
   list) in the eight views — the A350 also landing and with ground spoilers — against the
   limits in `tests/sort-order.baseline.json`, and guards every aircraft's geometry by a hash.
   A meant change is recorded with `UPDATE_BASELINE=1 node --test tests/sort-order.test.mjs`.
   The sort check sees only the sorted faces; the passes painted after them (the livery
   decals, the windows, the fan faces, an old near-wing repaint) it can't. **Part colours**
   (`display/part-colours.js`, 2026-12-27) close that: every paint takes one flat colour
   per owner — a face its part, a late pass "pass on group" (`paintLate('livery vtail',
   'tail')`) — through a stand-in for the 2-D context, and `paintCheck` (sort-check.js)
   reads the final image back against the depth image: wrong where a pixel shows another
   part, a late pass's paint off its part, or nothing (a hole); antialiased edges are left
   out. On the bench: P (with M, the wrong pixels red). Browser only — Node's context
   paints nothing. First run (A350, view below): the wing repaint over the nacelle and
   pylon, the tail decal over the fuselage, and from the front quarter the far fan faces
   through the fuselage.
   **The livery decals go with their faces (2026-12-27).** A decal was already cut per
   skin face (clipped to the face's screen triangle, mapped by its own affine) but drawn
   after all faces, and a repaint of the near wing faces covered what bled over the wing —
   painting the wing over the engines. Now `collectDecals` (outside-livery.js) files each
   face's pieces under its index (the nose band, the livery decals, the registration;
   the bounding-box fallback too, face by face) and the canvas paints them right after
   their face: a decal takes its face's place in the painter's order. The repaint is gone.
   Livery paint off its part, five views (part colours): b737 428 527 → 0 px, a340 58 408
   → 100, a220 36 898 → 105 (both where the face under it is out of order), a350 and 777 0.
   **The fan blades go with the fan disc (2026-12-27).** With a nacelle profile the inlet
   is its own faces — the lip (metal), the dark duct, the fan's disc, the spinner
   (nacelle.js) — yet the 2-D inlet (a bore, a black strip, the blades, a silver lip ring)
   was still painted over everything after the faces, the far engine's fan through the
   fuselage. Now only the blades are drawn, filed under the disc's forward face
   (`fanDiscs` in the geometry; `collectFanFaces`, outside-engines-draw.js) like a decal;
   the ring, strip and bore are the geometry's. Aircraft without a profile keep the 2-D
   inlet. A350 front quarter below 0.31 % → 0.02 %, head-on 0.00 %.
   **The windows and doors go with their skin faces (2026-12-27).** The windows, doors,
   cheatline and overwing exits are small quads on the fuselage, drawn after the faces;
   the near wing hid them by a test of its own (a nearer wing face over the quad's
   centre). Now `collectWindows` (outside-livery.js) files each quad, clipped, under
   every visible face it overlaps on screen whose depth range takes in its centre, after
   that face's decals — so the glazing sits on the livery and what is nearer covers it;
   the wing test is gone. Cost on the bench: about 1.7 ms a frame (17.2 → 18.9 ms).
   The A350's winglet cross is a livery decal too (surface `winglet`, the tail's cross
   path, one upright placement on the winglet's flat upper part — both winglets, both
   faces); `livery.swissCross` (the late cross at fixed legacy vertices, which no longer
   fit the measured winglet) is off for it.
   **The gear doors' seams, measured and on the skin (2026-12-27).** `gear.doors` holds
   each door's edge as the DWG's side view draws it — `[x, z]` in the builder's frame,
   its ends on the belly line (`scripts/dwg-gear-doors.py`; the A350's nose doors, split
   at the step, and the main door's hat outline on the fairing). `_buildWB` puts the
   outline onto the skin once (`_gearDoorSeams`): a sample every 10 cm, at its station the
   outermost point of the skin's lower half at its height, both sides; each sample keeps
   the skin face it lies on, and the drawing's few centimetres of belly offset are spread
   along the outline from its ends. The canvas paints each piece with that face, clipped
   to it (`collectGearDoorSeams`, outside-gear-draw.js) — no screen-box guess: a face
   culled or behind another takes its seam with it. Closed doors are this outline only;
   the floating closed panels are gone for an aircraft with `gear.doors`. A door with
   `inboard` is one of a pair that doesn't meet under the keel: its edges stop at that
   distance from the centreline and its inboard edge runs along it (the A350's main
   doors, about a tyre diameter apart — from photos; the side view can't show it).
   **The open state (2026-12-27).** A bay's `leaves` divide it fore and aft (`to`, the x
   where a leaf ends; a joint seam there), each a door per side hinged on the drawn edge
   or the inboard line (`hinge`), and say only which kind of door it is: `open: 'moving'`
   (open while the gear moves, closed up and down) or `'down'` (open while the gear is
   out). The timing is one base sequence in code for every aircraft, the gear system's
   (`core/gear.js`: `leafOpen`, `legTravel`): the doors open over the first 10 % of the
   travel, the legs travel over the middle 80 % (they wait for the doors), the 'moving'
   doors close over the last 10 %, retraction backwards. The legs are down and locked at
   90 %: the gear-up landing rule (`core/crash.js`) reads the legs' travel. An aircraft
   without measured doors moves its legs over the whole travel, as before. The builder gives each leaf its
   skin panel as a grid, its hinge and the skin faces beneath it; while a leaf is open the
   gear pass turns the panel rigidly 90° (× the opening) about the hinge — fore and aft,
   parallel to the centreline, at the edge's median distance out — down and out, as
   real faces (part `gear doors`, both sides drawn), and the opening is painted dark with
   the skin faces beneath it, like the seams. The A350 (Markus, from photos): the nose's
   forward leaves 'moving', its rear doors 'down' (on the airframe, open while the gear
   is out); the main doors hinged inboard, 'moving'. A bay with leaves drops the old
   panels (the main bay keeps its old leg door until step 3). Cost within the bench's
   noise (±1 ms).
   A door hinged in the wing (`on: 'wing'`, `_wingDoor`): its hinge fore and aft at
   |y| = `hingeY` from `x[0]` to `x[1]`; closed it lies on the wing's lower skin inboard
   of the hinge, `depth` wide (seams on the wing faces, as on the fuselage); open it hangs
   below the hinge, splayed outboard of upright by the leaf's `splayDeg` — the leaf's turn
   (`angle`) is derived from closed to open, not a right angle (100° on the A350, the
   dihedral tilting the closed door). The A350's small door over the main leg's top
   (Markus, 2026-12-27; fore and aft from the AC doc's ground-clearance side view, hinge,
   depth and splay from a photo of F-WWCF), 'down'; checked against the photo. The big
   door is fixed to the main leg (`gear.doors[]` with `on: 'leg'`): its outline (x, z) in
   the plane |y| = `y`, with the gear down, carried rigidly by the leg's turn (`_legRot`,
   the gear pass) — no hinge or timing of its own; stowed, it closes the leg's opening.
   A real face (part 'gear doors'), drawn at every travel; the wing's bay cut skips it.
   It replaces the old strut door and `gear.main.door`. The A350's outline from the AC
   doc's side view (10-0-0 p30), its bottom raised as the F-WWCF photo shows it, 0.3 m
   outboard of the leg.
   The legs turn about their trunnions (their tops), rigid (`_swing`, the gear pass): the
   axle runs on a circle from down to the stowed direction over the legs' travel — the
   nose forward about a lateral axis, the mains inboard about a fore-aft one, the main
   wheels' axles tilting with the leg. The turn is data, `gear.nose.retractDeg` and
   `gear.main.retractDeg` (from straight down to stowed); without it, toward the old
   stowed points. The nose leg's top is its trunnion, `gear.nose.trunnionZ` (else on the
   fuselage circle). The A350's from the AC doc's retraction-pit page (2-9-1 p7): the
   nose tyre's sweeps are circles about the trunnion — 2.85 m below the axis, 0.15 m
   inside the keel, 2.37 m above the axle with weight on wheels (2.81 m fully extended),
   a turn of 111°; the mains' stowed axle (upright, the wheels stacked) about 3.2 m above
   the ground gives their turn. The main leg's top is its trunnion too,
   `gear.main.trunnionZ` (else the lower skin, `mainLegTopZ` in display/belly-fairing.js,
   which the gear mesh and the body's height on its wheels read as well): the depth is not
   on the page, but the stowed leg and its big door must lie inside the wing and fairing
   (the AC doc's back view), and 0.95 m below the axis makes trunnion → axle 4.08 m, the
   DWG's extended leg from the wing's underside to the bogie (4.10 m); the axle stays
   where it was. Its turn then 68°, the stowed axle 1.53 m out, 2.48 m below the axis.
   Before, the axle slid on a straight line and the leg shortened on the way.
   The DWG-derived GLB has the fairing as a shell over the full fuselage circle: its
   bottom lobe is right, but its side wall stops 1.4–2.7 m below the axis in a flat ledge
   back to the circle (up to 0.7 m wide) — it is not fitted to the fuselage. The builder
   takes only the lobe from the GLB and makes the join itself.
   `bellyFairing` in the station form (metres; x from the nose, z from the fuselage axis):

   ```json
   "bellyFairing": { "source": "…", "from": 20.5, "to": 41.5,
     "stations": [ { "x": 31.25, "keel": -3.64, "width": 3.01, "wallZ": -2.16, "n": 3.4 }, … ] }
   ```

   | Field | Meaning |
   |---|---|
   | `from`, `to` | where the plain fuselage is again, ahead and behind |
   | `keel` | the lowest point's height |
   | `width` | the widest half-width (on the A350 the fuselage's own, 3.0 m) |
   | `wallZ` | where the side turns vertical |
   | `n` | the lobe's super-ellipse exponent: \|y/width\|ⁿ + \|(z − wallZ)/(keel − wallZ)\|ⁿ = 1 below `wallZ` (2 round … 3.4 flat-bottomed) |

   **The blend (the builder's, not data).** From (`width`, `wallZ`) the side runs straight
   up (vertical tangent) to the fuselage point where the fuselage's half-width equals the
   wall's — the widest point if the wall is wider — and joins it with the fuselage's own
   tangent there (a cubic Hermite in y, z). Mid-fairing the wall and the fuselage are both
   3.0 m wide, so the side rises nearly straight into it; at the narrow ends the join comes
   lower (at 37.75 m, wall 2.55 m: about 1.6 m below the axis).
   **One skin.** Each station (and a plain ring at `from` and `to`) becomes a fuselage ring;
   at each of the tube's sides the ring takes the larger of the fuselage and the fairing,
   along the side's own direction from the ring's centre. The rings carry the fuselage's
   ellipse as before (the windows, doors and `_fusAt` read it); `_fusHalfW` (where the
   stabiliser and the wing root seat) takes the larger too: the lifting-surface builder's
   `seat` slides each root point along the wing onto it, so the A350's root — its data
   station at y 2.0 m — sits on the fairing wall at 2.8–3.0 m.
   **The wing root is cut out of the skin (2026-12-25).** Seated is not enough: a tube
   facet on the fairing wall runs from ~1.25 to ~2.9 m below the axis, and the root (~0.7
   to ~2.4 m below) passes through it, so part of the facet lies inside the wing and its
   mean depth often beats the wing face beside it. The root section as seated
   (`outline[].root` from `buildLiftingSurface`) becomes a region of `_cutSkinRegions` in
   (vF, angle from the top) with colour `CUT`: the pieces inside are left out, those above
   and below stay (a cell cut away whole keeps its slot as a zero-area face, so no index
   moves). The root never moves — the inner flap starts outboard of it (3.15 m). The
   fuselage/wing pairs went from 7–474 px per view to none. The legacy lobe (`fromX`/`toX`/`maxWidth`/`maxDepth`) stays
   for aircraft without stations; the A350 keeps those four numbers for the gear alone
   (`bodyLowerZ` in `display/belly-fairing.js`, shared by the gear's doors, mesh and
   height): outboard of the lobe they clamp to a height that stands in for the wing's
   underside, where the main gear really hangs — `docs/issues.md`.
   Sort check after it (wrong pixels, %, the eight views): 0.28→0.25, 0.74→0.36,
   0.57→0.27, 1.31→0.17, 0.64→0.27, 2.49→0.43, 1.78→1.06, 0.68→0.71; no fuselage/fairing
   pairs left.
   `scripts/glb-belly-fairing.mjs` measures the stations: sections every 0.25 m of the
   fuselage mesh, the shell outside the plain ellipse (by 3 %), `wallZ` and `n` fitted
   together (a running median over ±0.5 m — a vertical wall holds `wallZ` loosely), the
   stations interpolation needs kept (3 cm). A350: 23 stations, 20.75 → 41.25 m; lobe fit
   1–3.5 cm mid-fairing, 5–11 cm at the tapered back.
   Cost, measured before building (25 plain rings in the running canvas, interleaved):
   +0.3–0.6 ms of the aircraft's 5.4–6.8 ms build + sort + fill, ~+8 %.

**Where the derivation runs.** It runs when the aircraft file is authored, not at load
time. `scripts/rescale-aircraft.py <id> --write` (or a calculation when building an
aircraft) writes the derived values into the render fields. The renderer
(`display/outside*.js`) reads those fields. Of `dimensions`, it reads only
`windowsBetweenDoor1and2` directly. Two consequences:

- After editing `dimensions`, re-derive the render fields; the model doesn't change
  until you do.
- `dimensions` and the derived fields can drift apart if one is edited by hand. Checked
  2026-10-11: `a340` and `a350` agree exactly (length, nose-gear and main-gear stations).

**The physics reads `dimensions` directly, never the render fields.** `core/airframe.js`
turns a few measurements into metres and arms (x aft of the nose tip, y right of the
centreline), and returns `null` for what an aircraft hasn't measured:

| Function | From `dimensions` (mm) | Gives |
|---|---|---|
| `nominalCg(ac)` | `noseTipToNoseGear`, `noseTipToMainGear`; `balance.noseGearLoadShare` (default 0.08) | the CG, that share of the wheelbase ahead of the main gear — nominal until weight and balance (`issues.md`) |
| `engineY(ac)` | `engineCenterlineToAircraftCenterline` (twins) | each engine's lateral position, ENG 1 left |
| `vstab(ac)` | `vstabRootChord`, `vstabTipChord`, `vstabHeight`, `noseTipToVstabRootLE`, `noseTipToVstabTipLE`; `vstabRudderRootChord`, `vstabRudderTopChord`, `vstabRudderTopHeight` | the vertical tail (fin + rudder as one trapezoid): area, sweep, aspect ratio, MAC, the quarter-MAC station and its arm from the CG; the rudder's area and chord ratios |

`core/yaw.js` builds the yaw axis on these (`yawModel(ac)`, null without a measured tail):
fin lift slope from its aspect ratio and half-chord sweep (Helmbold/DATCOM, ×1.55 for the
end plates), rudder effectiveness from its chord share (flap theory, reduced for large
deflection), the fuselage's destabilising moment (DATCOM), the fin's stall (its angle — sideslip plus the rudder's share — linear to 25°, then the side force falls away: below V_MC there is no balance and the yaw diverges), Izz from mass, span and length
(Roskam), a dead engine's windmilling drag on the nacelle's frontal area, and a rudder
limiter (full travel up to `handling.rudderLimitKt`, then the moment held). Each estimate
is a named constant at the top of the module. The physics calls it in the flight branch:
the heading stays the nose, the aircraft moves along heading + β. On the ground
(`groundYawStep`) the tyres hold the nose to what the nosewheel steers — the tiller as
before, plus the pedals (`handling.pedalSteerDeg`, capped by the tyres' grip) — up to the
nosewheel's side-friction limit (`performance.muSide` × its load × the wheelbase);
beyond it the aircraft pivots on the main gear, β stays 0 on the wheels. Every slip indicator — the
PFD's slip/skid index, the warbirds' balls — reads `ballDeflection(S.latAccel)`. An aircraft with
`handling.tac` (the 777) gets thrust asymmetry compensation: `tacRudder()` commands the
rudder that cancels the thrust moment (above 10 % asymmetry and 80 kt, not reversed), lagged,
added to the pedals and trim in `S.tacRudder` — not to the nosewheel; the overhead's
THRUST ASYM COMP switch (`S.tacOff`) turns it off. With symmetric thrust and
no rudder it gives exactly nothing, so aircraft and flights without an asymmetry are
unchanged; V_MC is not a parameter, it follows from the engine's thrust (the 777 with the GE90-115B's — `engines/ge90-115b.json`, ~415 kN at 125 kt: wings level and full rudder it departs below ~121 kt; `vmcQ()`, the zero-sideslip formula, ~138 kt; at the former 380 kN 116 and ~132 kt).

Measured so far: the 777-300ER (DWG × 500.7, cross-checked against Boeing's ACAP
D6-58329-2 Rev G; the sources in the fields' notes). The A340 has its tail under the same
`vstab…` names but no root leading edge or engine positions yet.

**Planned:** derive the geometry at load time from `dimensions` instead, with shape
stored as proportions, so the two can't drift. See `issues.md` → *Aircraft geometry is
derived when authored — derive it at load time*.

Older aircraft (narrow-bodies not yet rebuilt, props, warbirds) still carry hand-authored
geometry, scaled to true size per aircraft. Rolling the method out to every airliner is
pending.

### 3.5 Fields present but not read, and overloaded fields

- **Not read by any code:** `model`, `era`, `landSurfaces`, `ambient`, `gearRuggedness`,
  `raCallouts`, `crewCallouts`, `externalSensor`, `_status`.
- **`engine` is one object on every aircraft:** `{type, count, model, description, …}`.
  `count` is required; `model` and `description` are documentation. Rockets and robots
  have no `engine` (their engines live in `performance.stages`).
- **`panel` is shared across manufacturers:** the Boeings use `"airbus"` (the shared
  glass renderer).

---

## 4. World Reference Data

Missions name places by ICAO code, runway and stand (§2). The facts behind those
names (where a runway threshold is, which taxiways connect, where gate B7 points, which
VOR is nearby) come from real-world sources. They come in two layers: **bundled** data,
pre-built into JS modules and shipped with the repo, and **live** data, fetched from
web services while the sim runs.

### 4.1 Bundled data (built offline)

Python scripts in `scripts/` download public data, keep only what the missions need,
and write a plain ES module under `data/`. The sim imports these like any other
module. There's no database and no build step at load.

| Module | Exports | Source (licence) | Builder | Read by |
|---|---|---|---|---|
| `runways-data.js` | `RUNWAYS` (thresholds, width, surface, per-end designators, lighting), `AIRPORTS` (tier, name, elevation) | OurAirports (public domain) | `build-runways.py` | `core/mission-start.js`, `core/route.js`, `display/terrain.js`, `map.js`, `com.js`, `index.html` |
| `navdata.js` | `NAVAIDS`, `AIRPORT_FREQS` | OurAirports | `build-navdata.py` | `display/map.js`, `index.html` |
| `navaids-data.js` | `VORS` | OurAirports | `build-navaids.py` | `display/pfd_instruments.js` (dynamic import) |
| `airways-data.js` | `AIRWAYS` (graph edges), `FIXES` | X-Plane nav data, cycle 2012.08 (GPL v3) | `build-airways.py` | `core/airway-graph.js` |
| `procedures-data-xp.js` | `PROCEDURES` (SIDs, STARs, approaches as legs with constraints) | X-Plane CIFP (Navigraph/Jeppesen, **proprietary**) — **gitignored**, built locally | `build-cifp.py` | `core/route.js`, `index.html` (both dynamic import, optional) |
| `taxi-data.js` | `TAXI_WAYS` | OpenStreetMap (ODbL) via Overpass | `build-taxi.py` | `core/taxi-graph.js`, `display/terrain.js`, `index.html` |
| `stands-data.js` | `STANDS` (position, heading, ref), `BRIDGE_COVERAGE` | OSM | `build-stands.py` | `core/mission-start.js`, `display/stands-util.js`, `terrain.js`, `index.html` |
| `terminals-data.js` | `TERMINALS`, `APRONS` (footprints) | OSM | `build-terminals.py` | `display/terrain.js`, `index.html` |
| `satellites-data.js` | `SATELLITES` (round satellite terminals) | OSM | `build-satellites.py` | `display/terrain.js` |
| `towers-data.js` | `TOWERS` | OSM | `build-towers.py` | `display/terrain.js` |
| `windsocks-data.js` | `WINDSOCKS` | **hand-maintained** (where OSM has none) | — | `display/terrain.js` |
| `coastlines.js` | `COAST` (~5°, the space-mission map), `SPACE_SITES`; `COAST_50M` (the briefing charts) | hand-maintained; `COAST_50M` Natural Earth 1:50m (public domain) | `build-coastlines.py` (`COAST_50M` only) | `display/map.js` (`COAST`), `index.html` (`COAST_50M`) |

Two raster textures in `assets/` are bundled the same way: `terrain-color.jpg`
(Blue Marble land colour, `display/terrain-color.js`) and `night-lights.png` (VIIRS
night glow, `display/night-lights.js`).

**Scope.** Builders slice their source down to the **airports referenced in
`missions/*.json`** (departure and arrival ICAO), and the airways to the mission
city-pairs. Adding a mission at a new airport therefore means re-running the builders.
The airways: each pair's corridor (±110 nm around the great circle) is widened in 50 nm
steps until its airways connect the two airports (`build-airways.py` prints the widened
pairs); `tests/airways.test.mjs` fails for a pair without a path, and `core/route.js`
warns in the console when a route's airway part is missing or far from its SID / STAR.
The steps, in order, are in [creating-missions.md → Adding a new airport or city pair](creating-missions.md#4-adding-a-new-airport-or-city-pair).
Generated modules carry their source and builder in a header comment and are never
edited by hand.

**Graphs on top.** Two `core/` modules turn edge lists into routable graphs at load:
`airway-graph.js` (en-route airways → `core/route.js`) and `taxi-graph.js`
(taxiways → taxi routes and ATC taxi clearances).

### 4.2 Live data (fetched at run time)

| Service | What | Used by | Without it |
|---|---|---|---|
| Mapbox `terrain-rgb` tiles | Terrain elevation (DEM) | `core/elevation.js` — one tile cache for physics, the EGPWS look-ahead, the ND terrain and `display/terrain.js` | Needs a token in `localStorage.mapboxToken`; without one, elevation lookups return `null` |
| Mapbox Streets v8 tiles | Water polygons | `display/terrain.js` | same token |
| Overpass API (OSM) | Aeroway detail around the aircraft (runways, taxiways, aprons, holding points, windsocks) and major roads for night lighting | `display/terrain.js` | retried with back-off; scenery is thinner |
| ArcGIS World Topo tiles | Map background | `display/map.js` | no background |
| aviationweather.gov (direct, then via corsproxy.io) | METAR | `core/mission.js` | mission `weather.fallback`; never fetched in test mode |
| OpenSky Network, adsb.fi (via corsproxy.io) | Live flights | `core/liveflight.js` | live-flight feature unavailable |

### 4.3 Layering notes

`core/` imports nothing from `display/` (checked by `tests/elevation.test.mjs`).
Reference data shared by both layers lives in `data/`; terrain elevation is a
`core/` module (`elevation.js`) that the renderer imports, not the other way round.

---

## 5. Cockpit Panel Specs

The last piece of the data layer describes **what the cockpit panels show**. There are
two paths, split by what the cockpit is made of:

| Path | For | Renderer | Data |
|---|---|---|---|
| **Glass** — screens | the airliners (Airbus, Boeing, E190), the C172's G1000; the DR400 (round gauges + GTN — the open mixed case) | `display/panel_renderer.js` | `panels/<spec>.json` layouts + `panels/styles/` (§5.1) |
| **Analog** — round gauges | the Bf 109, MiG-15bis, F4U, Tu-95, An-225, Avro 504, DC-8 | `display/analog_panel.js` | `panel`, `panelStyle` in the aircraft file (§5.2) |

The Velis EPSI (`display/velis_epsi.js`) is a third, hand-drawn path; the vehicle
displays (rockets, robots) are chosen by `vehicleType`. Every aircraft has a `panel`;
there is no fallback display (`tests/data-schema.test.mjs`).

### 5.1 The glass path

Glass airliner screens and GA panels are not coded per aircraft. They are composed from
JSON and drawn by one renderer, `display/panel_renderer.js`. Full reference:
[panel-system.md](panel-system.md).

```
aircraft/<id>.json          "panel": "airbus"                 → style  panels/styles/airbus.json
                            "displays": [{spec, screen, pages}] → specs  panels/airbus-pfd.json, …
panels/<spec>.json          layout: rows → columns → widget + config   (sizes as fractions)
display/panel_renderer.js   _WIDGETS registry: widget name → draw function
```

| Layer | Files | Role |
|---|---|---|
| Spec | `panels/airbus-pfd`, `airbus-nd`, `airbus-ecam`, `e190-pfd`, `e190-nd`, `g1000`, `dr400` | Layout: which widget sits where, with what config |
| Style | `panels/styles/airbus`, `e190`, `g1000`, `dr400` | Colours and font per cockpit family |
| Widgets | `display/panel_renderer.js` (`_WIDGETS`), drawing from `display/pfd_instruments.js` and `display/g1000.js` | 9 glass widgets, 12 GA widgets |

**What is data and what is code.** A new airliner or GA aircraft that fits the
existing widgets needs only JSON: `panel`, `displays`, and if necessary a new spec or
style. A new kind of instrument needs a new widget (code).

Two loading details matter. Specs and styles are **fetched on first render** of an
aircraft and cached by aircraft id, not loaded by `loadMission()`; the screen stays
blank until they arrive. The style is chosen by the aircraft's `panel`, not by the
spec's own `style` field.

### 5.2 The analog path

One module, `display/analog_panel.js` (`renderAnalogPanel(canvas, style)`), draws the
round gauges of every analog aircraft — `panel: "analog"`, with the aircraft's `panelStyle`
(`luftwaffe`: Bf 109; `usn` (black faces, °C): F4U, DC-8; `soviet`: An-225; `soviet-1956`: Tu-95, MiG-15bis; `wood`: Avro 504).

```
aircraft/<id>.json          "panel": "analog", "panelStyle": "soviet",
                            "analogPanel": { "groups": [{ "name", "rows": [[{ "id", "size" }…]…] | "perEngine" }] }
display/analog_panel.js     STYLES[style] → P (palette), L (labels), units (metric | imperial),
                            sky / ground, woodGrain, frost
                            INSTRUMENTS[id] → read (the sim value) + draw per unit system
display/panel_flow.js       the groups → positions, per view
```

**The style is the look; the data is the content.** The style sets the palette, the labels, the
unit system (metric / imperial) and the face colours, by era and airframe — D-FEML's black faces,
the early Tu-95's matte black panels, the US Navy's black faces in °C. The aircraft data says
what is there, grouped and in order — not where: `analogPanel.groups` (checked by
`core/schema/aircraft.js`; the ids in `core/vocab.js` `INSTRUMENT`), each group the real panel's
part (D-FEML's upper and lower panel, the MiG's left and centre panel, the F4U's main and right
panel), its rows the source's rows read left to right, top to bottom; an engine group
(`perEngine`) repeats per engine (one column per engine, one row per quantity — the Tu-95, the
An-225, the DC-8). Each entry: `id`, `size` (a size class: L, S, XS, T — relative, from the
pictures), optional `scale` (in the instrument's own unit: the ends, figure and tick spacing, how
far round and from where, a 0 mark, large and small figures, arcs and limit lines — the
instrument's painted markings, never derived from `envelope`), `variant` (a build of the
instrument), `unconfirmed` (with the reason), and per kind `below` (a lamp's threshold) or
`tank` (a fuel gauge on one tank). `absent` lists what the type did not have, `decorative`
the real instruments left out because nothing in the sim could drive them — each with its reason.

**Every drawn instrument reads a sim value.** The registry (`INSTRUMENTS`) says what each
instrument shows: `read(i, entry)` takes the value from the sim — `i` the engine, `entry` the
panel entry, so a build can ask for more (the КУС-1200 the true airspeed) — and the draw
functions only draw what they are given (`tests/analog-registry.test.mjs`). Values the sim does
not model yet are stand-ins in `core/engine-gauges.js`, per engine, each marked with what
replaces it (`STAND_INS` → the registry's `simple`): oil, fuel and manifold pressure, the
generator, the propeller pitch, the Avro's tank pressure, a gas temperature for the turbines.
Where the engine model has the value (a turbofan's N1, EGT and oil pressure; the rpm of every
engine; a turbojet's fuel flow), the panel reads that. Air data — true airspeed, Mach, the height
above the ground — comes from `core/airdata.js`.

**The kinds and builds.** Besides the classic dials: a generic scale-driven gauge (`_drawGauge` —
an arc across the top gets a low pivot), two-needle and three-in-one dials (D-FEML's fuel / oil
pressure, the MiG's ЭМИ-3, the F4U's engine gauge), clock faces, lamps with plates and lamp
units, the oil pulsator, the bubble level, and per instrument its builds (`variant`): the compass
card, bubble, gyro or remote (with a course setter); the altimeter standard, km window, ВД-15 or
three-pointer (the pressure window in mm Hg or in. Hg); the airspeed КУС-1200 or two-turn; the
horizon АГК-47Б or Sperry AN 5736-1; the clock АЧХО or 24-hour; the rpm one-and-a-half-turn; the
variometer ВАР-75 or ±6 000 ft/min; the gear lamps of D-FEML or the MiG. A new look is a build of
an existing instrument when it shows the same value, a new instrument when it shows another.

**The flowing layout** (`display/panel_flow.js`, pure arithmetic, `tests/panel-flow.test.mjs`)
places the groups for the view, by the rules decided in the mockup (2026-11-09): the order inside
a group is kept and a group stays together; the groups sit side by side or stacked, the size
ratios kept and the whole scaled to fit; the **panel view** keeps the source's rows always; the
**combined view** (a strip under the outside view) takes the arrangement with the largest dials,
the own rows if they reach 85 % of that; the engine grid is fixed; a large dial is at most 200 CSS
px, the panel centred — in the panel view clear of the map and the mission title.

**The sources** (`sources/*-panel-notes.md`, local): a photo of the aircraft where there is one
(D-FEML, the Avro G-EBHB, the USAF Museum's MiG-15bis 2015357), the manuals (the F4U's
AN 01-45HA-2), museum panoramas, read dial by dial; secondary sources (a simulator's cockpit, a
replica) marked as such. Every aircraft draws its own sourced set except the DC-8 (a stand-in —
docs/issues.md, "The DC-8's analog panel is a stand-in").

The mockups (local): `docs/mockups/analog-panel-config.html` (the layout rules), `docs/mockups/analog-instrument-kinds.html` (the instrument lab).

### 5.3 Cockpit zones

The slide-in **cockpit zones** (overhead, pedestal, consoles, centre) are configured
by the aircraft's `views` list and per-zone token lists (`left`, `right`,
`pedestal`), not by `panels/` specs.

### 5.4 Instruments, controls and mixed panels (built 2026-11-11 … 13)

The plan and its record are in `issues.md` (*Instruments, controls and mixed panels —
the plan*; its last part, the MiG's air-start ignition, is open). The design in brief:

- **Three things, three owners.** *Instruments* show a value — they read, never write
  (the analog registry's rule, §5.2). *Commands* change the aircraft — named, with an
  argument, owned by the module that owns the state; the rules (squat lock, guards,
  spring-loaded positions) live once, in the command. One command registry in `core/`
  (not the key map's actions): the keys, the clicks, the joystick and the hub call it. *Controls* are
  what you click — one definition (kind, positions, what it reads, which command it
  sends) with two looks, canvas or HTML.
- **Two gestures, the FCU's:** click to press; drag (or the wheel) to turn or move,
  Shift for the coarse step. A rotary switch with detents sweeps on a click — end to end
  and back, a spring-loaded end counting as reached; no control wraps around, and the wheel
  is for free-turning knobs only.
- **Knobs sit on instruments but are controls:** the instrument draws them, the panel
  registers their click area (one canvas click-area registry), the command does the rest.
- **A mixed panel** (the C172, the DR400, the Velis) is the glass path's fixed layout
  holding screens, round instruments from the analog registry (`drawInstrument()` →
  the widget `analog`) and controls (the widget `control`).

---

## 6. State and the Main Loop

This is the base of the simulation layer. Everything in `core/` and `display/` shares
one state object and runs inside one frame loop.

### 6.1 `S`: the shared state (`core/state.js`)

`S` is one plain, mutable JavaScript object, exported from `core/state.js` and
imported by almost every module. It holds about 150 top-level fields. The defaults in
`state.js` are the full inventory, with a comment per field:

| Group | Examples |
|---|---|
| Flight state | `lat`, `lon`, `alt` (ft, true MSL), `spd` (kt), `hdg`, `pitch`, `roll`, `vs`, `wow`, `time` |
| Targets / commands | `altT`, `spdT`, `hdgT`, `pitchT`, `rollT`, `vsT` — the `T` suffix means *commanded*, the value without it is *actual*; the power lever `lever` (derived from `engines[i].lever`, §9.2) |
| Automation | `ap`, `athr`, `navManaged`, `altManaged`, `spdManaged`, `autobrake`, `baroSet`, `baroStd` |
| Engine & systems | `engineState`, `enginePower`, `n1`, `oilTempC`, `coolantTemp`, `fuelLeft`, `fuelRight`, `switches`, `lights`, `warnings`, … |
| Vehicle-specific | `rocket*`, `dragon*`, `starship*`, `armJoints`, `dogJoints`, … |
| Cockpit & UI | `cockpitView`, `ecamPage`, `comPanelVisible` |
| Session | `role`, `paused`, `warpFactor`, `roomId`, `emergLog` |
| Loaded data | `aircraft` (full JSON + `cockpitCfg`), `mission` (full JSON), `metar` |

**Writing.** `setState(patch)` is `Object.assign(S, patch)`. It's a shallow merge,
with no validation, no change notification and no history. Readers see a change on
their next read, and the loop reads everything every frame. Consequences:

- A nested object must be replaced whole: `setState({ lights: { ...S.lights, nav: true } })`.
- `setState` is the convention (about 250 calls), but direct assignment also occurs
  (about 50, mostly `display/outside.js`, see 6.5). Nothing enforces the difference.
- The comment at the top of `state.js` says only `physics.js`, `input.js` and
  `mission.js` write. That is out of date: systems, crew, failures, the shell and
  interactive cockpit displays all write.

**Not everything is in `S`.** Many modules keep private module-level state (fired
ATC entries in `crew.js`, active ramps in `failures.js`, caches in renderers).
`loadMission()` clears it through the reset registry: each module registers its
`reset*()` with `onMissionReset()` (§2.2). Not every module does yet — crew, the robot
arm, the cislunar view and others are still reset by hand in the shell.

### 6.2 The frame loop (`core/loop.js`)

`startLoop(renderers, { manualClock })` starts one `requestAnimationFrame` loop. Each
frame:

```
dt = time since last frame, capped at 0.1 s
(nothing at all while suspended — see below)
1. input        tickGamepad(), tickHIL()
2. simulation   tickSim(dt) — skipped while S.paused, and always in test mode
     tickControls(dt)                held keys; roll/steer spring back when released
     tickFailures(warpDt)
     tickFuel(dt), tickBattery(dt), tickElectrical(dt), tickHydraulics(dt), tickFuelSystem(dt)
     tickElevation(), tickTaxi(), tickFlightPlan()
     vehicle physics, chosen per frame (§3.1):
        rocket      → tickRocket + tickBooster   (time warp, fixed steps; see below)
        robot-arm   → nothing (kinematics live in the display)
        otherwise   → tickThrust(warpDt)         thrust command: A/THR or lever → S.n1Cmd (core/thrust.js)
                      tickEngine(warpDt)         N1 spool + start/shutdown lifecycle (core/engine.js)
                      tickPhysics(warpDt)
     tickCrew(prevAlt, S.alt)        ATC script, callouts, GPWS
     tickTelemetry(warpDt), bbTick(dt)
     drop the time warp when S.warpTarget is reached
3. renderers    every function in the list, every frame (also while paused)
```

- **Mission time.** `S.time` is advanced inside `tickPhysics()` and `tickRocket()`. Robots
  don't advance it.
- **Time warp exists only for rockets** (`warpFactor` 1/10/100/1000). Below 1 s of sim
  time per frame, the rocket steps once with the frame's `dt`. At or above it, an
  accumulator steps in fixed `PHYS_DT = 1.0 s` increments, so the trajectory doesn't
  depend on the warp setting. Systems (fuel, electrical, …) always tick with the
  unwarped `dt`.
- **Frame-rate dependence.** All tickers take `dt`, so the simulation is meant to be
  frame-rate independent. Places that apply a change per frame instead of per second
  are bugs (see `issues.md`).
- **One step for everyone.** `tickSim(dt)` is exported: the frame loop calls it once per
  frame, the test API's `simStep` calls it n times (§6.4).
- **Suspended between missions.** `suspendLoop()` stops ticks and renders while the
  mission selector is up (leaving a mission, §14.2); the next `startLoop()` resumes.

### 6.3 The renderer list

`index.html` passes about 30 closures to `startLoop()`. Despite the name, they're
"everything else that runs each frame":

- **drawing:** the main panel dispatch ([panel-system.md](panel-system.md)),
  cockpit zones, outside view (`tickOutside`), kneeboard, mission clock, map, cislunar
  and earthrise views;
- **non-drawing work:** `tickSound()`, `checkCrash()`, `checkDebrief()`,
  `_trackApproach()`, METAR and panel text updates, camera automation.

The order of the list is the order of execution. There's no separate update and
draw phase for these.

### 6.4 Test stepping

In test mode (`?test=1`), `index.html` exposes `window.simStep(n, dt)`,
`simGetState()`, `simSetState()` and `simLoad()` ([testing.md](testing.md)).

- **`simStep(n, dt)` is `tickSim(dt)` n times** — the same step the game runs, including
  the systems and the rocket fixed-step accumulator (a `dt` of 10 s is ten 1 s rocket
  steps).
- **`simStep` is the only clock.** The loop starts with `manualClock: true`: frames
  still render (screenshots work), but never call `tickSim`.
- **Turbulence is seeded.** Simulation code draws from `random()` in `core/random.js`;
  `init()` calls `seedRandom(1)` on every mission load in test mode, so a run repeats
  to the last digit. Players get `Math.random`.
- **No recorders.** Telemetry and the black box aren't started in test mode: no test
  reads them, and both grow with sim time (a rocket spec runs to t ≈ 330 000 s).
- **Strict data.** A mission or aircraft that doesn't match its schema fails the load
  (`setStrictData(true)`); players only get a console warning (§2.6).

### 6.5 Observations

- **The outside view borrows `S`.** To draw the terrain from the camera's position,
  `display/outside.js` saves the aircraft pose, writes the camera pose into
  `S.lat/lon/alt/hdg/pitch/roll`, calls `renderTerrain()`, and restores the pose (38
  such writes). This works because JavaScript is single-threaded. But an exception
  between write and restore would leave the camera pose in the flight state, and the
  terrain renderer can only take its viewpoint from `S`.

Tracked in `issues.md` (*The outside view borrows the flight state for its camera*).

---

## 7. Aircraft Physics (`core/physics.js`)

`tickPhysics(dt)` simulates every winged aircraft, once per frame (§6.2). It reads `S`
and the aircraft JSON, calls the modules below in a fixed order, and ends in a single
`setState()` with the new state. Each piece is a function of explicit inputs that returns
its result (most of them pure, `S` passed in as `st`); `tickPhysics` decides the order and
writes. Rockets (`core/rocket.js`) have their own ticker and are described separately.

The split from one 680-line function (2026-12-13/14, `2008ceb` … `8ab4afd`) was
behaviour-preserving, held by `tests/physics-fingerprint.spec.js` (eleven flights compared
bit for bit — `testing.md` → *Physics fingerprints*); the pure parts have unit tests
(`tests/ground-ref`, `ils`, `autopilot`, `crash`, `cooling` `.test.mjs`).

### 7.1 One tick, in order

```
guards        no aircraft / paused / crashed / no envelope / no manualControl → return
ground        fieldElevation()     ground-ref.js   the NEARER airport's field elevation
ILS           ilsStep()            ils.js          LOC/GS deviation from the arrival threshold; capture
vacate        vacateCheck()        taxi.js         off the landing runway at taxi speed → S.vacated
wind          windNow()            wind.js         the mission's weather (manual / live METAR / fallback)
model         flightModelStep()    flightmodel.js  (7.2) — inside, in order:
                thrustNow()                          engine shares, thrust available, TAC, reverser
                flap ramp                            ~9 s per stage (its state reset per mission)
                autopilotStep()    autopilot.js      the AP's bank and pitch (null = the stick's)
                attitudeStep()                       roll / pitch toward the targets, the nose gear
                aero()             forces.js         lift, drag (+ windmilling, yaw.js)
                groundRollStep() | airStep()         on the wheels | in the air
                weight on wheels, touchdown VS
FMA           fmaFor()             fma.js          glass airliners only
turbulence                                         vertical buffeting (seeded random)
position      deadReckon()         flightmodel.js  flight path (+ the wind in the air) → lat/lon, GS
contact       contactCheck()       crash.js        the contact rules → events; the first crash → crashed, return
systems       coolantStep()        cooling.js      coolant / CHT heat balance (the oil is each engine's, engine.js)
              reverserAuto()       thrust.js       reverser auto-deploy / stow
              spoilersAuto()       flaps.js        ground spoilers on touchdown, retract on thrust
              gearAnimStep()       gear.js         gear travel (12 s)
pushback      pushbackStep()       pushback.js     the tug's pose overrides the position
write         one setState() — includes S.time += dt; the levers to idle on a turbofan's touchdown
```

Each module owns its piece: the systems' automatics sit with the owners of their
controls (the gear lever's `gear.js`, the speed brake's `flaps.js`, the thrust levers'
`thrust.js`), so a command and its automatic live together.

### 7.2 The force-based model (`manualControl: true`)

All flyable aircraft use this. It's a **point-mass model in wind axes**: forces act on
the centre of mass; attitude isn't produced by moments.

- **Atmosphere:** the day's air, from `core/airdata.js` (the one atmosphere the physics,
  the engines, the cooling and the instruments read): the weather's surface temperature
  at its station's elevation as a deviation from ISA held at every altitude, the pressure
  from the QNH; ISA exactly without weather. Dynamic pressure uses IAS at sea-level
  density, so the lift at an IAS doesn't change; the density sets TAS (groundspeed, turn
  rate — a hot day runs a longer takeoff for the same VR), the thrust and the Mach.
- **Attitude:** pitch and roll follow a target (the stick `pitchT`/`rollT`, or the
  autopilot) through a PD controller with first-order rate lag, capped by
  `handling.rollRate/pitchRate/maxBank/maxPitch` (defaults 30 / 5 °/s — the jets have none yet, see issues);
  the rates carry from frame to frame (`S.rollRate`, `S.pitchRate`). There's no moment-of-inertia
  model.
- **Aerodynamics:** `CL = CL_0 + CL_alpha·α`, capped at `CL_max`, with α = θ − γ — the pitch
  above the flight path (γ from the vertical speed and the true airspeed; 0 on the ground). Drag is `CD_0` plus induced, gear, propeller-damage,
  cooling-flap and spoiler drag (spoilers only where the aircraft has `spoilers` — the same
  field gates SPD BRK on the pedestal and the `S` key). Flap coefficients ramp over ~9 s per stage. Ground
  effect cuts induced drag and adds up to ~4 % lift within one wingspan.
- **Thrust:** summed over the engines (`S.engines`), each running engine contributing its
  share of the thrust available. Turbofans `(N1/100)^1.8` × the thrust available at full lever
  from `core/engine-thrust.js` — the engine's file (`engines/<model>.json`, merged at load by
  `core/engine-catalog.js` into `aircraft.engineSpec`): with sourced values the rated thrust
  and flat rating (EASA TCDS), Bartel & Young's lapse with Mach below M 0.2 and Poll &
  Schumann's thrust from the turbine entry temperature above M 0.4, blended between; without
  its own file the generic one, `thrustMax · ρ/ρ₀` (the sim's model before the catalogue).
  The trim and the fuel flow read the same. A turbofan's power acts through its N1
  (`core/engine.js` caps N1 by the power available; a failed engine's fan runs down).
  The others use their power lever (`S.lever`, §9.2), linear — thrust = lever × the engine's
  power (the real curve comes with manifold pressure and rpm). An engine that isn't running gives nothing. The shares are
  averaged so that identical engines give exactly the one-engine value.
- **In flight:** speed from longitudinal forces; flight-path angle from
  `(L − W·cos γ)/(m·v)` and the trim — its damping is in the lift (α = θ − γ: a path below
  the attitude's raises α and bends it back). Nothing is added outside the force balance: at
  `CL_max` a stall mushes down by the forces; only the nose drop is scripted (a stand-in — issues,
  *Stall handling*). The trim — the attitude and thrust for level flight, the best glide — solves
  the same balance (`core/trim.js`). Turn rate from bank (coordinated). The Avro's
  rotary engine adds gyroscopic coupling.
- **On the ground:** a separate branch with thrust, drag, rolling/static friction,
  brakes and reverse thrust changing the **speed over the ground** (`S.gs`, carried from frame to
  frame, derived again from the IAS when something else set the speed); the IAS follows from it
  plus the wind along the nose, through the day's air — standing in a 15 kt headwind it reads 15,
  a headwind shortens the run and the rollout; a crosswind doesn't drift the wheels (until
  2026-12-13 the IAS itself was integrated and the wind did nothing on the ground). The friction and the
  brakes act on the wheels' load, W − L — the ground spoilers' lift dump makes the brakes work. The thrust
  reverser (auto-out above 60 kt) turns each running engine's N1 thrust into net reverse as its doors travel
  (× −`netReverseFraction`, the engine catalogue's `reverser` — the core's forward exhaust included). `S.gs` is also
  the ground speed in the air (dead reckoning) — the ND's GS. The branch has
  brakes (park brake, manual, autobrake levels with spool-in), and reverse thrust. Nose-wheel
  steering turns in proportion to speed. Weight on wheels latches on landing.
  The nose stays down below VR (`core/takeoff-perf.js`): computed from the lift for the transport
  category, so the aircraft lifts off where the lift at ~10° pitch carries the weight (VLOF = VR + 10).
  The nose gear: on the wheels the attitude never goes below the ground attitude (0°) — above VR
  the pilot can only rotate up about the main gear; after a nose-low touchdown it is brought up.
- **Autopilot** (`core/autopilot.js`, `autopilotStep()`): engaged in flight, it only produces targets.
  - **Lateral:** a bank command toward the localizer, LNAV (`core/lnav.js`) or the
    heading bug.
  - **Vertical:** altitude → vertical speed → flight-path angle → pitch, with a trim
    angle of attack derived from the lift needed. Altitude comes from VNAV
    (`core/vnav.js`) or the FCU; selected V/S and glideslope tracking with flare are
    handled here too.
  - The autopilot flies through the same attitude controller as the stick.
  - Its state between ticks (the eased V/S command, the V/S reference altitude) is its own,
    reset per mission; the V/S mode's altitude capture comes back as a patch (`vsSelected: false`).

The model's parts in `core/flightmodel.js`: `thrustNow()` (thrust, TAC), `attitudeStep()`,
`groundRollStep()` and `airStep()` (the two branches above), `deadReckon()` (the position);
`flightModelStep()` calls them. The forces are `core/forces.js`'s, shared with the takeoff
calculation (`core/takeoff-distance.js`); the yaw axis is `core/yaw.js`'s.

### 7.3 The kinematic model — removed

Until 2026-12-13 an aircraft without `manualControl` converged its altitude, speed,
heading, pitch and roll on the autopilot targets at fixed rates, no forces. Nothing
reached it (the `dc8` stub, the only aircraft without `manualControl`, has no
`envelope`), so it went; every aircraft flies the force-based model, with or without
the autopilot.

### 7.4 Ground and terrain

- **"Ground" is the field elevation of the nearer airport** (`fieldElevation()`, `core/ground-ref.js`), a flat plane at
  `departure.elevation` or `arrival.elevation`, whichever threshold is closer. Takeoff,
  landing, weight on wheels and the autopilot's ground logic all use it.
- **Real terrain only enters as a crash check.** Each sim tick, `core/elevation.js`
  writes the DEM elevation under the aircraft into `S.terrainElevFt` (whether or not
  the outside view is drawing). Physics
  declares CFIT when the aircraft is below it, but only where terrain is more than
  100 ft above the field. The EGPWS (`core/crew.js`) and the black box read the same
  value. Without a Mapbox token (§4.2) it stays `null`, and there is no CFIT and no
  EGPWS.

### 7.5 Crash conditions

| Condition | Threshold |
|---|---|
| Hard landing | vertical speed below −800 fpm at the moment of touchdown |
| Gear-up landing | touchdown with a retractable gear not down and locked (`gearAnim` < 1 — up, or still travelling); a fixed gear never |
| Tail strike | on the wheels, the pitch above the type's `contactLimits.tailStrikeDeg` (main gear compressed, one value per type, with its source) — **damage**, once; a type without a value isn't checked (the 777-300ER: 8.8°) |
| Runway excursion | on the wheels, more than 5 m off the paved surface (`pavementAt()`, `core/ground-ref.js`): above 60 kt over the ground a **crash**; leaving it (or touching down off it) at 15 kt or more **damage**, once. Unknown more than 2 km from the airport's pavement (an off-airport landing) or without runway data — no check |
| Overspeed | above the sourced limit: `envelope.vne` (a propeller aircraft) or `vmo` at the altitude (a jet — one value or a schedule by altitude, `vmoAt()` in `core/limits.js`) × 1.15, or Mach above `envelope.mmo` + 0.07; an aircraft without a sourced limit has no overspeed crash (`maxSpd` is no limit) |
| Terrain | below `S.terrainElevFt` (where that is > field + 100 ft) |

The rules are `CONTACT_RULES` in `core/crash.js`, a list — each `{ rule, severity, check }`,
the severity `'crash'` or `'damage'`, or `null` where the check names it (the excursion, by
the speed). `contactCheck(ac, before, after)` is pure: it returns every event that fired this
tick, in the rules' order, as `{ rule, severity, reason, log }`. `tickPhysics` computes the
inputs (the paved surface, `S.pavementOffM`), appends each damage event to `S.damage` and the
black box, and acts on the first crash: it sets `S.crashed` (physics stops) and
`crashReason`, stops the engines and logs to the black box. Damage has no effect on the
flight yet. A new contact case is one more entry in the list. `checkCrash()` in `index.html`
shows the screen. The contacts not covered yet (nacelle / wingtip strikes) and the plan
for them — rules returning events with a severity, limits as data, damage the ground roll
reads — are in `issues.md` → *Contact without consequence*.

### 7.6 Known model issues

Tracked in `issues.md` → *Flight model*: the stall is not modelled (the lift doesn't fall
past `CL_max`, no warning, no laws — *Stall handling*), turbulence applied per frame instead
of per second, and the jets' roll and pitch rates (the defaults).

---

## 8. Rocket and Robot Physics

The other vehicle kinds, chosen by the loop from `vehicleType` (§3.1, §6.2). Rockets
write into `S` like the aircraft model, reusing the aircraft fields with different
meanings; robots have no physics ticker.

### 8.1 Rockets (`core/rocket.js`)

`tickRocket(dt)` (about 1,500 lines with helpers) runs a mission through three regimes,
switching on flags in `S`:

```
pad hold       S.time < aircraft.ignitionTime → sit on the pad (countdown);
               after ignition, hold until thrust > weight
powered ascent point mass in a vertical plane over a spherical Earth
               (2D: altitude + downrange along a fixed heading → lat/lon)
               until SECO (S.rocketSECO)
orbit / coast  at SECO the state is converted once to a 3D Cartesian vector (S.orbitVec)
               and integrated with velocity Verlet: Earth + Moon point-mass gravity;
               scheduled burns, separations and reentry act on that vector
```

**Ascent.**
- **Stages** come from `performance.stages[]` (wet mass, thrust, burn time, engine
  count). Thrust, fuel flow, staging and coast gaps all work from them.
- **Atmosphere and gravity:** an extended atmosphere up to low orbit (`rhoAtAlt`) and
  inverse-square gravity.
- **Drag:** from `Cd` and `area`.
- **Limits:** a centrifugal term, a G-limit that throttles thrust (`gLimit`), and a
  G-triggered centre-engine cutoff (CECO).
- **Guidance:** a programmed flight-path angle over time (`performance.fpaProfile`,
  interpolated). Two exceptions on the last stage: `orbitTargetSECO` steers and
  cuts off for a target orbit (`mission.targetOrbitKm`), and `velocityGateSECO`
  cuts at a velocity.
- **Engine failures:** `mission.engineFailures` takes engines out.

**State conventions for rockets.** `S.pitch` is the **flight-path angle** (90° = up),
not attitude. `S.spd` is total velocity in knots. Rocket-specific state uses `rocket*`,
`dragon*`, `starship*` and `booster` fields, all initialised in `loadMission()` (§2.2).

**Orbit and beyond: mission-scheduled events.** Times and ΔVs come from the mission
file (§2.3); the ticker applies them as impulsive burns on `S.orbitVec`:

| Event | Mission fields | Effect |
|---|---|---|
| Dragon separation | `dragonSepT` | Dragon and Stage 2 propagate separately (`S.s2Vec`) |
| TLI | `tliT`, `tliDv`, `tliDuration` | prograde burn toward the Moon |
| Mid-course corrections | `mcc1T`, `mcc2T`, `mcc4T` | solved, not scripted: a Newton solve aims at the Moon's sphere of influence, then a bisection sets periapsis (~113 km) |
| S-IVB separation, LM docking | `sivbSepT`, `hasLM` | |
| LOI / TEI / PC+2 | `loiT`, `loiDv`, `teiT`, `teiDv`, `pc2T`, `pc2Dv`, `noLOI`, `moonRefAngle` | Moon-relative burns; LOI can trigger on SOI entry |
| Deorbit, reentry | `deorbitT`, `deorbitDv`, `reentryGuidance` | Dragon: blunt-body drag, blackout, drogues 5.5 km, mains 1.8 km, splashdown; Starship: bank-angle guided reentry |
| System failures | `failures[]` entries without `trigger` | warnings + master alarm (Apollo 13) |

**Time warp.** Rockets are the only vehicles with warp (§6.2). The ticker lowers the
warp itself before events (e.g. near the Moon, before TEI, before LM docking) and
stops it at splashdown.

### 8.2 Booster recovery (`tickBooster`)

After stage separation, `S.booster` holds a second, independent vehicle. It's stepped
by `tickBooster(dt)` alongside the upper stage, through a phase state machine:

```
flip → boostback → coast → entry → glide → landing → landed
```

The booster returns to the launch site (RTLS) or flies to a droneship downrange
(`performance.recovery.asds`, no boostback). It uses its own vertical-plane
integration, with guidance derived and validated in `tools/booster-descent-sim.mjs`.

### 8.3 Robots

`robot-arm` and `robot-dog` vehicles have no physics ticker. Joint kinematics live in
their displays (`display/robot_arm.js`, `display/yertle_quadruped.js`), driven by
`S.armJoints` / `S.dogJoints`.

### 8.4 Modelling notes

- **The Earth doesn't rotate.** No rotation rate appears in the model: the launch gets
  no eastward velocity from the Earth, and the orbit vector is converted to lat/lon as
  if the Earth were fixed. Ground tracks therefore don't shift westward from orbit to
  orbit. (The sun position in `display/terrain.js` advances on its own.)
- **Known issues:** ascent at 1 s steps (and so in time warp), CRS-1 suborbital,
  the `inspiration5` orbit. See `issues.md` → *Rockets*.

---

## 9. Aircraft Systems

Systems tick every frame between input and physics (§6.2). Each is a small module
with `reset*()` (registered with `onMissionReset()`, run by `loadMission()`) and
`tick*(dt)`. Each applies only to
aircraft that declare the matching data.

### 9.1 Overview

| Module | Applies to | State it owns | Effect on the simulation |
|---|---|---|---|
| `core/fuel.js` | aircraft with `tanks` (Bf 109, F4U, C172, DR400) | `fuelLeft`, `fuelRight`, `fuelSelector`, `fuelShutoff`, `fuelStarveT`; `warnings.LOW_FUEL/FUEL_SHUTOFF` | burn = the engines' fuel flow (`S.engines[i].ff`, from the rpm, which follows the lever — `fuelBurn` l/h at full rpm, `fuelBurn · (rpm/maxRpm)^2.2` below; `core/engine.js`); empty selected tank or shutoff → 4 s run-down → engine off |
| `core/battery.js` | aircraft with `battery` (Velis Electro) | `batteryCharge` (%) | drain ∝ `enginePower` (`powerDrawKw`, `capacityKwh`); empty → the `battery` power factor 0 |
| `core/electrical.js` | turbofans | the controls by element (`S.elecCtl`, `S.elecCharge` — through `elecSwitch` / `elecIdgDisconnect` / `elecBusTie`); a generic solver over the aircraft's electrical layout (`aircraft.electrical`: sources with a driver — engine and backup generators, APU, ground power, batteries, the RAT —, buses with feeds in priority order and ties, loads; layouts in the data: `a340`, `b777-300er` (sources: Andrade & Tenning, IEEE AES Magazine 1992; Boeing B777 Systems Summary [Electrical]); others the default from the engine count — the A340's structure): `S.elec = { sources, buses }` (with `fedBy`), the single fields derived from it (`acBus11` …, `engGenOn`, `acBusPowered`, `essentialBusPowered` …) | **display only** (ECAM, overhead, pedestal) — the sim reads `acBusPowered` (ENG MASTER start, electric hydraulic pumps) and `essentialBusPowered` (APU start) |
| `core/hydraulics.js` | turbofans | the pump switches by pump (`S.hydCtl`, through `hydPump`); a generic solver over the aircraft's hydraulic layout (`aircraft.hydraulics`: systems with a nominal pressure and pumps — `edp` on its engine's core, `acmp` on an electrical bus, `adp` on bleed air, `rat` once deployed; roles `primary` / `demand` (AUTO: runs when the primaries deliver nothing) / `standby`; layouts in the data: `a340` (source: AAIB report 4/2000), `b777-300er` (L / C / R — source: FAA-H-8083-31B ch. 12); others the default from the engine count — the old hard-coded structure; a system's `loPsi` sets its LO caution): `S.hyd = { systems }` with each system's pressure and running pumps (no single fields — the displays read `hydView()`); `hydView()` — each system's pressure and each pump's state, labelled — for the HYD page (`drawHydPage`), the ECAM status line and the `HYD … LO` cautions | **display only** (ECAM, PFD, overhead) |
| `core/fuel-system.js` | turbofans | the fuel switches by element (`S.fuelCtl`, through `fuelPump` / `fuelValve`); a generic solver over the aircraft's fuel layout (`aircraft.fuelSystem`: tanks with a usable capacity in kg, pumps in a tank feeding a side — `main`, or `override`, the centre tank's, feeding first —, the engines by side, crossfeed valves, a default load; without a layout the default — wing tanks and a centre tank, 30 % of the mass, loaded at 60 %): each engine draws its fuel flow (`S.engines[i].ff`) — `S.fuelSys = { tanks, pumps, valves, feeds, suction, fob }`; `fuelView()` for the FUEL page (`drawFuelPage`, the glass's lower ECAM ELEC → HYD → FUEL) and `fuelCautions()` (pump LO PR, LO LEVEL, IMBALANCE — its own `FUEL_…` keys in `S.warnings`) | **display only** — no starvation, no mass or CG change; light aircraft keep `core/fuel.js` |
| `core/engine.js` | every aircraft with an `engine`; the APU on aircraft with an `apu` | `engineState`, `engineStartT`, `engineStopT`, `enginePower`, `engineFactors`, `n1`; `apuMasterOn`, `apuState`, `apuStartT`, `apuRunning`, `apuFireArmed` | the start and shutdown lifecycle on sim time, power, the N1 spool (§9.2); the APU |
| `core/failures.js` | all (by mission) | scripted failures (§2.5); carb ice (`carbIceLevel`); coolant leak → seize | the `failure`, `ice` and `seizure` power factors; a seized engine stops (`engineQuit()`) |
| `core/cooling.js` | aircraft with `cooling` | `coolantTemp` | heat balance (`coolantStep()`, called by the physics each tick — §7.1); `failures.js` seizes the engine at `cooling.critical` |

Light-aircraft switches (`masterBat`, `masterAlt`, `avionicsOn`, `magnetos`, `lights`;
the Velis `switches`) are plain fields in `S`, toggled by the cockpit. They aren't a
system model. COM power is decided per panel type in `core/crew.js` (§2.4).

### 9.2 The engines: one entry per engine

`S.engines[]` holds **one entry per engine** (`engine.count`): `{ state, startT, stopT,
n1, core, egt, ff, oil, factors, power }`. A turbofan's `core` (N2, or N3 with `engine.spools: 3`) runs
from `engine.coreIdle` (default 60 %) at idle N1 to 100 %, leads the fan, follows a start
profile scaled to `startTime` (starter to ~25 %, light-off, idle), and windmills in flight
when the engine makes no power (fan ~22 % at 250 kt, core about half; no thrust). Its EGT
(`egtIdle` 400 → `egtTakeoff` 850 °C along N1, the start peak `egtStart` 650 °C at light-off,
cooling to the outside air), fuel flow (`ffMax · (N1/100)^2.2`, less in thin air; `ffMax`
defaults to the per-engine thrust × ~0.3 lb/lbf/h) and oil pressure (`80 · (core/100)^1.5`
psi) are first-order curves from that state — display and warning values, not read by physics. The commands take an engine index (0-based) — ENG MASTER *i*, a
failure on one engine — or act on all engines when it is absent (`E`, `Q`, the light
aircraft). What must tell the engines apart reads the array: the thrust (§7.2), the
generators and pumps, the engine displays, the rpm (each engine's own lever). Everything else reads **single values derived
from the array** on every change — the highest state (running > starting > shutdown >
off), the largest N1, power and lever. The test API's `simSetState` carries single-field writes
into every engine (`adoptEngineFields`).

| Field | Meaning | Written by |
|---|---|---|
| `engines` | one entry per engine — the source of the fields below | `core/engine.js` only (the initial value through `initialEngine()` in `mission.js`'s load `setState`) |
| `engineState` | `off` → `starting` → `running` (→ `shutdown`), derived from `engines` | `core/engine.js` |
| `engineStartT` / `engineStopT` | s of sim time since the start / the shutdown began | `core/engine.js` |
| `enginePower` | 0–1 power available (scales thrust): the lifecycle's share (off 0, starting 0.01, running and shutdown 1) × the product of `engineFactors` | `core/engine.js` only |
| `engineFactors` | `{failure, ice, seizure, battery, crash}`, each 0–1, owned by its cause (`failures.js`, `battery.js`, `physics.js`) | through `setEngineFactor()` in `core/engine.js`; reset at mission load |
| `n1` | turbofan fan speed % — each engine spooled toward its `n1Cmd[i]` (`core/thrust.js`: the A/THR, the same for all; manual thrust, each engine's own lever) | `core/engine.js` |
| `engines[i].condition` | the engine's character — no two engines read alike, a single one not quite as the book: `wear` (0 new … 1 tired: EGT +20 °C, fuel flow +3 %, oil +4 °C, oil pressure −6 % at full wear — the true values, the warnings see them; not yet the power) and `tol`, each gauge's tolerance (N1 ±0.35 %, core ±0.5 %, EGT ±6 °C, fuel flow ±1 %, oil ±1.5 °C / ±2 %) — the reading only: every display reads `engineReading(i, q)`. Stand-in sizes (the engine catalogue later). Drawn at the mission load from a generator seeded with the mission and the aircraft (`engineCondition`) — the same mission, the same engines; a test's new engine is neutral. It replaced the E/WD's display-only offsets | `core/engine.js` only |
| `engines[i].oil` | the engine's oil pressure, psi — every engine type, computed in one place (`_oilPsi` in `core/engine.js`): the pump × a cold-oil factor × a starvation factor (both 1 until the oil system). The pump: a turbofan's on its gearbox (`80 · (core/100)^1.5`); a piston's or turboprop's by its own rpm — the bottom of `engine.oil.pressurePsi.normal` at idle rpm, the top at full rpm (the C172S: 50 … 90 psi from its POH), else a generic 1.5 … 7.5 kg/cm²; below idle with the rpm. None on the electric motor or a total-loss system (`engine.oil.system` — the Avro). The oil dials read it (`core/engine-gauges.js` `oilPressure(i)`) | `core/engine.js` only |
| `oilTempC` | the warmest engine's oil temperature, °C, derived from `engines[i].oilTemp` — each engine's own, lagged in `tickEngine`: running toward 40 °C at idle → 115 °C at full power (its lever; a turbofan its N1), 3 min; stopped toward the outside air (the cooling model's), 10 min; 75 °C at an airborne start, the outside air on the ground. The oil dials read their engine; the R-2800's start reads its engine's. No oil on the electric motor | `core/engine.js` only |
| `lever` | the power lever 0 idle … 1 full, derived from `engines[i].lever` — set by the `throttle` command (all engines, or `{ lever, engine }`); every key, click, the joystick and the hub go through it. Read through `throttleFrac()` (the thrust, heat, sound, rpm, the lever displays); a turbofan's thrust lever too — its N1 in manual thrust follows each engine's own lever (one retarded alone stays at idle), its detents (`thrustProfiles`) are lever positions, and its heat input follows N1 (the A/THR moves N1, not the lever). At a start in the air the lever (and a turbofan's N1) is the trim's — the thrust for level flight at the start's speed, altitude and configuration (`levelTrim()`, `core/trim.js`) | `core/engine.js` only |

Consequences:
- **Each engine runs on its own.** ENG MASTER *i* starts and stops engine *i*; a failure
  can name its engine; each generator and engine-driven pump runs off its own engine's core
  (online from 90 % of core idle — so at idle on the runway, not when windmilling);
  the ECAM/E/WD engine displays read `S.engines` and show a failed engine (running, power
  below 1) in amber with FAIL, and the engine's core speed, EGT and fuel flow. Low oil pressure is each engine's own alert
  (`core/engine.js`, published through `core/alerts.js`): `ENGn_OIL_PRESS` on a multi-engine
  aircraft, `OIL_PRESS` on a single engine — below the engine's own minimum (`engine.oil`), else
  13 psi on a turbofan, half the idle pressure on the others; the ECAM names it "ENG n OIL LO PR"
  (`alertText`); a failed engine → MASTER WARN; one shut down with its master off is inhibited,
  as on the ECAM. The system
  layouts per aircraft are in §9.1.
- **Power is composed from causes.** A failure ramp and carb ice multiply instead of
  overwriting each other; a restart doesn't heal a partial failure; an engine that is off
  makes no power (and burns no fuel). A turbofan's oil alert counts only while it runs, as
  the ECAM inhibits it while an engine is off or starting; on any other engine the light is on
  with the engine stopped (the C172's switch: below 20 psi). None on the Avro (total-loss) or
  the Velis.

**The lifecycle (`core/engine.js`).** One owner, on sim time, so it pauses with the sim
and steps with `simStep`, and needs no audio:

| Call | From | Effect |
|---|---|---|
| `startEngine(i?)` | `E` (not on airliners), magnetos START, ENG MASTER *i* | `off` → `starting` (turbofan: also from `shutdown`; not with the fuel shutoff closed, a seized engine, or an electric starter with BAT off — then the key springs back from START) |
| `tickEngine(dt)` | the frame loop | `starting` → `running` after `engine.startTime` s (turbofan: or once N1 reaches idle); `shutdown` → `off` after `engine.stopTime` s (turbofan: once N1 < 0.5 %); the electric motor follows MASTER + BATT EN + PWR EN |
| `stopEngine(i?)` | `Q` (all), magnetos OFF, ENG MASTER *i* off, fire handle | → `shutdown` (turbofan: the stopped engines' ENG MASTERs go to OFF — they are the fuel cutoff) |
| `engineMaster(i, on)` | ENG MASTER switch on the pedestal | owns `engMasters` (reset at mission load: one per engine, ON when the engines run): ON with ENG MODE IGN/START starts (no AC power → drops back to OFF), in NORM it only latches; OFF stops engine *i* |
| `engineQuit(i?)` | fuel starvation, a seized engine | → `off` at once |
| `setEngineFactor(cause, v, i?)` | failures (per engine), carb ice, seizure, battery, crash | one cause's factor on engine *i* or all; the power and — on a turbofan — the reachable N1 follow (`idle + (100 − idle) · power`, 0 = flamed out) |

**The APU** is an engine of its own in `core/engine.js`: `apuMaster(on)`, `apuStart()`
(MASTER on and battery power on the essential bus) and `apuFire()` from the overhead;
`starting` → `running` after `apu.startTime` s of sim time (the APU start-up recording's
length). `electrical.js` reads `apuState` for the APU GEN; `sound.js` follows it (start-up,
idle drone, fade-out).

`engine.startTime` is the length of the start-up recording `sound.js` plays for the
engine (`tests/engine.test.mjs` keeps them equal); an engine without one has no start
sequence and just runs. `sound.js` follows the state: the recording on `starting`, the
hand-off to the running engine sound on `running`, the run-down on `shutdown`.

### 9.3 Observations

- **Airliner systems are a display model.** Bus, hydraulic and fuel states are computed
  carefully, but they barely reach the simulation: electrical power gates the engine and
  APU starts and runs the electric hydraulic and fuel pumps; the hydraulic pressures and
  the fuel quantities reach only the displays and cautions. Gear, flaps, brakes, flight
  controls and the COM radio work with all buses and hydraulics dead. This is intentional
  for now: the systems are modelled for the cockpit first, and coupling them is future work.
- **Own layouts on few aircraft.** Hydraulics: the A340 and the 777; the other turbofans
  use the default GREEN/BLUE/YELLOW (the 737 has A/B/standby, the E190 systems 1/2/3).
  Fuel: the 777; the other turbofans use the default wing and centre tanks.
- **Two different "battery" concepts.** `battery.js` is the Velis propulsion battery;
  airliner batteries are `bat1..3` inside `electrical.js`.
- **Two fuel models.** `fuel.js` (the four light aircraft and warbirds) reaches the
  engine: an empty tank stops it. `fuel-system.js` (turbofans) only counts: the tanks
  fall with each engine's fuel flow, but an empty tank doesn't stop an engine, and the
  burn doesn't change the mass or the CG.
- **`BURN_DEFAULTS` in `fuel.js`** is keyed partly by engine types no aircraft uses
  (`lycoming-o320`, `r-2800`); all four fuel aircraft set `fuelBurn` explicitly.

All of these, plus the engine points in 9.2, are tracked in `issues.md` → *Engine and
systems*.

---

## 10. Navigation and Automation

Everything that decides *where to go* and *what the automation commands*. It builds on
the world data (§4) and feeds the autopilot (`core/autopilot.js`, called inside the flight model — §7.2). (Browser URLs and
history are a different topic: [url-routing.md](url-routing.md).)

### 10.1 The flight plan: `core/route.js` and `core/flightplan.js`

`buildFullRoute(dep, arr)` assembles the gate-to-gate route from the mission's
`departure` / `arrival`:

```
departure runway
  → SID       for the runway; pinned by departure.sid, else the one minimising
              (flown SID distance + distance to the STAR entry)
  → airways   Dijkstra over the airway graph, SID exit → STAR entry (core/airway-graph.js)
  → STAR      pinned by arrival.star, else the entry nearest the departure
  → approach  legs for arrival.runway, plus the missed approach
  → arrival runway
= { legs: [{lat, lon, id, seg, alt, spd}], distNm, sid, star, appr, missed }
```

SIDs, STARs and approaches come from the optional CIFP bundle (§4.1). Without it the
route falls back to airport → airways → airport. Altitude and speed constraints
travel on each leg (`altParse` / `spdParse` read them).

**One plan, owned by `core/flightplan.js`.** It publishes `S.flightPlan`: the
`buildFullRoute()` result, the `dep` / `arr` it was built from, and `activeIdx` (the
waypoint LNAV flies to). The module is the only caller of `buildFullRoute()`.

| When | What |
|---|---|
| Mission load (`onMissionReset`) | built from the mission's `departure` / `arrival`. `activeIdx`: on the ground, 1 (the first fix); airborne (a mid-route or approach start), the end of the leg being flown — `legAt()`: along the leg or ≤ 5 nm before it, ≤ 15 nm off its line, best score of distance off + heading difference (30° ≈ 10 nm); off every leg, the nearest fix ahead |
| Tick (`tickFlightPlan()`) | rebuilt when the lazy CIFP import lands, or when the mission's `departure` / `arrival` change |
| `setActiveLeg(i)` | the LNAV sequencer moves the active waypoint |
| `setArrivalRunway(rwy)` | amendment: rebuilt from the amended inputs (STAR and approach follow the runway); the active waypoint is kept if the new plan has it, else picked as on load. The mission itself isn't changed; the next mission load drops amendments |

| Consumer | Reads |
|---|---|
| LNAV (`core/lnav.js`) | `S.flightPlan.legs`, `activeIdx` (and moves it) |
| VNAV, managed speed | `lnavActive()` → the plan's legs and `activeIdx` |
| ND map (`display/pfd_instruments.js`) | `S.flightPlan`, every frame |
| MCDU F-PLN page (`display/pedestal.js`) | `S.flightPlan`; re-renders when the legs change (rebuild or amendment), not on sequencing |
| Briefing charts, nav log and the Departure block's SID (`index.html`) | `planFor(dep, arr)`: the same route for a mission that isn't loaded yet (one-entry cache) |

The kneeboard's approach page reads the procedures directly (`approachLegs()`) for the
missed-approach text.

### 10.2 Managed guidance

The autopilot (§7.2) has a selected and a managed source per axis:

| Axis | Selected | Managed (`S.*Managed`) | Module |
|---|---|---|---|
| Lateral | `hdgT` (heading bug) | `navManaged` → LNAV: heading to the active waypoint; sequences when the fix is passed or within a speed-based turn lead (`S.flightPlan.activeIdx`) | `core/lnav.js` |
| Vertical | `altT` (FCU altitude), V/S | `altManaged` → VNAV: a ~3° geometric descent path built backward from the runway through the altitude constraints, giving TOD and a predicted altitude per fix, never above the flight's cruise level (`flightCruise()`); never below the cleared `altT` (pull the altitude down to start the descent) | `core/vnav.js` |
| Speed | `spdT` (kt), or `machT` when `spdMach` — the FCU's SPD/MACH pushbutton switches the selected target's unit, converted at the present altitude (only the pilot switches — no changeover by itself in selected speed); the A/THR holds the Mach's IAS (`selectedSpeedKt()`, `core/autopilot.js`), its mode MACH; the PFD shows the Mach under the speed tape above M .50 | `spdManaged` → interpolates `envelope.spdProfile` by height above the destination, bounded by the IAS of the flight's cruise Mach (the mission's `cruise.mach`, else `envelope.cruiseMach` — `flightCruise()`) at the altitude (`iasOfMach`, `core/airdata.js`) — the crossover: 250 kt below FL100, the profile's IAS above, the cruise Mach from where they meet; binds upcoming speed constraints within a look-ahead; turbofans only. The A/THR's FMA mode is MACH while the cruise Mach binds, else SPEED | `core/managed-speed.js` |
| Thrust | lever | A/THR speed loop within the lever detent's N1 ceiling → `n1Cmd`; the engine spools N1 to it | `core/thrust.js` (`tickThrust`), `core/engine.js` |

Priority on the lateral axis: localizer (once captured) > LNAV > heading bug. On the
vertical axis: glideslope (once captured) > selected V/S > VNAV / FCU altitude.

The control laws are `autopilotStep()` in `core/autopilot.js`: each tick, engaged in flight,
it returns the bank and the pitch the attitude controller flies (§7.2). The same module owns
the FCU's targets and their commands (`fcuSpeed`, `fcuHeading`, `fcuAltitude`, `fcuVs`, their
pushes, `autopilot`, `autothrust` — folded in from `core/fcu.js` on 2026-12-14).

### 10.3 Flight mode annunciation: `core/fma.js`

`physics.js` calls the FMA every tick (`fmaFor()`, which assembles its inputs). A shared phase model (`parked`, `takeoff`,
`climb`, `cruise`, `descent`, `approach`, from weight on wheels, N1, vertical speed,
altitude vs target, gear) is translated into each manufacturer's words:
`computeAirbusFMA()` (5 columns) or `computeBoeingFMA()` (3 fields), chosen by
`manufacturer`. The glass PFDs draw it (the `fma` widget, `pfd_instruments.js`); the
other panels have no mode annunciator.

### 10.4 Ground navigation

| Piece | Module | What |
|---|---|---|
| Taxi graph | `core/taxi-graph.js` | Builds a graph from bundled OSM taxiways (`TAXI_WAYS`), or fetches them live from Overpass for airports not bundled. Stand lead-in lines are stitched on as edges. Dijkstra gives a route; collapsing edges by `ref` gives the clearance text ("T5, A, A5"). |
| Taxi route + clearance | `core/taxi.js` | Owns the active route, ticked with the sim (map open or not). Departure: stand → departure runway. Arrival: vacate point → assigned gate (`S.arrivalGate`), routed when Ground clears the taxi-in (`clearTaxiIn()`), published once `S.taxiCleared` is set. Recomputed after 80 m of movement or a new goal. Publishes `S.taxiRoute` and `S.taxiClearance` (`via` = the route's taxiway sequence). |
| Taxi display and phrasing | `display/map.js`, `display/com.js` | The map draws `S.taxiRoute` as the green line; com.js phrases `S.taxiClearance` and assigns the arrival gate from `arrival.dock`. |
| Runway vacate | `core/taxi.js` (`vacateCheck()`, called by the physics each tick) | Latches `S.vacated` once the aircraft is slow and clear of the runway edge, which unlocks the taxi-in request. |
| Pushback | `core/pushback.js` | A main-gear path from the stand backwards onto the taxiway (straight back, then a fillet arc), derived from `S.taxiRoute`; `pushbackStep()` (called by the physics each tick) overrides the pose while the push runs, on sim time. |

### 10.5 Observations

None open (2026-10-13): the flight-plan and LNAV entries are closed.

---

## 11. Crew, ATC, Radio and Sound

Everything you hear. Three modules: `core/crew.js` decides **what is said and when**,
`core/radio.js` shapes **how a transmission sounds**, and `core/sound.js` synthesizes
**the engine and cockpit sounds**. All share one Web Audio context. Detailed docs:
[audio-chain.md](audio-chain.md) (radio chain, and the pipeline for recorded and archival
audio: download, cut, wire into the mission), [sound-calibration.md](sound-calibration.md)
and [db601-synthesis.md](db601-synthesis.md) (engine synthesis). Those three haven't
been checked against the code during this rewrite.

### 11.1 Crew and ATC (`core/crew.js`)

`tickCrew(prevAlt, alt)` runs every frame after physics (§6.2) and checks, in order:

| Check | Source data | Output |
|---|---|---|
| PM altitude callouts | `aircraft.pmCallouts` | PM voice when descending through each altitude |
| GPWS radio-altitude callouts | `aircraft.gpws` | recorded callouts (`assets/gpws/*.mp3`) |
| Predictive EGPWS ("TERRAIN AHEAD") | DEM look-ahead along the track (`terrainElevM`, §4.2) | siren + voice |
| Reactive GPWS (sink rate, terrain closure) | `S.terrainElevFt` (§7.4) | siren + voice |
| Flap/gear checklist calls | `aircraft.checklist` | PF/PM exchange |
| **The mission script** | `mission.atcClearances` (§2.4) | ATC, crew, narration, ambient audio |
| Approach briefing | `mission.approachBrief` | PF/PM briefing sequence |
| Takeoff callouts | `aircraft.takeoffCallouts` — a fixed `spd`, or `at` a takeoff speed (`v1`, `vr`, `v2` — the plan's, `S.takeoffData`, else `core/takeoff-perf.js`'s); V1 within 1 kt of VR → one call | "one hundred knots", "V one", "rotate" |

For rockets it also tracks the vehicle's state transitions (max-Q, staging, SECO,
booster phases, Dragon events) for the `event:` triggers.

**Voices.** Live speech uses the browser's **Web Speech API** (TTS) with five
voices: PF, PM, ATC, narrator, narrator 2. `aircraft.crewLang` sets the language.
Recorded audio (`audio/…`, gitignored) plays instead when an entry names a file,
falling back to TTS if the file is missing. A few fixed phrases map to recordings
(`AUDIO_FILES`).

**COM power** gates ATC exchanges. It's decided per panel type (`_isComPowered()`:
Velis and G1000 switches; everything else always on).

**Interactive COM** (`display/com.js`): tuning frequencies from `mission.com` /
`aircraft.com`, virtual ATC check-ins per frequency, taxi clearances and gate
assignment (§10.4), the transponder, and looped mission audio (`com.loops`).

**Reset.** `resetCrew()` clears all fired-sets and stops ambient audio. A generation
counter (`_crewGen`) cancels callbacks still pending from the previous mission.

### 11.2 Radio chain (`core/radio.js`)

A transmission is filtered through a **comm profile**: a Web Audio chain of
bandpass, presence boost, carrier hum, cockpit whine, noise floor, crackle and burst
noise (`radio-crackle-processor.js` AudioWorklet), and a squelch tail.

- **12 profiles**, each historically matched: `vhf-aviation`, `tower-quiet`,
  `sband-apollo`, `vhf-vostok`, `capsule-dragon`, `ip-spacex`, `ip-spacex-crew`,
  `ip-spacex-narrate`, `launch-control`, `cockpit-bf109`, `arc-5`, `rsiu-3`; plus
  `broadcast`, a dry bypass (no chain) for narrators, special-cased in `playThroughChain()`.
- **Choosing a profile:** entry `commProfile` → `characters[speaker]` → mission
  `commProfile` → `vhf-aviation` (§2.4). An unknown name falls back to `vhf-aviation`
  with a console warning; in data files the schema rejects it (§2.6). The names are
  `COMM_PROFILE` in `core/vocab.js`, and `PROFILES` checks itself against them on load.
- **Engine bleed:** for cockpit profiles, `playRadio()` (in `crew.js`) mixes the live
  engine sound under the received voice (`COCKPIT_PROFILES`, 2.5–9 %), taken from
  `sound.js` via `getEngineBleedNode()`.
- **TTS can't be filtered.** Profiles apply only to recordings; for spoken ATC a "radio atmosphere" (the chain with no
  voice input) runs underneath while the voice speaks.

### 11.3 Engine and cockpit sound (`core/sound.js`)

Procedural synthesis. Nothing is a looped recording except the start-up sequences.
`sound.engineType` (§3.1) selects a preset in `ENGINES`:

| Kind | Engine types | Technique |
|---|---|---|
| Oscillator engines | `geared-turbofan` (default), `high-bypass`, `low-bypass-military`, `turbojet-vk1`, `nk12-turboprop` | sawtooth harmonics + filtered noise, pitch follows RPM/N1 |
| Impulse engines | `v12-supercharged` (DB 605), `radial-2000hp` (R-2800), `lycoming-o360`, `rotary-9` (Le Rhône) | AudioWorklet cylinder-firing synthesis (`*-processor.js`), one per engine family |
| Start-up / shut-down | turbofan (CFM56), DB 605, R-2800, Lycoming, VK-1 | assembled buffers played once, **following** `engineState` (§9.2) |
| Effects | — | engine bang, gunfire, coolant hiss, AP-disconnect chime, APU, fuel pump, GPWS whoop |

`tickSound()` runs in the renderer list (§6.3) and maps RPM/N1, throttle and state
to the synthesis parameters.

**One audio switch** (`core/audio.js`, the `X` key). Sound takes three paths, and all three go through
this module: Web Audio connects to `audioOutput()` (never to `ctx.destination`), clips come from
`audioElement()`, speech goes through `speak()`. `setAudioMuted()` silences them all, and muted sounds
keep running: a line's end still fires, so what the mission script chains on it follows on time. A
running utterance's volume can't change, so the switch replaces the spoken and waiting lines with the
same lines at the new volume; the current line starts over. `tests/audio-output.test.mjs` keeps every
output on these paths.

**Pause holds the sound** (`setAudioPaused()` in `core/audio.js`, set from `S.paused` by the loop every
frame, so `P` and the key map both reach it). Every sound belongs to mission time, so pause stops it with
the clock: the context is suspended (each voice holds mid-sample, and scheduled stops and fades keep their
place), playing clips are paused and played on, speech is paused and resumed. `X` is the other way round:
the sound goes, time runs. A key press doesn't wake a paused context (`resumeAudio()`), and leaving a
mission ends the pause.

**One AudioContext for the session** (`core/audio.js`). `audioContext()` creates it on
first use and it is never closed; `loadWorklet(url)` adds each AudioWorklet module once.
Engine, APU, fuel pump, radio chain, GPWS, COM squelch and the shell's warning tones all
play on it. `sound.js` sends its nodes through one output gain: `stopSound()` stops its
long-running sources by name, tells the engine worklets to stop, and disconnects that
gain, so a transmission or callout playing during an engine (re)start keeps playing.
The crew's sounds (recordings, radio, GPWS, PTT click, radio atmosphere) use
`audioContext()` too, whether the engine sound is on or not; `resetCrew()` stops the
recordings and transmissions when a mission is left. Browsers only let a context run when it's created or resumed inside a user
gesture, and the engine sound starts a frame after the key press (it follows
`engineState`), so `core/audio.js` creates or resumes the context in the capture phase
of every key and click.

### 11.4 Observations

- **Unknown names fall back — with a warning.**
  - `crew-demo2` gives its crew `commProfile: "sband-crew"`, which is planned (with
    the crew recordings, per `audio-chain.md`) but not defined yet — on the schema's
    known list. No effect today (the crew lines are TTS, and TTS ignores profiles);
    until it's defined, recordings would play as `vhf-aviation`. (`broadcast`, used by `inspiration5`'s narrators, is
    valid: a dry bypass handled in `playThroughChain()` rather than in `PROFILES`.)
  - The Velis's `engineType: "electric"` has no `ENGINES` entry, so the electric motor
    gets the **geared-turbofan** preset (the console says so).
  - `COCKPIT_PROFILES` lists `cockpit-c172`, which isn't a radio profile.
- **`crew.js` is about 1,120 lines** covering callouts, two GPWS layers, the mission script,
  rocket event detection, briefings, TTS voices and radio playback.

---

## 12. Input, Recording and External Links

The edges of the simulation: how input gets in, how flights are recorded, and how
the sim talks to other machines.

### 12.1 Input

| Source | Where | What |
|---|---|---|
| Keyboard | `core/keymap.js` (the table + dispatcher); actions in `core/input.js`, `index.html`, `display/com.js`, `display/outside.js`, the robots | Flight controls (held keys → `pitchT`/`rollT`, continuous), flaps, gear, PTT, time warp (rockets), role, cockpit-zone keys (§5). Full list: [keybindings.md](keybindings.md). |
| Mouse | `core/input.js` | drag-to-fly stick |
| Gamepad | `core/input.js` (`tickGamepad`, each frame) | axes: roll, pitch, rudder, throttle (the `throttle` command, recorded once the axis rests — `commandContinuous`); trigger = PTT; buttons: flaps, gear. Fixed mapping (`GP`), dead zone 0.08 |
| Cockpit clicks | the controls (`display/controls.js`; canvas areas `display/hit.js`, the zones' `wireControls`) | switches, levers, knobs — each a command to its owner (`core/commands.js`, §5.4); a knob's drag recorded once |
| Hardware | `core/hil.js` (12.3) | `rollT`, `pitchT`, `ap`; `lever` 0–1 (+ `engine`) through the `throttle` command, recorded once it rests; robot-arm telemetry |

Input writes **targets** (`*T`) and switch states; physics and systems turn them into
motion (§6.1). Every key goes through `core/keymap.js`: a table (key, the vehicles it
applies to, its text) and one dispatcher, the first matching binding wins. Modules register what an
action does (`registerActions`), and hold no key listeners. The key map on screen (`?` or the **KEYS** button under the
mission clock, every vehicle and device) and the tables in `docs/keybindings.md` are generated from the table.

### 12.2 Recording

| Recorder | Module | Rate | Content | Output |
|---|---|---|---|---|
| Telemetry | `core/telemetry.js` | 2 Hz (sim time) | flight state, targets, engine; rocket fields | download as JSONL (aircraft) or CSV (rockets), **Ctrl+Shift+L** |
| Black box | `core/blackbox.js` | snapshot every 5 s + events | state snapshot; `bbEvent()` records from anywhere (failures, crashes, flaps, gear, fuel starvation, …) | JSONL, persisted in `localStorage` (last 5 sessions), downloaded with a SHA-256 line appended |

The black box starts per mission (`initBlackbox()` in `init()`), telemetry likewise
(`startTelemetry()`); neither starts in test mode (§6.4). Telemetry keeps every row in
memory — unbounded on long warped missions (`issues.md`). The black box's SHA-256
fingerprint is computed in the browser with no secret, so it detects accidental
corruption, not deliberate edits.

### 12.3 Hub and hardware-in-the-loop

```
browser (core/hil.js)  ⇄  server/hub.js (WebSocket, rooms)  ⇄  server/robot_bridge.js  ⇄  ESP32 (SO-101 arm)
                                                           ⇄  ESP32 VotingTriad / other hardware
```

- **`server/hub.js`** (`npm run hub`, port 3000): clients `JOIN` a room; the hub
  relays `STATE_PATCH` and `CREW_EVENT` messages to the other members. It has no
  state and does no validation.
- **`core/hil.js`**: enabled with `?hil` or `?hil=ws://host:port`. At 50 Hz it sends
  the aircraft state (hdg, pitch, roll, alt, vs, spd, plus robot-arm joints). It
  applies control patches received from hardware. It always joins room `hil-corsair`.
- **`server/robot_bridge.js`**: bridges the hub to the SO-101 arm's ESP32
  (`HUB_URL`, `ESP_URL`, `ROOM` default `so101-hil`, `SPEED`).

**Multi-crew isn't wired up.** The hub's header describes PF / PM / INSTRUCTOR rooms,
and `S.role` / `S.roomId` and the catalog's `roles` exist. But the only WebSocket
client in the browser is `hil.js`: no state is shared between two browsers, and
nothing sends `CREW_EVENT`. `S.role` is local (the R key cycles it; displays show it).

### 12.4 Live flight data

`core/liveflight.js`: nearby flights from the OpenSky Network, lookup by registration
or callsign from adsb.fi (through corsproxy.io), and polling for tracking. The picker
starts a mission built from a live position (§2.2), and `pickAircraft(icaoType)` maps
the type to a sim aircraft (overridden by bug, see `issues.md`). A flight's speeds: `gs`
(its ground speed, as ADS-B reports it — shown on the radar and the kneeboard as GS) and `ias`
(what the sim flies: the ground speed taken as the true airspeed — no wind is known — at its
altitude, `iasOfTas`, `core/airdata.js`), at the load and each tracking update. At the load the
pitch is the trim's angle of attack plus the flight path from the vertical speed.

### 12.5 Observations

- **HIL room mismatch.** The browser always joins `hil-corsair` (no URL option);
  `robot_bridge.js` defaults to `so101-hil`. With defaults the arm and the sim don't
  meet unless `ROOM=hil-corsair` is set.
- **`CART_JOG` is dropped by the hub.** `sendCartJog()` in `core/hil.js` sends
  `CART_JOG`, and `robot_bridge.js` handles it, but `server/hub.js` relays only
  `STATE_PATCH` and `CREW_EVENT`.

All tracked in `issues.md` → *Input, recording and external links*, including
multi-crew (not implemented yet).

---

## 13. The Display Layer

Everything that draws. Display modules read `S` (and the loaded JSON) every frame
through the renderer list (§6.3). They are meant not to change the simulation; the
exceptions are listed in 13.6.

### 13.1 Screen surfaces

| Surface | Element | Drawn by |
|---|---|---|
| Outside view (world + aircraft) | `#outside-canvas` | `display/outside.js` → `display/terrain.js` |
| Main panel / left screen | `#pfd` | panel dispatch ([panel-system.md](panel-system.md)) |
| Right screen, FCU | `#nd`, `#fcu` | `display/panel_renderer.js` |
| Moving map | Leaflet `<div>` + overlay canvas | `display/map.js` |
| Cislunar / earthrise views | `#cislunar-canvas`, `#earthrise-canvas` | `display/cislunar.js`, `display/earthrise.js` |
| Cockpit zones, kneeboard, COM | DOM overlays | `overhead.js`, `pedestal.js`, `*console.js`, `kneeboard.js`, `com.js` |
| Flags (`PAUSED`, `AUDIO OFF`, `TIME WARP`) and the **KEYS** button, under the mission clock on every vehicle and view; shown only while true | `#sim-flags`, above the cockpit zones | `renderMissionClock()` in `index.html` |
| Mission picker, briefing charts, debrief | DOM + canvases in `index.html` | `index.html` |

### 13.2 Rendering technology

- **Canvas 2D for nearly everything,** including the 3D outside view. There's no
  WebGL engine. The outside view is a custom software renderer: a flat-earth pinhole
  projection in the aircraft's body frame (nautical-mile units) and flat-shaded
  polygons sorted back to front (painter's algorithm).
- **Three.js** (r134, loaded globally from unpkg with `STLLoader` / `OrbitControls`)
  is used only by the robot views (`robot_arm.js`, `yertle_quadruped.js`) to show the
  STL meshes in `assets/`.
- **Leaflet** (1.9.4, unpkg) for the moving map, with ArcGIS topo tiles (§4.2).
- **DOM** for the cockpit zones, kneeboard and COM panel.

The external libraries come from a CDN at load time. Offline, the map and robot views
fail; everything else is local.

### 13.3 Outside view (`display/outside*.js`)

`tickOutside()` draws one camera, chosen by `setOutsideCamMode()`:

| Mode | Camera |
|---|---|
| 0 | cockpit forward: the terrain renderer from the eye point, with a cockpit frame per aircraft |
| 1 | chase (orbit with mouse and wheel) |
| 2 | side (fixed distance) |
| 3 | wing view |
| 4 | plume cam (rockets) |
| 5 | booster cam / Starship body cam |
| 6 | droneship cam |

For the external cameras, the world is drawn by `renderTerrain()` from the camera
pose (which `outside.js` writes into `S` temporarily, §6.5). The vehicle model is then
drawn on top.

**Vehicle models** come from three sources:

| Vehicles | Geometry | Modules |
|---|---|---|
| Airliners (wide/narrow-body) | **built from the aircraft JSON** (`nose`, `wing`, `geometry`, `gear`, `engine`, `livery`, …, §3.4) by `_acGeoFromJson()` | `outside-wb.js`, `outside-livery.js`, `outside-engines-draw.js`, `outside-gear-draw.js` |
| Props and warbirds (C172/DR400, Bf 109, F4U, MiG-15) | **hand-authored vertex/face arrays in code**, one module each, scaled to true size by a per-type constant | `outside-c172.js`, `outside-b109.js`, `outside-f4u.js`, `outside-mig15.js`, `outside-pp.js` |
| Rockets and spacecraft | parametric builders (`_buildRocket`, `rocketGeometry` for Starship) plus hand-authored parts (Saturn V, LM, Falcon) | `outside-space.js`, `outside-rocket.js`, `outside-rocket-draw.js`, `outside-shared.js` |

The aircraft's `render` field picks the builder (§3.1). Control surfaces, props, gear
and flaps are animated from `S`.

### 13.4 Terrain and world renderer (`display/terrain.js`)

`renderTerrain(canvas, options)` draws the world for every camera. Layers, back to
front:

```
sky gradient, twilight glow, stars, sun and moon (phase from the real synodic cycle)
Earth globe at high altitude (rockets)
ground grid from DEM elevation (Mapbox, §4.2), coloured by Blue Marble land colour
water polygons (Mapbox vector tiles)
night city lights (VIIRS radiance) and major roads (Overpass)
airports: runways, taxiways and aprons (bundled + live OSM), runway and taxiway lights,
  holding points, taxi signs, stands, terminals and jet bridges, satellites,
  control towers, windsocks
clouds from the METAR, horizon haze, water shimmer
mission effects (e.g. Niflheim, Wolfskopf)
cockpit frame, heading tape, clock and moon-phase overlay, FPS
```

Its DEM elevation comes from `core/elevation.js`, the same tile cache the physics and
the EGPWS read (§7.4).

### 13.5 Other displays

- **Instruments and panels:** §5 and [panel-system.md](panel-system.md).
  `display/smooth.js` gives needles first-order lag; today only
  `pfd_instruments.js` uses it.
- **Vehicle displays:** `rocket_display.js` (launch telemetry, Apollo),
  `dragon.js`, `lm_display.js`, `dsky.js`, `cislunar.js`, `earthrise.js`,
  `robot_arm.js`, `yertle_quadruped.js`.
- **Map** (`display/map.js`): local north-up mini-map for aircraft (runways, navaids,
  route, taxi route); world map with the ground track for rockets. Also embedded maps
  in the G1000 and Velis panels.
- **Kneeboard** (`display/kneeboard.js`): checklists and briefings from the aircraft
  and mission, plus generated pages: TAKEOFF DATA on a takeoff (the calculated plan,
  `takeoffPlan()` in `core/takeoff-plan.js` — the same the briefing's Departure block shows —
  and the flight plan's SID) and APPROACH. No V-speed is typed into a kneeboard.

### 13.6 Observations

- **`renderTerrain()` is one function of about 2,840 lines** (`terrain.js` lines
  615–~3,450), drawing every layer in 13.4 and sharing local state across them.
- **Display modules do simulation work:** the camera pose written into `S`
  (`outside.js`, §6.5). (The Velis motor's engine state moved to `core/engine.js`, 2026-10-18.)
- **Prop and warbird geometry is code, not data.** Airliners are data-driven (§3.4),
  but the C172, Bf 109, F4U and MiG-15 are vertex arrays inside JS modules.
- **Display lag is applied unevenly:** only the glass instruments use `smooth.js`.
- **The ELEC page and the overhead's ELECTRICAL section are built from the aircraft's
  electrical layout** (`core/electrical.js`): the page (`drawElecPage` / `_ecamElec`) from `electricalLayout()` and `S.elec`; the overhead one control per
  element — every control sends its command (`elecSwitch`, `elecIdgDisconnect`, `elecBusTie`)
  to `core/electrical.js`, which keeps them in `S.elecCtl` by element (the battery charge in
  `S.elecCharge`).

Tracked in `issues.md` → *Display* (also the CDN dependency from 13.2).

---

## 14. The Shell (`index.html`)

The single page that ties everything together. It's the top of the stack: it imports
`core/` and `display/`, and nothing imports it.

### 14.1 Layout of the file

| Lines (approx.) | Content |
|---|---|
| 1–16 | `<head>`: fonts, Leaflet and Three.js from CDNs (§13.2) |
| 17–1578 | CSS for the whole app (picker, briefing, panels, overlays, debrief) |
| 1579–1876 | Markup: mission picker, briefing, canvases (§13.1), overlays, loading screen |
| 1877–4539 | One `<script type="module">`: imports, then the application logic below |

### 14.2 Boot and mission start

```
page load
  ?test=1     → test mode: no live METAR, onboarding skipped, test API exposed,
                manual clock, seeded turbulence, no recorders, strict data (§6.4)
  ?mission=id → straight to init(id)            otherwise → showSelect() (picker)
  popstate    → back: stop the mission session, picker
                forward: init(that mission)                 (url-routing.md)

picker card → showBriefing (one page: doc · chart · text layout + setup strip)
            → Fly / Enter → init(missionId, aircraftId, null, setup)

init()
  _session?.stop(); _session = newSession()        (app/session.js)
     onStop: suspendLoop, hide the maps, close the kneeboard,
             stopSound, stopCOM, resetCrew
  history.pushState(?mission=id)
  loadMission(…, setup)                 (§2.2; setup = the scenario choices: weather, failures, crew —
                                         applied to the mission before anything reads it)
  test mode: seedRandom(1) · otherwise: initBlackbox()
  init displays: COM, overhead, ECAM, crew, input, outside view, kneeboard, map, …
  initSound(engineType); onboarding overlay (pauses the sim until dismissed)
  keyboard listener for shell keys (K, O, D, N, E, Q, H, X, V, C, M, L, Esc, Ctrl+Shift+L/B)
  view mode (cockpit / combined / outside); rockets start combined
  dispatch opensim:aircraft-loaded       (glass-cockpit screens back to page 1)
  window.simReady = true (test harness); HIL if ?hil
  startLoop([...renderers], { manualClock: test mode })   (§6.3)
```

`init()` is called again for each mission in the same page session (picker,
back/forward, `simLoad`). There's no page reload between missions, so what a mission
sets up must not pile up:

- **Per-mission wiring goes through the session.** Listeners and timers that close over
  the mission (ND click, onboarding) are registered with
  `_session.on()` / `_session.timeout()`; `stop()` removes them. The next `init()` and
  the Back button both stop the session.
- **Page-lifetime setup is create-once.** Display `init*()` functions build their DOM and
  window listeners on the first call and only reset on later ones (kneeboard, maps,
  outside view, ECAM, input). Panels that rebuild remove their old element first
  (overhead, pedestal, consoles).

### 14.3 What else lives in the shell

Beyond wiring, the module script holds application features (see `issues.md` →
*`index.html` carries most of the application wiring*):

| Feature | Functions |
|---|---|
| Mission picker, briefing page (story, setup strip, Fly) | `showSelect`, `showBriefing`, `_bpStrip`, `_bpOpenPop`, `_bpFly` (the screen; layout, choices and the setup they build are in `app/briefing.js`) |
| Briefing charts on the airliners (route, airport, SID/STAR, nav log, weather); the takeoff plan in the Departure block (`takeoffPlan()` in `core/takeoff-plan.js`: the lineup and the runway's heading from `departureLineup()` in `core/taxi.js`; V1 from the balanced field, V2 and the field length from `core/takeoff-v1.js` for the mission's own weather, the wind factored 50 % / 150 % (14 CFR 25.105(d)) — the aircraft's engine resolved first; stored at the load as `S.takeoffData`, which the kneeboard's TAKEOFF DATA, the callouts, the PFD's marks and the "at V1" failure read) | `_fillChartBriefing`, `_briefingTab`, `_renderRouteChart`, `_renderProcChart`, … |
| Live flight: radar picker, ADS-B tracking that drives the sim | `flyWithFlight`, `renderRadarMap`, `_startTracking`, `_pollTracking` |
| Panel text updates, mission clock, METAR display | `updatePanel` (~130 lines), `renderMissionClock`, `updateMetar` |
| Approach tracking and **scoring**, debrief, crash overlay | `_trackApproach`, `_computeApproachScore`, `_computeEmergScore`, `showDebrief`, `checkCrash` |
| Mission-specific UI | Wolfskopf diary debrief |
| The next event (the time-warp flag), on-screen keyboard | `_getNextEvent`, `_initOsk` |
| FCU and glass-panel interaction, page cycling | `_fcuGeometry`, `_currentSpec`, Tab handler |
| Test API | `window.simStep`, `simGetState`, `simSetState`, `simLoad` |

### 14.4 Observations

- **Training logic lives in the shell:** approach and emergency scoring and the
  debrief are `index.html` functions, out of reach of unit tests.

Tracked in `issues.md`: *`index.html` carries most of the application wiring*.
