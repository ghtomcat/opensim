/**
 * V1 from the balanced field, VMCG, VMCA, V2 and the field length (core/takeoff-v1.js) — on the distances of
 * core/takeoff-distance.js (the physics' own forces). Checked against the airport-planning charts (sea level, standard
 * day): the 777-300ER at 220 t ~1,800 m (Boeing ACAP 3.3.9), the A340-300 CFM56-5C4 at 200 t ~1,950 m (Airbus AC
 * figure 3-3-1-991-008) — the charts' flaps are the optimum for the weight, the sim's its one takeoff setting.
 * Run:  node --test tests/takeoff-v1.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAircraft } from './load-aircraft.mjs';
import { takeoffPerformance } from '../core/takeoff-v1.js';

const air = (temp, elev = 0) => ({ mission: { weather: { source: 'manual', icao: 'XXXX', manual: { temp, altim: 1013.25 } }, departure: { icao: 'XXXX', elevation: elev } } });
const b777 = loadAircraft('b777-300er'), a340 = loadAircraft('a340');
const std = (ac, x = {}) => takeoffPerformance(ac, { air: air(15), fieldFt: 0, headwindKt: 0, runwayM: 4000, ...x });

test('the 777: VMCG ≤ V_EF, V1 ≤ VR, V2 ≥ 1.13 VS and ≥ 1.1 VMCA', () => {
  const p = std(b777);
  assert.ok(p.vmcg > 100 && p.vef >= p.vmcg - 1e-9, `VMCG ${p.vmcg}, V_EF ${p.vef}`);
  assert.ok(p.v1 > p.vef && p.v1 <= p.vr, `V1 ${p.v1}, VR ${p.vr}`);
  assert.ok(p.v2 >= 1.13 * p.vs - 1e-9 && p.v2 >= 1.1 * p.vmca - 1e-9, `V2 ${p.v2}`);
});

test('the field length: the 777 at 220 t within 10 % of its ACAP chart (~1,800 m), the A340 at 200 t of its AC chart (~1,950 m)', () => {
  const f777 = std(b777).fieldM, f340 = std(a340).fieldM;
  assert.ok(Math.abs(f777 / 1800 - 1) < 0.10, `777 ${Math.round(f777)} m`);
  assert.ok(Math.abs(f340 / 1950 - 1) < 0.10, `A340 ${Math.round(f340)} m`);
});

test('the field length is the longest of the three cases', () => {
  const p = std(b777);
  assert.equal(p.fieldM, Math.max(p.todEngineOutM, p.todAllEnginesM, p.asdM));
});

test('hotter above the flat rating, longer; a headwind, shorter', () => {
  const base = std(b777).fieldM;
  assert.ok(std(b777, { air: air(40) }).fieldM > base * 1.03);
  assert.ok(std(b777, { headwindKt: 15 }).fieldM < base * 0.92);
});

test('the runway ahead: fits, or too short', () => {
  assert.equal(std(b777, { runwayM: 4017 }).fits, true);
  assert.equal(std(b777, { runwayM: 1400 }).fits, false);
  assert.equal(takeoffPerformance(b777, { air: air(15) }).fits, null);    // no runway given
});

test('a handbook Vr (the C172): no computed performance', () => {
  assert.equal(takeoffPerformance(loadAircraft('c172'), { air: air(15) }), null);
});
