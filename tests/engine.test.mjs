/**
 * Engine lifecycle — pure tests for core/engine.js (no browser, no audio).
 * The start and the shutdown run on sim time: a cold start completes by stepping tickEngine,
 * with no AudioContext anywhere. Also locks each aircraft's engine.startTime to the length of
 * the start-up recording core/sound.js plays for it, so the sound and the engine finish together.
 *
 * Run:  node --test tests/engine.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { S, setState } from '../core/state.js';
import { startEngine, stopEngine, engineQuit, tickEngine, initialEngine, hasStartSequence, setEngineFactor,
         apuMaster, apuStart, apuFire, engineMaster, adoptEngineFields, engineAvailable, coreAtN1, engineOilLow,
         engineRpm, throttle, throttleFrac, resetOilAlerts, engineCondition, engineReading } from '../core/engine.js';
import { levelTrim } from '../core/trim.js';
import { alertText } from '../core/alerts.js';
import { command } from '../core/commands.js';
import { startRecording, apuStartRecording } from '../core/sound.js';
import { tickThrust } from '../core/thrust.js';
import { tickElectrical } from '../core/electrical.js';
import { tickFuel } from '../core/fuel.js';
import { loadAircraft } from './load-aircraft.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const load = (id) => loadAircraft(id);   // with its engine spec (the engine catalogue), as a mission loads it
const AIRCRAFT = readdirSync(join(here, '..', 'aircraft')).filter(f => f.endsWith('.json')).map(f => load(f.slice(0, -5)));

/** Set single engine fields the way the test API does (simSetState): into every engine too */
const set = (patch) => { setState(patch); adoptEngineFields(patch); };

/** Fresh cold engine on `aircraft`; returns a stepper that runs tickEngine for `s` seconds. */
function cold(aircraft, extra = {}) {
  const patch = { aircraft, engineState: 'off', engineStartT: null, engineStopT: null, enginePower: 0, n1: 0,
                  coolantState: null, fuelShutoff: false, fuelLeft: null, magnetos: 'BOTH', engineTemp: 0, switches: {},
                  masterBat: true, engineFactors: { failure: 1, ice: 1, seizure: 1, battery: 1, crash: 1 },
                  wow: true, spd: 0, ...extra };   // cold — on the ground, standing (S's defaults are airborne)
  setState({ engines: [], ...patch });
  adoptEngineFields(patch);   // one engine entry per engine.count, from the single fields
  return (s, dt = 0.1) => { for (let t = 0; t < s - 1e-9; t += dt) tickEngine(dt); };
}

test('every start time matches the length of the start-up recording that plays for it', () => {
  const SR = 8000;
  for (const a of AIRCRAFT.filter(a => hasStartSequence(a.engine ?? {}))) {
    const sound = a.sound?.engineType ?? 'geared-turbofan';   // the default index.html gives sound.js
    const len   = startRecording(sound, SR).length / SR;
    assert.ok(Math.abs(len - a.engine.startTime) < 0.05, `${a.id}: engine.startTime ${a.engine.startTime} s, recording ${len.toFixed(2)} s`);
  }
});

test('a piston cold start completes on sim time, without audio', () => {
  const step = cold(load('c172'), { magnetos: 'START' });
  startEngine();
  assert.equal(S.engineState, 'starting');
  assert.equal(S.enginePower, 0.01);
  step(2.7);
  assert.equal(S.engineState, 'starting');
  step(0.2);
  assert.equal(S.engineState, 'running');
  assert.equal(S.enginePower, 1.0);
  assert.equal(S.magnetos, 'BOTH');          // the key springs back from START
  assert.equal(S.engineStartT, null);
});

test('an electric starter needs BAT on — a refused start springs the key back to BOTH', () => {
  const ac = load('c172');
  const step = cold(ac, { masterBat: false, magnetos: 'START' });
  startEngine(); step(3);
  assert.equal(S.engineState, 'off');
  assert.equal(S.magnetos, 'BOTH');
  setState({ masterBat: true, magnetos: 'START' });
  startEngine();
  assert.equal(S.engineState, 'starting');
  /* no starter declared → no battery condition (the Bf 109's inertia starter) */
  cold(load('bf109'), { masterBat: false });
  startEngine();
  assert.equal(S.engineState, 'starting');
});

test('no start with the fuel shutoff closed or a seized engine; none while running', () => {
  cold(load('c172'), { fuelShutoff: true, fuelLeft: 90 });
  startEngine();
  assert.equal(S.engineState, 'off');
  cold(load('bf109'), { coolantState: 'failed' });
  startEngine();
  assert.equal(S.engineState, 'off');
  const step = cold(load('c172'));
  startEngine(); step(3);
  startEngine();
  assert.equal(S.engineState, 'running');
});

test('a piston shutdown runs down for engine.stopTime, then the engine is off', () => {
  const ac = load('robin-dr400');
  const step = cold(ac);
  startEngine(); step(3);
  stopEngine();
  assert.equal(S.engineState, 'shutdown');
  step(ac.engine.stopTime - 0.2);
  assert.equal(S.engineState, 'shutdown');
  step(0.3);
  assert.equal(S.engineState, 'off');
  assert.equal(S.engineStopT, null);
});

test('a piston engine cannot be started while it runs down — only once it is off', () => {
  const ac = load('bf109');
  const step = cold(ac);
  startEngine(); step(ac.engine.startTime + 0.2);
  stopEngine(); step(1);
  startEngine();
  assert.equal(S.engineState, 'shutdown');
  step(ac.engine.stopTime);
  assert.equal(S.engineState, 'off');
  startEngine();
  assert.equal(S.engineState, 'starting');
});

