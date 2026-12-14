/**
 * The coolant / CHT heat balance (core/cooling.js coolantStep) on the Bf 109's `cooling` block: it settles where the
 * heat in meets the cooling air's capacity, warmer with the radiator flaps closed, faster and hotter with the
 * coolant leaking, back to the outside air with the engine stopped. No weather here: the outside air is ISA (15 °C).
 *
 * Run:  node --test tests/cooling.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { coolantStep } from '../core/cooling.js';

const here = dirname(fileURLToPath(import.meta.url));
const load = (id) => JSON.parse(readFileSync(join(here, '..', 'aircraft', `${id}.json`), 'utf8'));
const bf109 = load('bf109');

/* The temperature after `seconds` at 1-s steps, from `t0` */
function settle(ac, st, { alt = 0, spd = 150, seconds = 600, t0 = 15 } = {}) {
  let t = t0;
  for (let i = 0; i < seconds; i++) t = coolantStep(ac, { ...st, coolantTemp: t }, { alt, spd, dt: 1 }).coolantTemp;
  return t;
}
const running = { engineState: 'running', enginePower: 1, lever: 1, coolFlap: 1 };

test('no `cooling` block: nothing to step', () => {
  assert.deepEqual(coolantStep(load('c172'), running, { alt: 0, spd: 100, dt: 1 }), {});
});

test('full power: it settles at the outside air + heat ÷ the cooling capacity, below tMax', () => {
  const c = bf109.cooling, spd = 150;
  const cap = Math.max(c.coolMin, c.coolBase + (1 - c.coolBase) * Math.min(1, spd / c.vRef));   // radiator flaps open
  const tEq = Math.min(c.tMax, 15 + c.heat / cap);
  const t = settle(bf109, running, { spd });
  assert.ok(Math.abs(t - tEq) < 0.01, `${t} vs ${tEq}`);
  assert.ok(t > 60 && t < c.tMax);
});

test('the radiator flaps closed run warmer; more speed cools', () => {
  const open = settle(bf109, running), closed = settle(bf109, { ...running, coolFlap: 0 });
  assert.ok(closed > open + 10, `closed ${closed}, open ${open}`);
  assert.ok(settle(bf109, running, { spd: 250 }) < open);
});

test('a coolant leak: the radiator has nothing left to carry the heat — up to tMax, and faster than a sound engine with its radiator closed', () => {
  const st = { ...running, coolantState: 'leaking' };
  assert.ok(bf109.cooling.tMax - settle(bf109, st) < 1e-6);                        // at the ceiling, tMax
  const after30 = settle(bf109, st, { seconds: 30, t0: 80 }), sound30 = settle(bf109, { ...running, coolFlap: 0 }, { seconds: 30, t0: 80 });
  assert.ok(after30 > sound30 + 5, `leak +${after30 - 80}, sound +${sound30 - 80}`);
});

test('the engine stopped: back down to the outside air', () => {
  const t = settle(bf109, { ...running, engineState: 'off' }, { t0: 90, seconds: 1200 });
  assert.ok(Math.abs(t - 15) < 0.1, `${t}`);
});
