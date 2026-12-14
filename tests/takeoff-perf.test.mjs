/**
 * Takeoff speeds (core/takeoff-perf.js, stage 1): VR and V2 from the aircraft's own lift for the
 * transport-category aircraft (performance.takeoffFlaps), the handbook's fixed Vr for the rest; and the
 * crew's callouts at those speeds (core/crew.js, resolveTakeoffCallouts).
 *
 * Run:  node --test tests/takeoff-perf.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { takeoffSpeeds, takeoffFlapIndex, takeoffMarks, runwayAvailableM, v1, vr } from '../core/takeoff-perf.js';
import { resolveTakeoffCallouts, takeoffCalloutsCrossed } from '../core/crew.js';

const ac = id => JSON.parse(fs.readFileSync(new URL(`../aircraft/${id}.json`, import.meta.url)));
const JETS = ['a220', 'a340', 'a350', 'b737', 'b737max9', 'b777-300er', 'e190', 'an225', 'tu95'];

test('every transport-category aircraft declares its takeoff flaps — and has no fixed Vr left', () => {
  for (const id of JETS) {
    const a = ac(id);
    assert.ok(takeoffFlapIndex(a) > 0, `${id}: takeoffFlaps`);
    assert.equal(a.performance.Vr, undefined, `${id}: Vr is computed now`);
  }
});

test('the speeds are in order: VS < VR < VLOF < V2, and V2 ≥ 1.13 VS', () => {
  for (const id of JETS) {
    const s = takeoffSpeeds(ac(id));
    assert.ok(s.vs < s.vr && s.vr < s.vlof && s.vlof < s.v2, `${id}: ${JSON.stringify(s)}`);
    assert.ok(s.v2 >= 1.13 * s.vs - 1e-9, id);
    assert.equal(s.v1, s.vr, `${id}: stage 1 — V1 = VR`);
  }
});

test('the 777 at 220 t, flaps 5, lifting off at its 8.5°: VR in the low 150s (at the former 10°: 144)', () => {
  const s = takeoffSpeeds(ac('b777-300er'));
  assert.ok(s.vr > 148 && s.vr < 156, `VR ${s.vr}`);
  assert.ok(s.v2 > 160 && s.v2 < 172, `V2 ${s.v2}`);
});

test('every type lifts off below its tail-strike attitude (performance.liftoffPitchDeg, else 10°, < contactLimits)', async () => {
  const { readdirSync } = await import('node:fs');
  const { liftoffPitchDeg } = await import('../core/takeoff-perf.js');
  for (const f of readdirSync(new URL('../aircraft/', import.meta.url)).filter(f => f.endsWith('.json'))) {
    const a = ac(f.replace(/\.json$/, '')), lim = a.contactLimits?.tailStrikeDeg;
    if (lim != null && a.performance?.takeoffFlaps != null) assert.ok(liftoffPitchDeg(a) < lim, `${a.id}: ${liftoffPitchDeg(a)}° ≥ ${lim}°`);
  }
});

test('the A340 at 200 t, CONF 2: VR near the crews\' 130 kt (PPRuNe, 2010) — within 6 kt', () => {
  const a = ac('a340');
  assert.equal(a.flaps[takeoffFlapIndex(a)].label, '2');
  assert.ok(Math.abs(vr(a) - 130) <= 6, `VR ${vr(a)}`);
});

test('heavier → faster; more flap → slower', () => {
  const a = ac('b777-300er');
  const heavy = { ...a, performance: { ...a.performance, mass: a.performance.mass * 1.2 } };
  const flap20 = { ...a, performance: { ...a.performance, takeoffFlaps: 2 } };
  assert.ok(vr(heavy) > vr(a));
  assert.ok(Math.abs(takeoffSpeeds(heavy).vlof / takeoffSpeeds(a).vlof - Math.sqrt(1.2)) < 1e-9, 'VLOF goes with √mass');
  assert.ok(vr(flap20) < vr(a));
});

test('a light aircraft and a warbird keep their handbook Vr', () => {
  assert.equal(vr(ac('c172')), 55);
  assert.equal(v1(ac('c172')), 55);
  assert.equal(vr(ac('bf109')), 120);
  assert.equal(takeoffSpeeds(ac('c172')).v2, null);
});

test('the PFD marks: on the ground of a takeoff mission only, and only for computed speeds', () => {
  const a = ac('b777-300er');
  const takeoff = { mission: { initialState: { spd: 0 } } };
  assert.ok(takeoffMarks(a, { ...takeoff, wow: true }));
  assert.equal(takeoffMarks(a, { ...takeoff, wow: false }), null);                                 // airborne
  assert.equal(takeoffMarks(a, { mission: { initialState: { spd: 160 } }, wow: true }), null);    // an approach's rollout
  assert.equal(takeoffMarks(ac('c172'), { ...takeoff, wow: true }), null);
  const plan = { v1: 140, vr: 144, v2: 160, flaps: '5' };
  assert.equal(takeoffMarks(a, { ...takeoff, wow: true, takeoffData: plan }), plan);   // the plan stored at the load: V1 apart from VR
});

test('the runway ahead: an intersection route\'s remaining length, else the runway\'s', () => {
  assert.equal(runwayAvailableM({}, { remainingM: 2675 }), 2675);
  const lszh = runwayAvailableM({ departure: { icao: 'LSZH', runway: '16' } }, null);
  assert.ok(lszh > 3500 && lszh < 3800, `LSZH 16: ${lszh} m`);        // 3,700 m
});

/* ── The callouts ── */
const AIRBUS = [{ spd: 100, speech: 'one hundred knots', voice: 'pm' },
                { at: 'v1', speech: 'V one', voice: 'pm' }, { at: 'vr', speech: 'rotate', voice: 'pm' }];

