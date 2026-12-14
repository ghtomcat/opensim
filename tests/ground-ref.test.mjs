/**
 * Where the aircraft is: the ground (core/ground-ref.js fieldElevation — the nearer airport's field), the position
 * against a runway (runwayOffset — distance, angle off, along- and cross-track) and the runway-vacate detection
 * (core/taxi.js vacateCheck — off the landing runway at taxi speed). Real runway data: LSZH 28, LSGG 22.
 *
 * Run:  node --test tests/ground-ref.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldElevation, runwayOffset } from '../core/ground-ref.js';
import { runwayThreshold } from '../core/mission-start.js';
import { vacateCheck } from '../core/taxi.js';

const DEG = Math.PI / 180;
/* A point d nm from the threshold along bearing brg (°), and m metres to the right of that line — the same flat-earth
   bearing core/geo.js uses, so a point on the extended centreline reads 0° off it */
function from(thr, brg, d, rightM = 0) {
  const nN = d * Math.cos(brg * DEG) + (rightM / 1852) * Math.cos((brg + 90) * DEG);
  const nE = d * Math.sin(brg * DEG) + (rightM / 1852) * Math.sin((brg + 90) * DEG);
  return { lat: thr[0] + nN / 60, lon: thr[1] + nE / 60 / Math.cos(thr[0] * DEG) };
}

const ZH = runwayThreshold('LSZH', '28'), GVA = runwayThreshold('LSGG', '22');
const mission = { departure: { icao: 'LSZH', runway: '28', elevation: 1416 }, arrival: { icao: 'LSGG', runway: '22', elevation: 1411 } };

test('the ground is the nearer airport\'s field: Zürich near Zürich, Geneva near Geneva', () => {
  assert.equal(fieldElevation({ mission, ...from(ZH.thr, 90, 5) }), 1416);
  assert.equal(fieldElevation({ mission, ...from(GVA.thr, 45, 5) }), 1411);
});

test('the ground without both airports: the one there is, else the first situation\'s altitude, else 0', () => {
  assert.equal(fieldElevation({ mission: { arrival: { elevation: 1416 } }, lat: 0, lon: 0 }), 1416);
  assert.equal(fieldElevation({ mission: {}, aircraft: { situations: [{ alt: 22 }] }, lat: 0, lon: 0 }), 22);
  assert.equal(fieldElevation({ mission: {}, lat: 0, lon: 0 }), 0);
});

test('runwayOffset: on the extended centreline 2 nm out — 2 nm before the threshold, 0° off, no cross-track', () => {
  const p = from(ZH.thr, ZH.hdg + 180, 2);
  const o = runwayOffset(ZH, ZH.hdg, p.lat, p.lon);
  assert.ok(Math.abs(o.dNm - 2) < 0.01, `dNm ${o.dNm}`);
  assert.ok(Math.abs(o.alongNm - 2) < 0.01, `alongNm ${o.alongNm}`);
  assert.ok(Math.abs(o.angOffDeg) < 0.05, `angOffDeg ${o.angOffDeg}`);
  assert.ok(o.xtkM < 3, `xtkM ${o.xtkM}`);
});

test('runwayOffset: 1 nm down the runway the along-track is negative; 100 m beside it the cross-track is 100 m', () => {
  const past = from(ZH.thr, ZH.hdg, 1);
  assert.ok(runwayOffset(ZH, ZH.hdg, past.lat, past.lon).alongNm < -0.99);
  const beside = from(ZH.thr, ZH.hdg, 0.5, 100);
  assert.ok(Math.abs(runwayOffset(ZH, ZH.hdg, beside.lat, beside.lon).xtkM - 100) < 2);
});

test('vacate: slow, on the wheels and clear of the edge (half the width + 6 m) — latched, with where it left', () => {
  const st = (rightM, spd = 15, wow = true) => ({ mission: { arrival: { icao: 'LSZH', runway: '28' } }, wow, spd, vacated: false,
                                                    ...from(ZH.thr, ZH.hdg, 0.8, rightM) });
  const off = st(40);                                                   // LSZH 28 is 60 m wide: the edge 30 m out, the line 36
  assert.deepEqual(vacateCheck(off), { vacated: true, vacateAt: { lat: off.lat, lon: off.lon } });
  assert.equal(vacateCheck(st(25)), null);                              // still on the runway
  assert.equal(vacateCheck(st(40, 45)), null);                          // too fast — not an exit
  assert.equal(vacateCheck(st(40, 15, false)), null);                   // in the air
  assert.equal(vacateCheck({ ...off, vacated: true }), null);           // latched once
});
