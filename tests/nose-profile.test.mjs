/**
 * The lofted nose (display/outside-wb.js): nose.profile's curves → rings.
 *
 * pchip interpolates without overshoot and passes through its points; sampleNoseProfile
 * starts and ends on the profile's first and last stations, spaces its rings densely at
 * the tip, and turns the curves into two half-ellipses per ring (buildTube's format).
 * An aircraft without a profile builds from its noseRings as before.
 *
 * Run:  node --test tests/nose-profile.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pchip, sampleNoseProfile, _acGeoFromJson, _WB_NP } from '../display/outside-wb.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

test('pchip: through its points, no overshoot, flat outside', () => {
  const xs = [0, 1, 2, 3, 4], ys = [0, 0.8, 1, 1, 1];
  const f = pchip(xs, ys);
  xs.forEach((x, i) => near(f(x), ys[i], 1e-12, `at ${x}`));
  for (let x = 0; x <= 4; x += 0.01) assert.ok(f(x) <= 1 + 1e-12 && f(x) >= -1e-12, `overshoot at ${x}: ${f(x)}`);
  assert.equal(f(-1), 0); assert.equal(f(9), 1);
  assert.equal(pchip([2], [5])(0), 5);
});

test('sampleNoseProfile: the stations\' ends, dense at the tip, half-ellipse rings', () => {
  const tipX = 0.01;
  const profile = { stations: [
    { vF: 0.00999, top: 0.00002, bot: -0.00002, hw: 0.00002, zw: 0 },
    { vF: 0.009,   top: 0.0009,  bot: -0.0008,  hw: 0.0008,  zw: 0.00005 },
    { vF: 0.006,   top: 0.0016,  bot: -0.0016,  hw: 0.0016,  zw: 0 },
  ] };
  const R = sampleNoseProfile(profile, tipX, 10);
  assert.equal(R.length, 10);
  near(R[0].vF, 0.00999, 1e-12, 'first ring on the first station');
  near(R.at(-1).vF, 0.006, 1e-12, 'last ring on the last station');
  const last = profile.stations.at(-1), g = R.at(-1);
  near(g.ry, last.hw, 1e-12, 'half-width'); near(g.cz, last.zw, 1e-12, 'widest-point height');
  near(g.cz + g.rzTop, last.top, 1e-12, 'crown'); near(g.cz - g.rz, last.bot, 1e-12, 'keel');
  for (let i = 1; i < R.length; i++) assert.ok(R[i].vF < R[i - 1].vF, 'rings run aft');
  assert.ok(R[0].vF - R[1].vF < R.at(-2).vF - R.at(-1).vF, 'denser at the tip than at the end');
  /* the station order in the data doesn't matter */
  assert.deepEqual(sampleNoseProfile({ stations: [...profile.stations].reverse() }, tipX, 10), R);
});

test('_acGeoFromJson: a profile replaces noseRings and the ring-index fields', () => {
  const base = { nose: { tipX: 0.01, tipCz: 0, radomeRi: 2, noseRings: [{ vF: 0.009, r: 0.001 }, { vF: 0.008, r: 0.0015 }] } };
  const plain = _acGeoFromJson(base, _WB_NP.default);
  assert.equal(plain.noseRings.length, 2); assert.equal(plain.radomeRi, 2);
  const lofted = _acGeoFromJson({ nose: { ...base.nose, profile: { rings: 7, stations: [
    { vF: 0.0099, top: 0.0001, bot: -0.0001, hw: 0.0001, zw: 0 },
    { vF: 0.007,  top: 0.0016, bot: -0.0016, hw: 0.0016, zw: 0 },
  ] } } }, _WB_NP.default);
  assert.equal(lofted.noseRings.length, 7);
  assert.equal(lofted.radomeRi, undefined);
});
