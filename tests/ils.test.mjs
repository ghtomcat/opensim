/**
 * The ILS (core/ils.js ilsStep): the localizer and glideslope deviations from the arrival runway's threshold (LSZH 28,
 * its true bearing), their capture, the heading that flies the localizer, and no capture on the wheels.
 *
 * Run:  node --test tests/ils.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ilsStep } from '../core/ils.js';
import { runwayThreshold } from '../core/mission-start.js';

const DEG = Math.PI / 180;
const RW = runwayThreshold('LSZH', '28'), ELEV = 1416;
const mission = { arrival: { icao: 'LSZH', runway: '28', elevation: ELEV, ils: { freq: '109.900', course: 280 } } };
/* d nm out on the approach, m metres right of the extended centreline (seen inbound), at alt ft, heading hdg */
function at(d, { rightM = 0, alt, hdg = RW.hdg, wow = false, ...rest } = {}) {
  const back = RW.hdg + 180;
  const nN = d * Math.cos(back * DEG) + (rightM / 1852) * Math.cos((RW.hdg + 90) * DEG);
  const nE = d * Math.sin(back * DEG) + (rightM / 1852) * Math.sin((RW.hdg + 90) * DEG);
  return { mission, wow, hdg, alt: alt ?? ELEV + 50 + d * 318,
           lat: RW.thr[0] + nN / 60, lon: RW.thr[1] + nE / 60 / Math.cos(RW.thr[0] * DEG), ...rest };
}

test('on the localizer and the glideslope 10 nm out: centred needles, both captured', () => {
  const r = ilsStep(at(10));
  assert.ok(Math.abs(r.loc) < 0.05, `loc ${r.loc}`);
  assert.ok(Math.abs(r.gs) < 0.05, `gs ${r.gs}`);
  assert.equal(r.locCap, true);
  assert.equal(r.gsCap, true);
  assert.ok(Math.abs(r.gsAlt - (ELEV + 50 + 10 * 318)) < 5);
});

test('above the slope the GS needle reads up (+), 400 ft high it\'s pinned and doesn\'t capture', () => {
  const r = ilsStep(at(10, { alt: ELEV + 50 + 3180 + 400 }));
  assert.equal(r.gs, 2.5);
  assert.equal(r.locCap, true);
  assert.equal(r.gsCap, false);
});

test('LOC captured: right of the line the needle points left (−) and the target heading turns back left; below 150 ft it is the runway\'s', () => {
  const right = ilsStep(at(8, { rightM: 150 }));                        // 150 m right of the centreline, seen inbound
  assert.ok(right.loc < 0, `loc ${right.loc}`);                         // the needle shows where the localizer lies
  assert.equal(right.locCap, true);
  assert.ok(right.locTgtHdg < RW.hdg - 1, `target ${right.locTgtHdg}`);  // a crab back toward the line
  const left = ilsStep(at(8, { rightM: -150 }));
  assert.ok(left.loc > 0 && left.locTgtHdg > RW.hdg + 1);
  const low = ilsStep(at(0.2, { alt: ELEV + 100, locCaptured: true }));
  assert.equal(low.locTgtHdg, RW.hdg);
});

test('no capture: outbound, beyond 18 nm, on the wheels, or without an ILS', () => {
  assert.equal(ilsStep(at(10, { hdg: RW.hdg + 180 })).locCap, false);   // flying away from the runway
  assert.equal(ilsStep(at(22)).locCap, false);                         // the needles read, the capture waits for 18 nm
  const ground = ilsStep(at(0.1, { wow: true, locCaptured: true, gsCaptured: true }));
  assert.equal(ground.locCap, false);
  assert.equal(ground.gsCap, false);
  assert.equal(ilsStep({ ...at(10), mission: { arrival: { icao: 'LSZH', runway: '28', elevation: ELEV } } }).locCap, false);
});

test('out of range the needles keep the last tick\'s values, and no glideslope altitude', () => {
  const r = ilsStep(at(40, { ilsLoc: 0.7, ilsGs: -0.3 }));
  assert.equal(r.loc, 0.7);
  assert.equal(r.gs, -0.3);
  assert.equal(r.gsAlt, null);
});
