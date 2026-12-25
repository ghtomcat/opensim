/* OpenSim — display/nacelle.js
   A turbofan's nacelle as a measured profile — the lines it is turned from, around
   the engine's axis. The shape is the engine model's (a catalogue entry,
   engines/<model>.json, when it moves there); the aircraft places it
   (geometry.engineX at the lip, engineY, engineZ). Measured by scripts/glb-engine.mjs.

   engine.nacelle, metres, x aft of the lip's front (its highlight), r from the axis:
     outer    [[x, r]]  the outside, lip → trailing edge
     inner    [[x, r]]  the lip's inside and the bypass duct's wall, lip → trailing edge
     lip      { outer, inner }  x where the lip's metal ends on each side
     fan      { x, r }  the fan's face
     spinner  [[x, r]]  tip → the fan
     core     [[x, r]]  the core cowl, from inside the duct to the core nozzle's lip
     plug     [[x, r]]  the plug, its tip last (it may start inside the nozzle)
     reverser { from, to }  the cascade zone, x (the thrust-reverser paintover)

   nacelleLines() gives these in model units (NM), and the lines the builder lathes:
   each [x, r, col] — col the colour of the segment that ends at that point. */

const NM = 1852;
export const NACELLE_COL = { paint: 4, metal: 17, dark: 10 };

/** r on a line [[x, r]] at x (held at its ends) */
export function radiusAt(line, x) {
  if (x <= line[0][0]) return line[0][1];
  for (let i = 1; i < line.length; i++) {
    const [x0, r0] = line[i - 1], [x1, r1] = line[i];
    if (x <= x1) return x1 === x0 ? r1 : r0 + (x - x0) / (x1 - x0) * (r1 - r0);
  }
  return line.at(-1)[1];
}

/* a line with a point at x (if x lies inside it and none is there) */
const withPoint = (line, x) => {
  if (x == null || x <= line[0][0] || x >= line.at(-1)[0] || line.some(p => Math.abs(p[0] - x) < 1e-6)) return line;
  const i = line.findIndex(p => p[0] > x);
  return [...line.slice(0, i), [x, radiusAt(line, x)], ...line.slice(i)];
};

/** The nacelle's lines in model units (NM), x aft of the lip. */
export function nacelleLines(n) {
  const C = NACELLE_COL, s = v => v / NM, sl = L => L.map(([x, r]) => [s(x), s(r)]);
  const outer = sl(withPoint(n.outer, n.lip?.outer)), inner = sl(withPoint(n.inner, n.lip?.inner));
  const lipO = s(n.lip?.outer ?? 0), lipI = s(n.lip?.inner ?? 0);
  const xTE = outer.at(-1)[0], rTE = outer.at(-1)[1];
  /* the shell: the duct's wall from the trailing edge forward, round the lip, the outside aft —
     one closed line, so the duct's faces look inward and the outside's outward */
  const duct = [...inner].reverse();
  const shell = [[...duct[0], C.dark]];
  for (let i = 1; i < duct.length; i++)
    shell.push([...duct[i], (duct[i - 1][0] + duct[i][0]) / 2 <= lipI ? C.metal : C.dark]);
  shell.push([...outer[0], C.metal]);                      // the lip's front
  for (let i = 1; i < outer.length; i++)
    shell.push([...outer[i], (outer[i - 1][0] + outer[i][0]) / 2 <= lipO ? C.metal : C.paint]);
  /* the core: its cowl, the nozzle's exit (an annulus facing aft), the plug from there */
  const cowl = sl(n.core), plugL = sl(n.plug), xN = cowl.at(-1)[0];
  const core = cowl.map((p, i) => [...p, C.metal]);
  core.push([xN, radiusAt(plugL, xN), C.dark]);
  for (const p of plugL) if (p[0] > xN) core.push([...p, C.dark]);
  const spinner = sl(n.spinner).map(p => [...p, C.dark]);
  const fan = { x: s(n.fan.x), r: s(n.fan.r) };
  /* the old five rings' values, derived — the paintovers (fan face, reverser, nozzle) and the
     pylon read them: intake at the highlight, fan cowl at the fan, the reverser's two, the nozzle at the TE */
  const outerAt = x => radiusAt(outer, x), innerAt = x => radiusAt(inner, x);
  const rev = n.reverser ? [s(n.reverser.from), s(n.reverser.to)] : [xTE * 0.5, xTE * 0.7];
  return {
    outer, inner, shell, core, spinner, fan, xTE, rTE, outerAt, innerAt,
    rings: {
      x: [0, fan.x, rev[0], rev[1], xTE],
      r: [(outer[0][1] + inner[0][1]) / 2, outerAt(fan.x), outerAt(rev[0]), outerAt(rev[1]), rTE],
    },
    fanScale: fan.r / outerAt(fan.x),          // the fan face's radius, as a share of the fan-cowl ring's
    /* the core behind the trailing edge in the old [[x, r]] form: [0] at the TE, [1] the nozzle's lip, then the plug */
    coreNozzle: [[xTE, radiusAt(cowl, xTE)], [xN, cowl.at(-1)[1]], ...plugL.filter(p => p[0] > xN)],
  };
}
