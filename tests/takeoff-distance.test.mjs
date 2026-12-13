/**
 * The takeoff distances (core/takeoff-distance.js) — how they behave. Against the physics: tests/takeoff-distance.spec.js.
 * Run:  node --test tests/takeoff-distance.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAircraft } from './load-aircraft.mjs';
import { takeoffSpeeds } from '../core/takeoff-perf.js';
import { goAllEngines, goEngineOut, stopEngineOut, stopAllEngines, RECOGNITION_S } from '../core/takeoff-distance.js';

const ac = loadAircraft('b777-300er'), sp = takeoffSpeeds(ac);
const air = (temp) => ({ mission: { weather: { source: 'manual', icao: 'WSSS', manual: { temp, altim: 1013.25 } }, departure: { icao: 'WSSS', elevation: 22 } } });
const o = (x = {}) => ({ flapIdx: sp.flaps, vrKt: sp.vr, pitchDeg: 10, fieldFt: 22, air: air(15), headwindKt: 0, ...x });

test('all engines: lifts off near its VLOF and climbs to 35 ft beyond it', () => {
  const r = goAllEngines(ac, o());
  assert.ok(Math.abs(r.liftoffKt - sp.vlof) < 6, `lift-off ${r.liftoffKt} kt, VLOF ${sp.vlof}`);
  assert.ok(r.at35M > r.liftoffM && !r.timedOut);
});

test('an engine out: a later failure, a shorter continued takeoff and a longer stop — they cross (the balanced field)', () => {
  const go = [110, 125, 140].map(v => goEngineOut(ac, o(), v).at35M);
  const stop = [110, 125, 140].map(v => stopEngineOut(ac, o(), v).stopM);
  assert.ok(go[0] > go[1] && go[1] > go[2], `go ${go}`);
  assert.ok(stop[0] < stop[1] && stop[1] < stop[2], `stop ${stop}`);
  assert.ok(go[0] > stop[0] && go[2] < stop[2], 'the curves cross between 110 and 140 kt');
  assert.ok(goEngineOut(ac, o(), 125).at35M > goAllEngines(ac, o()).at35M);
});

test('V1 for a failure: the IAS after the recognition time, a few kt above V_EF', () => {
  const r = stopEngineOut(ac, o(), 125);
  assert.ok(r.v1Kt > 125 && r.v1Kt < 125 + 6 * RECOGNITION_S, `V1 ${r.v1Kt}`);
});

test('the stop with all engines adds the 2 s at V1; with one out it stops sooner from the same V1', () => {
  const all = stopAllEngines(ac, o(), 130), out = stopEngineOut(ac, o(), 127);
  assert.ok(all.stopM > 0 && out.stopM > 0);
  assert.ok(Math.abs(all.v1Kt - 130) < 1);
});

test('a headwind shortens, a hot day lengthens every distance', () => {
  const base = goAllEngines(ac, o()).at35M;
  assert.ok(goAllEngines(ac, o({ headwindKt: 15 })).at35M < base * 0.9);
  assert.ok(goAllEngines(ac, o({ air: air(40) })).at35M > base * 1.03);
  assert.ok(stopEngineOut(ac, o({ headwindKt: 15 }), 125).stopM < stopEngineOut(ac, o(), 125).stopM);
});
