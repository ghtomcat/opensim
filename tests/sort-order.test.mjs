/**
 * The canvas renderer's painter's order, without the sim: each data-built airliner drawn alone
 * (display/outside.js drawAircraft) in the sort check's eight views (display/sort-check.js),
 * the faces the canvas sorted rasterized in that order and with a depth buffer, the share of
 * pixels painted wrong compared with the limit recorded in tests/sort-order.baseline.json.
 * The A350 — flaps, spoilers and pods in the station form — also with flaps full and the gear
 * down, and with the spoilers up on the ground.
 *
 * A second test guards the geometry of every aircraft (a hash of what _buildWB builds), so a
 * change meant for one aircraft shows if it reaches another.
 *
 * After a change that is meant (better, or a geometry change you checked), record the new
 * numbers:  UPDATE_BASELINE=1 node --test tests/sort-order.test.mjs
 * A share may not grow by more than TOL (percentage points); one that shrinks passes, with a
 * note to record it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { installCanvasStubs, stubCanvas } from './canvas-stub.mjs';
import { loadAircraft } from './load-aircraft.mjs';

installCanvasStubs();
const { S } = await import('../core/state.js');
const O = await import('../display/outside.js');
const { sortCheck, SORT_VIEWS } = await import('../display/sort-check.js');
const { _buildWB, _acGeoFromJson, _WB_NP } = await import('../display/outside-wb.js');

const BASE = new URL('./sort-order.baseline.json', import.meta.url);
const UPDATE = !!process.env.UPDATE_BASELINE;
const TOL = 0.02;   // percentage points: the check is deterministic here, this only absorbs float noise
const baseline = (() => { try { return JSON.parse(readFileSync(BASE, 'utf8')); } catch { return { sort: {}, geometry: {} }; } })();

/* the airliners the canvas builds from their data (outside-wb.js) */
const AIRLINERS = ['a350', 'a340', 'a220', 'b777-300er', 'b737', 'b737max9', 'e190', 'dc8'];
const CONFIGS = {
  clean:            {},
  'landing':        { flaps: 'max', gear: true },
  'ground spoilers': { speedBrake: 2, wow: true, groundRollT: 5 },
};
const CONFIGS_FOR = id => (id === 'a350' ? Object.keys(CONFIGS) : ['clean']);

/* the state the drawing reads — fixed: 10,000 ft, noon, level, engines off */
function setState(ac, cfg) {
  const maxFlap = Array.isArray(ac.flaps) ? ac.flaps.length - 1 : 3;
  const flaps = cfg.flaps === 'max' ? maxFlap : 0;
  Object.assign(S, {
    aircraft: ac, lat: 47, lon: 8, alt: 10000, fieldElev: 0, hdg: 0, hdgT: 0, pitch: 0, roll: 0, rollT: 0,
    rollRate: 0, rudder: 0, rudderTrim: 0, tacRudder: 0, engineState: 'off', thrustReverser: false,
    flaps, flapPos: flaps, gear: !!cfg.gear, gearAnim: cfg.gear ? 1 : 0,
    speedBrake: cfg.speedBrake ?? 0, wow: !!cfg.wow, groundRollT: cfg.groundRollT ?? 0,
    time: 0, mission: { timeOfDay: 12 },
  });
}

/* one view: the share of pixels painted wrong (%) and the worst pairs */
function check(view) {
  const canvas = stubCanvas(960, 540);
  let r = null;
  O.requestSortCheck(({ faces, w, h, label }) => { r = sortCheck(faces, w, h, { label, eps: 5e-5 }); });
  O.drawAircraft(canvas, { mode: view.mode, az: view.az, el: view.el, zoom: 1, panX: 0, pitch: 0, roll: 0 });
  assert.ok(r, `${view.name}: the frame reached the sort check`);
  return { share: +(100 * r.wrong / Math.max(1, r.covered)).toFixed(3), pairs: r.pairs.slice(0, 3).map(p => `${p.drawn}>${p.hidden} ${p.px}`) };
}

const fresh = { sort: {}, geometry: {} };

test('the painter\'s order of each airliner, in the eight views, within its recorded limits', () => {
  const worse = [], better = [];
  for (const id of AIRLINERS) {
    const ac = loadAircraft(id);
    for (const cfg of CONFIGS_FOR(id)) {
      setState(ac, CONFIGS[cfg]);
      for (const v of SORT_VIEWS) {
        const key = `${id} · ${cfg} · ${v.name}`, got = check(v), was = baseline.sort[key];
        fresh.sort[key] = got.share;
        if (was == null) { if (!UPDATE) worse.push(`${key}: no limit recorded (${got.share} %)`); continue; }
        if (got.share > was + TOL) worse.push(`${key}: ${got.share} % (limit ${was} %) — ${got.pairs.join(', ')}`);
        else if (got.share < was - TOL) better.push(`${key}: ${got.share} % (was ${was} %)`);
      }
    }
  }
  if (better.length && !UPDATE) console.log(`painter's order better — record it (UPDATE_BASELINE=1):\n  ${better.join('\n  ')}`);
  if (!UPDATE) assert.deepEqual(worse, [], `painter's order worse:\n  ${worse.join('\n  ')}`);
});

test('the geometry of every aircraft as recorded — a change meant for one shows if it reaches another', () => {
  const changed = [];
  const ids = readdirSync(new URL('../aircraft/', import.meta.url)).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort();
  for (const id of ids) {
    const ac = loadAircraft(id);
    let h;
    try {
      const g = _buildWB(_acGeoFromJson(ac, _WB_NP.default));
      h = createHash('md5').update(JSON.stringify([g.V_, g.F_, g.FC_, g.E_, g.anim])).digest('hex').slice(0, 10) + ` F${g.F_.length}`;
    } catch (e) { h = `error: ${e.message.slice(0, 60)}`; }
    fresh.geometry[id] = h;
    if (!UPDATE && baseline.geometry[id] !== h) changed.push(`${id}: ${baseline.geometry[id] ?? 'not recorded'} → ${h}`);
  }
  if (UPDATE) writeFileSync(BASE, JSON.stringify(fresh, null, 1) + '\n');
  if (!UPDATE) assert.deepEqual(changed, [], `geometry changed (if meant, record it: UPDATE_BASELINE=1):\n  ${changed.join('\n  ')}`);
});