test('a turbofan can be restarted while the fan spools down', () => {
  const step = cold(load('a350'));
  startEngine(); step(60);
  set({ n1: 22 });
  stopEngine(); step(2);
  startEngine();
  assert.equal(S.engineState, 'starting');
});

test('a turbofan start ends at engine.startTime, its shutdown when the fan has run down', () => {
  const ac = load('a350');
  const step = cold(ac);
  startEngine();
  step(ac.engine.startTime - 0.2);
  assert.equal(S.engineState, 'starting');
  step(0.3);
  assert.equal(S.engineState, 'running');
  set({ n1: 22 });
  stopEngine();
  step(5);
  assert.equal(S.engineState, 'shutdown');   // the fan is still turning (N1 comes from physics)
  set({ n1: 0.3 });
  step(0.1);
  assert.equal(S.engineState, 'off');
});

test('a turbofan start also ends once the fan reaches idle', () => {
  const step = cold(load('a350'));
  startEngine(); step(10);
  set({ n1: 22 * 0.96 });
  step(0.1);
  assert.equal(S.engineState, 'running');
});

test('fuel starvation or a seizure stops the engine at once', () => {
  const step = cold(load('c172'));
  startEngine(); step(3);
  engineQuit();
  assert.equal(S.engineState, 'off');
});

test('the electric motor follows MASTER + BATT EN + PWR EN', () => {
  const step = cold(load('velis-hb-syq'), { switches: { master: true, battEn: true, pwrEn: false } });
  step(0.1);
  assert.equal(S.engineState, 'off');
  setState({ switches: { master: true, battEn: true, pwrEn: true } });
  step(0.1);
  assert.equal(S.engineState, 'running');
  assert.equal(S.enginePower, 1.0);
  setState({ switches: { master: true, battEn: false, pwrEn: true } });
  step(0.1);
  assert.equal(S.engineState, 'off');
});

test('engines without a start sequence ignore start and stop', () => {
  cold(load('tu95'), { engineState: 'running', enginePower: 1 });
  stopEngine();
  assert.equal(S.engineState, 'running');
});

test('initial state: cold on the ground with a start sequence, running otherwise', () => {
  assert.equal(initialEngine(load('c172'), { onGround: true,  spd: 0 }).engineState, 'off');
  assert.equal(initialEngine(load('c172'), { onGround: false, spd: 100 }).engineState, 'running');
  assert.equal(initialEngine(load('velis-hb-syq'), { onGround: true, spd: 0 }).engineState, 'off');
  assert.equal(initialEngine(load('tu95'), { onGround: true, spd: 0 }).engineState, 'running');
  const a350 = load('a350');
  const air  = initialEngine(a350, { onGround: false, spd: 250 });
  assert.equal(air.engineState, 'running');
  assert.ok(air.n1 > (a350.engine.idleN1 ?? 22));
  assert.equal(initialEngine(a350, { onGround: true, spd: 0 }).n1, 0);
});

test('turbofan: the thrust lever sets the command, the engine spools N1 toward it (8 s up)', () => {
  const ac = load('a350');
  cold(ac, { engineState: 'running', n1: 22, athr: false, wow: true, lever: 1, crashed: false, paused: false, envelope: undefined });
  tickThrust(0.1);
  assert.deepEqual(S.n1Cmd, [100, 100]);                       // full levers → 100 % (A/THR off), one per engine
  for (let t = 0; t < 8 - 1e-9; t += 0.1) { tickThrust(0.1); tickEngine(0.1); }
  const expect = 22 + (100 - 22) * (1 - Math.exp(-1));         // one time constant
  assert.ok(Math.abs(S.n1 - expect) < 0.5, `N1 ${S.n1.toFixed(2)} after 8 s, expected ≈ ${expect.toFixed(2)}`);
});

test('turbofan: after a fuel cutoff the fan coasts down and the engine reaches off by itself', () => {
  const step = cold(load('a350'), { engineState: 'running', n1: 22, n1Cmd: 22 });
  stopEngine();
  step(40);
  assert.equal(S.engineState, 'shutdown');                     // 22 · e^(−40/12) ≈ 0.8 % — still turning
  step(8);
  assert.equal(S.engineState, 'off');                          // < 0.5 % after ≈ 45 s
});

test('power is the lifecycle share × the causes — off 0, starting 0.01, running 1', () => {
  const step = cold(load('c172'));
  assert.equal(S.enginePower, 0);
  startEngine();
  assert.equal(S.enginePower, 0.01);
  step(3);
  assert.equal(S.enginePower, 1);
  stopEngine();
  assert.equal(S.enginePower, 1);                // the run-down keeps it until off
  step(4);
  assert.equal(S.engineState, 'off');
  assert.equal(S.enginePower, 0);                // off makes no power — no fuel burn after a shutdown
});

test('causes combine instead of overwriting each other (failure ramp × carb ice)', () => {
  const step = cold(load('c172'));
  startEngine(); step(3);
  setEngineFactor('failure', 0.5);
  setEngineFactor('ice', 0.8);
  assert.ok(Math.abs(S.enginePower - 0.4) < 1e-9);
  setEngineFactor('ice', 1);                     // carb heat clears the ice — the failure stays
  assert.equal(S.enginePower, 0.5);
});

test('a restart does not heal a partial failure; a crash makes no power', () => {
  const step = cold(load('c172'));
  startEngine(); step(3);
  setEngineFactor('failure', 0.6);
  engineQuit();
  assert.equal(S.enginePower, 0);
  startEngine(); step(3);
  assert.equal(S.enginePower, 0.6);
  setEngineFactor('crash', 0);
  assert.equal(S.enginePower, 0);
});

