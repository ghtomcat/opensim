/**
 * The contact rules (core/crash.js contactCheck), in their order: a hard landing (touchdown below −800 ft/min), a
 * gear-up landing (touchdown with a retractable gear not down and locked), a tail strike (the pitch on the wheels above
 * the type's contactLimits.tailStrikeDeg — damage), a runway excursion (off the paved surface on
 * the wheels: leaving it at 15 kt or more damage, above 60 kt a crash), an overspeed (the sourced VNE or VMO × 1.15,
 * or MMO + 0.07; no sourced limit, no overspeed), flight into terrain (only where the terrain is more than 100 ft above
 * the field). Real limits: the C172's VNE, the A220's VMO schedule and MMO, the 777-300ER's tail-strike attitude.
 *
 * Run:  node --test tests/crash.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { contactCheck, CONTACT_RULES, CRASH_VS_FPM, CRASH_OVERSPD, CRASH_OVERMACH,
         EXCURSION_DAMAGE_KT, EXCURSION_CRASH_KT, EXCURSION_MARGIN_M } from '../core/crash.js';
import { iasOfMach } from '../core/airdata.js';

const here = dirname(fileURLToPath(import.meta.url));
const load = (id) => JSON.parse(readFileSync(join(here, '..', 'aircraft', `${id}.json`), 'utf8'));
const c172 = load('c172'), a220 = load('a220'), b777 = load('b777-300er');
const inAir = { wow: false, gearAnim: 1 };
const flying = { wow: false, vs: 0, spd: 100, alt: 3000, terrainFt: null, fieldElev: 1416 };
// The first crash — what core/physics.js acts on
const crash = (ac, after, before = inAir) => contactCheck(ac, before, after).find(e => e.severity === 'crash') ?? null;

test('the rules in their order — the tail strike damage, the excursion\'s severity by the speed, the others crashes', () => {
  assert.deepEqual(CONTACT_RULES.map(r => [r.rule, r.severity]),
                   [['hard-landing', 'crash'], ['gear-up-landing', 'crash'], ['tail-strike', 'damage'], ['runway-excursion', null],
                    ['overspeed', 'crash'], ['terrain', 'crash']]);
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
  /* measured doors (core/gear.js's base sequence): the legs lock before the doors close; the legs' travel is reported */
  const a350 = load('a350');
  assert.equal(crash(a350, touch, { wow: false, gearAnim: 0.95 }), null);              // legs locked, doors closing
  assert.equal(crash(a350, touch, { wow: false, gearAnim: 0.5 }).reason, 'GEAR-UP LANDING  GEAR NOT LOCKED  (50 % down)');
  assert.equal(crash(a350, touch, { wow: false, gearAnim: 0.05 }).reason, 'GEAR-UP LANDING  GEAR UP');   // doors opening
  assert.equal(crash(a220, touch, { wow: true, gearAnim: 0 }), null);                   // already on the wheels: no touchdown
  assert.equal(crash(a220, { ...touch, wow: false }, { wow: false, gearAnim: 0 }), null);   // still in the air
  assert.equal(crash(c172, touch, { wow: false, gearAnim: 0 }), null);                  // a fixed gear is always down
});

test('tail strike: the 777-300ER on its wheels above 8.8° — damage, once, as it passes the limit', () => {
  assert.equal(b777.contactLimits.tailStrikeDeg, 8.8);   // measured on its DWG (the 777-300: 8.9°, ATSB)
  const roll = { ...flying, wow: true, alt: 22 }, below = { wow: true, gearAnim: 1, pitch: 8.7 };
  assert.deepEqual(contactCheck(b777, below, { ...roll, pitch: 9.0 }),
                   [{ rule: 'tail-strike', severity: 'damage', reason: 'TAIL STRIKE  9.00°  (limit 8.8°)', log: 'TAIL STRIKE 9.00° (limit 8.8°)' }]);
  assert.deepEqual(contactCheck(b777, { ...below, pitch: 9.0 }, { ...roll, pitch: 9.5 }), []);   // already on the tail
  assert.deepEqual(contactCheck(b777, below, { ...roll, pitch: 8.8 }), []);                     // at the limit: not yet
  assert.deepEqual(contactCheck(b777, { ...below, pitch: 9.5 }, { ...flying, pitch: 10 }), []);  // lifted off: in the air
});

test('tail strike: a touchdown too nose-high; a type without a limit is not checked', () => {
  const touch = { ...flying, wow: true, vs: -300, alt: 22, pitch: 9.6 };
  assert.equal(contactCheck(b777, { wow: false, gearAnim: 1, pitch: 9.6 }, touch)[0].rule, 'tail-strike');
  assert.deepEqual(contactCheck(a220, { wow: false, gearAnim: 1, pitch: 14 }, { ...touch, pitch: 14 }), []);
});

test('runway excursion: leaving the pavement at 15 kt or more is damage — once, on the tick it leaves', () => {
  assert.deepEqual([EXCURSION_DAMAGE_KT, EXCURSION_CRASH_KT, EXCURSION_MARGIN_M], [15, 60, 5]);
  const rolling = { ...flying, wow: true, alt: 1416 }, onIt = { wow: true, gearAnim: 1, offM: 0 };
  assert.deepEqual(contactCheck(a220, onIt, { ...rolling, gs: 21, offM: 7 }),
                   [{ rule: 'runway-excursion', severity: 'damage', reason: 'RUNWAY EXCURSION  21 kt  (7 m off the pavement)',
                      log: 'RUNWAY EXCURSION 21 kt (7 m off the pavement)' }]);
  assert.deepEqual(contactCheck(a220, { ...onIt, offM: 7 }, { ...rolling, gs: 21, offM: 12 }), []);   // already off: no new event
  assert.deepEqual(contactCheck(a220, onIt, { ...rolling, gs: 10, offM: 20 }), []);                  // below 15 kt: nothing
  assert.deepEqual(contactCheck(a220, onIt, { ...rolling, gs: 40, offM: 4 }), []);                   // within the 5 m margin
  assert.deepEqual(contactCheck(a220, onIt, { ...rolling, gs: 40, offM: null }), []);                // no runway data: unknown
});

test('runway excursion: off the pavement above 60 kt is a crash — leaving it, or speeding up once off it', () => {
  const rolling = { ...flying, wow: true, alt: 1416 };
  assert.equal(crash(a220, { ...rolling, gs: 99, offM: 30 }, { wow: true, gearAnim: 1, offM: 0 }).reason,
               'RUNWAY EXCURSION  99 kt  (30 m off the pavement)');
  assert.equal(crash(a220, { ...rolling, gs: 61, offM: 300 }, { wow: true, gearAnim: 1, offM: 290 }).rule, 'runway-excursion');
  assert.equal(crash(a220, { ...rolling, gs: 60, offM: 30 }, { wow: true, gearAnim: 1, offM: 0 }), null);   // 60 kt: damage
});

test('runway excursion: a touchdown off the pavement — short of the runway — by the speed; in the air never', () => {
  const touch = { ...flying, wow: true, vs: -300, alt: 1416, offM: 200 };
  assert.equal(crash(a220, { ...touch, gs: 130 }, { wow: false, gearAnim: 1, offM: null }).rule, 'runway-excursion');
  assert.equal(contactCheck(a220, { wow: false, gearAnim: 1, offM: null }, { ...touch, gs: 40 })[0].severity, 'damage');
  assert.deepEqual(contactCheck(a220, inAir, { ...flying, gs: 130, offM: 200 }), []);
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
