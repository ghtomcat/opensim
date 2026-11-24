/**
 * Data schema — every mission, catalog entry and aircraft against its schema (core/schema/).
 * Pure JSON checks, no browser. A misspelled key or an unknown enum value fails here instead of
 * being silently ignored by the sim.
 *
 * KNOWN (core/schema/known.js) lists the violations that are logged in docs/issues.md and not fixed
 * yet — the same list the load-time check in core/mission.js lets through. The test fails on any
 * other error — and on a KNOWN entry that no longer occurs, so the list can't go stale.
 *
 * Run:  node --test tests/data-schema.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { check } from '../core/schema/check.js';
import { mission } from '../core/schema/mission.js';
import { catalog } from '../core/schema/catalog.js';
import { aircraft } from '../core/schema/aircraft.js';
import { engine } from '../core/schema/engine.js';
import { KNOWN, unknownErrors } from '../core/schema/known.js';
import { electricalLayout } from '../core/electrical.js';
import { maxFlapStage } from '../core/flaps.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));
const jsonIn = (dir) => readdirSync(join(root, dir)).filter(f => f.endsWith('.json') && f !== 'catalog.json').sort();

function expectValid(file, schema) {
  const errors = check(load(file), schema);
  const unexpected = unknownErrors(file, errors);
  const gone = (KNOWN[file] ?? []).filter(k => !errors.some(e => e.startsWith(k.error)));
  assert.deepEqual(unexpected, [], `${file}:\n  ${unexpected.join('\n  ')}`);
  assert.deepEqual(gone.map(k => k.error), [], `${file}: fixed — remove from KNOWN (and close "${gone[0]?.issue}")`);
}

for (const f of jsonIn('missions')) test(`missions/${f}`, () => expectValid(`missions/${f}`, mission));
test('missions/catalog.json', () => expectValid('missions/catalog.json', catalog));
for (const f of jsonIn('aircraft')) test(`aircraft/${f}`, () => expectValid(`aircraft/${f}`, aircraft));
for (const f of jsonIn('engines')) test(`engines/${f}`, () => expectValid(`engines/${f}`, engine));

/* ── Catalog ↔ mission files ── The card's labels may differ from the mission (short vs full title);
   the facts may not. */