test('a cold aircraft loads with no power, an airborne one with full power and no factors', () => {
  const c = initialEngine(load('a350'), { onGround: true, spd: 0 });
  assert.equal(c.enginePower, 0);
  const a = initialEngine(load('a350'), { onGround: false, spd: 250 });
  assert.equal(a.enginePower, 1);
  assert.deepEqual(a.engineFactors, { failure: 1, ice: 1, seizure: 1, battery: 1, crash: 1 });
});

test('a misspelled cause throws', () => {
  assert.throws(() => setEngineFactor('icing', 0.5), /unknown power factor/);
});

test('every APU start time matches the APU start-up recording', () => {
  const SR = 8000, len = apuStartRecording(SR).length / SR;
  for (const a of AIRCRAFT.filter(a => a.apu))
    assert.ok(Math.abs(len - a.apu.startTime) < 0.05, `${a.id}: apu.startTime ${a.apu.startTime} s, recording ${len.toFixed(2)} s`);
});

test('APU: MASTER + battery power, START, running after apu.startTime; MASTER off or fire stops it', () => {
  const ac = load('a350');
  const step = cold(ac, { essentialBusPowered: false, apuMasterOn: false, apuState: 'off', apuFireArmed: false });
  apuStart();
  assert.equal(S.apuState, 'off');                    // no MASTER
  apuMaster(true);
  apuStart();
  assert.equal(S.apuState, 'off');                    // no battery power on the essential bus
  setState({ essentialBusPowered: true });
  apuStart();
  assert.equal(S.apuState, 'starting');
  step(ac.apu.startTime - 0.2);
  assert.equal(S.apuState, 'starting');
  step(0.3);
  assert.equal(S.apuState, 'running');
  assert.equal(S.apuRunning, true);
  apuMaster(false);
  assert.equal(S.apuState, 'off');
  apuMaster(true); apuStart(); step(ac.apu.startTime + 0.1);
  apuFire();
  assert.equal(S.apuState, 'off');
  assert.equal(S.apuMasterOn, false);
  assert.equal(S.apuFireArmed, true);
});

test('no APU in the data → START does nothing', () => {
  cold(load('tu95'), { apuMasterOn: true, essentialBusPowered: true, apuState: 'off' });
  apuStart();
  assert.equal(S.apuState, 'off');
});

test('ENG MASTER: IGN/START + AC power starts, no AC power drops it back, NORM only latches', () => {
  const step = cold(load('a340'), { engMasters: [false, false, false, false], engMode: 'IGN+START', acBusPowered: false });
  engineMaster(0, true);
  assert.deepEqual(S.engMasters, [false, false, false, false]);   // no AC power — the switch drops back
  assert.equal(S.engineState, 'off');
  setState({ acBusPowered: true });
  engineMaster(0, true);
  assert.deepEqual(S.engMasters, [true, false, false, false]);
  assert.equal(S.engineState, 'starting');
  setState({ engMode: 'NORM' });
  engineMaster(1, true);                                         // NORM: latches, no start of its own
  assert.deepEqual(S.engMasters, [true, true, false, false]);
  assert.equal(S.engines[1].state, 'off');                       // ENG 2 didn't start
  step(60);
  engineMaster(1, false);                                        // ENG 2 off — ENG 1 keeps running
  assert.equal(S.engines[0].state, 'running');
  engineMaster(0, false);                                        // ENG 1 off — its fuel cut
  assert.equal(S.engines[0].state, 'shutdown');
  assert.equal(S.engineState, 'shutdown');
});

test('Q on a turbofan (stopEngine) sets the ENG MASTER switches to OFF — they are the fuel cutoff', () => {
  const step = cold(load('a350'), { engMasters: [true, true], engineState: 'running', n1: 22 });
  stopEngine();
  assert.deepEqual(S.engMasters, [false, false]);
});

test('mission load: one ENG MASTER per engine — off when cold, on when the engines run', () => {
  assert.deepEqual(initialEngine(load('a340'), { onGround: true,  spd: 0 }).engMasters,   [false, false, false, false]);
  assert.deepEqual(initialEngine(load('a340'), { onGround: false, spd: 250 }).engMasters, [true, true, true, true]);
});

test('S.engines holds one entry per engine — the A340 has four, the C172 one', () => {
  setState({ engines: [], ...initialEngine(load('a340'), { onGround: true, spd: 0 }) });
  assert.equal(S.engines.length, 4);
  setState({ engines: [], ...initialEngine(load('c172'), { onGround: true, spd: 0 }) });
  assert.equal(S.engines.length, 1);
});

test('stage 1: every engine goes through the same start and spool; the single fields match them', () => {
  const ac = load('a340');
  const patch = initialEngine(ac, { onGround: true, spd: 0 });
  setState({ aircraft: ac, paused: false, crashed: false, n1Cmd: 22, lever: 0, wow: true, thrustReverser: false, ...patch });
  startEngine();
  for (let t = 0; t < 30; t += 0.1) tickEngine(0.1);
  const n1s = S.engines.map(e => e.n1);
  assert.ok(n1s.every(n => n === n1s[0]), `N1 ${n1s}`);                    // identical, to the last bit
  assert.ok(S.engines.every(e => e.state === 'starting'));
  assert.equal(S.n1, n1s[0]);
  assert.equal(S.engineState, 'starting');
  assert.equal(S.engineStartT, S.engines[0].startT);
  for (let t = 0; t < 30; t += 0.1) tickEngine(0.1);
  assert.ok(S.engines.every(e => e.state === 'running'));
  assert.equal(S.enginePower, 1);
});

