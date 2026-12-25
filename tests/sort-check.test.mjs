import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortCheck } from '../display/sort-check.js';

/* an axis-aligned quad on screen at constant depth d, or with depth per corner */
const quad = (x0, y0, x1, y1, d, name) => {
  const D = Array.isArray(d) ? d : [d, d, d, d];
  return { name, ps: [{ x: x0, y: y0, d: D[0] }, { x: x1, y: y0, d: D[1] }, { x: x1, y: y1, d: D[2] }, { x: x0, y: y1, d: D[3] }] };
};
const label = f => f.name;

test('the painter\'s order right: far first, near last — nothing wrong', () => {
  const r = sortCheck([quad(0, 0, 10, 10, 5, 'far'), quad(5, 5, 15, 15, 2, 'near')], 20, 20, { label });
  assert.equal(r.covered, 175);
  assert.equal(r.wrong, 0);
});

test('the order wrong: the far face painted over the near one, at their overlap', () => {
  const r = sortCheck([quad(5, 5, 15, 15, 2, 'near'), quad(0, 0, 10, 10, 5, 'far')], 20, 20, { label });
  assert.equal(r.wrong, 25);
  assert.deepEqual(r.pairs, [{ drawn: 'far', hidden: 'near', px: 25 }]);
  assert.equal(r.mask[7 * 20 + 7], 2);
  assert.equal(r.mask[12 * 20 + 12], 1);
});

test('a depth gap within eps is a tie (a decal on its skin), not wrong', () => {
  const f = [quad(0, 0, 10, 10, 2, 'skin'), quad(0, 0, 10, 10, 2.0004, 'decal')];   // the decal painted over its skin, a hair behind
  assert.equal(sortCheck(f, 10, 10, { label }).wrong, 100);
  assert.equal(sortCheck(f, 10, 10, { label, eps: 0.001 }).wrong, 0);
});

test('mean depth misleads: a long face, near at one end, sorted behind a small face it covers', () => {
  /* the long face runs from depth 1 (left) to 9 (right): mean 5; the small one sits at depth 4 on the left */
  const long = quad(0, 0, 40, 10, [1, 9, 9, 1], 'long'), small = quad(2, 2, 8, 8, 4, 'small');
  const faces = [long, small].sort((a, b) => b.ps.reduce((s, p) => s + p.d, 0) - a.ps.reduce((s, p) => s + p.d, 0));
  assert.deepEqual(faces.map(f => f.name), ['long', 'small']);   // the canvas's sort: long first
  const r = sortCheck(faces, 40, 10, { label });
  assert.equal(r.wrong, 36);
  assert.equal(r.pairs[0].drawn, 'small');
  assert.equal(r.pairs[0].hidden, 'long');
});

test('step samples every other pixel', () => {
  const r = sortCheck([quad(5, 5, 15, 15, 2, 'near'), quad(0, 0, 10, 10, 5, 'far')], 20, 20, { label, step: 2 });
  assert.equal(r.w, 10);
  assert.ok(r.wrong > 0 && r.wrong < 25);
});
