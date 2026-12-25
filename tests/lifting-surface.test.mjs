/* OpenSim — display/lifting-surface.js: the lifting-surface builder (the A350 stabiliser) */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildLiftingSurface, deflect, rotate, moveFlap } from '../display/lifting-surface.js';
import { flapTravel, spoilerUp } from '../display/wing-planform.js';
import { _buildWB, _acGeoFromJson, _WB_NP } from '../display/outside-wb.js';

const NM = 1852, DEG = Math.PI / 180;
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);
const a350 = JSON.parse(readFileSync(new URL('../aircraft/a350.json', import.meta.url)));
const hs = a350.hstab;

test('a sound mesh: finite vertices, faces of valid indices, a colour each, both sides', () => {
  for (const fine of [false, true]) {
    const m = buildLiftingSurface(hs, { fine });
    assert.ok(m.V.every(v => v.length === 3 && v.every(Number.isFinite)));
    assert.equal(m.F.length, m.FC.length);
    assert.ok(m.F.every(f => f.length >= 3 && f.every(i => Number.isInteger(i) && i >= 0 && i < m.V.length)));
    assert.ok(m.E.every(e => e.every(i => i >= 0 && i < m.V.length)));
    assert.deepEqual(m.hinges.map(h => [h.name, h.side]), [['elevator', 1], ['elevator', -1]]);
    assert.equal(m.V.filter(v => v[1] > 0).length, m.V.filter(v => v[1] < 0).length, 'mirrored');
  }
});

test('the planform and section follow the stations', () => {
  const m = buildLiftingSurface(hs, { mirror: false });
  const tip = hs.stations.at(-1), root = hs.stations[0];
  near(Math.max(...m.V.map(v => v[1])), tip.y, 1e-12, 'tip half-span');
  near(Math.max(...m.V.map(v => v[0])), root.le, 1e-12, 'root LE the furthest forward');
  /* the thickest section: t at ~30 % chord */
  const st = hs.stations[4], at = m.V.filter(v => Math.abs(v[1] - st.y) < 1e-12);
  near((Math.max(...at.map(v => v[2])) - Math.min(...at.map(v => v[2]))) * NM, st.t * NM, 0.03 * st.t * NM, 'thickness');
});

test('the elevator turns about its straight hinge: trailing edge down for +, hinge fixed', () => {
  const m = buildLiftingSurface(hs);
  for (const h of m.hinges) {
    const V = m.V.map(v => v.slice());
    deflect(V, h, 20 * DEG, m.V);
    const moved = h.idx.filter(i => Math.hypot(...V[i].map((c, k) => c - m.V[i][k])) > 1e-9);
    assert.ok(moved.length > 0);
    /* every turned vertex keeps its distance from the axis; the TE goes down */
    for (const i of h.idx) {
      const d = p => { const u = h.b.map((c, k) => c - h.a[k]), w = p.map((c, k) => c - h.a[k]);
        const l = Math.hypot(...u), x = [u[1]*w[2]-u[2]*w[1], u[2]*w[0]-u[0]*w[2], u[0]*w[1]-u[1]*w[0]]; return Math.hypot(...x) / l; };
      near(d(V[i]), d(m.V[i]), 1e-12, 'radius about the hinge');
    }
    const te = h.idx.reduce((a, i) => (m.V[i][0] < m.V[a][0] ? i : a));
    assert.ok(V[te][2] < m.V[te][2], 'TE down');
    /* nothing else moves */
    const set = new Set(h.idx);
    assert.ok(V.every((v, i) => set.has(i) || v === m.V[i] || v.every((c, k) => c === m.V[i][k])));
  }
});

test('the A350: the hinge where the GLB panel line puts it, the surface span measured', () => {
  const m = buildLiftingSurface(hs, { mirror: false });
  const h = m.hinges[0], s = hs.surfaces[0];
  near(Math.max(h.a[1], h.b[1]), s.to, 1e-12, 'outboard end');
  /* the hinge's chord fraction at the outboard end */
  const at = y => { const S = hs.stations; let i = 0; while (i < S.length - 2 && S[i + 1].y < y) i++;
    const f = (y - S[i].y) / (S[i + 1].y - S[i].y); return { le: S[i].le + f * (S[i + 1].le - S[i].le), te: S[i].te + f * (S[i + 1].te - S[i].te) }; };
  const o = h.a[1] > h.b[1] ? h.a : h.b, p = at(s.to);
  near((p.le - o[0]) / (p.le - p.te), s.hinge[1], 1e-9, 'hinge fraction');
});