test('the single fields are derived: the highest state, the largest N1 and power', () => {
  const ac = load('a340');
  setState({ aircraft: ac, ...initialEngine(ac, { onGround: true, spd: 0 }) });
  /* differing engines don't happen in stage 1 yet — build the array by hand */
  const e = (state, n1, power) => ({ state, startT: state === 'starting' ? 3 : null, stopT: null, n1, factors: S.engineFactors, power });
  setState({ engines: [e('off', 0, 0), e('starting', 5, 0.01), e('running', 40, 1), e('off', 0, 0)] });
  setEngineFactor('crash', 1);   // any change publishes the single fields from the array
  assert.equal(S.engineState, 'running');
  assert.equal(S.n1, 40);
  assert.equal(S.enginePower, 1);
  assert.equal(S.engineStartT, 3);
});

/* ── Stage 2: the engines differ ── */

function runningTwin(id = 'b777-300er', n1 = 90) {
  const ac = load(id);
  setState({ aircraft: ac, paused: false, crashed: false, wow: false, spd: 250, lever: 1, thrustReverser: false,
             n1Cmd: n1, engMode: 'IGN+START', acBusPowered: true,
             ...initialEngine(ac, { onGround: false, spd: 250 }) });
  setState({ engines: S.engines.map(e => ({ ...e, n1 })) });
  return ac;
}

test('ENG MASTER i starts and stops engine i only', () => {
  const ac = load('a350');
  setState({ aircraft: ac, paused: false, crashed: false, n1Cmd: 22, engMode: 'IGN+START', acBusPowered: true,
             ...initialEngine(ac, { onGround: true, spd: 0 }) });
  engineMaster(1, true);                                         // ENG 2 first
  assert.deepEqual(S.engines.map(e => e.state), ['off', 'starting']);
  for (let t = 0; t < 60; t += 0.1) tickEngine(0.1);
  assert.deepEqual(S.engines.map(e => e.state), ['off', 'running']);
  assert.equal(S.engineState, 'running');                         // the single field: the highest state
  engineMaster(1, false);
  assert.deepEqual(S.engines.map(e => e.state), ['off', 'shutdown']);
  assert.deepEqual(S.engMasters, [false, false]);
});

test('a power failure on ENG 1 caps its N1 — at 0 it flames out and windmills; ENG 2 is untouched', () => {
  runningTwin();
  setEngineFactor('failure', 0.5, 0);
  assert.equal(engineAvailable(S.engines[0]), 0.5);
  assert.equal(engineAvailable(S.engines[1]), 1);
  for (let t = 0; t < 90; t += 0.1) tickEngine(0.1);           // spool-down τ 15 s — settled after 90 s
  const cap = 22 + 78 * 0.5;                                       // idle + (100 − idle) · power
  assert.ok(Math.abs(S.engines[0].n1 - cap) < 0.5, `ENG 1 N1 ${S.engines[0].n1.toFixed(1)}, cap ${cap}`);
  assert.ok(Math.abs(S.engines[1].n1 - 90) < 0.1);
  setEngineFactor('failure', 0, 0);
  for (let t = 0; t < 90; t += 0.1) tickEngine(0.1);
  const wm = (250 - 60) * 0.12;                                      // the airflow turns the fan: 22.8 % at 250 kt
  assert.ok(Math.abs(S.engines[0].n1 - wm) < 0.5, `ENG 1 N1 ${S.engines[0].n1.toFixed(2)} windmilling, expected ≈ ${wm}`);
  assert.ok(Math.abs(S.engines[0].core - wm / 2) < 0.5, `ENG 1 core ${S.engines[0].core.toFixed(2)}`);
  assert.equal(S.engines[0].state, 'running');                     // still selected on — but no power (ENG FAIL)
  assert.equal(S.n1, S.engines[1].n1);                             // the single field: the larger N1
});

test('Q stops all engines; a stop on one engine leaves the others', () => {
  runningTwin('a340');
  stopEngine(2);
  assert.deepEqual(S.engines.map(e => e.state), ['running', 'running', 'shutdown', 'running']);
  assert.deepEqual(S.engMasters, [true, true, false, true]);
  stopEngine();
  assert.ok(S.engines.every(e => e.state === 'shutdown'));
});

test('an airliner lined up on the runway has its engines running; at a stand it is cold; light aircraft stay cold', () => {
  const b777 = load('b777-300er');
  const lined = initialEngine(b777, { onGround: true, spd: 0, onRunway: true });
  assert.equal(lined.engineState, 'running');
  assert.deepEqual(lined.engMasters, [true, true]);
  assert.equal(lined.n1, b777.engine.idleN1 ?? 22);                 // at idle
  assert.equal(initialEngine(b777, { onGround: true, spd: 0, onRunway: false }).engineState, 'off');
  assert.equal(initialEngine(load('c172'), { onGround: true, spd: 0, onRunway: true }).engineState, 'off');
});

/* ── Stage 2c: the core ── */

test('core: idle N1 gives core idle (60 %), full N1 gives 100 %', () => {
  const eng = load('b777-300er').engine;
  assert.equal(coreAtN1(eng.idleN1 ?? 22, eng), 60);
  assert.equal(coreAtN1(100, eng), 100);
});

test('the generators run off the core: online at idle on the runway', () => {
  const ac = load('b777-300er');
  setState({ aircraft: ac, wow: true, spd: 0, paused: false, crashed: false, n1Cmd: 22, lever: 0,
             ...initialEngine(ac, { onGround: true, spd: 0, onRunway: true }) });
  for (let t = 0; t < 2; t += 0.1) tickEngine(0.1);
  assert.ok(Math.abs(S.engines[0].core - 60) < 0.1, `core ${S.engines[0].core}`);
  tickElectrical(0.1);
  assert.deepEqual(S.engGenOn, [true, true]);                     // N1 22 % — the old N1 > 56 % rule had them off
});

