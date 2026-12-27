/**
 * The gear command (core/gear.js) through the command registry (core/commands.js): the rules live once —
 * fixed gear, squat lock — and every caller (key, joystick, lever, crew) gets them.
 *
 * Run:  node --test tests/gear.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { S, setState } from '../core/state.js';
import { command, commandNames } from '../core/commands.js';
import { DOOR_PHASE, hasDoorLeaves, leafOpen, legTravel } from '../core/gear.js';
import { readFileSync } from 'node:fs';

const retractable = { id: 'test-jet' }, fixed = { id: 'test-c172', fixedGear: true };
const at = (aircraft, gear, wow) => setState({ aircraft, gear, wow, prevGear: gear });

test('the gear command is registered', () => {
  assert.ok(commandNames().includes('gear'));
});

test('toggle: up in the air, down again; prevGear follows', () => {
  at(retractable, true, false);
  assert.equal(command('gear', 'toggle', { source: 'test' }), true);
  assert.equal(S.gear, false); assert.equal(S.prevGear, true);
  assert.equal(command('gear', 'toggle'), true);
  assert.equal(S.gear, true); assert.equal(S.prevGear, false);
});

test('squat lock: no gear-up with weight on the wheels — by any caller', () => {
  for (const source of ['key', 'joystick', 'click', 'crew']) {
    at(retractable, true, true);
    assert.equal(command('gear', 'toggle', { source }), false, source);
    assert.equal(command('gear', 'up', { source }), false, source);
    assert.equal(S.gear, true, source);
  }
});

test('a fixed gear refuses every command', () => {
  at(fixed, true, false);
  assert.equal(command('gear', 'up'), false);
  assert.equal(command('gear', 'toggle'), false);
  assert.equal(S.gear, true);
});

test('down / up to where the gear already is: refused, nothing changes', () => {
  at(retractable, true, false);
  assert.equal(command('gear', 'down'), false);
  at(retractable, false, false);
  assert.equal(command('gear', 'up'), false);
  assert.equal(S.gear, false);
});

test('down on the ground is allowed (gear-down is never locked)', () => {
  at(retractable, false, true);
  assert.equal(command('gear', 'down', { source: 'crew' }), true);
  assert.equal(S.gear, true);
});

test('an unknown position or command is refused', () => {
  at(retractable, true, false);
  assert.equal(command('gear', 'sideways'), false);
  assert.equal(command('no-such-command'), false);
  assert.equal(S.gear, true);
});

/* The parking brake — the wheels' too (core/gear.js) */
test('the parking brake: set, released; the same again is refused', () => {
  setState({ parkBrake: false });
  assert.equal(command('parkBrake', true, { source: 'click' }), true);   assert.equal(S.parkBrake, true);
  assert.equal(command('parkBrake', true), false);
  assert.equal(command('parkBrake', false), true);                       assert.equal(S.parkBrake, false);
});

test('the base sequence: doors open, the legs travel, the moving doors close — the legs wait only for measured doors', () => {
  const a350 = JSON.parse(readFileSync(new URL('../aircraft/a350.json', import.meta.url), 'utf8'));
  const a220 = JSON.parse(readFileSync(new URL('../aircraft/a220.json', import.meta.url), 'utf8'));
  assert.equal(DOOR_PHASE, 0.1);
  assert.equal(hasDoorLeaves(a350), true);
  assert.equal(hasDoorLeaves(a220), false);
  /* a 'moving' leaf: closed up and down, open in between */
  assert.deepEqual([0, 0.05, 0.1, 0.5, 0.9, 0.95, 1].map(g => +leafOpen('moving', g).toFixed(3)), [0, 0.5, 1, 1, 1, 0.5, 0]);
  /* a 'down' leaf: open whenever the gear is out */
  assert.deepEqual([0, 0.05, 0.5, 1].map(g => +leafOpen('down', g).toFixed(3)), [0, 0.5, 1, 1]);
  /* the legs: still while the doors open, down and locked before the moving doors close */
  assert.deepEqual([0, 0.1, 0.5, 0.9, 1].map(g => +legTravel(a350, g).toFixed(3)), [0, 0, 0.5, 1, 1]);
  /* without measured doors: the whole travel, as before */
  assert.deepEqual([0, 0.1, 0.5, 0.9, 1].map(g => legTravel(a220, g)), [0, 0.1, 0.5, 0.9, 1]);
});
