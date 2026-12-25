/* OpenSim — scripts/glb-engine.mjs
   Measure a turbofan's nacelle profile from a DWG-derived GLB: the lines a lofted
   nacelle is turned from (display/outside-wb.js, `engine.nacelle`), in metres along the
   engine's axis, x aft of the intake lip's front (its highlight):

     outer   the nacelle's outside, lip → trailing edge           [[x, r]]
     inner   the lip's inside and the bypass duct's wall, lip → trailing edge
     spinner the spinner, tip → the fan                           [[x, r]]
     lip     { outer, inner }  where the metal lip ends on each side (x)
     fan     { x, r }  the fan's face (its blades' aft edge, out to the duct)
     core    the core cowl, from where it shows inside the duct to the core nozzle's lip
     plug    the plug, from inside the core nozzle to its tip

   And the pylon (the airframe's — the aircraft's top-level `pylon`), in the same frame,
   z above the engine's axis: its top and bottom lines from the flat faces (up / down), its
   half-width; the builder lofts it per engine (display/outside-wb.js).

   The shape belongs to the engine model (a catalogue entry later, engines/<model>.json);
   the aircraft gives its position (geometry.engineX/Y/Z), printed here to check.

   The GLB's engine (as the converter writes it): engine_<side>_nacelle_white (the outside
   and the duct's front), _inlet_metal (the lip), _exhaust_metal (the duct's rear wall, the
   core cowl, the plug), _dark (the fan face, the duct's backing), fan_<side>_fan (spinner
   and blades). The axis: the nacelle's bounding-box centre, along z.

   node scripts/glb-engine.mjs <file.glb> [aircraft.json] [--side right|left] [--tol 0.02]  */

import { readFileSync } from 'node:fs';
import { readGlbTriangles } from './glb-read.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const pos = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const [glbPath, acPath] = pos;
if (!glbPath) { console.error('usage: node scripts/glb-engine.mjs <file.glb> [aircraft.json] [--side right|left] [--tol 0.02]'); process.exit(1); }
const SIDE = opt('--side', 'right'), TOL = +opt('--tol', 0.02), NM = 1852;

const pts = name => { const T = readGlbTriangles(glbPath, name), P = []; for (const t of T) for (const k of [0, 3, 6]) P.push([t[k], t[k + 1], t[k + 2]]); return P; };
const nac = pts(`engine_${SIDE}_nacelle_white`), lip = pts(`engine_${SIDE}_inlet_metal`), exh = pts(`engine_${SIDE}_exhaust_metal`),
      drk = pts(`engine_${SIDE}_dark`), fan = pts(`fan_${SIDE}_fan`);
if (!nac.length || !lip.length) { console.error(`no engine_${SIDE}_nacelle_white / _inlet_metal in ${glbPath}`); process.exit(1); }

/* the axis: the nacelle's box centre across, along z (the nose +z) */
const mid = (P, i) => (Math.min(...P.map(p => p[i])) + Math.max(...P.map(p => p[i]))) / 2;
const ax = mid(nac, 0), ay = mid(nac, 1);
const zLip = Math.max(...lip.map(p => p[2]));       // the lip's front
const sr = P => P.map(p => [zLip - p[2], Math.hypot(p[0] - ax, p[1] - ay)]);   // [x aft of the lip, r]
const NAC = sr(nac), LIP = sr(lip), EXH = sr(exh), DRK = sr(drk), FAN = sr(fan);

/* per station (1 cm) the values of a point set */
const byX = P => { const m = new Map(); for (const [x, r] of P) { const k = Math.round(x * 100); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
const line = (P, pick) => [...byX(P)].sort((a, b) => a[0] - b[0]).map(([k, R]) => [k / 100, pick(R)]).filter(p => p[1] != null);
/* Douglas–Peucker on an [x, r] polyline */
const simplify = L => {
  if (L.length < 3) return L;
  const keep = new Set([0, L.length - 1]);
  const go = (a, b) => {
    let w = -1, iw = -1;
    for (let i = a + 1; i < b; i++) {
      const [x0, r0] = L[a], [x1, r1] = L[b], [x, r] = L[i], dx = x1 - x0, dr = r1 - r0, l = Math.hypot(dx, dr) || 1;
      const d = Math.abs((x - x0) * dr - (r - r0) * dx) / l;
      if (d > w) { w = d; iw = i; }
    }
    if (w > TOL) { keep.add(iw); go(a, iw); go(iw, b); }
  };
  go(0, L.length - 1);
  return [...keep].sort((a, b) => a - b).map(i => L[i]);
};
const r3 = L => L.map(([x, r]) => [+x.toFixed(3), +r.toFixed(3)]);
/* drop the points that stand off both neighbours the same way by more than 10 cm: a
   station where the mesh has only another surface's points (the duct under the cowl,
   a blade beside the spinner, the plug inside the nozzle) */
const despike = L => {
  const out = [...L];
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 1; i < out.length - 1; i++) {
      const a = out[i][1] - out[i - 1][1], b = out[i][1] - out[i + 1][1];
      if (Math.sign(a) === Math.sign(b) && Math.abs(a) > 0.1 && Math.abs(b) > 0.1) { out.splice(i, 1); changed = true; break; }
    }
  }
  return out;
};