test('the start: the core follows the start profile — ~25 % at light-off, idle at the end', () => {
  const ac = load('b777-300er');
  setState({ aircraft: ac, wow: true, spd: 0, paused: false, crashed: false, n1Cmd: 22, lever: 0,
             ...initialEngine(ac, { onGround: true, spd: 0 }) });
  startEngine();
  const T = ac.engine.startTime;
  for (let t = 0; t < T * 0.35 - 1e-9; t += 0.1) tickEngine(0.1);
  assert.ok(Math.abs(S.engines[0].core - 25) < 1, `core ${S.engines[0].core.toFixed(1)} at light-off`);
  for (let t = 0; t < T * 0.65; t += 0.1) tickEngine(0.1);
  assert.equal(S.engines[0].state, 'running');
  assert.ok(S.engines[0].core > 55, `core ${S.engines[0].core.toFixed(1)} at the end of the start`);
});

test('in flight a flamed-out engine windmills: its core is too slow for the generator', () => {
  runningTwin();
  setState({ elecCtl: {} });                                     // every switch at its default
  setEngineFactor('failure', 0, 0);
  for (let t = 0; t < 90; t += 0.1) tickEngine(0.1);
  tickElectrical(0.1);
  assert.deepEqual(S.engGenOn, [false, true]);
});

test('a shutdown in flight ends when the fan has run down to its windmill speed', () => {
  runningTwin();
  stopEngine(0);
  for (let t = 0; t < 120; t += 0.1) tickEngine(0.1);
  assert.equal(S.engines[0].state, 'off');
  assert.ok(S.engines[0].n1 > 20, `windmilling at ${S.engines[0].n1.toFixed(1)} %`);
});

/* ── Stage 2c part 2: EGT, fuel flow, oil pressure ── */

function idleOnRunway() {
  const ac = load('b777-300er');
  setState({ aircraft: ac, wow: true, spd: 0, alt: 22, paused: false, crashed: false, n1Cmd: 22, lever: 0,
             thrustReverser: false, fuelLeft: null, warnings: {}, metar: { temp: 15 }, mission: {},
             ...initialEngine(ac, { onGround: true, spd: 0, onRunway: true }) });
  return ac;
}

test('at idle: EGT ≈ 400 °C, oil ≈ 37 psi, fuel flow a few hundred kg/h; at takeoff thrust they rise', () => {
  idleOnRunway();
  for (let t = 0; t < 30; t += 0.1) tickEngine(0.1);
  const e = S.engines[0];
  assert.ok(Math.abs(e.egt - 400) < 5, `EGT ${e.egt.toFixed(0)}`);
  assert.ok(Math.abs(e.oil - 37.2) < 1, `oil ${e.oil.toFixed(1)}`);
  assert.ok(e.ff > 200 && e.ff < 600, `FF ${e.ff.toFixed(0)}`);
  setState({ n1Cmd: 100 });
  for (let t = 0; t < 60; t += 0.1) tickEngine(0.1);
  const t1 = S.engines[0];
  assert.ok(t1.egt > 800, `EGT ${t1.egt.toFixed(0)} at takeoff thrust`);
  assert.ok(t1.oil > 75, `oil ${t1.oil.toFixed(0)}`);
  assert.ok(t1.ff > 10000, `FF ${t1.ff.toFixed(0)} — the GE90 at takeoff`);
});

test('the start: EGT rises at light-off toward the start peak, oil comes up with the core', () => {
  const ac = load('b777-300er');
  setState({ aircraft: ac, wow: true, spd: 0, alt: 22, paused: false, crashed: false, n1Cmd: 22, lever: 0, metar: { temp: 15 }, mission: {},
             ...initialEngine(ac, { onGround: true, spd: 0 }) });
  startEngine();
  const T = ac.engine.startTime;
  for (let t = 0; t < T * 0.3; t += 0.1) tickEngine(0.1);
  assert.ok(S.engines[0].egt < 30, `EGT ${S.engines[0].egt.toFixed(0)} before light-off`);
  for (let t = 0; t < T * 0.2; t += 0.1) tickEngine(0.1);
  assert.ok(S.engines[0].egt > 500, `EGT ${S.engines[0].egt.toFixed(0)} after light-off`);
  for (let t = 0; t < T * 0.6; t += 0.1) tickEngine(0.1);
  assert.equal(S.engines[0].state, 'running');
  assert.ok(S.engines[0].oil > 25, `oil ${S.engines[0].oil.toFixed(0)}`);
});

test('a failed engine in flight: its own alert, ENG1_OIL_PRESS (the ECAM: ENG 1 OIL LO PR); one shut down (master off) does not warn', () => {
  runningTwin();
  setState({ fuelLeft: null, warnings: {} });
  resetOilAlerts();
  for (let t = 0; t < 5; t += 0.1) tickEngine(0.1);
  assert.equal(S.warnings.ENG1_OIL_PRESS, undefined);
  setEngineFactor('failure', 0, 0);
  for (let t = 0; t < 90; t += 0.1) tickEngine(0.1);
  assert.ok(engineOilLow(S.engines[0]), `oil ${S.engines[0].oil.toFixed(1)} windmilling`);
  assert.equal(S.engines[0].ff, 0);
  assert.equal(S.warnings.ENG1_OIL_PRESS, 'warning');
  assert.equal(S.warnings.ENG2_OIL_PRESS, undefined, 'engine 2 runs on');
  assert.equal(alertText('ENG1_OIL_PRESS', 'airbus'), 'ENG 1 OIL LO PR');
  stopEngine(0);                                                   // master off — the ECAM inhibits it
  for (let t = 0; t < 120; t += 0.1) tickEngine(0.1);
  assert.equal(S.warnings.ENG1_OIL_PRESS, undefined);
});

