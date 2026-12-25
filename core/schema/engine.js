/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/schema/engine.js
   Schema for engines/<model>.json — the engine catalogue (core/engine-catalog.js).
   See core/schema/check.js for the rules.

   Step 1 (2026-11-24): the turbofans' thrust (core/engine-thrust.js). The other
   values of the catalogue's plan (limits, operating points, the start, the
   pistons' power) join with their steps (issues.md, "Engine values are
   generic — an engine catalogue per model").
   ═══════════════════════════════════════════════════════════════ */

import { str, num, oneOf, mapOf, arrayOf, object } from './check.js';
import { ENGINE_TYPE, valuesOf } from '../vocab.js';

const SOURCED = ['takeoffN', 'flatRatedC', 'bypassRatio', 'tetMaxK'];

/* A turbofan's thrust: "density" (generic — thrustMax × ρ/ρ₀) or the sourced model, which needs every value */
const thrust = object(
  { model: oneOf('density', 'bartel-young+poll-schumann'),
    takeoffN: num, flatRatedC: num,                       // N, one engine, sea-level static; °C (TCDS)
    maxContinuousN: num, maxContinuousFlatRatedC: num,    // the MCT rating — read by nothing yet (stage 2: engine out)
    bypassRatio: num,                                     // ICAO engine emissions databank
    tetMaxK: num },                                       // K, the takeoff turbine entry temperature (Poll & Schumann Table 1)
  { required: ['model'],
    check: t => t.model === 'bartel-young+poll-schumann'
      ? SOURCED.filter(k => t[k] == null).map(k => `thrust.${k}: required by the sourced thrust model`) : [] },
);

/* The thrust reverser (a turbofan's): the net force deployed, as a fraction of the forward thrust at the same N1 (backward —
   the core's exhaust, still pushing forward, included); its N1; the doors' travel (s). core/physics.js, core/thrust.js */
const reverser = object({ netReverseFraction: num, maxN1: num, deployS: num }, { required: ['netReverseFraction', 'maxN1', 'deployS'] });

/* The nacelle's shape (a turbofan's) — lines in metres along the axis, x aft of the lip, r from the axis,
   turned round it by the builder (display/nacelle.js); measured by scripts/glb-engine.mjs. The aircraft
   places it (geometry.engineX/Y/Z); an aircraft's engine.nacelle overrides the engine file's. */
const line = arrayOf(arrayOf(num));
const LINES = ['outer', 'inner', 'spinner', 'core', 'plug'];
export const nacelle = object(
  { outer: line, inner: line,                      // the outside and the duct's wall, lip → trailing edge
    lip: object({ outer: num, inner: num }),       // x where the lip's metal ends on each side
    fan: object({ x: num, r: num }, { required: ['x', 'r'] }),
    spinner: line, core: line, plug: line,         // tip → fan; the core cowl to its nozzle's lip; the plug, tip last
    reverser: object({ from: num, to: num }) },    // the cascade zone, x
  { required: [...LINES, 'fan'], doc: { source: str },
    check: n => [
      ...LINES.filter(k => n[k] && !(n[k].length >= 2 && n[k].every((p, i) => p.length === 2 && (i === 0 || p[0] >= n[k][i - 1][0]))))
              .map(k => `nacelle.${k}: two or more [x, r], x not decreasing`),
      ...(n.outer && n.inner && Math.abs(n.outer.at(-1)[0] - n.inner.at(-1)[0]) > 0.01 ? ['nacelle: outer and inner end at the same trailing edge'] : []),
    ] },
);

export const engine = object(
  { model: str, type: oneOf(...valuesOf(ENGINE_TYPE)), thrust, reverser, nacelle },
  { required: ['model', 'type'],
    doc: { name: str, description: str, sources: mapOf(str), reverserNote: str },
    check: e => e.thrust?.model === 'bartel-young+poll-schumann'
      ? SOURCED.filter(k => !e.sources?.[k]).map(k => `sources.${k}: a sourced value names its source`) : [] },
);
