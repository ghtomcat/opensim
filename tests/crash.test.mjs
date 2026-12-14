/**
 * The contact rules (core/crash.js contactCheck), in their order: a hard landing (touchdown below −800 ft/min), a
 * gear-up landing (touchdown with a retractable gear not down and locked), an overspeed (the sourced VNE or VMO × 1.15,
 * or MMO + 0.07; no sourced limit, no overspeed), flight into terrain (only where the terrain is more than 100 ft above
 * the field) — all four crashes. Real limits: the C172's VNE, the A220's VMO schedule and MMO.
 *
 * Run:  node --test tests/crash.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { contactCheck, CONTACT_RULES, CRASH_VS_FPM, CRASH_OVERSPD, CRASH_OVERMACH } from '../core/crash.js';
import { iasOfMach } from '../core/airdata.js';

const here = dirname(fileURLToPath(import.meta.url));
const load = (id) => JSON.parse(readFileSync(join(here, '..', 'aircraft', `${id}.json`), 'utf8'));
const c172 = load('c172'), a220 = load('a220');
const inAir = { wow: false, gearAnim: 1 };
const flying = { wow: false, vs: 0, spd: 100, alt: 3000, terrainFt: null, fieldElev: 1416 };
// The first crash — what core/physics.js acts on
const crash = (ac, after, before = inAir) => contactCheck(ac, before, after).find(e => e.severity === 'crash') ?? null;

test('the rules: hard landing, overspeed, terrain — in that order, all crashes', () => {
  assert.deepEqual(CONTACT_RULES.map(r => [r.rule, r.severity]),
                   [['hard-landing', 'crash'], ['gear-up-landing', 'crash'], ['overspeed', 'crash'], ['terrain', 'crash']]);
  assert.deepEqual(contactCheck(c172, inAir, flying), []);   // nothing happened: no events
});

test('hard landing: touching down below −800 ft/min crashes, above it lands', () => {
  assert.equal(CRASH_VS_FPM, -800);
  assert.deepEqual(contactCheck(c172, inAir, { ...flying, wow: true, vs: -900, alt: 1416 }),
                   [{ rule: 'hard-landing', severity: 'crash', reason: 'HARD LANDING  -900 fpm', log: 'HARD LANDING -900 fpm' }]);
  assert.equal(crash(c172, { ...flying, wow: true, vs: -700, alt: 1416 }), null);
  assert.equal(crash(c172, { ...flying, wow: true, vs: -900, alt: 1416 }, { wow: true }), null);   // already rolling: no touchdown
});

test('gear-up landing: touching down with the gear up or still travelling crashes — down and locked lands', () => {
  const touch = { ...flying, wow: true, vs: -300, alt: 1416 };
  assert.deepEqual(contactCheck(a220, { wow: false, gearAnim: 0 }, touch),
                   [{ rule: 'gear-up-landing', severity: 'crash', reason: 'GEAR-UP LANDING  GEAR UP', log: 'GEAR-UP LANDING GEAR UP' }]);
  assert.equal(crash(a220, touch, { wow: false, gearAnim: 0.4 }).reason, 'GEAR-UP LANDING  GEAR NOT LOCKED  (40 % down)');
  assert.equal(crash(a220, touch, { wow: false, gearAnim: 1 }), null);                  // down and locked
  assert.equal(crash(a220, touch, { wow: true, gearAnim: 0 }), null);                   // already on the wheels: no touchdown
  assert.equal(crash(a220, { ...touch, wow: false }, { wow: false, gearAnim: 0 }), null);   // still in the air
  assert.equal(crash(c172, touch, { wow: false, gearAnim: 0 }), null);                  // a fixed gear is always down
});

test('overspeed on a propeller aircraft: VNE × 1.15 — the C172 at 163 kt', () => {
  assert.equal(CRASH_OVERSPD, 1.15);
  const lim = 163 * 1.15;
  assert.equal(crash(c172, { ...flying, spd: lim - 0.5 }), null);
  assert.match(crash(c172, { ...flying, spd: lim + 0.5 }).reason, /^OVERSPEED  188 kt  \(VNE 163 kt\)$/);
});

test('overspeed on a jet: VMO at the altitude (the A220: 300 kt low, 330 above 10,000 ft) × 1.15', () => {
  assert.equal(crash(a220, { ...flying, alt: 5000, spd: 300 * 1.15 - 0.5 }), null);
  assert.match(crash(a220, { ...flying, alt: 5000, spd: 300 * 1.15 + 0.5 }).reason, /VMO 300 kt/);
  assert.equal(crash(a220, { ...flying, alt: 20000, spd: 300 * 1.15 + 0.5 }), null);   // VMO 330 up there
});

test('overspeed in Mach: above MMO + 0.07 — the A220 at FL350 (MMO 0.82)', () => {
  assert.equal(CRASH_OVERMACH, 0.07);
  assert.equal(crash(a220, { ...flying, alt: 35000, spd: iasOfMach(0.88, 35000) }), null);
  assert.match(crash(a220, { ...flying, alt: 35000, spd: iasOfMach(0.90, 35000) }).reason, /^OVERSPEED  M 0\.90  \(MMO 0\.82\)$/);
});

test('no sourced limit, no overspeed crash', () => {
  assert.equal(crash({ envelope: { maxSpd: 200 } }, { ...flying, spd: 900 }), null);
});

test('terrain: below it in the air crashes — only where it stands more than 100 ft above the field', () => {
  assert.deepEqual(contactCheck(c172, inAir, { ...flying, alt: 2990, terrainFt: 3000 }),
                   [{ rule: 'terrain', severity: 'crash', reason: 'TERRAIN  3000 ft', log: 'CFIT — terrain 3000 ft' }]);
  assert.equal(crash(c172, { ...flying, alt: 1500, terrainFt: 1510 }), null);   // near the field: the landing's business
  assert.equal(crash(c172, { ...flying, alt: 3010, terrainFt: 3000 }), null);   // above it
  assert.equal(crash(c172, { ...flying, alt: 2990, terrainFt: null }), null);   // no DEM: no check
});

test('the order: every rule that fires is listed, a hard landing before an overspeed in the same tick', () => {
  const events = contactCheck(c172, inAir, { ...flying, wow: true, vs: -900, spd: 300 });
  assert.deepEqual(events.map(e => e.rule), ['hard-landing', 'overspeed']);
  const belly = contactCheck(a220, { wow: false, gearAnim: 0 }, { ...flying, wow: true, vs: -900, alt: 1416 });
  assert.deepEqual(belly.map(e => e.rule), ['hard-landing', 'gear-up-landing']);
  assert.match(crash(c172, { ...flying, wow: true, vs: -900, spd: 300 }).reason, /^HARD LANDING/);
});