test('OIL PRESS on a light aircraft: below its POH\'s 20 psi — on with the engine stopped, off running at idle (the C172)', () => {
  const step = cold(load('c172'), { warnings: {}, lever: 0, paused: true });
  resetOilAlerts();
  step(0.1);
  assert.equal(S.warnings.OIL_PRESS, 'warning', 'stopped: 0 psi');
  set({ engineState: 'running', enginePower: 1 }); step(0.1);
  assert.equal(S.warnings.OIL_PRESS, undefined, `idle: ${S.engines[0].oil} psi`);
});

test('OIL PRESS per engine on a multi-engine aircraft — the Tu-95 with ENG 3 stopped; none on the Avro or the Velis', () => {
  const step = cold(load('tu95'), { engineState: 'running', enginePower: 1, lever: 0.5, warnings: {}, paused: true });
  resetOilAlerts();
  step(0.1);
  assert.deepEqual(Object.keys(S.warnings).filter(k => /OIL/.test(k)), []);
  engineQuit(2); step(0.1);
  assert.deepEqual(Object.keys(S.warnings).filter(k => /OIL/.test(k)), ['ENG3_OIL_PRESS']);
  assert.equal(alertText('ENG3_OIL_PRESS', 'analog'), 'ENG 3 OIL PRESS');
  for (const id of ['avro504', 'velis-hb-syq']) {
    const st = cold(load(id), { warnings: {}, paused: true }); resetOilAlerts(); st(0.1);
    assert.equal(S.warnings.OIL_PRESS, undefined, id);
  }
});

/* ── RPM — the engine's own (core/engine.js), read by the panels, the status bar and the sound ── */

test('rpm running: idle to max with the throttle, scaled by the engine\'s power (the DB 601: 550–2800)', () => {
  const bf = load('bf109'), step = cold(bf);
  set({ engineState: 'running', enginePower: 1, lever: 0 });
  assert.equal(Math.round(engineRpm(0)), 550);
  set({ lever: 1 });
  assert.equal(Math.round(engineRpm(0)), 2800);
  set({ lever: 0.5 });
  assert.equal(Math.round(engineRpm(0)), 1675);
  step(0.1);
  assert.equal(Math.round(S.engines[0].rpm), 1675, 'stored on the tick for the readers of the array');
});

/* ── The power lever — one per engine (memory: project_power_setting, piece 1) ── */

test('the throttle: every engine\'s own lever — all of them, or one by its index; the single field is the largest', () => {
  const tu = load('tu95'), step = cold(tu);
  set({ engineState: 'running', enginePower: 1 });
  assert.equal(throttle(0.6), true);
  assert.deepEqual(S.engines.map(e => e.lever), [0.6, 0.6, 0.6, 0.6]);
  assert.equal(throttle(0.6), false, 'the same value again is refused');
  assert.equal(command('throttle', { lever: 0.2, engine: 2 }, { source: 'test' }), true);
  assert.deepEqual(S.engines.map(e => e.lever), [0.6, 0.6, 0.2, 0.6]);
  assert.equal(S.lever, 0.6);
  assert.equal(throttleFrac(), 0.6);
  step(0.1);
  assert.ok(S.engines[2].rpm < S.engines[0].rpm, `engine 3 runs on its own lever: ${S.engines[2].rpm} < ${S.engines[0].rpm}`);
  assert.equal(throttle(1.5), true); assert.equal(S.lever, 1, 'clamped to 0…1');
  assert.equal(throttle('x'), false);
});

test('the throttle: a turbofan\'s thrust levers are its engines\' levers too — all, or one; manual N1 follows each its own', () => {
  const a = load('a340'), step = cold(a, { engineState: 'running', enginePower: 1, n1: 22, athr: false, wow: true, crashed: false, paused: false });
  assert.equal(throttle(0.7), true);
  assert.deepEqual(S.engines.map(e => e.lever), [0.7, 0.7, 0.7, 0.7]);
  assert.equal(throttleFrac(), 0.7);
  assert.equal(command('throttle', { lever: 0, engine: 1 }, { source: 'test' }), true);   // ENG 2 retarded
  tickThrust(0.1);
  const idle = a.engine.idleN1, at = (l) => idle + (100 - idle) * l;
  assert.deepEqual(S.n1Cmd, [at(0.7), idle, at(0.7), at(0.7)], 'idle + (100 − idle) × lever, per engine');
  for (let t = 0; t < 20; t += 0.1) { tickThrust(0.1); tickEngine(0.1); }
  assert.ok(S.engines[1].n1 < 25 && S.engines[0].n1 > 70, `ENG 2 stays at idle: ${S.engines.map(e => e.n1.toFixed(0))}`);
});

test('the lever and N1 at the mission load: cold 0; in the air the trim\'s (core/trim.js) — the thrust for level flight', () => {
  const bf = load('bf109'), a = load('a340');
  assert.equal(initialEngine(bf, { onGround: true, spd: 0 }).lever, 0);
  const air = initialEngine(bf, { onGround: false, spd: 180, alt: 2000 });
  assert.equal(air.lever, levelTrim(bf, { iasKt: 180, altFt: 2000 }).lever);
  assert.ok(air.engines.every(e => e.lever === air.lever));
  const jet = initialEngine(a, { onGround: false, spd: 250, alt: 10000 }), t = levelTrim(a, { iasKt: 250, altFt: 10000 });
  assert.equal(jet.lever, t.lever);
  assert.ok(Math.abs(jet.n1 - t.n1) < 1e-9, 'a turbofan: the trim\'s N1');
  const given = { n1: 61, lever: 0.5 };
  assert.equal(initialEngine(a, { onGround: false, spd: 250, trim: given }).lever, 0.5);   // the mission load passes its trim
});

