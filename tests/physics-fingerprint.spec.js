/**
 * OpenSim — physics fingerprints: the safety net for behaviour-preserving changes to core/physics.js
 *
 * Each scenario flies a mission in test mode and records the flight state every 2 s at full precision; the
 * test compares it with the trace stored in tests/fingerprints/<scenario>.json — bit for bit. A refactor that
 * moves code (the tickPhysics() split, issues.md) must leave every trace unchanged; a deliberate model change
 * re-records them:
 *
 *   UPDATE_FINGERPRINTS=1 npx playwright test tests/physics-fingerprint.spec.js
 *
 * and the commit says why the traces moved. Each scenario runs inside one synchronous evaluate: no timer of the
 * page (the crew's setTimeout calls) fires in the middle, so two runs give the same numbers. The weather is the
 * mission's own (test mode never fetches a live METAR); turbulence is seeded per load.
 */
import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';

const DIR    = new URL('./fingerprints/', import.meta.url);
const UPDATE = !!process.env.UPDATE_FINGERPRINTS;

/* The scenarios — each: the mission, then a function run in the page with `run(seconds, each)` (steps at 1/60 s,
   records a sample every 2 s; `each(s)` is called before every step with the state and may stop the run by
   returning true) and `set(patch)`. Runs in the page, so only what is passed in or global is visible. */
const SCENARIOS = {
  /* 777, WSSS 20C: full thrust, rotate at VR (the physics' gate), climb out — the ground roll, the rotation, the
     lift-off hand-over, the flight-path model, the gear */
  'b777-takeoff': { mission: 'singapore-london', fly: ({ run, set, S }) => {
    const to = S().aircraft.performance.takeoffFlaps;                                   // the takeoff flaps (5) — the speeds are for them
    set({ paused: false, lever: 1, athr: false, parkBrake: false, pitchT: 8.5, flaps: to, prevFlaps: to });   // the 777's liftoff attitude (performance.liftoffPitchDeg)
    let gearUp = false;
    run(80, s => { if (!gearUp && !s.wow && s.alt > 200) { gearUp = true; set({ gear: false }); } });
  } },

  /* 777 on the rollout from 140 kt: idle, ground spoilers, autobrake MED, the reverser's auto-deploy */
  'b777-rollout': { mission: 'singapore-london', fly: ({ run, set }) => {
    set({ paused: false, engineState: 'running', enginePower: 1, lever: 0, n1: 22, athr: false, spd: 140, gs: null,
          groundRollT: 5, flaps: 3, prevFlaps: 3, pitchT: 0, parkBrake: false, speedBrake: 2, autobrake: 'MED' });
    run(60, s => s.gs != null && s.gs < 0.5);
  } },

  /* 777, ENG 1 fails at 130 kt on the takeoff roll, TAC on, continued — the per-engine thrust, the ground and the
     flight yaw steps, TAC's rudder, the windmilling drag */
  'b777-engine-failure': { mission: 'singapore-london', fly: ({ run, set, fail, S }) => {
    const to = S().aircraft.performance.takeoffFlaps;                                   // the takeoff flaps (5) — the speeds are for them
    set({ paused: false, lever: 1, athr: false, parkBrake: false, pitchT: 8.5, flaps: to, prevFlaps: to });   // the 777's liftoff attitude (performance.liftoffPitchDeg)
    let failed = false;
    run(70, s => { if (!failed && s.spd >= 130) { failed = true; fail(); } });
  } },

  /* A350, LSZH 14: the AP on the ILS from 4,000 ft — LOC and GS capture, the glideslope's feed-forward, the flare,
     the touchdown, the spoilers and the rollout. Gear down and the landing flaps from the start (the PM's flap calls
     wait on timers that don't run inside the step loop) */
  'a350-ils': { mission: 'lszh-approach', fly: ({ run, set, S }) => {
    set({ paused: false, gear: true, flaps: S().aircraft.flaps.length - 1 });
    let landedAt = null;
    run(420, s => { if (landedAt == null && s.wow) landedAt = s.time; return landedAt != null && s.time > landedAt + 20; });
  } },

  /* A350, LSZH 14: the same approach, then below 20 kt over the ground off the runway to the right — the runway-vacate
     detection. The nosewheel's steering self-centres without a key (core/input.js), so it is held every frame */
  'a350-vacate': { mission: 'lszh-approach', fly: ({ run, set, S }) => {
    set({ paused: false, gear: true, flaps: S().aircraft.flaps.length - 1 });
    let phase = 0, stopAt = null;
    run(420, s => {
      if (phase === 0 && s.wow) phase = 1;
      if (phase === 1 && s.gs != null && s.gs < 20) { phase = 2; set({ autobrake: 'OFF', braking: false, speedBrake: 0, lever: 0.07 }); }
      if (phase === 2) set({ steer: 0.6 });
      if (stopAt == null && s.vacated) stopAt = s.time + 10;
      return stopAt != null && s.time > stopAt;
    });
  } },

  /* C172, LSZF: full power, 8° pitch — the light aircraft's ground roll, the lift-off, the climb, the prop thrust */
  'c172-climb': { mission: 'lszf-pattern', fly: ({ run, set }) => {
    set({ paused: false, parkBrake: false, engineState: 'running', enginePower: 1, magnetos: 'BOTH', lever: 1, pitchT: 8 });
    run(120);
  } },

  /* A220 at FL350: selected V/S −1,500 ft/min to FL320 — the moving reference altitude, its capture, ALT hold */
  'a220-vs': { mission: 'evra-approach', fly: ({ run, set }) => {
    set({ paused: false, altManaged: false, altT: 32000, vsT: -1500, vsSelected: true });
    run(180);
  } },

  /* Avro 504K over Melun: the rotary engine's gyroscopic precession — a pull, then a bank each way, at full power. The
     stick self-centres without a key (core/input.js), so the attitude targets are held every frame */
  'avro-gyro': { mission: 'melun-1918', fly: ({ run, set }) => {
    set({ paused: false, engineState: 'running', enginePower: 1, lever: 1 });
    const hold = (pitchT, rollT) => () => { set({ pitchT, rollT }); };
    run(20, hold(8, 0));
    run(15, hold(8, -30));
    run(20, hold(2, 30));
  } },

  /* Bf 109, Hahnweide: full power, takeoff and climb — the coolant heat balance against the day's air */
  'bf109-cooling': { mission: 'hahnweide-1944', fly: ({ run, set }) => {
    set({ paused: false, parkBrake: false, engineState: 'running', enginePower: 1, magnetos: 'BOTH', lever: 1, pitchT: 8 });
    run(180);
  } },

  /* A350 from the approach, AP and A/THR off, the nose pushed down: the crash check */
  'a350-crash': { mission: 'lszh-approach', fly: ({ run, set }) => {
    set({ paused: false, ap: false, athr: false, lever: 0.6, pitchT: -12 });
    run(120, s => s.crashed);
  } },

  /* E190, LSGG stand 10: the pushback along the taxi route, on sim time */
  'e190-pushback': { mission: 'lsgg-takeoff', fly: ({ run, set, S }) => {
    set({ paused: false, parkBrake: false, pushbackStart: S().time ?? 0 });
    run(75);
  } },
};