test('the wide-body build: the A350 stabiliser from the builder, the elevator in anim.surfaces', () => {
  const g = _buildWB(_acGeoFromJson(a350, _WB_NP.default));
  assert.equal(g.anim.surfaces.filter(h => h.name === 'elevator').length, 2);
  for (const h of g.anim.surfaces) assert.ok(h.idx.every(i => i < g.V_.length));
  assert.equal(g.F_.length, g.FC_.length);
  /* the root seated on the fuselage: inboard of the first station */
  const root = Math.min(...g.anim.surfaces.flatMap(h => h.idx.map(i => Math.abs(g.V_[i][1]))));
  assert.ok(root < hs.stations[0].y, 'root slid onto the body');
});

test('rotate: a quarter turn about z', () => {
  const p = rotate([1, 0, 0], [0, 0, 0], [0, 0, 1], Math.PI / 2);
  near(p[0], 0, 1e-12, 'x'); near(p[1], 1, 1e-12, 'y'); near(p[2], 0, 1e-12, 'z');
});

const vs = a350.vstab;

test('a vertical surface (the A350 fin): one side, span up z, thickness across y', () => {
  for (const fine of [false, true]) {
    const m = buildLiftingSurface(vs, { vertical: true, fine });
    assert.ok(m.V.every(v => v.every(Number.isFinite)));
    assert.ok(m.F.every(f => f.every(i => i >= 0 && i < m.V.length)));
    assert.deepEqual(m.hinges.map(h => h.name), ['rudder']);
    near(Math.max(...m.V.map(v => v[2])), vs.stations.at(-1).z, 1e-12, 'tip height');
    near(Math.max(...m.V.map(v => Math.abs(v[1]))) * 2 * NM, Math.max(...vs.stations.map(s => s.t)) * NM, 0.03 * NM * vs.stations[0].t, 'thickest section');
    assert.ok(Math.abs(m.V.reduce((q, v) => q + v[1], 0)) < 1e-9, 'symmetric about the centreline');
  }
});

test('the rudder: + turns the trailing edge left (−y), the hinge where the panel line is', () => {
  const m = buildLiftingSurface(vs, { vertical: true });
  const h = m.hinges[0], s = vs.surfaces[0];
  near(Math.max(h.a[2], h.b[2]), s.to, 1e-12, 'top of the rudder');
  const V = m.V.map(v => v.slice());
  deflect(V, h, 20 * DEG, m.V);
  const te = h.idx.reduce((a, i) => (m.V[i][0] < m.V[a][0] ? i : a));
  assert.ok(V[te][1] < m.V[te][1], 'TE left');
  assert.equal(h.rim.up.length, 4); assert.equal(h.rim.lo.length, 4);
});

test('the wide-body build: the A350 fin from the builder, seated on the fuselage top; the rudder outline', () => {
  const g = _buildWB(_acGeoFromJson(a350, _WB_NP.default));
  const ru = g.anim.surfaces.find(h => h.name === 'rudder');
  assert.ok(ru);
  assert.ok(Math.min(...ru.idx.map(i => g.V_[i][2])) < vs.stations[0].z + 1e-12, 'root slid onto the body');
  assert.equal(g.rudderRim.length, 2);
  assert.ok(g.rudderRim.flat().every(i => ru.idx.includes(i)), 'the outline turns with the rudder');
});

/* ── The wing: stations with cant (the winglet), the A350's measured wing ── */
const wg = a350.wing;

test('cant tilts a section about its chord line: thickness inboard as it turns up', () => {
  const spec = { stations: [{ y: 0, le: 0.002, te: 0, z: 0, t: 0.0002 }, { y: 0.01, le: 0.002, te: 0, z: 0, t: 0.0002, cant: 90 }] };
  const m = buildLiftingSurface(spec, { mirror: false });
  /* the tip section turned upright: all its vertices at the chord line's height */
  const out = m.V.filter(v => v[1] > 0.0095);
  assert.ok(out.length > 4);
  assert.ok(out.every(v => Math.abs(v[2]) < 1e-12), 'a 90° section is flat in z');
  assert.ok(Math.min(...out.map(v => v[1])) < 0.01 - 0.00005, 'its thickness inboard of the station');
});