/* ── Oil temperature — each engine its own (piece 6, step 1) ── */

test('oil temperature per engine: a stopped engine cools toward the outside air while the others stay warm (the Tu-95)', () => {
  const tu = load('tu95');
  const step = cold(tu, { engineState: 'running', enginePower: 1, lever: 0.5, oilTempC: 90, wow: false, alt: 0, paused: false, crashed: false,
                          mission: { weather: { manual: { temp: -20 } } } });
  assert.deepEqual(S.engines.map(e => e.oilTemp), [90, 90, 90, 90]);
  engineQuit(2);                                     // ENG 3 stops (the Tu-95 has no start sequence — stopEngine leaves it)
  step(600);                                         // 10 min
  const [a, b, c, d] = S.engines.map(e => e.oilTemp);
  const coolExp = -20 + 110 * Math.exp(-1);          // one time constant (10 min) from 90 toward −20
  assert.ok(Math.abs(c - coolExp) < 1, `ENG 3 stopped: cooling toward −20 °C — ${c.toFixed(1)}, expected ≈ ${coolExp.toFixed(1)}`);
  for (const t of [a, b, d]) assert.ok(Math.abs(t - 77.5) < 3, `the running engines toward 40 + 75 × 0.5 = 77.5 °C — ${t.toFixed(1)}`);
  assert.equal(S.oilTempC, Math.max(a, b, c, d), 'the single field: the warmest');
});

test('oil temperature: a turbofan\'s heat follows its N1, not the lever; the electric motor has no oil', () => {
  const ac = load('a350');
  const step = cold(ac, { engineState: 'running', enginePower: 1, n1: 100, lever: 0, oilTempC: 40, paused: false, crashed: false, wow: true });
  setState({ n1Cmd: [100, 100] });
  step(1);
  assert.ok(S.engines[0].oilTemp > 40, `full N1 warms the oil — ${S.engines[0].oilTemp.toFixed(2)}`);
  const v = load('velis-hb-syq');
  const stepV = cold(v, { oilTempC: 15, paused: false, crashed: false });
  stepV(60);
  assert.equal(S.engines[0].oilTemp, 15, 'no oil system on an electric motor — unchanged');
});

test('oil temperature at the mission load: in the air 75 °C on every engine; on the ground the value given (the outside air)', () => {
  const tu = load('tu95');
  assert.deepEqual(initialEngine(tu, { onGround: false, spd: 200, oilTemp: 75 }).engines.map(e => e.oilTemp), [75, 75, 75, 75]);
  assert.equal(initialEngine(tu, { onGround: true, spd: 0, oilTemp: -18 }).oilTempC, -18);
});

/* ── Oil pressure — every engine type, in one place (piece 6, step 2) ── */

test('oil pressure: the C172 from its POH — 50 psi at idle rpm, 90 at full rpm, in between with the rpm; 0 stopped', () => {
  const ac = load('c172'), step = cold(ac, { engineState: 'running', enginePower: 1, lever: 0, paused: true });
  step(0.1);
  assert.ok(Math.abs(S.engines[0].oil - 50) < 0.1, `idle: ${S.engines[0].oil}`);
  set({ lever: 1 }); step(0.1);
  assert.ok(Math.abs(S.engines[0].oil - 90) < 0.1, `full rpm: ${S.engines[0].oil}`);
  set({ lever: 0.5 }); step(0.1);
  assert.ok(Math.abs(S.engines[0].oil - 70) < 0.1, `half the rpm range: ${S.engines[0].oil}`);
  engineQuit(); step(0.1);
  assert.equal(S.engines[0].oil, 0);
});

test('oil pressure: the engine\'s own rpm — a failing engine\'s pressure falls with it (the generic Bf 109 curve)', () => {
  const bf = load('bf109'), step = cold(bf, { engineState: 'running', enginePower: 1, lever: 1, paused: true });
  step(0.1);
  const full = S.engines[0].oil;
  assert.ok(Math.abs(full - 7.5 * 14.223) < 0.1, `full: ${full}`);
  setEngineFactor('failure', 0.5); step(0.1);
  assert.ok(S.engines[0].oil < full * 0.6, `half power, half the rpm → ${S.engines[0].oil}`);
});

test('oil pressure: none on a total-loss system (the Avro\'s rotary) or the electric motor', () => {
  for (const id of ['avro504', 'velis-hb-syq']) {
    const step = cold(load(id), { engineState: 'running', enginePower: 1, lever: 1, paused: true });
    step(0.1);
    assert.equal(S.engines[0].oil, 0, id);
  }
});

/* ── Each engine's character (piece 6, step 5) ── */

test('engine character: reproducible per mission and aircraft, different per engine; a new engine is neutral', () => {
  const a = engineCondition('nordmeer-1956|tu95', 0), b = engineCondition('nordmeer-1956|tu95', 0);
  assert.deepEqual(a, b, 'the same mission, the same engine — every time');
  const four = [0, 1, 2, 3].map(k => engineCondition('nordmeer-1956|tu95', k));
  assert.equal(new Set(four.map(c => c.wear.toFixed(6))).size, 4, 'four engines, four characters');
  for (const c of four) {
    assert.ok(c.wear >= 0 && c.wear < 1);
    assert.ok(Math.abs(c.tol.n1) <= 0.35 && Math.abs(c.tol.egt) <= 6 && Math.abs(c.tol.oil) <= 0.02);
  }
  assert.notDeepEqual(engineCondition('lszf-pattern|c172', 0), engineCondition('grenchen-neuchatel|robin-dr400', 0));
  const ac = load('tu95');
  assert.equal(initialEngine(ac, { onGround: false, spd: 200 }).engines[0].condition.wear, 0, 'no key: neutral');
  assert.equal(initialEngine(ac, { onGround: false, spd: 200, conditionKey: 'nordmeer-1956|tu95' }).engines[2].condition.wear, four[2].wear);
});

