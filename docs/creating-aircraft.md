# Adding an Aircraft to OpenSim

An aircraft is a single JSON file in `aircraft/`. A mission pairs it with a scenario. The 3D outside view is handled automatically by `display/outside.js` based on the `panel` field — no code changes needed for standard types.

---

## Quickstart

1. Copy the closest existing aircraft (e.g. `aircraft/a220.json` for a narrowbody jet, `aircraft/c172.json` for a piston).
2. Change `id`, `name`, `callsign`, `icaoType`, `envelope`, and `situations`.
3. Register a mission in `index.html` → `MISSIONS` array.
4. Done.

---

## File structure

```
aircraft/
  a350.json           ← Airbus A350 (wide-body AP jet)
  a220.json           ← Airbus A220 (narrow-body AP jet)
  e190.json           ← Embraer E190 (narrow-body AP jet, e190 panel)
  c172.json           ← Cessna 172 (piston, manual control, G1000)
  robin-dr400.json    ← Robin DR400/140B (piston, manual control, Garmin GTN)
  bf109.json          ← Bf 109 (WWII fighter, manual control)
  velis-hb-syq.json   ← Pipistrel Velis Electro (electric, manual)
```

---

## Core fields

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | string | ✓ | Matches filename without `.json`. Used in mission refs. |
| `name` | string | ✓ | Full display name shown in the mission selector. |
| `panel` | string | ✓ | Selects cockpit renderer — see Panel types below. There is no default: rockets and robots go by `vehicleType` instead. |
| `callsign` | string | ✓ | ATC callsign used by crew voices. |
| `icaoType` | string | ✓ | ICAO designator (e.g. `"A359"`, `"C172"`). |
| `approachSpeed` | number | ✓ | Vref in knots — used by PM callout logic. |
| `manualControl` | bool | — | `true` = player flies with arrow keys; `false`/absent = AP aircraft. |
| `fixedGear` | bool | — | `true` = gear always down, no G key. |
| `swissCross` | bool | — | Paints Swiss cross on v-stab and winglets. |
| `map` | bool | — | `false` disables the Leaflet moving-map overlay (default `true`). |
| `crewLang` | string | — | Voice language for crew TTS, e.g. `"de-DE"`. Default is browser default. |
| `era` | string | — | Label shown in mission card (e.g. `"PPL"`, `"MODERN"`, `"WWII"`). |

---

## Panel types

The `panel` field controls which 3D cockpit and instrument renderer is used.

| Value | Renderer | Used by |
|---|---|---|
| `"airbus"` | Airbus EFIS — PFD + ND + ECAM | A350, A220 |
| `"e190"` | Embraer Primus-style EFIS | E190 |
| `"g1000"` | Garmin G1000 glass cockpit (data-driven) | C172 |
| `"dr400"` | Robin DR-400 cockpit — Garmin GTN + analog gauges (data-driven) | Robin DR-400 |
| `"velis-epsi"` | Velis Electro EPSI panel | Velis HB-SYQ |
| `"analog"` | the round gauges: the look by `panelStyle` (`luftwaffe`, `usn`, `soviet`, `soviet-1956`, `wood`), the instruments by `analogPanel` — both required (see *Analog panel* below) | Bf 109, MiG-15bis, F4U-1A, Tu-95, An-225, Avro 504, DC-8 |

The 3D outside model (fuselage, wings, engines) is also driven by `panel`:
- `"airbus"` or `"e190"` → wide-body jet renderer (`_buildWB`) with twin turbofan engines, swept wings, proper aileron/flap animation.
- `"g1000"` or `"dr400"` → piston-single high-wing geometry (C172 base model).
- the warbirds' geometry (Bf 109, F4U, MiG-15bis) is chosen by the aircraft `id` and `render`, not by `panel`.
- Everything else → default wide-body fallback.

For `"airbus"` panel you must also add a `displays` array (see below).

### Analog panel (`"analog"`)

The style is the look; the data says what is on the panel, grouped and in order — not where.
The layout places it for the view (`display/panel_flow.js`). The design: docs/architecture.md §5.2.