test('callouts at the computed speeds; V1 = VR is one call, "V one, rotate"', () => {
  const r = resolveTakeoffCallouts(AIRBUS, { v1: 144.2, vr: 144.2, v2: 159 });
  assert.deepEqual(r.map(c => [c.spd, c.speech, c.key]), [[100, 'one hundred knots', 100], [144.2, 'V one, rotate', 'v1']]);
});

test('V1 below VR: two calls', () => {
  const r = resolveTakeoffCallouts(AIRBUS, { v1: 138, vr: 144, v2: 159 });
  assert.deepEqual(r.map(c => c.speech), ['one hundred knots', 'V one', 'rotate']);
});

test('a takeoff speed the aircraft doesn\'t have is skipped', () => {
  assert.deepEqual(resolveTakeoffCallouts([{ at: 'v2', speech: 'V two' }], { v1: 55, vr: 55, v2: null }), []);
});

test('the roll: passing the computed V1 says "V one, rotate" once', () => {
  const r = resolveTakeoffCallouts(AIRBUS, { v1: 144.2, vr: 144.2 });
  const said = takeoffCalloutsCrossed(r, 143.9, 144.5, true, 144.2).filter(c => c.speak).map(c => c.speech);
  assert.deepEqual(said, ['V one, rotate']);
  assert.deepEqual(takeoffCalloutsCrossed(r, 143.9, 144.5, true, 144.2, new Set(['v1'])), []);
});

/* ── The lineup for the briefing (core/taxi.js, departureLineup) ── */
import { departureLineup } from '../core/taxi.js';
const mission = id => JSON.parse(fs.readFileSync(new URL(`../missions/${id}.json`, import.meta.url)));

test('FIMP from stand 10: an intersection departure at A, 2,675 m of 3,367 ahead', () => {
  const l = departureLineup(mission('fimp-takeoff'), ac('a340'));
  assert.equal(l.rwy, '14');
  assert.equal(l.at, 'A');
  assert.ok(Math.abs(l.aheadM - 2675) < 15, `ahead ${l.aheadM}`);
  assert.ok(Math.abs(l.lengthM - 3367) < 15, `length ${l.lengthM}`);
});

test('LSGG from a stand reaches the threshold: the full length; a runway start lines up where it stands', () => {
  const g = departureLineup(mission('lsgg-takeoff'), ac('e190'));
  assert.equal(g.at, null);
  assert.equal(g.aheadM, g.lengthM);
  const h = departureLineup(mission('hostomel-2022'), ac('an225'));
  assert.equal(h.rwy, '15');
  assert.equal(h.at, null);
});

/* ── The takeoff plan (core/takeoff-plan.js) — the briefing's Departure block and the kneeboard's TAKEOFF DATA ── */
import { takeoffPlan, factoredHeadwindKt } from '../core/takeoff-plan.js';
import { loadAircraft } from './load-aircraft.mjs';

test('the plan without the engine spec (a raw aircraft file): stage 1 — V1 = VR, no field length', () => {
  const p = takeoffPlan(mission('fimp-takeoff'), ac('a340'));
  assert.equal(p.v1, p.vr);
  assert.equal(p.fieldM, null);
});

test('the plan: FIMP — runway 14 at A, 200 t, flaps 2, TOGA, V1 from the balanced field below VR, the field length fits the 2,675 m', () => {
  const p = takeoffPlan(mission('fimp-takeoff'), loadAircraft('a340'));
  assert.ok(p.v1 < p.vr && p.v2 > p.vr, `${p.v1} · ${p.vr} · ${p.v2}`);
  assert.ok(p.fieldM > 1500 && p.fieldM < 2675 && p.fits === true, `field ${p.fieldM} m`);
  assert.equal(p.rwy, '14');
  assert.equal(p.at, 'A');
  assert.equal(p.massT, 200);
  assert.equal(p.flaps, '2');
  assert.equal(p.thrust, 'TOGA');
});

test('the wind along the runway, factored (25.105(d)(1)): half a headwind, one and a half times a tailwind', () => {
  assert.equal(factoredHeadwindKt({ wdir: 140, wspd: 20 }, 140), 10);
  assert.ok(Math.abs(factoredHeadwindKt({ wdir: 320, wspd: 10 }, 140) + 15) < 1e-9);
  assert.ok(Math.abs(factoredHeadwindKt({ wdir: 230, wspd: 20 }, 140)) < 1e-9);       // a pure crosswind
  assert.equal(factoredHeadwindKt(null, 140), 0);
});

test('the plan without runway data: the speeds, the mission\'s runway, no lineup (Olenya, the Tu-95)', () => {
  const p = takeoffPlan(mission('nordmeer-1956'), ac('tu95'));
  assert.equal(p.rwy, '01');
  assert.equal(p.aheadM, null);
  assert.ok(p.vr > 150);
});

test('no plan for an approach, or for an aircraft with the handbook\'s Vr', () => {
  assert.equal(takeoffPlan(mission('lszh-approach'), ac('a350')), null);
  assert.equal(takeoffPlan({ initialState: { spd: 0 }, departure: { icao: 'LSZF', runway: '08' } }, ac('c172')), null);
});
