/**
 * The engine catalogue's thrust (core/engine-catalog.js, core/engine-thrust.js): an engine file's sourced thrust —
 * the rated thrust and flat rating (EASA TCDS), Bartel & Young's lapse below Mach 0.2, Poll & Schumann above 0.4,
 * blended between — and the generic file's, the sim's model before the catalogue (thrustMax · ρ/ρ₀).
 *
 * Run:  node --test tests/engine-thrust.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maxThrustN, ratedThrustN, bartelYoungLapse } from '../core/engine-thrust.js';
import { mergeEngine, enginePaths } from '../core/engine-catalog.js';
import { loadAircraft } from './load-aircraft.mjs';

const b777 = loadAircraft('b777-300er'), a340 = loadAircraft('a340'), a350 = loadAircraft('a350');
const SL = (kt, oatC = 15) => ({ altFt: 0, mach: kt * 0.5144 / 340.29, oatC, delta: 1 });
const kN = n => n / 1000;

test('the merge: generic → the engine\'s file → the aircraft\'s own block', () => {
  assert.deepEqual(enginePaths(b777), ['engines/generic-turbofan.json', 'engines/ge90-115b.json']);
  const m = mergeEngine([{ thrust: { model: 'density' }, a: 1 }, { thrust: { model: 'x', takeoffN: 5 } }], { count: 2, thrust: { takeoffN: 4 } });
  assert.deepEqual(m, { thrust: { model: 'x', takeoffN: 4 }, a: 1, count: 2 });
  assert.equal(b777.engineSpec.thrust.takeoffN, 513950);
  assert.equal(b777.engineSpec.count, 2);
});

test('the rated thrust: the TCDS\'s — the GE90-115B 513.95 kN, the CFM56-5C4 151.24 kN; a generic engine thrustMax shared', () => {
  assert.equal(ratedThrustN(b777), 513950);
  assert.equal(ratedThrustN(a340), 151240);
  assert.equal(ratedThrustN(a350), a350.performance.thrustMax / 2);
});

test('a generic engine: thrustMax shared × ρ/ρ₀ — the sim before the catalogue', () => {
  assert.equal(maxThrustN(a350, { altFt: 0, mach: 0.3 }), a350.performance.thrustMax / 2);
});

test('Bartel & Young: 1 at rest at sea level, falling with Mach', () => {
  assert.ok(Math.abs(bartelYoungLapse(0, 1, 6.96) - 1) < 1e-9);
  assert.ok(bartelYoungLapse(0.2, 1, 6.96) < bartelYoungLapse(0.1, 1, 6.96));
  assert.ok(bartelYoungLapse(0, 0.85, 6.96) < 1, 'a high field: less');
});

test('the 777 at sea level: 514 kN static, ~415 at 125 kt, ~350 at 200 kt — the lapse with speed', () => {
  assert.ok(Math.abs(kN(maxThrustN(b777, SL(0))) - 513.95) < 0.01);
  assert.ok(Math.abs(kN(maxThrustN(b777, SL(125))) - 415) < 5);
  assert.ok(Math.abs(kN(maxThrustN(b777, SL(200))) - 352) < 8);
});

test('the two models meet: no step across the blend (M 0.2–0.4)', () => {
  let prev = maxThrustN(b777, SL(100));
  for (let kt = 101; kt <= 300; kt++) {
    const f = maxThrustN(b777, SL(kt));
    assert.ok(f < prev && prev - f < 0.01 * prev, `${kt} kt: ${kN(f).toFixed(1)} after ${kN(prev).toFixed(1)} kN`);
    prev = f;
  }
});

test('the flat rating: the same thrust up to 30 °C, less above (the TCDS\'s corner)', () => {
  const at = c => maxThrustN(b777, SL(0, c));
  assert.equal(at(-20), at(30));
  assert.equal(at(15), at(30));
  assert.ok(at(40) < at(30) * 0.97 && at(40) > at(30) * 0.9, `40 °C: ${kN(at(40)).toFixed(0)} kN`);
  assert.ok(at(45) < at(40));
});

test('at cruise: ~21 % of the rated thrust at FL350 / M .84 (ISA) — Poll & Schumann', () => {
  const delta = Math.pow(1 - 2.2558e-5 * 35000 * 0.3048, 5.2559);
  const f = maxThrustN(b777, { altFt: 35000, mach: 0.84, oatC: 15 - 0.0065 * 35000 * 0.3048, delta });
  assert.ok(f / 513950 > 0.17 && f / 513950 < 0.25, `${(100 * f / 513950).toFixed(1)} %`);
});
