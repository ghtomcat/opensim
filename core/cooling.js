/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/cooling.js
   The engine's coolant / CHT temperature — a heat balance, configured per aircraft
   by its `cooling` block and the outside air. Liquid-cooled (the Bf 109: radiator
   flaps, a coolant leak) and air-cooled (the F4U: cowl flaps) alike.
   The oil temperature is each engine's own (core/engine.js, _stepOil).
   ═══════════════════════════════════════════════════════════════ */

import { oatC } from './airdata.js';

/**
 * coolantStep(ac, st, { alt, spd, dt }) → { coolantTemp } — the next temperature; {} for an aircraft without `cooling`.
 * st: the state the engine is read from (engineState, enginePower, n1, lever, coolFlap, coolantState, coolantTemp);
 * alt ft and spd kt IAS — the new flight state.
 *
 * Heat in ∝ engine power; heat out ∝ cooling airflow (speed × radiator/cowl flap).
 * T_eq = ambient + heatIn / coolCapacity, lagged by the coolant/cylinder mass.
 * Params in aircraft.cooling {ambient, heat, vRef, coolBase, flapMin, coolMin, tMax, tau}.
 */
export function coolantStep(ac, st, { alt, spd, dt }) {
  const _cool = ac.cooling;
  if (!_cool) return {};
  /* The heat input follows the same throttle as the thrust: the power lever; a turbofan its N1 above idle (the A/THR
     moves N1, not the lever). */
  const _running  = st.engineState === 'running';
  const _idleN1   = ac.engine?.idleN1 ?? 22;
  const _throttle = ac.engine?.type === 'turbofan' ? Math.max(0, Math.min(1, ((st.n1 ?? 0) - _idleN1) / (100 - _idleN1)))
                                                   : Math.max(0, Math.min(1, st.lever ?? 0));
  /* Ambient = the outside air temperature (core/airdata.js: the weather's, at its station, ISA + dev aloft;
     the aircraft's cooling.ambient where the weather gives none). Cold air (Arctic -22°C) cools far better;
     hot air (desert) overheats faster. */
  const _amb   = oatC(alt, st, _cool.ambient ?? null);
  const _heatI = _running ? (st.enginePower ?? 1) * (0.35 + 0.65 * _throttle) * (_cool.heat ?? 50) : 0;
  const _air   = (_cool.coolBase ?? 0.30) + (1 - (_cool.coolBase ?? 0.30)) * Math.min(1, spd / (_cool.vRef ?? 260));
  const _flapM = (_cool.flapMin ?? 0.5) + (st.coolFlap ?? 1) * (1 - (_cool.flapMin ?? 0.5));
  /* Battle damage — coolant escaping → the radiator loses its medium, cooling collapses
     and the temp climbs fast (failures.js then seizes the engine at the critical limit). */
  const _leak  = st.coolantState === 'leaking' || st.coolantState === 'seizing' || st.coolantState === 'failed';
  const _cap   = _leak ? (_cool.coolMin ?? 0.28) * 0.15   // coolant gone → overheats at any throttle
                       : Math.max(_cool.coolMin ?? 0.28, _air * _flapM);
  const _tEq   = Math.min(_cool.tMax ?? 130, _amb + _heatI / _cap);
  const _tau   = _leak ? (_cool.tau ?? 22) * 0.5 : (_cool.tau ?? 22);
  const _now   = st.coolantTemp ?? _amb;
  return { coolantTemp: _now + (_tEq - _now) * (dt / _tau) };
}