const NOT_IN_PICKER = {
  'live-flight': 'built at runtime from an ADS-B position (flyWithFlight() in index.html)',
};
const KNOWN_AIRCRAFT_MISMATCH = {
};
const acId = (s) => String(s).replace(/^aircraft\//, '').replace(/\.json$/, '');
const missionIds = jsonIn('missions').map(f => f.replace(/\.json$/, ''));
const cards = load('missions/catalog.json');

test('every catalog card has a mission file', () => {
  assert.deepEqual(cards.map(c => c.id).filter(id => !missionIds.includes(id)), []);
});
test('every mission is in the catalog, or explained in NOT_IN_PICKER', () => {
  assert.deepEqual(missionIds.filter(id => !cards.some(c => c.id === id) && !NOT_IN_PICKER[id]), []);
});
test('every mission flies an aircraft that exists', () => {
  const have = jsonIn('aircraft').map(f => f.replace(/\.json$/, ''));
  assert.deepEqual(missionIds.filter(id => !have.includes(acId(load(`missions/${id}.json`).aircraft))), []);
});
test("a mission's start switches (initialState.elec) are sources of its aircraft's electrical layout", () => {
  const bad = missionIds.flatMap(id => {
    const m = load(`missions/${id}.json`), elec = m.initialState?.elec;
    if (!elec) return [];
    const ids = electricalLayout(load(`aircraft/${acId(m.aircraft)}.json`)).sources.map(s => s.id);
    return Object.keys(elec).filter(k => !ids.includes(k)).map(k => `${id}: ${k}`);
  });
  assert.deepEqual(bad, []);
});
test("a mission's start flaps (initialState.flaps) is a flap stage of its aircraft", () => {
  const bad = missionIds.flatMap(id => {
    const m = load(`missions/${id}.json`), f = m.initialState?.flaps;
    if (f == null) return [];
    return Number.isInteger(f) && f >= 0 && f <= maxFlapStage(load(`aircraft/${acId(m.aircraft)}.json`)) ? [] : [`${id}: ${f}`];
  });
  assert.deepEqual(bad, []);
});
/* The PM's flap and gear calls (core/crew.js, the aircraft's `checklist`) fire only when the aircraft descends through
   their heights — an airborne start below a call height, and behind it, never gets that call. Ahead is fine (the calls
   only extend; the gear call needs the gear up). */
test("an airborne start is not behind its aircraft's flap and gear calls at its height", () => {
  const bad = missionIds.flatMap(id => {
    const m = load(`missions/${id}.json`), ini = m.initialState ?? {};
    if (ini.spd === 0) return [];                                       // a ground start
    const ac = load(`aircraft/${acId(m.aircraft)}.json`), cl = ac.checklist;
    if (!cl) return [];
    const field = m.arrival?.elevation ?? m.departure?.elevation ?? 0, h = (ini.alt ?? 0) - field;
    const flapsDue = Math.max(0, ...(cl.flaps ?? []).filter(f => h < f.alt).map(f => f.config));
    const out = [];
    if ((ini.flaps ?? 0) < flapsDue) out.push(`${id}: flaps ${ini.flaps ?? 0} at ${Math.round(h)} ft AAL — the calls have ${flapsDue}`);
    if (cl.gear && h < cl.gear.alt && !ac.fixedGear && !ini.gear) out.push(`${id}: gear up at ${Math.round(h)} ft AAL — called at ${cl.gear.alt}`);
    return out;
  });
  assert.deepEqual(bad, []);
});
test("a mission's cruise is within its aircraft's envelope — the level at or below its maxAlt, the Mach below its MMO", () => {
  const bad = missionIds.flatMap(id => {
    const m = load(`missions/${id}.json`), c = m.cruise;
    if (!c) return [];
    const env = load(`aircraft/${acId(m.aircraft)}.json`).envelope ?? {}, out = [];
    if (c.level != null && (!Number.isInteger(c.level) || c.level * 100 > (env.maxAlt ?? Infinity))) out.push(`${id}: FL${c.level} (maxAlt ${env.maxAlt})`);
    if (c.mach != null && env.mmo != null && c.mach >= env.mmo) out.push(`${id}: M${c.mach} (MMO ${env.mmo})`);
    if ((c.level != null || c.mach != null) && !c.source) out.push(`${id}: no source`);
    return out;
  });
  assert.deepEqual(bad, []);
});
test("the catalog's aircraft is the mission's aircraft", () => {
  const mismatch = cards.filter(c => acId(load(`missions/${c.id}.json`).aircraft) !== c.aircraft).map(c => c.id);
  assert.deepEqual(mismatch.filter(id => !KNOWN_AIRCRAFT_MISMATCH[id]), [], 'card and mission name different aircraft');
  const fixed = Object.keys(KNOWN_AIRCRAFT_MISMATCH).filter(id => !mismatch.includes(id));
  assert.deepEqual(fixed, [], `fixed — remove from KNOWN_AIRCRAFT_MISMATCH (and close "${KNOWN_AIRCRAFT_MISMATCH[fixed[0]]}")`);
});

/* ── The schemas catch what they're for: typical mistakes injected into real files ── */
const errorsAfter = (file, schema, edit) => { const j = load(file); edit(j); return check(j, schema); };

test('schema catches a misspelled key', () => {
  const errs = errorsAfter('aircraft/c172.json', aircraft, a => { a.vehicletype = a.vehicleType; });
  assert.ok(errs.some(e => e === 'vehicletype: unknown key'), errs.join('\n'));
});
test('schema: only a turbofan\'s thrust lever has detents (thrustProfiles)', () => {
  const errs = errorsAfter('aircraft/c172.json', aircraft, a => { a.thrustProfiles = [{ label: 'IDLE', lever: 0 }, { label: 'FULL', lever: 1 }]; });
  assert.ok(errs.some(e => e.endsWith('thrustProfiles: only a turbofan\'s thrust lever has detents')), errs.join('\n'));
});
test('schema: a limit (vne, vmo, mmo) names its source; vne or vmo, not both', () => {
  let errs = errorsAfter('aircraft/c172.json', aircraft, a => { delete a.envelope.limitsSource; });
  assert.ok(errs.some(e => e.endsWith('envelope.vne: a limit needs envelope.limitsSource')), errs.join('\n'));
  errs = errorsAfter('aircraft/c172.json', aircraft, a => { a.envelope.vmo = 300; });
  assert.ok(errs.some(e => e.endsWith('envelope: vne (a propeller aircraft) or vmo / mmo (a jet), not both')), errs.join('\n'));
});
test('schema catches an unknown engine sound', () => {
  const errs = errorsAfter('aircraft/c172.json', aircraft, a => { a.sound.engineType = 'lycoming-0360'; });
  assert.ok(errs.some(e => e.startsWith('sound.engineType: "lycoming-0360" is not one of')), errs.join('\n'));
});
test('schema catches an unknown trigger type', () => {
  const errs = errorsAfter('missions/inspiration5.json', mission, m => { m.atcClearances[0].trigger.type = 'tmie'; });
  assert.ok(errs.some(e => e.startsWith('atcClearances[0].trigger.type: "tmie"')), errs.join('\n'));
});
test('schema catches an "after" trigger pointing nowhere', () => {
  const errs = errorsAfter('missions/inspiration5.json', mission, m => {
    m.atcClearances[13].trigger.idx = m.atcClearances.length;
  });
  assert.ok(errs.some(e => e.includes('atcClearances[13]: "after" trigger needs idx')), errs.join('\n'));
});
test('schema catches a misspelled documentation key', () => {
  const errs = errorsAfter('missions/wolfskopf-1942.json', mission, m => { m.narative = m.narrative; });
  assert.ok(errs.some(e => e === 'narative: unknown key'), errs.join('\n'));
});
test('schema catches a misspelled weather field', () => {
  const errs = errorsAfter('missions/lszf-pattern.json', mission, m => { m.weather.fallback.visibility = 6000; });
  assert.ok(errs.some(e => e === 'weather.fallback.visibility: unknown key'), errs.join('\n'));
});
test('schema catches a misspelled catalog briefing field', () => {
  const errs = errorsAfter('missions/catalog.json', catalog, c => { c[0].briefing.oders = 'x'; });
  assert.ok(errs.some(e => e === '[0].briefing.oders: unknown key'), errs.join('\n'));
});
test('comment keys (_note) are allowed anywhere', () => {
  const errs = errorsAfter('aircraft/c172.json', aircraft, a => { a._note = 'x'; a.handling._note = 'y'; });
  assert.deepEqual(errs, []);
});
test('glass jets still need a turbofan (rule from the old aircraft-data lint)', () => {
  const errs = errorsAfter('aircraft/a350.json', aircraft, a => { delete a.engine.type; });
  assert.ok(errs.some(e => e.includes('needs engine.type "turbofan"')), errs.join('\n'));
});
test('every aircraft has a panel — no glass-PFD fallback any more; analog needs its style', () => {
  const none = errorsAfter('aircraft/tu95.json', aircraft, a => { delete a.panel; delete a.panelStyle; });
  assert.ok(none.some(e => e.endsWith('panel is required (an aircraft without one draws no instruments)')), none.join('\n'));
  const bare = errorsAfter('aircraft/tu95.json', aircraft, a => { delete a.panelStyle; });
  assert.ok(bare.some(e => e.endsWith('panel "analog" needs a panelStyle')), bare.join('\n'));
  assert.deepEqual(errorsAfter('aircraft/falcon9-b5.json', aircraft, () => {}), []);   // rockets pick their display by vehicleType
});
test('the analog panel needs its instruments: known ids and sizes, rows or perEngine', () => {
  const none = errorsAfter('aircraft/bf109.json', aircraft, a => { delete a.analogPanel; });
  assert.ok(none.some(e => e.endsWith('panel "analog" needs an analogPanel (its instruments)')), none.join('\n'));
  const id = errorsAfter('aircraft/bf109.json', aircraft, a => { a.analogPanel.groups[0].rows[0][0].id = 'horizon'; });
  assert.ok(id.some(e => e.includes('groups[0].rows[0][0].id')), id.join('\n'));
  const both = errorsAfter('aircraft/bf109.json', aircraft, a => { a.analogPanel.groups[0].perEngine = [{ id: 'rpm', size: 'XS' }]; });
  assert.ok(both.some(e => e.endsWith('analogPanel.groups[0]: rows or perEngine, one of them')), both.join('\n'));
  const old = errorsAfter('aircraft/bf109.json', aircraft, a => { a.panel = 'bf109'; });
  assert.ok(old.some(e => e.startsWith('panel:')), 'the old panel name is gone: ' + old.join('\n'));
});
test('a dial scale needs its end and step; the unit is one the airspeed dial converts', () => {
  const noMax = errorsAfter('aircraft/avro504.json', aircraft, a => { delete a.analogPanel.groups[0].rows[0][0].scale.max; });
  assert.ok(noMax.some(e => e.includes('scale') && e.includes('max')), noMax.join('\n'));
  const unit = errorsAfter('aircraft/avro504.json', aircraft, a => { a.analogPanel.groups[0].rows[0][0].scale.unit = 'knots'; });
  assert.ok(unit.some(e => e.includes('scale.unit')), unit.join('\n'));
});
test('engine is an object — the old description string fails', () => {
  const errs = errorsAfter('aircraft/c172.json', aircraft, a => { a.engine = 'Lycoming IO-360, 180hp'; });
  assert.ok(errs.some(e => e.startsWith('engine:')), errs.join('\n'));
});
test('the measurements the physics reads are checked (core/airframe.js)', () => {
  const big = errorsAfter('aircraft/b777-300er.json', aircraft, a => { a.dimensions.vstabRudderRootChord = 9000; });
  assert.ok(big.some(e => e.endsWith('the rudder must fit inside the vertical tail')), big.join('\n'));
  const neg = errorsAfter('aircraft/b777-300er.json', aircraft, a => { a.dimensions.engineCenterlineToAircraftCenterline = -9690; });
  assert.ok(neg.some(e => e.endsWith('engineCenterlineToAircraftCenterline must be a positive number (mm)')), neg.join('\n'));
  const share = errorsAfter('aircraft/b777-300er.json', aircraft, a => { a.balance.noseGearLoadShare = 7.57; });
  assert.ok(share.some(e => e.endsWith('noseGearLoadShare must be between 0 and 0.5')), share.join('\n'));
});
test('every winged aircraft declares its engines, with an integer count and its kind', () => {
  const none = errorsAfter('aircraft/bf109.json', aircraft, a => { delete a.engine; });
  assert.ok(none.some(e => e.endsWith('an aircraft needs an engine block')), none.join('\n'));
  const half = errorsAfter('aircraft/a340.json', aircraft, a => { a.engine.count = 2.5; });
  assert.ok(half.some(e => e.endsWith('engine.count must be an integer >= 1')), half.join('\n'));
  const kind = errorsAfter('aircraft/c172.json', aircraft, a => { a.engine.type = 'diesel'; });
  assert.ok(kind.some(e => e.startsWith('engine.type: "diesel" is not one of')), kind.join('\n'));
  const typeless = errorsAfter('aircraft/dc8.json', aircraft, a => { delete a.engine.type; });   // the DC-8 was the last stub without one
  assert.ok(typeless.some(e => e.includes('engine.type: every engine declares its kind')), typeless.join('\n'));
});