test('engine character: wear — a hotter EGT, more fuel, warmer oil, a little less oil pressure (the true values)', () => {
  const ac = load('a350');
  const run = (wear) => {
    const step = cold(ac, { engineState: 'running', enginePower: 1, n1: 80, lever: 0.7, athr: false, wow: true, paused: false, crashed: false, oilTempC: 60 });
    setState({ engines: S.engines.map(e => ({ ...e, core: coreAtN1(80, ac.engine), condition: { wear, tol: { n1: 0, core: 0, egt: 0, ff: 0, oilTemp: 0, oil: 0 } } })) });
    for (let t = 0; t < 600; t += 0.5) { tickThrust(0.5); step(0.5); }
    return S.engines[0];
  };
  const fresh = run(0), tired = run(1);
  assert.ok(Math.abs((tired.egt - fresh.egt) - 20) < 2, `EGT +20 °C: ${fresh.egt.toFixed(0)} → ${tired.egt.toFixed(0)}`);
  assert.ok(Math.abs(tired.ff / fresh.ff - 1.03) < 0.005, `fuel flow +3 %: ${fresh.ff.toFixed(0)} → ${tired.ff.toFixed(0)}`);
  assert.ok(tired.oilTemp > fresh.oilTemp + 3, `oil warmer: ${fresh.oilTemp.toFixed(1)} → ${tired.oilTemp.toFixed(1)}`);
  assert.ok(Math.abs(tired.oil / fresh.oil - 0.94) < 0.005, `oil pressure −6 %: ${fresh.oil.toFixed(1)} → ${tired.oil.toFixed(1)}`);
});

test('engine character: the gauges read the true values a little off — the tolerance, in the reading only', () => {
  cold(load('a340'), { engineState: 'running', enginePower: 1, n1: 80, paused: true });
  setState({ engines: S.engines.map((e, k) => ({ ...e, egt: 600, ff: 2000, oil: 40, oilTemp: 90,
                                                 condition: { wear: 0, tol: { n1: 0.3, core: 0, egt: -5, ff: 0.01, oilTemp: 1, oil: -0.02 } } })) });
  assert.equal(S.engines[0].n1, 80, 'the true N1 unchanged — the thrust sees it');
  assert.ok(Math.abs(engineReading(0, 'n1') - 80.3) < 1e-9);
  assert.equal(engineReading(0, 'egt'), 595);
  assert.ok(Math.abs(engineReading(0, 'ff') - 2020) < 1e-9);
  assert.ok(Math.abs(engineReading(0, 'oil') - 39.2) < 1e-9);
  assert.equal(engineReading(0, 'oilTemp'), 91);
});

test('rpm starting: the DB 601\'s start curve — the flywheel (0 rpm, 26 s), motoring, the run-up to idle at the end', () => {
  const bf = load('bf109'), step = cold(bf, { lever: 0 });
  startEngine();
  step(20);  assert.equal(engineRpm(0), 0, 'the flywheel is being spun up — the engine stands');
  step(8);   assert.ok(engineRpm(0) > 40 && engineRpm(0) < 70, `motoring: ${engineRpm(0)}`);
  step(40);  assert.ok(engineRpm(0) > 300, `the run-up: ${engineRpm(0)}`);
  step(4);   assert.equal(S.engineState, 'running');
  assert.equal(Math.round(engineRpm(0)), 550, 'idle once it runs');
});

test('rpm shutdown: it runs down from the rpm at cutoff; off is 0', () => {
  const bf = load('bf109'), step = cold(bf);
  set({ engineState: 'running', enginePower: 1, lever: 1 });
  stopEngine();
  assert.equal(Math.round(engineRpm(0)), 2800, 'from the rpm it had');
  step(1.2); assert.ok(Math.abs(engineRpm(0) - 2800 / Math.E) < 60, `one time constant: ${engineRpm(0)}`);
  step(5);   assert.equal(S.engineState, 'off');
  assert.equal(engineRpm(0), 0);
});

test('rpm of a turbojet: the VK-1 at 22 % at the end of its start, 20–100 % of 11 560 running; a turbofan has none', () => {
  const mig = load('mig15bis'), step = cold(mig, { lever: 0 });
  startEngine(); step(28);
  assert.ok(Math.abs(engineRpm(0) / 11560 - 0.22) < 0.01, `start: ${engineRpm(0)}`);
  set({ engineState: 'running', enginePower: 1, lever: 0 });
  assert.equal(Math.round(engineRpm(0)), Math.round(0.2 * 11560));
  cold(load('a350'));
  assert.equal(engineRpm(0), null);
});

test('the engine master as a command: one engine off, refused when already there, turbofans only', async () => {
  const { command } = await import('../core/commands.js');
  const ac = load('a340');
  cold(ac);
  set({ engMode: 'NORM', acBusPowered: true, engMasters: [true, true, true, true] });
  set({ engines: S.engines.map(e => ({ ...e, state: 'running' })) });
  assert.equal(command('engineMaster', { engine: 2, on: false }, { source: 'test' }), true);
  assert.deepEqual(S.engMasters, [true, true, false, true]);
  assert.equal(S.engines[2].state, 'shutdown');
  assert.equal(command('engineMaster', { engine: 2, on: false }), false);    // already OFF
  assert.equal(command('engineMaster', { engine: 9, on: false }), false);    // no engine 9
  cold(load('c172'));
  assert.equal(command('engineMaster', { engine: 0, on: true }), false);     // no ENG MASTER on a piston
});
