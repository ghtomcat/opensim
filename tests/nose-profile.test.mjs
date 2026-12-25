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
    const a = structuredClone(ac); delete a.nose.cockpitPanels; delete a.nose.cockpitMask; delete a.geometry.cabinWindows;
    delete a.wing.stations;   // the nose alone: no wing-root cut in the skin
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

test('cabin windows: cut into the fuselage skin, both sides, the same size wherever the fuselage narrows', async () => {
  const { readFileSync } = await import('node:fs');
  const { _buildWB } = await import('../display/outside-wb.js');
  const ac = JSON.parse(readFileSync(new URL('../aircraft/a350.json', import.meta.url)));
  const NM = 1852, m = x => x / NM;
  const sq = [[m(0.15), m(-0.2)], [m(0.15), m(0.2)], [m(-0.15), m(0.2)], [m(-0.15), m(-0.2)]];   // 0.3 × 0.4 m
  const build = cw => { const a = structuredClone(ac); delete a.geometry.cabinDoors; if (cw) a.geometry.cabinWindows = cw; else delete a.geometry.cabinWindows;
    return _buildWB(_acGeoFromJson(a, _WB_NP.default), { cabinCuts: true }); };
  const tip = ac.nose.tipX;
  const at = [tip - m(9.3), tip - m(30)];                 // one where the fuselage still narrows, one mid-cabin
  const plain = build(null), cut = build({ z: m(0.66), outline: sq, at });
  const tri = (P, j) => { const u = P[j].map((c, k) => c - P[0][k]), w = P[j + 1].map((c, k) => c - P[0][k]);
    return 0.5 * Math.hypot(u[1]*w[2] - u[2]*w[1], u[2]*w[0] - u[0]*w[2], u[0]*w[1] - u[1]*w[0]); };
  const faceA = (g, f) => { const P = f.map(k => g.V_[k].map(c => c * NM)); let A = 0; for (let j = 1; j < P.length - 1; j++) A += tri(P, j); return A; };
  const all = g => g.F_.reduce((s, f) => s + faceA(g, f), 0);
  near(all(cut), all(plain), all(plain) * 1e-9, 'skin area unchanged');
  const glass = cut.F_.map((f, i) => i).filter(i => cut.FC_[i] === 8 && !(i < plain.F_.length && plain.FC_[i] === 8));
  const centre = i => cut.F_[i].reduce((s, k) => s.map((c, n) => c + cut.V_[k][n] / cut.F_[i].length), [0, 0, 0]);
  for (const x of at) for (const side of [1, -1]) {
    const mine = glass.filter(i => Math.abs(centre(i)[0] - x) < m(0.3) && Math.sign(centre(i)[1]) === side);
    const A = mine.reduce((s, i) => s + faceA(cut, cut.F_[i]), 0);
    near(A, 0.12, 0.12 * 0.02, `window at ${((tip - x) * NM).toFixed(1)} m, side ${side}: 0.3 × 0.4 m`);
    const zs = mine.map(i => centre(i)[2] * NM);
    assert.ok(Math.abs(zs.reduce((s, z) => s + z, 0) / zs.length - 0.66) < 0.05, 'at its height');
  }
  /* without cabinCuts (the canvas): no cut, but each window located for the decals */
  const loc = _buildWB(_acGeoFromJson({ ...structuredClone(ac), geometry: { ...ac.geometry, cabinDoors: undefined, cabinWindows: { z: m(0.66), outline: sq, at } } }, _WB_NP.default));
  assert.equal(loc.F_.length, plain.F_.length, 'no faces added');
  assert.equal(loc.cabinWin.length, 2);
  for (const w of loc.cabinWin) {
    near(w.hw * NM, 0.15, 1e-9, 'half-length'); near(w.z * NM, 0.66, 1e-9, 'height');
    assert.ok(w.hh * NM > 0.18 && w.hh * NM < 0.2, 'half-height on the slanting side');
    const x = w.x, cut1 = glass.filter(i => Math.abs(centre(i)[0] - x) < m(0.3) && centre(i)[1] > 0);
    const yc = cut1.reduce((s, i) => s + centre(i)[1], 0) / cut1.length;
    /* the decal sits on the section's curve, the cut window on the 16-gon's flat facet:
       up to r·(1 − cos 11.25°) ≈ 6 cm inside it */
    assert.ok(Math.abs(w.y - yc) * NM < 0.065, `on the skin where the cut window is (${((w.y - yc) * NM).toFixed(3)} m)`);
  }
});

test('cabin doors: a seam cut around a panel of skin (WebGL), located for the decals (canvas)', async () => {
  const { readFileSync } = await import('node:fs');
  const { _buildWB } = await import('../display/outside-wb.js');
  const ac = JSON.parse(readFileSync(new URL('../aircraft/a350.json', import.meta.url)));
  const NM = 1852, m = x => x / NM, tip = ac.nose.tipX;
  const box = [[m(0.6), m(-1.1)], [m(0.6), m(1.1)], [m(-0.6), m(1.1)], [m(-0.6), m(-1.1)]];   // 1.2 × 2.2 m
  const cd = { z: m(0.7), outline: box, seam: m(0.03), at: [tip - m(30)] };
  const build = (doors, cuts) => { const a = structuredClone(ac); delete a.geometry.cabinWindows;
    if (doors) a.geometry.cabinDoors = doors; else delete a.geometry.cabinDoors;
    return _buildWB(_acGeoFromJson(a, _WB_NP.default), cuts ? { cabinCuts: true } : {}); };
  const faceA = (g, f) => { const P = f.map(k => g.V_[k].map(c => c * NM)); let A = 0;
    for (let j = 1; j < P.length - 1; j++) { const u = P[j].map((c, k) => c - P[0][k]), w = P[j + 1].map((c, k) => c - P[0][k]);
      A += 0.5 * Math.hypot(u[1]*w[2] - u[2]*w[1], u[2]*w[0] - u[0]*w[2], u[0]*w[1] - u[1]*w[0]); } return A; };
  const area = (g, keep = () => true) => g.F_.reduce((s, f, i) => keep(i) ? s + faceA(g, f) : s, 0);
  const plain = build(null, true), cut = build(cd, true);
  near(area(cut), area(plain), area(plain) * 1e-8, 'skin area unchanged');
  const seam = area(cut, i => cut.FC_[i] === 18);
  near(seam, 2 * 2 * (1.2 + 2.2 - 2 * 0.03) * 0.03, 0.02, 'a 3 cm seam round a 1.2 × 2.2 m door, both sides');
  assert.ok(!plain.FC_.includes(18), 'no seam without doors');
  /* the canvas build: no cut, the door located on the skin */
  const canvas = build(cd, false);
  assert.equal(canvas.F_.length, plain.F_.length, 'no faces added');
  assert.equal(canvas.cabinDoor.length, 1);
  near(canvas.cabinDoor[0].hw * NM, 0.6, 1e-9, 'half-length'); near(canvas.cabinDoor[0].z * NM, 0.7, 1e-9, 'height');
});