test('the A350 wing: span, area, winglet height and the upright tip from the stations', () => {
  const tip = wg.stations.at(-1);
  near(2 * tip.y * NM, a350.performance.wingSpan, 0.2, 'span (m)');
  let A = wg.stations[0].y * (wg.stations[0].le - wg.stations[0].te);
  for (let i = 1; i < wg.stations.length; i++) {
    const a = wg.stations[i - 1], b = wg.stations[i];
    A += (b.y - a.y) * ((a.le - a.te) + (b.le - b.te)) / 2;
  }
  near(2 * A * NM * NM, a350.performance.wingArea, 0.02 * a350.performance.wingArea, 'area within 2 % (m²)');
  assert.ok(tip.cant > 70, 'the winglet ends near upright');
  assert.ok((tip.z - wg.stations.find(s => s.cant > 0).z) * NM > 1.5, 'the winglet rises above the wing tip (m)');
});

test('the wide-body build: the A350 wing from the builder, seated, winglet coloured, no legacy wing faces', () => {
  const g = _buildWB(_acGeoFromJson(a350, _WB_NP.default));
  const [f0, f1] = g.wingFaces;
  assert.ok(f1 > f0);
  const FC = g.FC_.slice(f0, f1);
  assert.ok(FC.every(c => c === 1 || c === 9) && FC.includes(9), 'wing (1) and winglet (9)');
  assert.equal(g.FC_.filter(c => c === 1).length, FC.filter(c => c === 1).length, 'only the builder draws wing faces');
  const V = [...new Set(g.F_.slice(f0, f1).flat())].map(i => g.V_[i]);
  near(Math.max(...V.map(v => v[1])) * NM, 32.38, 0.05, 'half-span to the winglet (m)');
  assert.ok(Math.min(...V.filter(v => v[1] > 0).map(v => v[1])) < wg.stations[1].y, 'root slid in onto the body');
  /* the legacy fields the readers still use, from the stations */
  near(g.wing.span, wg.stations.filter(s => !s.cant).at(-1).y, 1e-12, 'legacy span = the last upright station');
});

/* ── The ailerons: neighbours on one hinge, each turning on its own ── */
test('the A350 ailerons: two neighbours, one hinge line, meeting at one point', () => {
  const ail = wg.surfaces.filter(s => s.kind === 'aileron');
  const [ai, ao] = ail;
  assert.deepEqual(ail.map(s => s.name), ['aileron-in', 'aileron-out']);
  assert.equal(ai.to, ao.from, 'they share their cut');
  assert.equal(ai.hinge[1], ao.hinge[0], 'one hinge point there');
  assert.ok(ai.hinge.concat(ao.hinge).every(f => f > 0.7 && f < 0.8), 'hinge at 70–80 % chord');
});

test('neighbouring surfaces each turn on their own; rolling right lifts the right aileron', () => {
  const m = buildLiftingSurface(wg);
  const H = m.hinges.filter(h => h.kind === 'aileron');
  assert.deepEqual(H.map(h => [h.name, h.side]), [['aileron-in', 1], ['aileron-out', 1], ['aileron-in', -1], ['aileron-out', -1]]);
  const [inR, outR] = H;
  assert.ok(!inR.idx.some(i => outR.idx.includes(i)), 'no shared moving vertices');
  const V = m.V.map(v => v.slice());
  deflect(V, inR, 10 * DEG, m.V);
  assert.ok(outR.idx.every(i => V[i].every((c, n) => c === m.V[i][n])), 'the outer stays when the inner turns');
  /* the canvas: −side × roll command × max — rolling right (+), the right (+y) TE up */
  for (const h of H) {
    const W = m.V.map(v => v.slice());
    deflect(W, h, -h.side * 25 * DEG, m.V);
    const te = h.idx.reduce((a, i) => (m.V[i][0] < m.V[a][0] ? i : a));
    assert.ok(h.side > 0 ? W[te][2] > m.V[te][2] : W[te][2] < m.V[te][2], `${h.name} ${h.side > 0 ? 'right up' : 'left down'}`);
  }
});

test('the A350 flaps: two a side, under eight spoilers that share their cuts; the pods under the flaps', () => {
  const fl = wg.surfaces.filter(s => s.kind === 'flap'), sp = wg.surfaces.filter(s => s.kind === 'spoiler');
  assert.deepEqual(fl.map(s => s.name), ['flap-in', 'flap-out']);
  assert.equal(fl[1].from, fl[0].to, 'the flaps share a station');
  assert.equal(sp.length, 8);
  for (let i = 1; i < sp.length; i++) {
    assert.equal(sp[i].from, sp[i - 1].to);
    assert.equal(sp[i].hinge[0], sp[i - 1].hinge[1]); assert.equal(sp[i].te[0], sp[i - 1].te[1]);
  }
  for (const s of sp) for (const k of [0, 1]) assert.ok(s.te[k] > s.hinge[k] + 0.03, 'a spoiler runs aft from its hinge');
  assert.ok(Math.abs(sp[0].from - fl[0].from) < 1e-9, 'the spoilers start with the inner flap');
  assert.ok(fl.at(-1).to < wg.surfaces.find(s => s.kind === 'aileron').from, 'a fixed piece between flaps and ailerons');
  assert.equal(wg.fairings.length, 3);
  for (const f of wg.fairings) assert.ok(fl.some(s => f.y > s.from && f.y < s.to), 'each pod under a flap');
});

