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

test('profile windows: glass faces cut into the skin, both sides, no area lost or added', async () => {
  const { readFileSync } = await import('node:fs');
  const { _buildWB } = await import('../display/outside-wb.js');
  const ac = JSON.parse(readFileSync(new URL('../aircraft/a350.json', import.meta.url)));
  const tipX = ac.nose.tipX, NM = 1852, m = x => x / NM;
  const stations = [0.05, 1, 2, 4, 6, 9].map(d => {
    const k = Math.min(1, Math.sqrt(d / 9));
    return { vF: tipX - m(d), top: m(-1.3 + 4.3 * k), bot: m(-1.3 - 1.7 * k), hw: m(0.2 + 2.7 * k), zw: m(-1.3 + 1.3 * k) };
  });
  const win = [[tipX - m(2.0), 20], [tipX - m(3.4), 20], [tipX - m(3.4), 60], [tipX - m(2.0), 50]];
  const build = windows => {
    const a = structuredClone(ac); delete a.nose.cockpitPanels; delete a.nose.cockpitMask;
    a.nose.profile = { stations, ...(windows ? { windows } : {}) };
    return _buildWB(_acGeoFromJson(a, _WB_NP.default));
  };
  const area = (g, keep) => {
    let A = 0;
    g.F_.forEach((f, i) => { if (!keep(f, i)) return; const P = f.map(k => g.V_[k]);
      for (let j = 1; j < P.length - 1; j++) {
        const u = P[j].map((c, k) => c - P[0][k]), w = P[j + 1].map((c, k) => c - P[0][k]);
        A += 0.5 * Math.hypot(u[1]*w[2] - u[2]*w[1], u[2]*w[0] - u[0]*w[2], u[0]*w[1] - u[1]*w[0]);
      } });
    return A;
  };
  const plain = build(null), cut = build([win]);
  /* the cut drops the legacy cockpit-window faces (4) and appends its extra pieces */
  const start = plain.F_.length - 4, NC = (12 - 1) * 16;
  const touched = [...Array(NC).keys()].filter(i => cut.F_[i].some(k => k >= plain.V_.length));
  assert.ok(touched.length > 0, 'cells cut');
  const polyA = (g, f) => area({ F_: [f], V_: g.V_ }, () => true);
  const before = touched.reduce((s, i) => s + polyA(plain, plain.F_[i]), 0);
  const after = touched.reduce((s, i) => s + polyA(cut, cut.F_[i]), 0) + cut.F_.slice(start).reduce((s, f) => s + polyA(cut, f), 0);
  near(after, before, before * 2e-3, 'skin area of the cut cells (non-flat cells: within 0.2 %)');
  const pieces = [...touched, ...cut.F_.slice(start).map((_, k) => start + k)];
  const glass = pieces.filter(i => cut.FC_[i] === 8);
  assert.ok(glass.length > 0, 'glass faces');
  const yOf = i => cut.F_[i].reduce((s, k) => s + cut.V_[k][1], 0) / cut.F_[i].length;
  const side = s => glass.filter(i => Math.sign(yOf(i)) === s).reduce((a, i) => a + polyA(cut, cut.F_[i]), 0);
  assert.ok(side(1) > 0 && side(-1) > 0, 'glass on both sides');
  near(side(1), side(-1), side(1) * 1e-6, 'mirror-equal glass');
});
