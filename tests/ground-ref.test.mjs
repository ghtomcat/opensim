/**
 * Where the aircraft is: the ground (core/ground-ref.js fieldElevation — the nearer airport's field), the position
 * against a runway (runwayOffset — distance, angle off, along- and cross-track) and the runway-vacate detection
 * (core/taxi.js vacateCheck — off the landing runway at taxi speed), the paved surface (pavementAt — on a runway, on a
 * taxiway, or how far off). Real runway and taxiway data: LSZH 28, LSGG 22.
 *
 * Run:  node --test tests/ground-ref.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldElevation, runwayOffset, pavementAt, TAXIWAY_HALF_WIDTH_M, OFF_AIRPORT_M } from '../core/ground-ref.js';
import { gcNm } from '../core/geo.js';
import { TAXI_WAYS } from '../data/taxi-data.js';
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

/* ── The paved surface ── */
const KM = 1 / 1.852;   // nm

test('pavementAt: on runway 28 — its centreline and inside its 60 m width; outside it, off the runway', () => {
  const at = (d, rightM) => { const p = from(ZH.thr, ZH.hdg, d, rightM); return pavementAt(['LSZH'], p.lat, p.lon); };
  assert.deepEqual(at(1 * KM, 0), { surface: 'runway', ref: '10/28', offM: 0 });
  assert.equal(at(1 * KM, 25).surface, 'runway');
  assert.notEqual(at(1 * KM, 35).surface, 'runway');
});

test('pavementAt: 100 m past the runway\'s end — off the pavement, ~100 m from its edge', () => {
  const lenNm = gcNm(ZH.thr[0], ZH.thr[1], ZH.far[0], ZH.far[1]);
  const p = from(ZH.thr, ZH.hdg, lenNm + 0.1 * KM), r = pavementAt(['LSZH'], p.lat, p.lon);
  assert.equal(r.surface, null);
  assert.ok(r.offM > 50 && r.offM < 105, `offM ${r.offM}`);   // the runway's end, or the perimeter taxiway if nearer
});

test('pavementAt: on a taxiway\'s centre line and within its half-width', () => {
  const e = TAXI_WAYS.LSZH.find(w => w.k === 't' && w.r === 'E'), [a, b] = [e.g[0], e.g[1]];
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  assert.deepEqual(pavementAt(['LSZH'], ...mid), { surface: 'taxiway', ref: 'E', offM: 0 });
  assert.equal(TAXIWAY_HALF_WIDTH_M, 11.5);
});

test('pavementAt: the A350 vacate scenario\'s turn — in the grass between runway 28 and taxiway F', () => {
  const r = pavementAt(['LSZH'], 47.45844, 8.55152);   // probed 2026-12-14: 1,437 m down 28, 58 m right of its centreline
  assert.equal(r.surface, null);
  assert.ok(r.offM > 20 && r.offM < 30, `offM ${r.offM}`);
});

test('pavementAt: two airports — each point against its own; no runway data: null (unknown, not off)', () => {
  const g = from(GVA.thr, GVA.hdg, 1 * KM);
  assert.equal(pavementAt(['LSZH', 'LSGG'], g.lat, g.lon).surface, 'runway');
  assert.equal(pavementAt(['XXXX'], g.lat, g.lon), null);
  assert.equal(pavementAt([null, undefined], g.lat, g.lon), null);
});

test('pavementAt: off the airport — more than 2 km from all its pavement — unknown (null), not off', () => {
  assert.equal(OFF_AIRPORT_M, 2000);
  const near = from(ZH.thr, ZH.hdg + 90, 1.5 * KM), far = from(ZH.thr, ZH.hdg + 90, 10 * KM);
  assert.ok(pavementAt(['LSZH'], near.lat, near.lon).offM > 0);
  assert.equal(pavementAt(['LSZH'], far.lat, far.lon), null);
  assert.equal(pavementAt(['ULMM'], 69.4, 29.05), null);   // the Wolfskopf's landing on the ice, 163 km from ULMM (Murmansk)
});