/* the lip: its front (the highlight) at x 0, the radius there splits outside from inside */
const rHL = (() => { const f = LIP.filter(p => p[0] < 0.005).map(p => p[1]); return (Math.min(...f) + Math.max(...f)) / 2; })();
const lipOut = LIP.filter(p => p[1] >= rHL), lipIn = LIP.filter(p => p[1] <= rHL);
/* the nacelle's outside: the largest radius at each station (the lip's outside, then the cowl) */
const outer = despike(line([...lipOut, ...NAC], R => Math.max(...R)));
const xTE = outer.at(-1)[0], rTE = outer.at(-1)[1];
/* the core cowl's largest radius: what lies well inside it is no duct wall */
const coreMax = Math.max(...EXH.filter(p => p[1] < 0.8 * rTE).map(p => p[1]));
/* the inside: the lip's inside, the cowl's duct points (well inside its outside), the exhaust's duct wall */
const outAt = x => { let i = 0; while (i < outer.length - 2 && outer[i + 1][0] < x) i++; const [x0, r0] = outer[i], [x1, r1] = outer[i + 1]; return r0 + (x - x0) / (x1 - x0 || 1) * (r1 - r0); };
const ductNac = NAC.filter(([x, r]) => r < outAt(x) - 0.2);
const ductExh = EXH.filter(([, r]) => r > coreMax * 1.2);
const inner = line([...lipIn, ...ductNac, ...ductExh], R => Math.min(...R));
inner.push([xTE, rTE]);
/* the core: the exhaust's points inside the duct, in two bands — the core cowl down to its
   nozzle's lip (above three quarters of the cowl's widest radius) and the plug (below) */
const coreP = EXH.filter(([, r]) => r <= coreMax * 1.2);
const core = despike(line(coreP.filter(([, r]) => r > 0.75 * coreMax), R => Math.max(...R)));
const plug = despike(line(coreP.filter(([, r]) => r <= 0.75 * coreMax), R => Math.max(...R)));
/* the fan: the spinner the smallest radius at each station; the blades' aft edge where the
   fan mesh ends, their tip the duct there */
const fanX = Math.max(...FAN.map(p => p[0])), fanR = Math.max(...FAN.map(p => p[1]));
const bladeX = Math.min(...FAN.filter(p => p[1] > 0.6 * fanR).map(p => p[0]));   // where the blades begin
const spinner = despike(line(FAN.filter(p => p[0] < bladeX - 0.005), R => Math.min(...R)));
spinner.push([fanX, Math.min(...FAN.filter(p => p[0] > fanX - 0.01).map(p => p[1]))]);
/* the dark backing behind the fan (a check) */
const dark = [...byX(DRK)].map(([k, R]) => [k / 100, Math.min(...R), Math.max(...R)]).sort((a, b) => a[0] - b[0]);

const nacelle = {
  outer: r3(simplify(outer)), inner: r3(simplify(inner)),
  lip: { outer: +Math.max(...lipOut.map(p => p[0])).toFixed(3), inner: +Math.max(...lipIn.map(p => p[0])).toFixed(3) },
  spinner: r3(simplify(spinner)), fan: { x: +fanX.toFixed(3), r: +fanR.toFixed(3) },
  core: r3(simplify(core)), plug: r3(simplify(plug)),
};