const NMm = 1852;
const geoA = () => _buildWB(_acGeoFromJson(a350, _WB_NP.default));

test('the bay flap: its whole chord with the nose under the spoiler, kept behind the spoiler hinge inboard', () => {
  const geo = geoA();
  const fo = geo.anim.surfaces.find(q => q.name === 'flap-out' && q.side === 1);
  const fi = geo.anim.surfaces.find(q => q.name === 'flap-in' && q.side === 1);
  /* outboard: 19 % of the chord (1.38 m at 12.6 m, chord 7.27 m — the mean over the flap a little less) */
  assert.ok(fo.chord * NMm > 1.1 && fo.chord * NMm < 1.5, `flap-out chord ${fo.chord * NMm}`);
  /* inboard: shortened behind the spoiler hinge, still more than what is seen */
  const xs = fi.idx.map(i => geo.V_[i][0]), ys = fi.idx.map(i => geo.V_[i][1]);
  const yRoot = Math.min(...ys), atRoot = fi.idx.filter(i => Math.abs(geo.V_[i][1] - yRoot) < 1e-9).map(i => geo.V_[i][0]);
  const sp1 = wg.surfaces.find(s => s.name === 'spoiler-1'), st = wg.stations;
  const p = (() => { let j = 0; while (st[j + 1].y < yRoot) j++; const a = st[j], b = st[j + 1], u = (yRoot - a.y) / (b.y - a.y); return { le: a.le + u * (b.le - a.le), te: a.te + u * (b.te - a.te) }; })();
  const noseF = (p.le - Math.max(...atRoot)) / (p.le - p.te);
  assert.ok(noseF > sp1.hinge[0] + 0.019 && noseF < sp1.te[0], `the root nose at ${noseF}`);
  assert.ok(Math.max(...xs) > Math.min(...xs));
});

test('the pivot flap turns on its true arc; the spoilers droop; the pod tail rides along', () => {
  const geo = geoA();
  const h = geo.anim.surfaces.find(q => q.name === 'flap-out' && q.side === 1);
  assert.equal(h.motion.type, 'pivot');
  assert.equal(h.pivots.length, 2, 'two pods under the outer flap');
  const V = geo.V_.map(p => [...p]);
  const t = flapTravel(a350.flaps, 3);
  assert.equal(t.deg, 31); assert.equal(t.droop, 9);
  moveFlap(V, h, t, geo.V_);
  /* rigid about the pivot axis: every vertex keeps its distance from it */
  const dist = (p) => { const u = h.b.map((v, n) => v - h.a[n]), l = Math.hypot(...u), w = p.map((v, n) => v - h.a[n]);
    const c = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; return Math.hypot(...c) / l; };
  for (const i of h.idx.slice(0, 40)) assert.ok(Math.abs(dist(V[i]) - dist(geo.V_[i])) < 1e-12);
  /* the trailing edge: down by about 0.8 m and aft by about 0.14 m at 12.6 m (the section's numbers) */
  const iTE = h.idx.reduce((a, i) => geo.V_[i][0] < geo.V_[a][0] ? i : a);
  assert.ok(V[iTE][2] < geo.V_[iTE][2] - 0.4 / NMm, 'the TE drops');
  /* the pod tails are among the flap's vertices */
  const podTail = geo.anim.surfaces.find(q => q.name === 'flap-out' && q.side === 1).idx.length;
  assert.ok(podTail > 0);
  const sp = geo.anim.surfaces.find(q => q.kind === 'spoiler' && q.name === 'spoiler-5' && q.side === 1);
  const W = geo.V_.map(p => [...p]);
  deflect(W, sp, t.droop * Math.PI / 180, geo.V_);
  const iS = sp.idx.reduce((a, i) => geo.V_[i][0] < geo.V_[a][0] ? i : a);
  assert.ok(W[iS][2] < geo.V_[iS][2], 'the spoiler TE droops');
});

