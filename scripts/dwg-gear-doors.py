#!/usr/bin/env python3
"""OpenSim — scripts/dwg-gear-doors.py
Measure the landing-gear doors' outlines from a manufacturer's airport-planning drawing
(DWG): the side view draws each door as its edge on the skin — the line where the door
meets the fuselage side, seen from the side. Prints each outline in the builder's frame
(NM: x forward with the nose tip at nose.tipX, z up from the fuselage axis), simplified
to `--tol` mm. Read-only: prints, writes nothing.

The drawing has no names, so each door is found in a box given in mm (s aft of the nose
tip, h up from the fuselage axis) — the longest outline wholly inside it.

    .venv/bin/python scripts/dwg-gear-doors.py ~/Downloads/Airbus_A350-900.dwg aircraft/a350.json \\
        --door nose 950,-3050,4800,-1900 --door main 30700,-3600,34900,-2350

Not in a three-view: what the side view hides — the doors' inboard edges under the belly,
and the main gear's leg doors under the wing (photos, scaled by the tyres).
"""

import json, sys, os
sys.path.insert(0, os.path.dirname(__file__))
from dwg_read import load, side_view, chain

NM_MM = 1_852_000


def simplify(pts, tol):
    """Douglas–Peucker: drop points within `tol` of the line between their neighbours."""
    if len(pts) < 3:
        return pts
    (ax, ay), (bx, by) = pts[0], pts[-1]
    L = ((bx - ax) ** 2 + (by - ay) ** 2) ** 0.5 or 1e-9
    dist = lambda p: abs((bx - ax) * (ay - p[1]) - (ax - p[0]) * (by - ay)) / L
    i, d = max(((k, dist(p)) for k, p in enumerate(pts[1:-1], 1)), key=lambda t: t[1])
    if d <= tol:
        return [pts[0], pts[-1]]
    return simplify(pts[:i + 1], tol)[:-1] + simplify(pts[i:], tol)


def main(argv):
    args, doors, tol = [], [], 5.0
    it = iter(argv)
    for a in it:
        if a == '--door':
            name = next(it); doors.append((name, [float(v) for v in next(it).split(',')]))
        elif a == '--tol':
            tol = float(next(it))
        else:
            args.append(a)
    if len(args) != 2 or not doors:
        sys.exit(__doc__)
    dwg, ac_path = args
    tip_x = json.load(open(ac_path))['nose']['tipX']
    side = side_view(load(dwg))
    print(f'side view: nose tip at drawing ({side.tip[0]:.0f}, {side.tip[1]:.0f}), axis at y {side.axis_y:.0f}, '
          f'{side.length:.0f} mm nose tip → aftmost point', file=sys.stderr)
    out = []
    for name, box in doors:
        cs = chain(side.polylines, box)
        if not cs:
            print(f'{name}: nothing inside {box}', file=sys.stderr); continue
        c = simplify(cs[0], tol)
        s = [p[0] for p in c]; h = [p[1] for p in c]
        print(f'{name}: {len(cs[0])} points → {len(c)}; {min(s):.0f}–{max(s):.0f} mm aft of the tip '
              f'({(max(s) - min(s)) / 1000:.2f} m), h {min(h):.0f}..{max(h):.0f} mm; '
              f'{"closed" if abs(c[0][0] - c[-1][0]) + abs(c[0][1] - c[-1][1]) < 5 else "open"}', file=sys.stderr)
        out.append({'name': name, 'outline': [[round(tip_x - p[0] / NM_MM, 9), round(p[1] / NM_MM, 9)] for p in c]})
    print(json.dumps(out, indent=1))


if __name__ == '__main__':
    main(sys.argv[1:])
