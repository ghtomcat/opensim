/* OpenSim — display/outside-gear-mesh.js: the airliners' gear as a mesh (the WebGL view) */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildGearMesh, bodyLowerZ } from '../display/outside-gear-mesh.js';

const NM = 1852;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const a350 = JSON.parse(readFileSync(new URL('../aircraft/a350.json', import.meta.url)));
const r = a350.geometry.r;

test('the A350: two nose tyres and two four-wheel bogies, at the measured stations and spacings', () => {
  const m = buildGearMesh(a350, r);
  const g = a350.gear, w = m.wheels;
  assert.equal(w.length, 2 + 2 * 4);
  const nose = w.filter(t => Math.abs(t.c[0] - g.nose.x) < 1e-9), main = w.filter(t => t.c[0] < 0);
  assert.equal(nose.length, 2);
  near(Math.abs(nose[0].c[1] - nose[1].c[1]) * NM, g.nose.wheelSpacing * NM, 1e-6, 'nose wheels apart');
  const xs = [...new Set(main.map(t => t.c[0].toFixed(9)))].map(Number).sort((p, q) => p - q);
  assert.equal(xs.length, 2, 'two axles');
  near((xs[1] - xs[0]) * NM, g.main.axleSpacing * NM, 1e-6, 'axles apart');
  near((xs[0] + xs[1]) / 2, g.main.x, 1e-9, 'bogie centred on the station');
  const right = main.filter(t => t.c[1] > 0).map(t => t.c[1]);
  near((Math.max(...right) - Math.min(...right)) * NM, g.main.wheelSpacing * NM, 1e-6, 'main wheels apart');
  near((Math.max(...right) + Math.min(...right)) / 2, g.main.y, 1e-12, 'the leg out on main.y');
  /* the main axle a leg length below the leg's top (its trunnion, else the belly at the station) */
  near(main[0].c[2], (g.main.trunnionZ ?? bodyLowerZ(a350, r, g.main.x, g.main.y)) - g.main.len, 1e-12, 'axle height');
});

test('a sound mesh: finite vertices, faces of valid indices, a colour each', () => {
  const m = buildGearMesh(a350, r);
  assert.ok(m.V_.every(v => v.length === 3 && v.every(Number.isFinite)));
  assert.equal(m.F_.length, m.COL_.length);
  assert.ok(m.F_.every(f => f.length >= 3 && f.every(i => Number.isInteger(i) && i >= 0 && i < m.V_.length)));
});

test('no mesh for gear that is not the procedural airliner gear', () => {
  assert.equal(buildGearMesh({ gear: { fixed: true } }, 0.001), null);
  assert.equal(buildGearMesh({ gear: { tires: [[1, 0.0001]] } }, 0.001), null);
  assert.ok(buildGearMesh({}, 0.001), 'no gear block: the canvas defaults');
});