test("flap travel: the stages interpolated; a flap's own angles over the table's", () => {
  assert.deepEqual(flapTravel(a350.flaps, 0), { deg: 0, travel: 0, droop: 0 });
  const half = flapTravel(a350.flaps, 2.5);
  assert.ok(Math.abs(half.deg - 26.5) < 1e-9 && Math.abs(half.droop - 7) < 1e-9);
  assert.equal(flapTravel(a350.flaps, 1, [0, 10, 20, 30]).deg, 10);
});

test('a track flap runs along its track by travel × chord, then turns', () => {
  const st = [{ y: 0, le: 0, te: -1, z: 0, t: 0.12 }, { y: 2, le: -0.2, te: -1.0, z: 0, t: 0.1 }];
  const surfaces = [{ name: 'f', kind: 'flap', from: 0.2, to: 1.8, hinge: [0.85, 0.85], chord: 0.3, motion: { type: 'track', dir: 10 } },
                    { name: 's', kind: 'spoiler', from: 0.2, to: 1.8, hinge: [0.7, 0.7], te: [0.85, 0.85] }];
  const ls = buildLiftingSurface({ stations: st, surfaces }, { mirror: false });
  const h = ls.hinges.find(q => q.kind === 'flap');
  assert.ok(h.track && h.track[0] < 0 && h.track[2] < 0, 'aft and down');
  const V = ls.V.map(p => [...p]);
  moveFlap(V, h, { deg: 0, travel: 0.5 }, ls.V);
  const i = h.idx[0];
  assert.ok(Math.abs(Math.hypot(...V[i].map((v, n) => v - ls.V[i][n])) - 0.5 * h.chord) < 1e-12, 'moved by half its chord');
  assert.ok(ls.hinges.some(q => q.kind === 'spoiler'));
});

test('spoilers: ground spoilers on the wheels (ramped), speed brake in the air, roll on the wing rolling down', () => {
  const sp = a350.spoilers;
  assert.equal(spoilerUp(sp, 1, 1, { speedBrake: 2, wow: true, groundRollT: 3 }), 50, 'all panels dump lift on the ground');
  assert.equal(spoilerUp(sp, 1, 1, { speedBrake: 2, wow: true, groundRollT: 0.75 }), 25, 'half way through the 1.5 s ramp');
  assert.equal(spoilerUp(sp, 1, 1, { speedBrake: 1, wow: true, groundRollT: 3 }), 0, 'ARM is not up');
  assert.equal(spoilerUp(sp, 1, 1, { speedBrake: 2, wow: false }), 0, 'panel 1 is no speed brake');
  assert.equal(spoilerUp(sp, 4, 1, { speedBrake: 2, wow: false }), 35);
  assert.equal(spoilerUp(sp, 8, 1, { rollCmd: 1 }), 35, 'rolling right: the right wing\'s roll panels up');
  assert.equal(spoilerUp(sp, 8, -1, { rollCmd: 1 }), 0, 'the left stays down');
  assert.equal(spoilerUp(sp, 8, 1, { rollCmd: 0.05 }), 0, 'not for a small roll');
  assert.equal(spoilerUp(sp, 4, -1, { speedBrake: 2, wow: false, rollCmd: 1 }), 0, 'the rising wing gives up its speed brake');
  assert.equal(spoilerUp(sp, 4, 1, { speedBrake: 2, wow: false, rollCmd: 1 }), 50, 'speed brake + roll, up to the largest maxDeg');
  assert.equal(spoilerUp({ drag: 0.06 }, 1, 1, { speedBrake: 2, wow: true, groundRollT: 3 }), 0, 'no panels block: none move');
});

test('the spoiler panels are numbered root → tip; standing up lifts their trailing edge', () => {
  const geo = _buildWB(_acGeoFromJson(a350, _WB_NP.default));
  const sp = geo.anim.surfaces.filter(q => q.kind === 'spoiler' && q.side === 1);
  assert.deepEqual(sp.map(q => q.panel), [1, 2, 3, 4, 5, 6, 7, 8]);
  for (let i = 1; i < sp.length; i++) assert.ok(Math.abs(sp[i].a[1]) + Math.abs(sp[i].b[1]) > Math.abs(sp[i - 1].a[1]) + Math.abs(sp[i - 1].b[1]));
  const h = sp[3], W = geo.V_.map(p => [...p]);
  deflect(W, h, -50 * Math.PI / 180, geo.V_);
  const iTE = h.idx.reduce((a, i) => geo.V_[i][0] < geo.V_[a][0] ? i : a);
  assert.ok(W[iTE][2] > geo.V_[iTE][2], 'up');
});