/* ── report ── */
const zNose = (() => { const f = pts('fuselage'); return f.length ? Math.max(...f.map(p => p[2])) : null; })();
const fromNose = x => zNose != null ? ` (${(zNose - zLip + x).toFixed(2)} m from the nose)` : '';
console.log(`${glbPath}: engine_${SIDE} — axis at x ${ax.toFixed(3)}, y ${ay.toFixed(3)} (GLB), lip front at z ${zLip.toFixed(3)}${fromNose(0)}`);
console.log(`  lip highlight r ${rHL.toFixed(3)} m; outside widest r ${Math.max(...outer.map(p => p[1])).toFixed(3)} at x ${outer.reduce((a, p) => p[1] > a[1] ? p : a)[0].toFixed(2)}; trailing edge x ${xTE.toFixed(2)}${fromNose(xTE)}, r ${rTE.toFixed(3)}`);
console.log(`  fan face x ${fanX.toFixed(2)}, r ${fanR.toFixed(3)}; spinner tip x ${spinner[0][0].toFixed(2)}`);
console.log(`  core cowl from x ${core[0][0].toFixed(2)} (r ${core[0][1].toFixed(3)}), widest r ${coreMax.toFixed(3)}, nozzle lip x ${core.at(-1)[0].toFixed(2)} r ${core.at(-1)[1].toFixed(3)}; plug tip x ${plug.at(-1)[0].toFixed(2)}${fromNose(plug.at(-1)[0])}`);
console.log(`  dark backing: ${dark.map(([x, a, b]) => `x ${x.toFixed(2)} r ${a.toFixed(2)}–${b.toFixed(2)}`).join(', ')}`);
for (const [k, L] of Object.entries(nacelle)) if (Array.isArray(L)) console.log(`  ${k.padEnd(7)} ${L.length} points: ${L.map(([x, r]) => `${x.toFixed(2)}/${r.toFixed(2)}`).join(' ')}`);

if (acPath) {
  const ac = JSON.parse(readFileSync(acPath, 'utf8')), g = ac.geometry ?? {}, tipX = ac.nose?.tipX;
  if (zNose != null && tipX != null && g.engineX != null)
    console.log(`  ${acPath}: engineX ${((tipX - g.engineX) * NM).toFixed(2)} m from the nose (GLB lip ${(zNose - zLip).toFixed(2)}), engineY ${(g.engineY * NM).toFixed(2)} m (GLB ${Math.abs(ax).toFixed(2)})`);
}
console.log(JSON.stringify(nacelle));

/* ── the pylon: its triangles by facing — up (the top line), down (the bottom line), any (the width) ── */
const PT = readGlbTriangles(glbPath, `pylon_${SIDE}`);
if (PT.length) {
  const top = new Map(), bot = new Map(), hw = new Map();
  for (const t of PT) {
    const u = [t[3] - t[0], t[4] - t[1], t[5] - t[2]], v = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], ny = n[1] / (Math.hypot(...n) || 1);
    for (const k of [0, 3, 6]) {
      const x = Math.round((zLip - t[k + 2]) * 20) / 20, z = t[k + 1] - ay, w = Math.abs(t[k] - ax);
      if (ny > 0.9) top.set(x, Math.max(top.get(x) ?? -1e9, z));
      if (ny < -0.9) bot.set(x, Math.min(bot.get(x) ?? 1e9, z));
      hw.set(x, Math.max(hw.get(x) ?? 0, w));
    }
  }
  const ln = M => [...M].sort((a, b) => a[0] - b[0]);
  /* the upper envelope: drop the points more than 1 cm under their neighbours' chord (stations
     that caught only a corner's vertices), the ends kept */
  const upper = L => {
    const o = [...L];
    for (let changed = true; changed;) {
      changed = false;
      for (let i = 1; i < o.length - 1; i++) {
        const [xa, ra] = o[i - 1], [xb, rb] = o[i + 1], [x, r] = o[i];
        if (r < ra + (x - xa) / (xb - xa) * (rb - ra) - 0.01) { o.splice(i, 1); changed = true; break; }
      }
    }
    return o;
  };
  const T = ln(top), B = ln(bot), H = ln(hw);
  /* both lines run tip to tail: the tips are where the pylon begins and ends */
  const x0 = H[0][0], x1 = H.at(-1)[0];
  const ends = (L, side) => { const o = L.filter(p => p[0] > x0 && p[0] < x1); return [[x0, side(0)], ...o, [x1, side(1)]]; };
  const zTip = (i) => { const pts = PT.flatMap(t => [0, 3, 6].map(k => [zLip - t[k + 2], t[k + 1] - ay])).filter(p => Math.abs(p[0] - (i ? x1 : x0)) < 0.051); return pts.map(p => p[1]); };
  const tip = [zTip(0), zTip(1)];
  const pylon = {
    top: r3(simplify(despike(ends(T, i => Math.max(...tip[i]))))),
    bottom: r3(simplify(despike(ends(B, i => Math.min(...tip[i]))))),
    halfWidth: r3(simplify(upper(H))),
  };
  console.log(`pylon_${SIDE}: x ${x0.toFixed(2)} → ${x1.toFixed(2)} aft of the lip (${fromNose(x0).trim()} → ${fromNose(x1).trim()}), widest half-width ${Math.max(...H.map(p => p[1])).toFixed(3)}`);
  for (const [k, L] of Object.entries(pylon)) console.log(`  ${k.padEnd(9)} ${L.length} points: ${L.map(([x, r]) => `${x.toFixed(2)}/${r.toFixed(2)}`).join(' ')}`);
  console.log(JSON.stringify(pylon));
}
