"""OpenSim — scripts/dwg_read.py
Read a manufacturer's airport-planning drawing (DWG) and hand its side view to the
scripts/dwg-*.py measurers, the counterpart of scripts/glb-read.mjs.

The DWG itself is the measurement source: vector outlines, 1:1 in mm. (The GLBs were
built by Claude reading the DWG — an interpretation, with guesses where the three views
show nothing; docs/issues.md, "The A350's measurements come from a GLB …".)

Needs LibreDWG's `dwg2dxf` (Homebrew: brew install libredwg) and ezdxf (the project
.venv: .venv/bin/pip install ezdxf). Read-only: the DWG is converted into a temporary
folder and never written.

    side = side_view(load('~/Downloads/Airbus_A350-900.dwg'))
    side.polylines   # [[(s, h), …], …] — s mm aft of the nose tip, h mm up from the axis
"""

import os, subprocess, tempfile
from dataclasses import dataclass

import ezdxf
from ezdxf import bbox, path as dxfpath


def load(dwg_path):
    """The drawing's modelspace: converted to DXF in a temporary folder (dwg2dxf)."""
    dwg_path = os.path.expanduser(dwg_path)
    with tempfile.TemporaryDirectory() as tmp:
        dxf = os.path.join(tmp, 'drawing.dxf')
        subprocess.run(['dwg2dxf', '-y', '-o', dxf, dwg_path], check=True, capture_output=True)
        return ezdxf.readfile(dxf).modelspace()


def _polyline(e, tol):
    """An entity as a flat list of (x, y) points (curves flattened to `tol` mm)."""
    try:
        p = dxfpath.make_path(e)
    except (TypeError, ValueError):
        return None
    pts = [(v.x, v.y) for v in p.flattening(tol)]
    return pts if len(pts) >= 2 else None


def views(msp, gap=1500.0, min_size=5000.0, tol=5.0):
    """The drawing's views: entities grouped by bounding boxes closer than `gap` mm.
    Groups smaller than `min_size` mm (title blocks, notes) are dropped.
    Returns [{'box': (x0, y0, x1, y1), 'polylines': [...]}, …], largest first."""
    items = []
    for e in msp:
        b = bbox.extents([e])
        if not b.has_data:
            continue
        pl = _polyline(e, tol)
        if pl:
            items.append(([b.extmin.x, b.extmin.y, b.extmax.x, b.extmax.y], pl))
    parent = list(range(len(items)))
    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a
    order = sorted(range(len(items)), key=lambda i: items[i][0][0])
    for k, i in enumerate(order):                 # sweep in x: only near boxes can touch
        bi = items[i][0]
        for j in order[k + 1:]:
            bj = items[j][0]
            if bj[0] > bi[2] + gap:
                break
            if bj[1] <= bi[3] + gap and bi[1] <= bj[3] + gap:
                parent[find(i)] = find(j)
    groups = {}
    for i, (b, pl) in enumerate(items):
        g = groups.setdefault(find(i), {'box': list(b), 'polylines': []})
        gb = g['box']
        gb[0], gb[1], gb[2], gb[3] = min(gb[0], b[0]), min(gb[1], b[1]), max(gb[2], b[2]), max(gb[3], b[3])
        g['polylines'].append(pl)
    out = [g for g in groups.values() if max(g['box'][2] - g['box'][0], g['box'][3] - g['box'][1]) >= min_size]
    return sorted(out, key=lambda g: -(g['box'][2] - g['box'][0]) * (g['box'][3] - g['box'][1]))


@dataclass
class SideView:
    polylines: list      # [[(s, h), …]] — s mm aft of the nose tip, h mm up from the fuselage axis
    tip: tuple           # the nose tip in drawing coordinates (x, y)
    axis_y: float        # the fuselage axis's drawing y
    sign: int            # +1: the nose points to −x in the drawing
    length: float        # nose tip to the view's aftmost point, mm


def _crossings(polylines, x):
    """The y of every polyline segment crossing the vertical line at drawing x."""
    ys = []
    for pl in polylines:
        for (x0, y0), (x1, y1) in zip(pl, pl[1:]):
            if (x0 - x) * (x1 - x) <= 0 and x0 != x1:
                ys.append(y0 + (y1 - y0) * (x - x0) / (x1 - x0))
    return ys


def side_view(msp, **kw):
    """The side view: of the three views, the one whose width matches the top view's
    height (both are the length) and that is not mirror-symmetric (the front view is).
    The nose is the end away from the fin (the fin holds the highest point); the axis
    is the centre of the constant section — the silhouette's mid-height at 20 % length (past the nose, ahead of the wing and engine)."""
    vs = views(msp, **kw)[:3]
    if len(vs) < 3:
        raise ValueError(f'expected three views, found {len(vs)}')
    top = vs[0]
    top_h = top['box'][3] - top['box'][1]
    side = min(vs[1:], key=lambda g: abs((g['box'][2] - g['box'][0]) - top_h))
    x0, y0, x1, y1 = side['box']
    pls = side['polylines']
    hi = max((p for pl in pls for p in pl), key=lambda p: p[1])          # the fin tip
    sign = 1 if hi[0] > (x0 + x1) / 2 else -1                            # +1: nose at the left
    tip_x = x0 if sign > 0 else x1
    near = [p for pl in pls for p in pl if abs(p[0] - tip_x) < 1.0]
    tip = (tip_x, sum(p[1] for p in near) / len(near))
    xm = tip_x + sign * 0.2 * (x1 - x0)
    ys = _crossings(pls, xm)
    # the silhouette at 20 %: its lowest and highest crossings are the belly and the crown
    axis_y = (min(ys) + max(ys)) / 2
    to_body = lambda p: (sign * (p[0] - tip_x), p[1] - axis_y)
    return SideView([[to_body(p) for p in pl] for pl in pls], tip, axis_y, sign, x1 - x0)


def chain(polylines, box, join=2.0):
    """The polylines inside `box` (s0, h0, s1, h1), joined end to end where their ends
    meet within `join` mm — an outline drawn as many pieces. Returns the chains, longest first."""
    s0, h0, s1, h1 = box
    inside = [list(pl) for pl in polylines
              if all(s0 <= s <= s1 and h0 <= h <= h1 for s, h in pl)]
    near = lambda a, b: abs(a[0] - b[0]) <= join and abs(a[1] - b[1]) <= join
    chains = []
    while inside:
        c = inside.pop(0)
        grown = True
        while grown:
            grown = False
            for i, pl in enumerate(inside):
                if near(c[-1], pl[0]):    c += pl[1:]
                elif near(c[-1], pl[-1]): c += pl[::-1][1:]
                elif near(c[0], pl[-1]):  c = pl[:-1] + c
                elif near(c[0], pl[0]):   c = pl[::-1][:-1] + c
                else: continue
                inside.pop(i); grown = True; break
        chains.append(c)
    length = lambda c: sum(((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) ** 0.5 for a, b in zip(c, c[1:]))
    return sorted(chains, key=length, reverse=True)
