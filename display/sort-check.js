/* OpenSim — display/sort-check.js
   Is the canvas's painter's order right? The canvas sorts its faces by their mean depth
   and paints the farthest first (display/outside.js) — no depth buffer. This check takes
   that sorted face list, as projected ({ ps: [{ x, y, d }] }, d the camera depth, larger
   farther), and rasterizes it twice: once in painter's order (the face painted last at a
   pixel wins), once with a depth buffer (the nearest face wins, its depth interpolated as
   1/d across the screen). Where the two disagree by more than `eps` in depth, the
   painter's order is wrong there.

   sortCheck(faces, w, h, { label, step, eps }) → { covered, wrong, pairs, mask, w, h }
     label(f, k)  a part name for the face (default 'face k')
     step         pixel step (2 → every other pixel each way; the report counts samples)
     eps          the depth gap that counts (model units): smaller is a tie (a decal on
                  its skin, faces sharing an edge)
     pairs        [{ drawn, hidden, px }] most first — `drawn` painted over `hidden`,
                  which is nearer
     mask         per sample: 0 empty, 1 right, 2 wrong (for paintMask)

   In the sim (the browser console; import the canvas module by the page's own URL,
   '/display/outside.js?v=6' — another URL is another instance, which never draws):
     const O = await import('/display/outside.js?v=6'), C = await import('/display/sort-check.js');
     O.requestSortCheck(({ faces, w, h, label }) => { const r = C.sortCheck(faces, w, h, { label, eps: 5e-5 });
       console.table(r.pairs); O.showSortMask(r); });   // O.showSortMask(null) clears the red
   The sim must be running (a paused sim draws no frames), the outside view on screen (V).
   Every view at once: const rs = await C.checkViews(O); console.table(rs.map(({ result, pairs, ...r }) => r)).
   One view to look at: O.setOutsideView({ mode: 2, az: 0, el: -25 }), then the check above. */

export function sortCheck(faces, w, h, { label = (f, k) => `face ${k}`, step = 1, eps = 0 } = {}) {
  const { W, H, N, top, near, topInv, nearInv } = _raster(faces, w, h, step);
  const mask = new Uint8Array(N), count = new Map(), names = new Map();
  const name = k => { if (!names.has(k)) names.set(k, label(faces[k], k)); return names.get(k); };
  let covered = 0, wrong = 0;
  for (let i = 0; i < N; i++) {
    if (top[i] < 0) continue;
    covered++;
    if (top[i] === near[i] || 1 / topInv[i] - 1 / nearInv[i] <= eps) { mask[i] = 1; continue; }
    wrong++; mask[i] = 2;
    const key = name(top[i]) + '\u0000' + name(near[i]);
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  const pairs = [...count].map(([k, px]) => { const [drawn, hidden] = k.split('\u0000'); return { drawn, hidden, px }; })
    .sort((a, b) => b.px - a.px);
  return { covered, wrong, pairs, mask, w: W, h: H, step };
}

/* the faces rasterized: per sample the face painted last (top) and the nearest (near), with 1/d */
function _raster(faces, w, h, step) {
  const W = Math.ceil(w / step), H = Math.ceil(h / step), N = W * H;
  const top = new Int32Array(N).fill(-1), near = new Int32Array(N).fill(-1);
  const topInv = new Float64Array(N), nearInv = new Float64Array(N);   // 1/d of the winning face there
  faces.forEach((f, k) => {
    const ps = f.ps;
    if (!ps || ps.length < 3 || ps.some(p => !p || !(p.d > 0))) return;
    for (let t = 1; t < ps.length - 1; t++) {   // a fan of triangles
      const a = ps[0], b = ps[t], c = ps[t + 1];
      const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (Math.abs(area) < 1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x) / step)), x1 = Math.min(W - 1, Math.ceil(Math.max(a.x, b.x, c.x) / step));
      const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y) / step)), y1 = Math.min(H - 1, Math.ceil(Math.max(a.y, b.y, c.y) / step));
      const ia = 1 / a.d, ib = 1 / b.d, ic = 1 / c.d;
      for (let py = y0; py <= y1; py++) {
        const sy = (py + 0.5) * step;
        for (let px = x0; px <= x1; px++) {
          const sx = (px + 0.5) * step;
          const wa = ((b.x - sx) * (c.y - sy) - (b.y - sy) * (c.x - sx)) / area;
          const wb = ((c.x - sx) * (a.y - sy) - (c.y - sy) * (a.x - sx)) / area;
          const wc = 1 - wa - wb;
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const inv = wa * ia + wb * ib + wc * ic, i = py * W + px;
          top[i] = k; topInv[i] = inv;
          if (near[i] < 0 || inv > nearInv[i]) { near[i] = k; nearInv[i] = inv; }
        }
      }
    }
  });
  return { W, H, N, top, near, topInv, nearInv };
}

