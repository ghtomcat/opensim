/**
 * The takeoff distances (core/takeoff-distance.js) against the physics (core/physics.js) — the same force functions
 * (core/forces.js), integrated ahead of time: each of the rules' four cases flown in the sim and calculated, within 1 %.
 * 777, singapore-london, 15 °C, calm, the takeoff thrust set before the brakes are released; the reverser off for the
 * stops (a dry runway gives no reverse credit — 14 CFR 25.109).
 */
import { test, expect } from '@playwright/test';

const CASES = [
  { name: 'all engines, to 35 ft' },
  { name: 'an engine failing at 125 kt, continued to 35 ft', vef: 125 },
  { name: 'an engine failing at 125 kt, stopped (first action 1 s later)', vef: 125, stop: 'fail' },
  { name: 'all engines, stopped at 140 kt', stop: 140 },
];

for (const c of CASES) {
  test(`the calculation flies as the physics: ${c.name}`, async ({ page }) => {
    await page.goto('/?test=1&mission=singapore-london');
    await page.waitForFunction(() => window.simReady === true);
    const r = await page.evaluate(async (c) => {
      const { setEngineFactor } = await import('/core/engine.js');
      const { takeoffSpeeds } = await import('/core/takeoff-perf.js');
      const td = await import('/core/takeoff-distance.js');
      const s0 = window.simGetState(), ac = s0.aircraft, sp = takeoffSpeeds(ac);
      if (c.stop != null) ac.engine.thrustReverser = false;
      const wx = { wdir: 0, wspd: 0, temp: 15, altim: 1013.25, turbulence: 0 };
      window.simSetState({ mission: { ...s0.mission, weather: { source: 'manual', icao: s0.mission.departure.icao, manual: wx } }, metar: wx });
      window.simSetState({ paused: false, engineState: 'running', enginePower: 1, lever: 1, athr: false, parkBrake: true, flaps: sp.flaps, pitchT: 8.5 });
      window.simStep(60 * 60);                                         // the flaps settled, the thrust set
      const s1 = window.simGetState(), R = Math.PI / 180;
      const d = s => 2 * 6371000 * Math.asin(Math.sqrt(Math.sin((s.lat - s1.lat) * R / 2) ** 2 + Math.cos(s1.lat * R) * Math.cos(s.lat * R) * Math.sin((s.lon - s1.lon) * R / 2) ** 2));
      window.simSetState({ parkBrake: false });
      const sim = {}; let failT = null, acted = false, v1Gs = 0;
      for (let i = 0; i < 150 * 60; i++) {
        const s = window.simGetState();
        if (c.vef != null && failT == null && s.spd >= c.vef) { setEngineFactor('failure', 0, 0); failT = i; }
        const act = c.stop === 'fail' ? (failT != null && i - failT >= 60) : (typeof c.stop === 'number' && s.spd >= c.stop);
        if (!acted && act) { acted = true; v1Gs = s.gs; window.simSetState({ lever: 0, braking: true, speedBrake: 2, pitchT: 0 }); }
        if (sim.liftoffM == null && !s.wow) sim.liftoffM = d(s);
        if (s.alt - s1.alt >= 35) { sim.at35M = d(s); break; }
        if (acted && s.gs < 0.5 * 1.944) { sim.stopM = d(s) + 2 * v1Gs * 0.5144; break; }
        window.simStep(1);
      }
      const air = { mission: window.simGetState().mission, metar: window.simGetState().metar };
      const o = { flapIdx: sp.flaps, vrKt: sp.vr, pitchDeg: 8.5, fieldFt: s1.alt, air, headwindKt: 0 };
      const calc = c.stop === 'fail' ? td.stopEngineOut(ac, o, c.vef) : typeof c.stop === 'number' ? td.stopAllEngines(ac, o, c.stop)
                 : c.vef != null ? td.goEngineOut(ac, o, c.vef) : td.goAllEngines(ac, o);
      return { sim, calc };
    }, c);
    for (const k of ['liftoffM', 'at35M', 'stopM']) {
      if (r.sim[k] == null) continue;
      expect(r.calc[k], `${k}: calc ${Math.round(r.calc[k])} m, physics ${Math.round(r.sim[k])} m`).not.toBeNull();
      expect(Math.abs(r.calc[k] - r.sim[k]) / r.sim[k], `${k}: calc ${Math.round(r.calc[k])} m, physics ${Math.round(r.sim[k])} m`).toBeLessThan(0.01);
    }
  });
}