```json
"panel": "analog", "panelStyle": "soviet-1956",
"analogPanel": {
  "_note": "Where the panel comes from — sources/<type>-panel-notes.md",
  "groups": [
    { "name": "left panel", "rows": [
      [{ "id": "mach", "size": "S" }, { "id": "ai", "size": "L", "variant": "agk47" }],
      [{ "id": "fuelLow", "size": "T", "below": 300 },
       { "id": "fuel", "size": "S", "scale": { "max": 1050, "step": 200, "div": 100, "start": 250, "sweep": 235 },
         "unconfirmed": "what the 1 050 mark measures" }]
    ] },
    { "name": "engines", "perEngine": [{ "id": "n1", "size": "XS" }, { "id": "tgt", "size": "XS" }] }
  ],
  "absent":     ["turn & slip indicator (in the АГК-47Б)"],
  "decorative": ["radio compass (no beacon receiver in the sim)"]
}
```

| Field | Description |
|---|---|
| `groups` | The real panel's parts, in order. Each has `rows` (the source's rows, left to right, top to bottom) **or** `perEngine` (repeated per engine — one column per engine, one row per quantity). |
| `id` | The instrument (`core/vocab.js` `INSTRUMENT`; what each reads: `INSTRUMENTS` in `display/analog_panel.js`). |
| `size` | A size class: `L`, `S`, `XS`, `T` (lamps) — relative, from the pictures. |
| `scale` | The instrument's own painted markings: `min`, `max`, `step` (figures), `tick`, `minor`, `div` (figure = value ÷ div), `start`, `sweep` (degrees from 12 o'clock), `zero`, `figuresTo`, `major` (the large figures' step — the others small), `unit` (`km/h`, `kt`, `mph` on the airspeed; `%` on the rpm; `gal` on the fuel gauge), arcs `red`/`yellow`/`green`, lines `redLine`/`yellowLine`, `endMark`. Never derived from `envelope`. |
| `variant` | A build of the instrument (the registry lists each one's): compass `card`/`bubble`/`gyro`/`remote`; altimeter `standard`/`kmWindow`/`vd15`/`threePointer`; airspeed `kus`/`twoTurn`; horizon `agk47`/`sperry`; clock `achkho`/`24h`; rpm `turnAndHalf`; variometer `var75`/`climb6`; gear lamps `mig`. |
| `below` | A lamp's threshold — the low-fuel lamp in litres (40 if absent). |
| `tank` | A fuel gauge on one tank: `left` or `right` (the F4U's main tank). |
| `unconfirmed` | What is not sourced, with the reason — drawn like the rest, kept for the docs. |
| `absent` | What the type did not have. |
| `decorative` | Real instruments left out because nothing in the sim could drive them — each with the reason. |

A new aircraft that fits the existing instruments and builds needs only this data. A new look
of an instrument is a `variant`; a new quantity is a new instrument (code — see
docs/panel-system.md, *Analog instruments*).

### Data-driven GA cockpits (`"g1000"`, `"dr400"`)

GA panels use a JSON layout system — no code changes needed to rearrange instruments:

- **`panels/{panel}.json`** — Row/column layout tree. Each cell names a widget and passes config.
- **`panels/styles/{panel}.json`** — Color palette for that cockpit.

Widgets available:

| Widget | Description |
|---|---|
| `grid` | Recursive sub-layout (rows/cols inside a cell) |
| `g1000_screen` | Dual Garmin G1000 (PFD left + MFD right) |
| `garmin_gtn` | Single Garmin GTN/G5xx screen (MFD content) |
| `analog` | A round instrument from the analog panel's registry (`display/analog_panel.js`) — `config` is an `analogPanel` entry (`id`, `scale`, `variant`); the look is the cockpit style's `analogStyle` (default `ga`) |
| `rocker_strip` | Row of large illuminated annunciator switches |
| `bottom_switches` | Toggle switches with bat-handle style |
| `magneto_knob` | Rotary magneto selector (OFF/R/L/BOTH/START) |
| `fuel_selector` | Fuel selector knob (LEFT/BOTH/RIGHT/OFF) |
| `radio_stack` | Simplified COM/XPDR radio stack |
| `aircraft_tag` | Type + callsign plate (reads from aircraft JSON) |
| `spacer` | Empty fill |

#### `rocker_strip` switch config

```json
{ "label": "BAT", "state": "masterBat", "color": "red", "guarded": true }
```

| Field | Values | Description |
|---|---|---|
| `state` | state key or `"lights.nav"` dot-path | State to toggle. Dot-paths resolve to nested state. |
| `color` | `"red"`, `"amber"`, `"green"`, `"beige"` | Face color when ON. Omit for default dark. |
| `guarded` | `true`/`false` | Adds a red protective cover. Requires two clicks: first lifts the guard, second throws the switch. Turning off collapses the guard automatically. |

---

## Livery

```json
"livery": {
  "colors": [null, null, [200, 16, 46], null, null, [20, 22, 28], null, null, null, [200, 16, 46]]
}
```

The array maps to color slots `0–9` in `display/outside.js`. `null` keeps the default.

| Index | Default color | Meaning |
|---|---|---|
| 0 | `[210, 215, 220]` | Fuselage |
| 1 | `[195, 205, 215]` | Wings |
| 2 | `[200, 16, 46]` | V-stab (Swiss red default) |
| 3 | `[200, 210, 218]` | H-stabs |
| 4 | `[ 45,  50,  60]` | Engines |
| 5 | `[ 20,  22,  28]` | Cockpit band (bandit) |
| 6 | `[215, 218, 222]` | Radome |
| 7 | `[ 45,  50,  60]` | Thrust reverser zone |
| 8 | `[ 25,  45,  75]` | Cockpit windows |
| 9 | `[195, 205, 215]` | Winglets |

---

## Electrical layout (airliners)

The aircraft's electrical system as a graph, read by `core/electrical.js` (the solver), the
ELEC page and the overhead's ELECTRICAL section. Without `sources` / `buses` the default is
built from the engine count (the A340's structure; `extPwrB`, `batCount` are its options).

```json
"electrical": {
  "sources_doc": ["S1: …", "S2: …"],
  "sources": [
    { "id": "genL",  "type": "gen", "driver": "eng1", "label": "L GEN" },
    { "id": "bkupL", "type": "gen", "driver": "eng1", "backup": true, "label": "L BACKUP" },
    { "id": "rat",   "type": "rat", "deployWhenUnpowered": ["lXfr", "rXfr"] },
    { "id": "apuBat","type": "bat", "battery": 2, "switch": false, "chargedBy": ["gndSvc"] }
  ],
  "buses": [
    { "id": "lMain", "type": "ac", "role": "main", "feeds": ["genL", "extSec", "apugen"], "ties": ["rMain"], "tieSwitch": "L BUS TIE" }
  ],
  "loads": [{ "id": "galley", "type": "load", "label": "GALLEY" }]
}
```

| Field | Description |
|---|---|
| `sources[].type` | `gen` (`driver`: `eng1` … or `apu`; `backup: true` — a backup generator, no IDG), `ext` (ground power — on the ground only), `bat` (`chargedBy`: the buses that charge it; `switch: false` — always connected), `rat` (online once deployed; `deployWhenUnpowered`: the buses whose loss in flight deploys it) |
| `buses[].feeds` | In priority order: sources, or buses (a TR, the static inverter, a contactor). The first live one powers the bus. |
| `buses[].ties` | Buses it may borrow from while BUS TIE is AUTO. `tieSwitch`: the bus has its own BUS TIE switch (its label) — both sides must be AUTO; otherwise the layout has one BUS TIE switch. |
| `buses[].role` | `main` — an AC main bus (`acBusPowered`); `battery` — the battery bus (`essentialBusPowered`). |
| `pos` | On sources and buses: `[x, y]` on the ELEC page, as fractions — overrides the derived place. |
| `sources_doc` | Where the layout comes from — documentation. |

**Layouts in the data:** `a340` (the default structure written out), `b777-300er` from two
sources: **[S1]** L. Andrade (Sundstrand) and C. Tenning (Boeing Commercial Airplane Group),
*Design of the Boeing 777 Electric System*, IEEE AES Magazine, July 1992 — the AC main and
backup system and the overhead panel; **[S2]** *Boeing B777 Systems Summary [Electrical]*, an
FCOM-structured study document ("do not use for flight") — the DC, standby and RAT systems.
The simplifications are listed in the layout's `_note` and in `docs/issues.md` (stage 2d).

---

## APU (airliners)

```json
"apu": { "startTime": 35.08 }
```

| Field | Description |
|---|---|
| `startTime` | s from APU START to running — the length of the APU start-up recording (`tests/engine.test.mjs` checks it). Without an `apu` block the aircraft has no APU: START does nothing. |

---

## Engine (every aircraft)

One object on every winged aircraft. Rockets and robots have none.

```json
"engine": {
  "type": "turbofan",
  "count": 2,
  "model": "trent-xwb",
  "description": "Rolls-Royce Trent XWB-84",
  "idleN1": 22,
  "startTime": 54.68,
  "chevrons": true,
  "thrustReverser": true
}
```

| Field | Description |
|---|---|
| `type` | **Required.** `turbofan` (switches on the N1 spool, A/THR, electrical, hydraulics), `turboprop`, `turbojet`, `piston`, `electric`. The engine model's rpm, fuel flow and the panel's readings follow it. |
| `count` | Number of engines. **Required.** Sizes the pedestal levers, overhead, ECAM. |
| `model` | Engine id (`io-360`, `trent-xwb`) — its file in the engine catalogue, `engines/<model>.json`, if one exists (below). |
| `description` | Human-readable description. Documentation. |
| `idleN1` | Turbofan idle N1 (%). |
| `idleRpm`, `maxRpm` | A piston, rotary, turboprop or turbojet engine's rpm at idle and at full throttle (`core/engine.js`); the sound of the impulse engines takes them too. |
| `oil` | The engine's oil data from its manual, shaped as the engine catalogue's file will hold it: `pressurePsi { min, normal: [low, high], max }`, `tempC { normal, max }`, `source` (required) — or `system: "total-loss"` (no pressure: the Avro's rotary). The oil pressure runs from `normal[0]` at idle rpm to `normal[1]` at full rpm; without it, a generic curve |
| `ffMax` | Fuel flow at full thrust, kg/h — a turbofan's (default from the thrust), a turbojet's (the MiG's VK-1: 2 890); it follows N1 or rpm and is burned from the tanks. |
| `egtIdle`, `egtTakeoff`, `egtStart` | Exhaust gas temperature, °C, at idle, at full power and at light-off. |
| `fuelPressure` | `{ low, high }` kg/cm² — the stand-ins' supply and (a jet's) injector pressure (`core/engine-gauges.js`). |
| `startTime` | s from start to running — the length of the start-up recording the sound plays (`tests/engine.test.mjs` checks it). Absent → no start sequence, the engine just runs. |
| `stopTime` | s from shutdown to off (pistons, turbojet). Turbofans stop when the fan has run down. |
| `starter` | `electric` — the starter needs BAT on (C172, DR400). Absent → no power condition. |
| `chevrons` | Draws chevron serrations on the nozzle. |
| `thrustReverser` | Enables the thrust reverser (and its cascade overlay on landing). |
| `installation` | A turbofan with its own engine file: `{ mDO, ctDO, sRefM2, source }` — the aircraft × engine pair's design-optimum Mach, thrust coefficient and reference area from Poll & Schumann 2024, Tables 1–2 (the thrust above Mach 0.2). |

### The engine catalogue (`engines/<model>.json`)

An engine is shared by the aircraft that carry it, so its values live in its own file, named by `engine.model`. At load (`core/engine-catalog.js`) the aircraft's engine is merged: `engines/generic-<type>.json` → `engines/<model>.json` → the aircraft's own `engine` block (an override, e.g. a derated variant), into `aircraft.engineSpec`. An engine without its own file flies on the generic one — the sim's behaviour before the catalogue. Schema: `core/schema/engine.js`.

Step 1 (2026-11-24) holds a turbofan's thrust (`core/engine-thrust.js`):

```json
{
  "model": "ge90-115b", "type": "turbofan", "name": "General Electric GE90-115B",
  "thrust": { "model": "bartel-young+poll-schumann", "takeoffN": 513950, "flatRatedC": 30,
              "maxContinuousN": 489300, "maxContinuousFlatRatedC": 25, "bypassRatio": 6.96, "tetMaxK": 1730 },
  "sources": { "takeoffN": "EASA TCDS IM.E.002 …", "flatRatedC": "…", "bypassRatio": "ICAO engine emissions databank …", "tetMaxK": "Poll & Schumann 2024, Table 1 …" }
}
```

The thrust reverser is the catalogue's too — `"reverser": { "netReverseFraction", "maxN1", "deployS" }`: the net force deployed as a fraction of the forward thrust at the same N1, backward (the core's exhaust, which a fan reverser doesn't turn, included), the reverse N1, the doors' travel in s. `generic-turbofan.json` carries the sim's values (0.30, 78 %, 2.5 s, not sourced); the reverser is the nacelle's, often the airframe maker's, so the aircraft's `engine.reverser` can override it for the pair.

Every value from a source, each named in `sources` (the schema checks): the takeoff thrust and flat rating from the engine's EASA type certificate, the bypass ratio from the ICAO Aircraft Engine Emissions Databank, the turbine entry temperature from Poll & Schumann's Table 1. The aircraft then drops `performance.thrustMax` and adds `engine.installation`. Without the paper's values for the aircraft (not in its tables) the engine stays generic — or its parameters are estimated from the bypass ratio and marked so (a later step). The plan: issues.md, *Engine values are generic — an engine catalogue per model*.

---

## Sound (manual / piston aircraft)

```json
"sound": {
  "engineType": "lycoming-o360"
}
```

| Value | Description |
|---|---|
| `"lycoming-o360"` | 4-cylinder piston — startup/shutdown lifecycle, RPM-linked |
| `"v12-supercharged"` | DB 605 / Merlin — V12 startup sequence, gyroscopic effects |
| `"radial-2000hp"` | R-2800 Double Wasp radial |
| `"electric"` | Velis Electro — high-frequency whine, no startup delay |
| `"turbofan"` | Continuous ambient tone (AP aircraft use `ambient` block instead) |

AP aircraft use the `ambient` block instead of `sound.engineType`:

```json
"ambient": {
  "type": "turbofan",
  "freqMin": 180,
  "freqMax": 380,
  "detune": 4,
  "gainMin": 0.006,
  "gainMax": 0.017
}
```

---

## Envelope

Defines the performance ceiling and autopilot speed targets.

```json
"envelope": {
  "cruiseAlt": 35000,
  "maxAlt": 43000,
  "cruiseSpd": 312,
  "maxSpd": 350,
  "spdProfile": {
    "35000": 312,
    "10000": 250,
    "3000": 180,
    "0": 135
  }
}
```

`spdProfile` is a map of `altitude_ft → max_speed_kt`. The physics engine caps speed at the value for the aircraft's current altitude band. Keys are evaluated from highest to lowest.

**The limits** — the aircraft's real ones, sourced, never invented; the overspeed crash reads them (`maxSpd` is no limit):

| Field | Meaning |
|---|---|
| `vne` | a propeller aircraft's never-exceed speed, kt IAS — crash above × 1.15 |
| `vmo`, `mmo` | a jet's maximum operating speed (kt IAS) and Mach — crash above `vmo` × 1.15 or `mmo` + 0.07; the A/THR caps its speed at `vmo` |
| `limitsSource` | the document and section the limits come from (required with any of them), e.g. `"EASA TCDS IM.A.051 Issue 11, Section 2 (Model 172S), 9. Air Speeds"` — the document itself in `sources/` |

An aircraft without a sourced limit has no overspeed crash. A dial's painted markings are the instrument's own, not these limits.

---

## Situations

Five preset states loaded by number keys `1–5` (disabled when a mission is active).

```json
"situations": [
  { "label": "GROUND",   "alt": 1450, "spd": 0,   "hdg": 280, "altT": 1450, "spdT": 0   },
  { "label": "TAKEOFF",  "alt": 1450, "spd": 160,  "hdg": 280, "altT": 10000,"spdT": 350 },
  { "label": "CLIMB",    "alt": 10000,"spd": 250,  "hdg": 280, "altT": 35000,"spdT": 280 },
  { "label": "CRUISE",   "alt": 35000,"spd": 312,  "hdg": 280, "altT": 35000,"spdT": 280 },
  { "label": "APPROACH", "alt": 3000, "spd": 180,  "hdg": 280, "altT": 2000, "spdT": 180 }
]
```

`alt`/`spd`/`hdg` = current state. `altT`/`spdT` = AP targets. There is no `hdgT` in situations — the AP defaults to the current heading on load.

---

## Thrust profiles

A turbofan's thrust-lever detents — each the lever's position 0 (idle) … 1 (the lever's end, TOGA) — mapped to keys
`F1–F4` and drawn on the pedestal's levers at those positions. The label sets the detent's N1 ceiling for the A/THR
(CLB 84, MCT/FLX 93, TOGA 100 %; an `n1` on the profile overrides it). Turbofans only — the
schema refuses them elsewhere: a propeller's (or a turbojet's) throttle has no detents; `F1` is idle and `F4` full, and
its pedestal lever is set where it is clicked. A real gate (e.g. a war-emergency wire) will come as data of its own.

```json
"thrustProfiles": [
  { "label": "IDLE", "lever": 0     },
  { "label": "CLB",  "lever": 0.514 },
  { "label": "MCT",  "lever": 0.8   },
  { "label": "TOGA", "lever": 1     }
]
```

---

## Manual flight physics

Required when `manualControl: true`. Drives the aerodynamic flight model.

```json
"performance": {
  "mass":      1157,
  "wingArea":  16.2,
  "thrustMax": 1800,
  "CL_0":      0.2,
  "CL_alpha":  5.0,
  "CL_max":    1.9,
  "CD_0":      0.028,
  "inducedK":  0.055,
  "Vr":        55,
  "muRoll":    0.05,
  "muBrake":   0.35
},
"handling": {
  "rollRate":  30,
  "pitchRate": 5,
  "maxBank":   60,
  "maxPitch":  20
}
```

**Performance fields:**

| Field | Unit | Description |
|---|---|---|
| `mass` | kg | MTOW |
| `wingArea` | m² | Reference wing area |
| `thrustMax` | N | Maximum static thrust, all engines — a turbofan with its own engine file takes the file's instead |
| `CL_0` | — | Zero-AoA lift coefficient |
| `CL_alpha` | /rad | Lift curve slope |
| `CL_max` | — | Stall lift coefficient |
| `CD_0` | — | Zero-lift drag |
| `inducedK` | — | Induced drag factor |
| `Vr` | kt | Rotation speed |
| `muRoll` | — | Rolling friction coefficient |
| `muBrake` | — | Braking friction coefficient |

**Handling fields** control rate limits and PD controller gains:

| Field | Unit | Description |
|---|---|---|
| `rollRate` | °/s | Max commanded roll rate |
| `pitchRate` | °/s | Max commanded pitch rate |
| `maxBank` | ° | Bank angle limit (aileron authority) |
| `maxPitch` | ° | Pitch limit |

---

## Flaps

Defines aerodynamic effects per config step. Applies to manual aircraft only.

```json
"flaps": [
  { "deg": 0,  "dCL_max": 0.0, "dCD_0": 0.000 },
  { "deg": 10, "dCL_max": 0.3, "dCD_0": 0.010 },
  { "deg": 20, "dCL_max": 0.5, "dCD_0": 0.020 },
  { "deg": 30, "dCL_max": 0.7, "dCD_0": 0.035 }
]
```

`deg` or `label` — the label shown in the cockpit. `dCL_max` adds to stall CL. `dCD_0` adds to parasitic drag.

---

## Fuel system

```json
"tanks": { "left": 95, "right": 95, "unit": "L" },
"fuelBurn": 28,
"hasCarbHeat": true
```

| Field | Description |
|---|---|
| `tanks` | `left`/`right` capacity in litres (`"unit": "L"`); `right` 0 or absent → one tank (the status bar shows one value, no selector). Optional `labels: { left, right }` — the tanks' names in the status bar (the F4U: Main / Wing); `density` kg/l — for an engine with a fuel flow of its own (the turbojet), whose kg/h are burned as litres. Omit entirely for the airliners (their fuel system: `fuelSystem`). |
| `fuelBurn` | Consumption in l/h at full power (full rpm) — a piston's fuel flow follows its rpm, and so its lever: `fuelBurn · (rpm/maxRpm)^2.2` (the turbofan's curve, not calibrated for pistons). An engine with `ffMax` (kg/h) uses that instead. |
| `hasCarbHeat` | Enables the carb heat control (C key). |

AP aircraft (A350, A220, E190) have no `tanks` — they use `fuelLeft: null` and are not fuel-limited.

---

## Crew callouts

### Checklist callouts (approach)

Spoken by PM as the aircraft descends through each altitude.

```json
"checklist": {
  "flaps": [
    { "alt": 1400, "config": 1, "pf": "flaps one",  "pm": "flaps one"  },
    { "alt":  900, "config": 2, "pf": "flaps two",  "pm": "flaps two"  },
    { "alt":  500, "config": 3, "pf": "flaps full", "pm": "flaps full" }
  ],
  "gear": {
    "alt": 700,
    "pf": "gear down",
    "pm": "gear down and locked"
  }
}
```

`config` is the flap index (matches flap step number). `pf`/`pm` are the TTS strings for each crew role.

### GPWS callouts

```json
"gpws": [
  { "alt": 1000, "text": "1 0 0 0", "speech": "one thousand",  "red": false },
  { "alt":  200, "text": "MINIMUM", "speech": "minimum",       "red": true  },
  { "alt":   10, "text": "R E T A R D", "speech": "retard",    "red": false }
]
```

`text` is displayed on screen. `speech` is the TTS string. `red: true` renders the callout in red. Each altitude fires exactly once per approach.

### PM altitude callouts

```json
"pmCallouts": [
  { "alt": 10000, "speech": "passing ten thousand" },
  { "alt":  1000, "speech": "passing one thousand" }
]
```

Fired on descent through each altitude. Uses PM voice.

### Takeoff callouts (piston/manual)

```json
"takeoffCallouts": [
  { "spd": 55, "speech": "rotate",    "voice": "pm" },
  { "spd": 74, "speech": "best rate", "voice": "pm" }
]
```

Fired on climb through each speed. `voice`: `"pm"` or `"pf"`.

---

## Kneeboard

Shown in the kneeboard overlay (K key). Alternates between `"briefing"` and `"checklist"` types.

```json
"kneeboard": [
  {
    "title": "APPROACH FLOW",
    "type": "briefing",
    "items": [
      "ATIS received · QNH noted",
      "ILS freq tuned + identified"
    ]
  },
  {
    "title": "LANDING CHECKLIST",
    "type": "checklist",
    "items": [
      "GEAR — DOWN · 3 GREEN",
      "FLAPS — CONF FULL"
    ]
  }
]
```

`"briefing"` renders with a plain list. `"checklist"` renders with checkboxes. Items are plain strings — use `·` and `—` for formatting.

---

## Displays (Airbus panel only)

Required for `panel: "airbus"` and `panel: "e190"`. Maps physical screens to panel specs.

```json
"displays": [
  { "id": "pfd", "spec": "airbus-pfd", "screen": 0, "pages": ["airbus-pfd", "airbus-nd"] },
  { "id": "nd",  "spec": "airbus-nd",  "screen": 1, "pages": ["airbus-nd",  "airbus-ecam"] }
]
```

`spec` references a JSON file in `panels/`. `screen` is the canvas index. `pages` lists what the screen can cycle to (Tab key).

---

## Registering a mission in index.html

Add an entry to the `MISSIONS` array in `index.html`:

```js
{
  id: 'myairport-approach',   // must match missions/myairport-approach.json
  aircraft: 'myaircraft',     // must match aircraft/myaircraft.json
  acName: 'Boeing 737-800',
  engine: 'CFM56-7B · 120 kN',
  location: 'Zürich LSZH',
  title: 'ILS Approach · RWY 14',
  era: 'MODERN',
  accent: '#4dc5dc',          // card accent color
  briefing: {
    date: 'LSZH · RWY 14 · ILS 111.150',
    pilot: 'Captain / First Officer',
    unit: 'Zurich Approach 119.700',
    aircraft: 'Boeing 737-800 · SWISS LX418',
    orders: 'Cleared ILS 14. Descend 4000ft.\nGear down at FAF. Full flaps by FAP.',
    atmosphere: 'Overcast 600ft. Wet runway.',
  },
  roles: [
    { id: 'PF',         label: 'Pilot Flying' },
    { id: 'PM',         label: 'Pilot Monitoring' },
    { id: 'INSTRUCTOR', label: 'Instructor' },
  ],
},
```

---

## AP vs manual — which to use?

| | AP aircraft | Manual aircraft |
|---|---|---|
| Examples | A350, A220, E190 | C172, Bf 109, AN-225 |
| `manualControl` | absent / `false` | `true` |
| Arrow keys | change `hdgT`/`altT` | bank/pitch the aircraft |
| Physics | converges to targets | full aero model |
| Required fields | `envelope`, `thrustProfiles` (turbofan), `ambient` | `performance`, `handling`, `flaps`, `sound` |
| Fuel | omit `tanks` (unlimited) | add `tanks` + `fuelBurn` |
| Ailerons (outside view) | driven by `hdgT − hdg` | driven by `rollT` |

For a new jet airliner: use AP. For a propeller aircraft or fighter: use manual.
