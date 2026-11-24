/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/engine-catalog.js
   The engine catalogue: one file per engine model, engines/<model>.json,
   shared by the aircraft that carry it (as a mission references its
   aircraft). An aircraft names its engine (`engine.model`); its spec is

       engines/generic-<type>.json  →  engines/<model>.json  →  the aircraft's own `engine` block

   deep-merged (each layer overrides what it sets), as core/aircraft-config.js
   merges the cockpit config. The generic file carries the sim's behaviour
   before the catalogue, so an engine without its own file flies as before.
   The result is the aircraft's `engineSpec` (the authored `engine` block
   stays as written); core/engine-thrust.js reads it.

   Plan and decisions: issues.md, "Engine values are generic — an engine
   catalogue per model" (step 1: the turbofans' takeoff thrust).
   ═══════════════════════════════════════════════════════════════ */

const _isObj = v => v && typeof v === 'object' && !Array.isArray(v);

/* Deep-merge plain objects; arrays and scalars replace. */
function _merge(a, b) {
  if (!_isObj(a) || !_isObj(b)) return b === undefined ? a : b;
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = _isObj(a[k]) && _isObj(b[k]) ? _merge(a[k], b[k]) : b[k];
  return out;
}

/** The files an aircraft's engine is built from, most general first */
export function enginePaths(aircraft) {
  const e = aircraft?.engine ?? {};
  const paths = [];
  if (e.type) paths.push(`engines/generic-${e.type}.json`);
  if (e.model) paths.push(`engines/${e.model}.json`);
  return paths;
}

/** The merged spec from the loaded layers (null / {} for a missing file) and the aircraft's own block */
export function mergeEngine(layers, own) {
  let spec = {};
  for (const l of layers) if (_isObj(l)) spec = _merge(spec, l);
  return _merge(spec, own ?? {});
}

const _fetchJson = (p) =>
  fetch(`${p}?v=${Date.now()}`).then(r => (r.ok ? r.json() : null)).catch(() => null);

/** Browser: fetch the layers and merge — the aircraft's engineSpec (core/mission.js, at load) */
export async function resolveEngine(aircraft, readJson = _fetchJson) {
  const layers = await Promise.all(enginePaths(aircraft).map(readJson));
  return mergeEngine(layers, aircraft?.engine);
}

/** Node (tests, tools): the same with a synchronous reader — readJson(path) → object or null */
export function resolveEngineSync(aircraft, readJson) {
  return mergeEngine(enginePaths(aircraft).map(readJson), aircraft?.engine);
}