/* The state recorded per sample — what core/physics.js writes, and the few products it decides */
const FIELDS = ['time', 'alt', 'spd', 'gs', 'lat', 'lon', 'hdg', 'pitch', 'roll', 'vs', 'pitchRate', 'rollRate',
                'beta', 'yawDev', 'latAccel', 'tacRudder', 'wow', 'touchdownVS', 'groundRollT', 'flapPos', 'gearAnim',
                'speedBrake', 'autobrake', 'autobrakeActive', 'thrustReverser', 'coolantTemp', 'ilsLoc', 'ilsGs',
                'locCaptured', 'gsCaptured', 'vsSelected', 'fieldElev', 'vacated', 'pushbackDone', 'crashed', 'crashReason', 'fma'];

async function fly(page, name) {
  const sc = SCENARIOS[name];
  await page.goto(`/?mission=${sc.mission}&test=1`);
  await page.waitForFunction(() => window.simReady === true);
  /* the engine module, imported before the run — the run itself stays synchronous */
  return page.evaluate(async ({ body, fields }) => {
    const { setEngineFactor } = await import('/core/engine.js');
    const S   = () => window.simGetState();
    const set = (p) => window.simSetState(p);
    const fail = () => setEngineFactor('failure', 0, 0);           // ENG 1
    const trace = [];
    const sample = () => { const s = S(), o = {};
      for (const k of fields) o[k] = k === 'fma' ? JSON.stringify(s.fma ?? null) : (s[k] === undefined ? null : s[k]);
      trace.push(o); };
    const run = (seconds, each) => {
      sample();
      for (let i = 1; i <= seconds * 60; i++) {
        if (each && each(S())) break;
        window.simStep(1, 1 / 60);
        if (i % 120 === 0) sample();
        if (S().crashed) break;
      }
      sample();                                                    // the last state
    };
    (0, eval)(`(${body})`)({ run, set, fail, S });
    return trace;
  }, { body: sc.fly.toString(), fields: FIELDS });
}

/* The first difference, named: sample, time, field, stored → now */
function firstDiff(want, got) {
  if (want.length !== got.length) return `${got.length} samples, stored ${want.length}`;
  for (let i = 0; i < want.length; i++)
    for (const k of Object.keys(want[i]))
      if (!Object.is(want[i][k], got[i][k]))
        return `sample ${i} (t = ${want[i].time}): ${k} ${JSON.stringify(want[i][k])} → ${JSON.stringify(got[i][k])}`;
  return null;
}

test.describe.configure({ timeout: 240_000 });

for (const name of Object.keys(SCENARIOS)) {
  test(`fingerprint: ${name}`, async ({ page }) => {
    const trace = await fly(page, name);
    const file  = new URL(`${name}.json`, DIR);
    if (!UPDATE) expect(existsSync(file), `no stored trace — record it with UPDATE_FINGERPRINTS=1`).toBe(true);
    if (UPDATE) {
      mkdirSync(DIR, { recursive: true });
      writeFileSync(file, '[\n' + trace.map(o => JSON.stringify(o)).join(',\n') + '\n]\n');   // a sample per line — a diff shows where
      test.info().annotations.push({ type: 'recorded', description: `${trace.length} samples` });
      return;
    }
    /* through JSON as the stored trace went (−0 is written as 0); doubles round-trip exactly */
    expect(firstDiff(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(JSON.stringify(trace)))).toBeNull();
  });
}
