/**
 * Loading an aircraft file in the node tests as core/mission.js does in the browser: with its engine spec merged
 * from the engine catalogue (core/engine-catalog.js — engines/generic-<type>.json → engines/<model>.json → its own
 * engine block). Without it a turbofan with its own engine file has no thrust (its thrustMax lives in the file).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { resolveEngineSync } from '../core/engine-catalog.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => { try { return JSON.parse(readFileSync(join(root, rel), 'utf8')); } catch { return null; } };

/** aircraft/<id>.json with `engineSpec`, as loaded for a mission */
export function loadAircraft(id) {
  const ac = readJson(`aircraft/${id}.json`);
  if (ac) ac.engineSpec = resolveEngineSync(ac, readJson);
  return ac;
}
