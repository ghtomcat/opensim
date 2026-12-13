/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/schema/engine.js
   Schema for engines/<model>.json — the engine catalogue (core/engine-catalog.js).
   See core/schema/check.js for the rules.

   Step 1 (2026-11-24): the turbofans' thrust (core/engine-thrust.js). The other
   values of the catalogue's plan (limits, operating points, the start, the
   pistons' power) join with their steps (issues.md, "Engine values are
   generic — an engine catalogue per model").
   ═══════════════════════════════════════════════════════════════ */

import { str, num, oneOf, mapOf, object } from './check.js';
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

export const engine = object(
  { model: str, type: oneOf(...valuesOf(ENGINE_TYPE)), thrust, reverser },
  { required: ['model', 'type'],
    doc: { name: str, description: str, sources: mapOf(str), reverserNote: str },
    check: e => e.thrust?.model === 'bartel-young+poll-schumann'
      ? SOURCED.filter(k => !e.sources?.[k]).map(k => `sources.${k}: a sourced value names its source`) : [] },
);
