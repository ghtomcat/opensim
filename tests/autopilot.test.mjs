/**
 * The autopilot's control laws (core/autopilot.js autopilotStep): lateral — the bank toward the captured localizer or
 * the selected heading, proportional, 25° at most; vertical — ALT hold on the trim angle, the descent's V/S command
 * eased in, selected V/S and its altitude capture, the flare's pitch band. On the A350's own lift (core/trim.js).
 *
 * Run:  node --test tests/autopilot.test.mjs
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { autopilotStep, resetAutopilot } from '../core/autopilot.js';
import { indicatedAlt } from '../core/baro.js';
import { trimAoADeg } from '../core/trim.js';

const here = dirname(fileURLToPath(import.meta.url));
const a350 = JSON.parse(readFileSync(join(here, '..', 'aircraft', 'a350.json'), 'utf8'));

const v   = 250 * 0.5144;                                   // 250 kt IAS
const q   = 0.5 * 1.225 * v * v;
const env = { dt: 1 / 60, onGround: false, tasMs: v * 1.16, q, dCL0: 0,
              ils: { locCap: false, gsCap: false, locTgtHdg: null, gsAlt: null } };
const cruise = { ap: true, hdg: 280, hdgT: 280, navManaged: false, alt: 10000, altT: Math.round(indicatedAlt(10000)),
                 altManaged: false, vs: 0, vsT: 0, vsSelected: false, mission: {} };
const step = (st, e = {}) => autopilotStep(a350, { ...cruise, ...st }, { ...env, ...e });

beforeEach(() => resetAutopilot());

test('off, or on the ground: it commands nothing — the stick flies', () => {
  assert.deepEqual(step({ ap: false }), { bank: null, pitch: null, patch: null });
  assert.deepEqual(step({}, { onGround: true }), { bank: null, pitch: null, patch: null });
});

test('lateral: 1.2° of bank per degree of heading error, 25° at most, the short way round', () => {
  assert.equal(step({ hdgT: 290 }).bank, 12);
  assert.equal(step({ hdgT: 310 }).bank, 25);
  assert.equal(step({ hdgT: 250 }).bank, -25);
  assert.ok(Math.abs(step({ hdg: 350, hdgT: 10 }).bank - 24) < 1e-9);      // through north, to the right
});

test('lateral: the captured localizer\'s heading wins over the selected one', () => {
  assert.equal(step({ hdgT: 300 }, { ils: { ...env.ils, locCap: true, locTgtHdg: 270 } }).bank, -12);
});

test('ALT hold on the altitude: no vertical speed asked — the pitch is the trim angle of attack', () => {
  const alt = 10000, st = { alt, altT: indicatedAlt(alt) };
  assert.equal(step(st).pitch, trimAoADeg(a350, q, 0));
});

test('a descent is eased in: the V/S command grows 550 ft/min per second, then holds (−1,800 ft/min)', () => {
  const st = { altT: indicatedAlt(10000) - 5000 };
  const p = [];
  for (let i = 0; i < 260; i++) p.push(step(st).pitch);                    // the aircraft's vs held at 0: only the command moves
  assert.ok(p[0] > p[100] && p[100] > p[190], `${p[0]} ${p[100]} ${p[190]}`);
  assert.equal(p[200], p[259]);                                            // 1,800 / (550/60) ≈ 196 ticks, then flat
});

test('selected V/S flies on until its reference reaches the FCU altitude — then ALT*: V/S ends', () => {
  const far = { vsSelected: true, vsT: -1500, altT: indicatedAlt(10000) - 1000 };
  assert.equal(step(far, { dt: 1 }).patch, null);
  resetAutopilot();
  const near = { vsSelected: true, vsT: -1500, altT: indicatedAlt(10000) - 10 };   // 25 ft of reference in a second
  assert.deepEqual(step(near, { dt: 1 }).patch, { vsSelected: false });
});

test('the flare: on the glideslope below 50 ft the pitch stays within the trim angle −1° … +4°', () => {
  const elev = 1416, trim = trimAoADeg(a350, q, 0);
  for (const agl of [45, 30, 10]) {
    resetAutopilot();
    const p = step({ alt: elev + agl, vs: -700, mission: { arrival: { elevation: elev } } },
                   { ils: { locCap: true, gsCap: true, locTgtHdg: 280, gsAlt: elev + agl } }).pitch;
    assert.ok(p >= trim - 1 - 1e-9 && p <= trim + 4 + 1e-9, `${agl} ft: pitch ${p}, trim ${trim}`);
  }
});