/** The final image against the depth image, in part colours (part-colours.js): which part
    should show at each pixel (the nearest face's) against whose colour is there — the whole
    frame, the passes after the faces included. rgba: the canvas's pixels (getImageData(0, 0,
    w, h).data); decode(r, g, b) → { part } | { pass, on } | null; group(part) → its group.
    Only pixels inside a part are judged (every sample in `edge` around it the same part, and
    one colour): the antialiased edges are left out. Wrong:
      another part's colour            (a face painted over the one that should show)
      a late pass's paint off its part (a decal, a window, a repaint where its part isn't seen)
      nothing                          (a hole: the part should show, the background does)
    → { judged, wrong, pairs: [{ shown, expected, px }], mask, w, h, step: 1 } */
export function paintCheck(faces, w, h, rgba, { label = (f, k) => `face ${k}`, decode, group = p => p, edge = 1 } = {}) {
  const { W, H, N, near } = _raster(faces, w, h, 1);
  const names = new Map(), name = k => (k < 0 ? null : names.get(k) ?? (names.set(k, label(faces[k], k)), names.get(k)));
  const part = new Array(N);
  for (let i = 0; i < N; i++) part[i] = name(near[i]);
  const mask = new Uint8Array(N), count = new Map();
  let judged = 0, wrong = 0;
  const px = i => (rgba[4 * i] << 16) | (rgba[4 * i + 1] << 8) | rgba[4 * i + 2];
  for (let y = edge; y < H - edge; y++) for (let x = edge; x < W - edge; x++) {
    const i = y * W + x, want = part[i], c = px(i);
    let inside = true;
    for (let dy = -edge; dy <= edge && inside; dy++) for (let dx = -edge; dx <= edge; dx++) {
      const j = i + dy * W + dx;
      if (part[j] !== want || px(j) !== c) { inside = false; break; }
    }
    if (!inside) continue;
    const got = decode(rgba[4 * i], rgba[4 * i + 1], rgba[4 * i + 2]);
    if (want == null && !got) continue;   // sky
    judged++;
    let shown, ok;
    if (!got) { shown = 'nothing'; ok = false; }
    else if (got.part != null) { shown = got.part; ok = got.part === want; }
    else { shown = `${got.pass} (on ${got.on})`; ok = want != null && group(want) === got.on; }
    if (ok) { mask[i] = 1; continue; }
    wrong++; mask[i] = 2;
    const key = shown + '\u0000' + (want ?? 'nothing');
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  const pairs = [...count].map(([k, n]) => { const [shown, expected] = k.split('\u0000'); return { shown, expected, px: n }; })
    .sort((a, b) => b.px - a.px);
  return { judged, wrong, pairs, mask, w: W, h: H, step: 1 };
}

/* The views the check runs by default — the side camera round the aircraft, level, above and
   below (Markus: from the side and below the engine floated), the chase camera, and head-on */
export const SORT_VIEWS = [
  { name: 'side',               mode: 2, az: 0,   el: 0 },
  { name: 'side, above',        mode: 2, az: 0,   el: 12 },
  { name: 'side, below',        mode: 2, az: 0,   el: -25 },
  { name: 'below',              mode: 2, az: 0,   el: -60 },
  { name: 'front quarter, below', mode: 2, az: 45, el: -15 },
  { name: 'rear quarter, below',  mode: 2, az: -45, el: -15 },
  { name: 'rear quarter, above',  mode: 2, az: -45, el: 20 },
  { name: 'chase',              mode: 1, az: 0,   el: 12 },
  { name: 'nose',               mode: 2, az: 90,  el: 0 },
];

/** Run the check in each view, in the sim: O is the canvas module as the page imported it
    (display/outside.js?v=6). Each view is set, two frames are let go by, the third is checked;
    the camera comes back to where it was. → [{ view, covered, wrong, share, pairs, result }] */
export async function checkViews(O, views = SORT_VIEWS, { eps = 5e-5, step = 1, top = 8 } = {}) {
  const frame = () => new Promise(r => requestAnimationFrame(() => r()));
  const was = O.getOutsideView(), out = [];
  try {
    for (const v of views) {
      O.setOutsideView(v);
      await frame(); await frame();
      const result = await new Promise(res => O.requestSortCheck(({ faces, w, h, label }) => res(sortCheck(faces, w, h, { label, eps, step }))));
      out.push({ view: v.name ?? JSON.stringify(v), covered: result.covered, wrong: result.wrong,
                 share: +(result.wrong / Math.max(1, result.covered) * 100).toFixed(2), pairs: result.pairs.slice(0, top), result });
    }
  } finally { O.setOutsideView(was); }
  return out;
}

/** Paint a check's wrong samples (red) onto a 2-D context, over the frame. */
export function paintMask(ctx, { mask, w, h, step }, colour = 'rgba(255,0,60,0.85)') {
  ctx.save();
  ctx.fillStyle = colour;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x] === 2) ctx.fillRect(x * step, y * step, step, step);
  ctx.restore();
}
