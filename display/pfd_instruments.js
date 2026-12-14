/* ═══════════════════════════════════════════════════════════════
   OpenSim — display/pfd_instruments.js
   Reusable PFD instrument drawing primitives.
   Signature: draw___(ctx, box, style, config?)
     box   = { x, y, w, h }  canvas pixels (DPR-scaled)
     style = { colors:{...}, font: "mono"|"ui" }
   All functions read from S (global state) — no state params.
   ═══════════════════════════════════════════════════════════════ */

import { S } from '../core/state.js';
import { engineAvailable, engineReading } from '../core/engine.js';
import { electricalLayout, solveElectrical, elecCharge } from '../core/electrical.js';
import { managedSpeed } from '../core/managed-speed.js';
import { selectedSpeedKt } from '../core/autopilot.js';
import { machOf } from '../core/airdata.js';
import { maxOperatingSpeed } from '../core/limits.js';
import { takeoffMarks } from '../core/takeoff-perf.js';
import { hydView } from '../core/hydraulics.js';
import { fuelView } from '../core/fuel-system.js';
import { activeAlerts } from '../core/alerts.js';
import { ballDeflection } from '../core/yaw.js';
import { indicatedAlt, baroSubscale } from '../core/baro.js';
import { smooth, smoothAngle } from './smooth.js';
import { buildDescentPath } from '../core/vnav.js';
import { elevM as terrainElevM } from '../core/elevation.js';   // ND terrain (brick 4)

/* QNH/baro window hit region (device px), refreshed each frame by drawAltTape so the
   PFD canvas handlers can scroll to set the subscale / click to toggle STD. */
let _qnhHit = null;
export function qnhHitRegion() { return _qnhHit; }

/* FCU AP/A·THR button hit rects (device px), refreshed by drawFCU each frame so the click
   target matches the (now narrow) visual buttons. Each: { x, y, w, h, idx }. */
let _fcuBtnHits = [];
export function fcuButtonRegions() { return _fcuBtnHits; }
/* The FCU's five knob sections (device px: x, width), refreshed by drawFCU — its own layout, so no one keeps a copy */
let _fcuZones = null;
export function fcuKnobZones() { return _fcuZones; }
/* The FCU's SPD/MACH pushbutton (device px: x, y, w, h), refreshed by drawFCU — beside the SPD knob */
let _fcuSpdMachHit = null;
export function fcuSpdMachRegion() { return _fcuSpdMachHit; }

/* ── ND terrain grid (brick 4) — sample the Mapbox DEM in a NORTH-up disc around the aircraft.
   Heading-independent + altitude-independent (we cache the elevation, colour at paint time), so
   it only re-samples when the aircraft moves ~0.4 nm; turns and climbs are free. ── */
let _ndTerr = { key: null, cells: [], step: 1, at: 0 };
function _ndTerrainGrid(lat0, lon0, rangeNm) {
  const key = `${Math.round(lat0 * 150)}/${Math.round(lon0 * 150)}/${rangeNm}`;
  const now = performance.now();
  if (key === _ndTerr.key && now - _ndTerr.at < 2000) return _ndTerr.cells;   // re-sample on move, or every 2 s to catch newly-loaded tiles
  const cells = [];
  const step = Math.max(0.7, rangeNm / 16);
  const cosL = Math.cos(lat0 * Math.PI / 180) || 1;
  for (let dN = -rangeNm; dN <= rangeNm; dN += step)
    for (let dE = -rangeNm; dE <= rangeNm; dE += step) {
      if (dN * dN + dE * dE > rangeNm * rangeNm) continue;
      const elM = terrainElevM(lat0 + dN / 60, lon0 + dE / (60 * cosL));
      if (elM == null) continue;
      cells.push({ dN, dE, elFt: elM / 0.3048 });
    }
  _ndTerr = { key, cells, step, at: now };
  return cells;
}

/* VOR/DME navaids for the ND's VOR1/VOR2 radio-nav display — lazily loaded (gitignored,
   optional). Auto-tuned to the two nearest stations for now (raw-data nav / pilot tuning
   later); each gives bearing (true) and DME (slant-range ≈ ground distance). */
let _VORS = [];
import('../data/navaids-data.js').then(m => { _VORS = m.VORS || []; }).catch(() => {});
function _tunedVORs() {
  if (!_VORS.length || S.lat == null) return [];
  const la = S.lat, lo = S.lon, cos = Math.cos(la * Math.PI / 180);
  let a = null, b = null;
  for (const v of _VORS) {
    const dN = (v.lat - la) * 60, dE = (v.lon - lo) * 60 * cos, d = Math.hypot(dN, dE);
    if (!a || d < a.d) { b = a; a = { v, d, dN, dE }; }
    else if (!b || d < b.d) { b = { v, d, dN, dE }; }
  }
  return [a, b].filter(Boolean).map(x => ({
    id: x.v.id, freq: x.v.freq, dme: x.d,
    brg: (Math.atan2(x.dE, x.dN) * 180 / Math.PI + 360) % 360,
  }));
}

const _MONO = '"IBM Plex Mono","Courier New",monospace';
const _UI   = '"Syne","Helvetica Neue",sans-serif';

function _f(style)      { return style.font === 'ui' ? _UI : _MONO; }
function _c(style, key) { return style.colors[key] ?? key; }

function _fmaCol(col, style) {
  switch (col) {
    case 'green':   return _c(style, 'engaged');
    case 'cyan':    return _c(style, 'selected');
    case 'amber':   return _c(style, 'managed');
    case 'white':   return _c(style, 'white');
    case 'magenta': return '#d47bcc';
    default:        return col;
  }
}

/* ════════════════════════════════════════════════════════════
   FMA — Flight Mode Annunciator
   ════════════════════════════════════════════════════════════ */
/* Manufacturer seam: Boeing reads 3 fields (A/T | roll | pitch), everyone else the
   Airbus 5 columns. Both consume S.fma, populated by the shared phase model. */
export function drawFMA(ctx, box, style) {
  return (S.aircraft?.manufacturer === 'boeing' ? _fmaBoeing : _fmaAirbus)(ctx, box, style);
}

/* Airbus — five unlabeled columns with thin separators; column position is the meaning. */
function _fmaAirbus(ctx, box, style) {
  const { x, y, w, h } = box;
  const f  = _f(style);
  const cw = w / 5;

  ctx.save();
  ctx.fillStyle = _c(style, 'bg');
  ctx.fillRect(x, y, w, h);

  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    ctx.beginPath();
    ctx.moveTo(x + i * cw, y + h * 0.12);
    ctx.lineTo(x + i * cw, y + h * 0.88);
    ctx.stroke();
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 5; i++) {
    const fma = S.fma[i];
    if (!fma || !fma.val) continue;
    const cx = x + i * cw + cw / 2;

    let fs = h * 0.5;
    ctx.font = `bold ${fs}px ${f}`;
    const tw = ctx.measureText(fma.val).width;
    if (tw > cw * 0.9) { fs *= (cw * 0.9) / tw; ctx.font = `bold ${fs}px ${f}`; }   // fit long modes
    ctx.fillStyle = _fmaCol(fma.col ?? 'white', style);
    ctx.fillText(fma.val, cx, y + h * 0.52);
  }

  ctx.restore();
}

/* Boeing — three fields (A/T | roll | pitch), no separators (spacing carries it), green
   active modes. */
function _fmaBoeing(ctx, box, style) {
  const { x, y, w, h } = box;
  const f  = _f(style);
  const cw = w / 3;

  ctx.save();
  ctx.fillStyle = _c(style, 'bg');
  ctx.fillRect(x, y, w, h);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 3; i++) {
    const fma = S.fma[i];
    if (!fma || !fma.val) continue;
    const cx = x + i * cw + cw / 2;

    let fs = h * 0.5;
    ctx.font = `bold ${fs}px ${f}`;
    const tw = ctx.measureText(fma.val).width;
    if (tw > cw * 0.86) { fs *= (cw * 0.86) / tw; ctx.font = `bold ${fs}px ${f}`; }
    ctx.fillStyle = _fmaCol(fma.col ?? 'green', style);
    ctx.fillText(fma.val, cx, y + h * 0.52);
  }

  ctx.restore();
}

/* ════════════════════════════════════════════════════════════
   ATTITUDE INDICATOR
   ════════════════════════════════════════════════════════════ */
export function drawAI(ctx, box, style, config = {}) {
  const { x, y, w, h } = box;
  const cx = x + w / 2;
  const cy = y + h / 2;

  const pxPerDeg = h * 0.013;
  const pitchPx  = S.pitch * pxPerDeg;
  const rollRad  = S.roll  * Math.PI / 180;

  /* Black margins around the sphere (Airbus shows the tapes against black) */
  ctx.fillStyle = _c(style, 'bg');
  ctx.fillRect(x, y, w, h);

  ctx.save();
  /* Airbus attitude viewport: circular top & bottom, straight vertical sides.
     Clip = circle ∩ vertical band → arcs cap top/bottom, chords give the flat sides. */
  const R     = Math.min(h * 0.5, w * 0.62);
  const halfW = Math.min(w * 0.5, R * 0.88);
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();
  ctx.beginPath();
  ctx.rect(cx - halfW, y - h, halfW * 2, h * 3);   // tall band → clips only the sides
  ctx.clip();

  ctx.translate(cx, cy);
  ctx.rotate(-rollRad);

  ctx.fillStyle = _c(style, 'sky');
  ctx.fillRect(-w * 2, -h * 2, w * 4, h * 2 + pitchPx);

  ctx.fillStyle = _c(style, 'ground');
  ctx.fillRect(-w * 2, pitchPx, w * 4, h * 2);

  ctx.strokeStyle = _c(style, 'horizon');
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-w * 2, pitchPx);
  ctx.lineTo(w * 2, pitchPx);
  ctx.stroke();

  _pitchLadder(ctx, pitchPx, pxPerDeg, style, w, h);

  ctx.restore();

  _aircraftRef(ctx, box, style);
  if (config.fpv)      _fpv(ctx, box, style);
  if (config.ils)      _ils(ctx, box, style);
  if (config.bank_arc) _bankArc(ctx, box, style);
}

function _pitchLadder(ctx, pitchPx, pxPerDeg, style, bw, bh) {
  const white = _c(style, 'white');     // Airbus pitch ladder is white throughout
  const full  = Math.min(bw * 0.48, bh * 0.18);
  const half  = full * 0.5;
  const fs    = bh * 0.022;

  ctx.textAlign   = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = white;
  ctx.fillStyle   = white;

  for (let deg = -30; deg <= 30; deg += 5) {
    if (deg === 0) continue;
    const py  = pitchPx - deg * pxPerDeg;
    const w2  = deg % 10 === 0 ? full : half;

    ctx.lineWidth = 1.5;
    ctx.setLineDash(deg < 0 ? [5, 4] : []);   // below-horizon lines dashed (Airbus)
    ctx.beginPath();
    ctx.moveTo(-w2 / 2, py);
    ctx.lineTo( w2 / 2, py);
    ctx.stroke();

    if (deg % 10 === 0) {
      ctx.setLineDash([]);
      ctx.font = `${fs}px ${_MONO}`;
      ctx.fillText(Math.abs(deg), -w2 / 2 - fs * 1.2, py);
      ctx.fillText(Math.abs(deg),  w2 / 2 + fs * 1.2, py);
    }
  }

  ctx.setLineDash([]);
  ctx.textBaseline = 'alphabetic';
}

function _aircraftRef(ctx, box, style) {
  const cx  = box.x + box.w / 2;
  const cy  = box.y + box.h / 2;
  const col = style.colors.refSymbol ?? '#e8c91e';   // Airbus aircraft reference symbol — yellow

  const t = box.h * 0.014;    // bar thickness
  const g = box.h * 0.045;    // inner gap from centre
  const L = box.h * 0.085;    // horizontal arm length
  const D = box.h * 0.040;    // vertical drop at the inner end

  ctx.save();
  ctx.fillStyle    = '#000000';   // black body
  ctx.strokeStyle  = col;         // yellow border
  ctx.lineWidth    = box.h * 0.006;
  ctx.lineJoin     = 'miter';

  /* Each wing: an L — horizontal arm with a downward leg at the inner end.
     side = -1 (left) / +1 (right). */
  const wing = (side) => {
    const xi = cx + side * g;            // inner end
    const xo = cx + side * (g + L);      // outer end
    const xl = cx + side * (g + t);      // inner edge of the vertical leg
    ctx.beginPath();
    ctx.moveTo(xo, cy - t / 2);          // outer top
    ctx.lineTo(xi, cy - t / 2);          // inner top
    ctx.lineTo(xi, cy + D);              // down the leg (outer side)
    ctx.lineTo(xl, cy + D);              // across leg bottom
    ctx.lineTo(xl, cy + t / 2);          // up to bar bottom
    ctx.lineTo(xo, cy + t / 2);          // outer bottom
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  };
  wing(-1);
  wing(+1);

  /* Centre hub — small black square, yellow border */
  const s = box.h * 0.013;
  ctx.beginPath();
  ctx.rect(cx - s, cy - s, s * 2, s * 2);
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

function _fpv(ctx, box, style) {
  const cx    = box.x + box.w / 2;
  const cy    = box.y + box.h / 2;
  const sc    = box.h / 800;
  const fpvY  = cy - S.vs * 0.004 * sc;
  const fpvX  = cx + S.roll * 0.5 * sc;
  const r     = 10 * sc;

  ctx.save();
  ctx.strokeStyle = _c(style, 'engaged');
  ctx.lineWidth   = 2;

  ctx.beginPath();
  ctx.arc(fpvX, fpvY, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(fpvX + r,            fpvY);
  ctx.lineTo(fpvX + r + 18 * sc, fpvY);
  ctx.moveTo(fpvX - r,            fpvY);
  ctx.lineTo(fpvX - r - 18 * sc, fpvY);
  ctx.moveTo(fpvX,                fpvY - r);
  ctx.lineTo(fpvX,                fpvY - r - 10 * sc);
  ctx.stroke();

  ctx.restore();
}

/* Aircraft speed limits (kt IAS) for the PFD strips. VMO from the envelope; VLS/Vs derived
   from mass / wing / CL_max (+ selected flap) — VLS moves with weight & config, so it's
   computed, not stored. An optional aircraft.vspeeds block overrides any value. */
function _vSpeeds() {
  const ac   = S.aircraft;
  const perf = ac?.performance;
  if (!perf) return null;
  const ov    = ac.vspeeds ?? {};
  const flaps = ac.flaps ?? [];
  const fi    = Math.max(0, Math.min(flaps.length - 1, Math.round(S.flaps ?? 0)));
  const clMax = (perf.CL_max ?? 1.9) + (flaps[fi]?.dCL_max ?? 0);
  const vsMs  = Math.sqrt(2 * (perf.mass ?? 60000) * 9.81 / (1.225 * (perf.wingArea ?? 120) * clMax));
  const vs    = ov.vs  ?? (vsMs / 0.5144);     // kt IAS (ρ₀ → IAS directly)
  const vls   = ov.vls ?? (1.23 * vs);         // Airbus lowest selectable speed
  const vmo   = ov.vmo ?? maxOperatingSpeed(ac, S.alt ?? 0)?.kt ?? ac.envelope?.maxSpd ?? null;   // VMO / MMO at the altitude — the barber pole comes down with MMO up high
  return { vs, vls, vmo };
}

/* Diagonal red/black hazard strip (VMO above / α-max below). */
function _barberPole(ctx, x, w, yTop, yBot, cA, cB) {
  if (yBot - yTop < 1) return;
  ctx.save();
  ctx.beginPath(); ctx.rect(x, yTop, w, yBot - yTop); ctx.clip();
  ctx.fillStyle = cA; ctx.fillRect(x, yTop, w, yBot - yTop);
  ctx.strokeStyle = cB; ctx.lineWidth = w * 0.55;
  ctx.beginPath();
  const step = w * 1.4;
  for (let yy = yTop - w * 3; yy < yBot + w; yy += step) {
    ctx.moveTo(x - w,     yy);
    ctx.lineTo(x + w * 2, yy + w * 3);          // ~45° diagonal
  }
  ctx.stroke();
  ctx.restore();
}

/* Filled diamond (rotated square) — Airbus LOC/GS deviation index. */
function _diamond(ctx, x, y, r, col) {
  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fill();
}

function _ils(ctx, box, style) {
  const cx    = box.x + box.w / 2;
  const cy    = box.y + box.h / 2;
  const sp    = box.h * 0.05;
  const dotR  = Math.max(3, box.h * 0.005);
  const mag   = '#e26fd6';   // Airbus LOC/GS deviation — magenta
  const dim   = _c(style, 'dim');

  ctx.save();
  ctx.globalAlpha = 0.9;

  /* LOC scale (horizontal, below centre) — hollow reference dots + magenta diamond */
  const locY = cy + box.h * 0.15;
  ctx.strokeStyle = dim;
  ctx.lineWidth   = 1.5;
  for (const d of [-2, -1, 1, 2]) {
    ctx.beginPath();
    ctx.arc(cx + d * sp, locY, dotR, 0, Math.PI * 2);
    ctx.stroke();
  }
  _diamond(ctx, cx + Math.max(-2.4, Math.min(2.4, S.ilsLoc)) * sp, locY, dotR + 4, mag);

  /* GS scale (vertical, right of centre) */
  const gsX = cx + box.w * 0.22;
  for (const d of [-2, -1, 1, 2]) {
    ctx.beginPath();
    ctx.arc(gsX, cy + d * sp, dotR, 0, Math.PI * 2);
    ctx.stroke();
  }
  _diamond(ctx, gsX, cy - Math.max(-2.4, Math.min(2.4, S.ilsGs)) * sp, dotR + 4, mag);

  ctx.restore();

  /* ── ILS scratchpad (bottom-left, magenta): what's "tuned" for the approach.
     Display-only for now — freq/course come from the mission; manual tuning is a TODO. ── */
  const _il = S.mission?.arrival?.ils;
  if (_il) {
    const lines = [`ILS ${S.mission?.arrival?.runway ?? ''}`.trim()];
    if (_il.ident)          lines.push(String(_il.ident));
    if (_il.freq != null)   lines.push(String(_il.freq));
    if (_il.course != null) lines.push(`CRS ${String(_il.course).padStart(3, '0')}`);
    const fs = Math.max(9, box.h * 0.046), lh = fs * 1.25;
    let y = box.y + box.h * 0.78; const x0 = box.x + box.w * 0.035;
    ctx.save();
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#d96ec8';
    ctx.font = `${fs}px ui-monospace, monospace`;
    for (const t of lines) { ctx.fillText(t, x0, y); y += lh; }
    ctx.restore();
  }
}

function _bankArc(ctx, box, style) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const r  = Math.min(box.w, box.h) * 0.44;

  ctx.save();
  ctx.translate(cx, cy);

  ctx.strokeStyle = _c(style, 'white');
  ctx.lineWidth   = 1.5;

  for (const deg of [10, 20, 30, 45, 60, -10, -20, -30, -45, -60]) {
    const rad = (deg - 90) * Math.PI / 180;
    const len = Math.abs(deg) % 30 === 0 ? 14 : 8;
    ctx.beginPath();
    ctx.moveTo(Math.cos(rad) * r,         Math.sin(rad) * r);
    ctx.lineTo(Math.cos(rad) * (r - len), Math.sin(rad) * (r - len));
    ctx.stroke();
  }

  /* Fixed roll reference index at the top (0°) — a small triangle the moving pointer
     sits under at wings level. */
  ctx.fillStyle = _c(style, 'white');
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(-5, -r - 9);
  ctx.lineTo( 5, -r - 9);
  ctx.closePath();
  ctx.fill();

  /* Moving bank pointer — sweeps the scale with roll. */
  const ptr = (-S.roll - 90) * Math.PI / 180;
  const px  = Math.cos(ptr) * (r - 2);
  const py  = Math.sin(ptr) * (r - 2);

  ctx.beginPath();
  ctx.moveTo(px - Math.sin(ptr) * 8, py + Math.cos(ptr) * 8);
  ctx.lineTo(px + Math.sin(ptr) * 8, py - Math.cos(ptr) * 8);
  ctx.lineTo(Math.cos(ptr) * (r - 18), Math.sin(ptr) * (r - 18));
  ctx.closePath();
  ctx.fill();

  /* Slip / skid index — the trapezoid under the bank pointer, moving with it, displaced sideways
     like the ball (core/yaw.js ballDeflection from S.latAccel): the pilot steps on it. */
  ctx.rotate(-S.roll * Math.PI / 180);
  const dx = ballDeflection(S.latAccel) * 16;
  ctx.beginPath();
  ctx.moveTo(dx - 7, -r + 21);
  ctx.lineTo(dx + 7, -r + 21);
  ctx.lineTo(dx + 10, -r + 27);
  ctx.lineTo(dx - 10, -r + 27);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

/* ════════════════════════════════════════════════════════════
   SPEED TAPE
   ════════════════════════════════════════════════════════════ */
export function drawSpeedTape(ctx, box, style) {
  const { x, y, w, h } = box;
  const cy   = y + h / 2;
  const spd  = smooth('pfd.spd', S.spd, 0.35);   // gliding airspeed, AP bug stays snappy
  const _mgT = (S.spdManaged && S.athr) ? managedSpeed() : null;   // managed → speed schedule (VAPP near the ground)
  const spdT = (_mgT != null) ? _mgT : (selectedSpeedKt() ?? spd);   // selected: a Mach's IAS when the FCU shows a Mach (SPD/MACH)
  const f    = _f(style);

  ctx.fillStyle = _c(style, 'tape');
  ctx.fillRect(x, y, w, h);

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  const pxPerKt = h / 80;
  const tw1     = w * 0.28;
  const tw2     = w * 0.44;

  ctx.strokeStyle = _c(style, 'dim');
  ctx.lineWidth   = 1;
  ctx.fillStyle   = _c(style, 'white');
  ctx.font        = `${h * 0.020}px ${f}`;
  ctx.textAlign   = 'right';

  const vMin = Math.floor((spd - 42) / 5) * 5;
  const vMax = Math.ceil((spd + 42) / 5) * 5;

  for (let v = vMin; v <= vMax; v += 5) {
    if (v < 0) continue;
    const vy = cy + (spd - v) * pxPerKt;
    const tw = v % 10 === 0 ? tw2 : tw1;
    ctx.beginPath();
    ctx.moveTo(x + w - tw, vy);
    ctx.lineTo(x + w,      vy);
    ctx.stroke();
    if (v % 20 === 0) {
      ctx.fillText(v, x + w - tw2 - w * 0.06, vy + h * 0.010);
    }
  }

  /* ── Speed limit strips on the right edge ── */
  const lim = _vSpeeds();
  if (lim) {
    const sw = w * 0.12, sx = x + w - sw;
    const yOf    = (v) => cy + (spd - v) * pxPerKt;
    const clampY = (yy) => Math.max(y, Math.min(y + h, yy));
    /* VMO — red/black barber pole above VMO */
    if (lim.vmo != null && yOf(lim.vmo) > y) {
      _barberPole(ctx, sx, sw, y, clampY(yOf(lim.vmo)), '#d00000', '#101010');
    }
    /* Low-speed markings (VLS, α) only in flight — hidden on the ground (S.wow),
       like a real Airbus, so they don't sweep through the readout while rolling out. */
    if (!S.wow) {
      /* VLS → Vs — amber strip */
      if (lim.vls != null && lim.vs != null) {
        const yT = clampY(yOf(lim.vls)), yB = clampY(yOf(lim.vs));
        if (yB > yT) { ctx.fillStyle = '#ffb400'; ctx.fillRect(sx, yT, sw, yB - yT); }
      }
      /* below Vs — red/black barber pole (stall / α-max) */
      if (lim.vs != null && yOf(lim.vs) < y + h) {
        _barberPole(ctx, sx, sw, clampY(yOf(lim.vs)), y + h, '#d00000', '#101010');
      }
    }
  }

  /* ── Takeoff speeds — V1, VR, V2 (core/takeoff-perf.js), on the takeoff roll: a cyan tick and its
     label on the right edge. Equal speeds share a tick ("1R" — stage 1, V1 = VR). ── */
  const tos = takeoffMarks();
  if (tos) {
    const marks = [];
    for (const [k, v] of [['1', tos.v1], ['R', tos.vr], ['2', tos.v2]]) {
      if (v == null) continue;
      const same = marks.find(m => Math.abs(m.v - v) < 1);
      if (same) same.label += k; else marks.push({ v, label: k });
    }
    ctx.fillStyle   = ctx.strokeStyle = _c(style, 'selected');
    ctx.lineWidth   = 2;
    ctx.font        = `bold ${h * 0.022}px ${f}`;
    ctx.textAlign   = 'left';
    for (const m of marks) {
      const vy = cy + (spd - m.v) * pxPerKt;
      if (vy < y || vy > y + h) continue;
      ctx.beginPath(); ctx.moveTo(x + w - w * 0.16, vy); ctx.lineTo(x + w, vy); ctx.stroke();
      ctx.fillText(m.label, x + w - w * 0.15, vy - h * 0.006);
    }
  }

  ctx.restore();

  // target speed bug — notch on right edge
  const tgtY = cy + (spd - spdT) * pxPerKt;
  if (S.athr && tgtY >= y && tgtY <= y + h) {     // speed bug follows the A/THR (independent of the AP)
    const bh = h * 0.025;
    const bw = w * 0.22;
    ctx.fillStyle = _c(style, 'selected');
    ctx.beginPath();
    ctx.moveTo(x + w,      tgtY);
    ctx.lineTo(x + w - bw, tgtY - bh);
    ctx.lineTo(x + w - bw, tgtY + bh);
    ctx.closePath();
    ctx.fill();
  }

  // current speed readout box — box height tracks the font (the renderer scales the font ×fk
  // when the display is squished, so grow the box by fk too)
  const _fk = box.fk ?? 1;
  const rh  = h * 0.075;            // font reference (font gets ×fk from the renderer)
  const rhB = rh * _fk;             // box grows to fit
  const ry  = cy - rhB / 2;

  ctx.fillStyle = 'rgba(74,80,90,0.95)';     // grey readout window, white digits (Airbus)
  ctx.fillRect(x, ry, w, rhB);
  ctx.strokeStyle = _c(style, 'white');
  ctx.lineWidth   = 1.5;
  ctx.strokeRect(x, ry, w, rhB);

  ctx.font      = `bold ${rh * 0.68}px ${f}`;
  ctx.fillStyle = _c(style, 'white');
  ctx.textAlign = 'center';
  ctx.fillText(Math.round(spd), x + w / 2, ry + rhB * 0.75);

  /* the Mach number — green, at the tape's foot, above M .50 (core/airdata.js machOf); three digits, ".784" */
  const mach = machOf(S.spd ?? 0, S.alt ?? 0);
  if (mach > 0.5) {
    const mh = h * 0.06 * _fk;
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.fillRect(x, y + h - mh, w, mh);
    ctx.font      = `bold ${h * 0.045}px ${f}`;
    ctx.fillStyle = _c(style, 'engaged');                                  // the FMA's green
    ctx.textAlign = 'center';
    ctx.fillText('.' + String(Math.round(mach * 1000)).padStart(3, '0'), x + w / 2, y + h - mh * 0.22);
  }
}

/* ════════════════════════════════════════════════════════════
   ALTITUDE TAPE
   ════════════════════════════════════════════════════════════ */
export function drawAltTape(ctx, box, style) {
  const { x, y, w, h } = box;
  const cy   = y + h / 2;
  const trueAlt = smooth('pfd.alt', S.alt, 0.30);   // true MSL (radio alt uses this)
  const alt  = indicatedAlt(trueAlt);               // what the altimeter shows — tape, readout, bug
  const altT = S.altT;                              // FCU target, already in indicated terms
  const f    = _f(style);

  ctx.fillStyle = _c(style, 'tape');
  ctx.fillRect(x, y, w, h);

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  const pxPerFt = h / 1600;
  const tw1     = w * 0.25;
  const tw2     = w * 0.42;

  ctx.strokeStyle = _c(style, 'dim');
  ctx.lineWidth   = 1;
  ctx.fillStyle   = _c(style, 'white');
  ctx.font        = `${h * 0.020}px ${f}`;
  ctx.textAlign   = 'right';

  const vMin = Math.floor((alt - 850) / 100) * 100;
  const vMax = Math.ceil((alt + 850) / 100) * 100;

  for (let v = vMin; v <= vMax; v += 100) {
    if (v < 0) continue;
    const vy = cy + (alt - v) * pxPerFt;
    const tw = v % 200 === 0 ? tw2 : tw1;
    ctx.beginPath();
    ctx.moveTo(x,      vy);
    ctx.lineTo(x + tw, vy);
    ctx.stroke();
    if (v % 200 === 0) {
      ctx.fillText(Math.round(v / 100), x + w - w * 0.06, vy + h * 0.010);
    }
  }

  ctx.restore();

  // target alt bug — notch on left edge
  const tgtY = cy + (alt - altT) * pxPerFt;
  if (S.ap && tgtY >= y && tgtY <= y + h) {     // AP off → no captured-altitude target shown
    const bh = h * 0.02;
    const bw = w * 0.22;
    ctx.fillStyle = _c(style, 'selected');
    ctx.beginPath();
    ctx.moveTo(x,      tgtY);
    ctx.lineTo(x + bw, tgtY - bh);
    ctx.lineTo(x + bw, tgtY + bh);
    ctx.closePath();
    ctx.fill();
  }

  // current alt readout box — box height tracks the fk-scaled font (panel squish)
  const _fk = box.fk ?? 1;
  const rh  = h * 0.065;
  const rhB = rh * _fk;
  const ry  = cy - rhB / 2;

  ctx.fillStyle = 'rgba(74,80,90,0.95)';     // grey readout window, white digits (Airbus)
  ctx.fillRect(x, ry, w, rhB);
  ctx.strokeStyle = _c(style, 'white');
  ctx.lineWidth   = 1.5;
  ctx.strokeRect(x, ry, w, rhB);

  ctx.font      = `bold ${rh * 0.66}px ${f}`;
  ctx.fillStyle = _c(style, 'white');
  ctx.textAlign = 'center';
  ctx.fillText(Math.round(alt), x + w / 2, ry + rhB * 0.75);

  /* ── Selected altitude (FCU) — cyan, in a box at the top edge of the tape ── */
  {
    const sh = rh * 1.05;
    ctx.fillStyle = 'rgba(6,10,16,0.92)';
    ctx.fillRect(x, y, w, sh);
    ctx.font         = `bold ${sh * 0.6}px ${f}`;
    ctx.fillStyle    = _c(style, 'selected');
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(Math.round(altT), x + w / 2, y + sh * 0.54);
    ctx.textBaseline = 'alphabetic';
  }

  /* ── Baro subscale — real QNH (hPa) or STD. Scroll the window to set, click to toggle STD.
     STD shown amber when it disagrees with the start regime (a simple transition reminder). ── */
  const qH = rh * 0.78;
  const qLabel = S.baroStd ? 'STD' : `QNH ${Math.round(baroSubscale())}`;
  ctx.font      = `${qH * 0.62}px ${f}`;
  ctx.fillStyle = _c(style, 'selected');
  ctx.textAlign = 'center';
  const qY = y + h - qH * 0.3;
  ctx.fillText(qLabel, x + w / 2, qY);
  _qnhHit = { x, y: qY - qH, w, h: qH * 1.4 };   // hit region for scroll/click (device px)

  /* ── Radio altitude — shown below 2500 ft AGL, stacked above QNH. Radio alt is TRUE
     height above field (the subscale doesn't affect it). ── */
  const fieldElev = S.mission?.arrival?.elevation
                 ?? S.mission?.departure?.elevation
                 ?? S.aircraft?.situations?.[0]?.alt
                 ?? 0;
  const ra = Math.round(trueAlt - fieldElev);
  if (ra < 2500) {
    const raH = rh * 0.85;
    const raY = y + h - qH * 1.3 - raH;
    ctx.font      = `bold ${raH * 0.7}px ${f}`;
    ctx.fillStyle = ra < 200 ? _c(style, 'caution') : _c(style, 'engaged');
    ctx.textAlign = 'center';
    ctx.fillText(`RA ${Math.max(0, ra)}`, x + w / 2, raY + raH * 0.78);
  }
}

/* ════════════════════════════════════════════════════════════
   VSI — Vertical Speed Indicator
   ════════════════════════════════════════════════════════════ */
export function drawVSI(ctx, box, style) {
  const { x, y, w, h } = box;
  const cy    = y + h / 2;
  const halfH = h * 0.44;
  const white = _c(style, 'white');
  const dim   = _c(style, 'dim');

  ctx.fillStyle = _c(style, 'tape');
  ctx.fillRect(x, y, w, h);

  /* Airbus non-linear scale: linear to 1000, compressed 1000→2000, more 2000→6000.
     Returns signed vertical offset (px) from centre for a given fpm value. */
  const posOf = (v) => {
    const a = Math.min(6000, Math.abs(v));
    let frac;
    if      (a <= 1000) frac = (a / 1000) * 0.50;
    else if (a <= 2000) frac = 0.50 + (a - 1000) / 1000 * 0.25;
    else                frac = 0.75 + (a - 2000) / 4000 * 0.25;
    return Math.sign(v) * frac * halfH;
  };

  /* Scale ticks + labels (1·2·6 ×1000) */
  ctx.strokeStyle = dim;
  ctx.fillStyle   = white;
  ctx.textAlign   = 'left';
  ctx.textBaseline = 'middle';
  ctx.font        = `${h * 0.026}px ${_MONO}`;
  for (const v of [500, 1000, 2000, 6000, -500, -1000, -2000, -6000]) {
    const my  = cy - posOf(v);
    const maj = Math.abs(v) % 1000 === 0 && Math.abs(v) !== 500;
    ctx.lineWidth = maj ? 1.4 : 1;
    ctx.beginPath();
    ctx.moveTo(x,                         my);
    ctx.lineTo(x + w * (maj ? 0.34 : 0.20), my);
    ctx.stroke();
    if (maj) ctx.fillText(String(Math.abs(v) / 1000), x + w * 0.40, my);
  }

  /* Needle — hinged at the inner (left) edge, tip on the scale */
  const vs    = smooth('pfd.vs', S.vs, 0.5);
  const vy     = cy - posOf(vs);
  const climb  = vs >= 0;
  ctx.strokeStyle = _c(style, 'engaged');
  ctx.lineWidth   = 2.4;
  ctx.lineCap     = 'round';
  ctx.beginPath();
  ctx.moveTo(x,            cy);
  ctx.lineTo(x + w * 0.88, vy);
  ctx.stroke();
  ctx.lineCap = 'butt';

  /* Digital readout (hundreds of fpm) at the climb/descent end, when significant */
  if (Math.abs(vs) >= 200) {
    ctx.fillStyle = _c(style, 'engaged');
    ctx.font      = `bold ${h * 0.030}px ${_MONO}`;
    ctx.textAlign = 'center';
    const ry = climb ? y + h * 0.06 : y + h * 0.94;
    ctx.fillText(String(Math.round(Math.abs(vs) / 100)).padStart(2, '0'), x + w * 0.5, ry);
  }

  ctx.textBaseline = 'alphabetic';
}

/* ════════════════════════════════════════════════════════════
   HEADING TAPE
   ════════════════════════════════════════════════════════════ */
export function drawHdgTape(ctx, box, style) {
  const { x, y, w, h } = box;
  const cx   = x + w / 2;
  const hdg  = smoothAngle('pfd.hdg', S.hdg, 0.30);   // gliding heading (shortest-arc)
  const hdgT = S.hdgT;
  const f    = _f(style);

  ctx.fillStyle = _c(style, 'tape');
  ctx.fillRect(x, y, w, h);

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  const pxPerDeg = w / 60;
  const th1      = h * 0.26;
  const th2      = h * 0.40;

  ctx.strokeStyle = _c(style, 'dim');
  ctx.lineWidth   = 1;
  ctx.fillStyle   = _c(style, 'white');
  ctx.font        = `${h * 0.33}px ${f}`;
  ctx.textAlign   = 'center';

  /* Ticks at absolute headings divisible by 5°, labels every 10° — aligned to the
     compass, not to the offset (the old offset loop never hit a multiple of 10). */
  const halfSpan = 32;
  const startA = Math.ceil((hdg - halfSpan) / 5) * 5;
  const endA   = Math.floor((hdg + halfSpan) / 5) * 5;

  for (let a = startA; a <= endA; a += 5) {
    const deg   = ((a % 360) + 360) % 360;
    const px    = cx + (a - hdg) * pxPerDeg;
    const major = deg % 10 === 0;
    const th    = major ? th2 : th1;

    ctx.beginPath();
    ctx.moveTo(px, y);
    ctx.lineTo(px, y + th);
    ctx.stroke();

    if (major) {
      const lbl = deg === 0   ? 'N'
                : deg === 90  ? 'E'
                : deg === 180 ? 'S'
                : deg === 270 ? 'W'
                : String(deg / 10).padStart(2, '0');
      ctx.fillText(lbl, px, y + h * 0.84);
    }
  }

  ctx.restore();

  // current heading triangle (top center)
  const tw = w * 0.022;
  const tt = h * 0.30;
  ctx.fillStyle = _c(style, 'white');
  ctx.beginPath();
  ctx.moveTo(cx,      y);
  ctx.lineTo(cx - tw, y + tt);
  ctx.lineTo(cx + tw, y + tt);
  ctx.closePath();
  ctx.fill();

  // heading readout (bottom center of tape)
  ctx.font      = `bold ${h * 0.38}px ${f}`;
  ctx.fillStyle = _c(style, 'white');
  ctx.textAlign = 'center';
  ctx.fillText(String(Math.round(hdg)).padStart(3, '0') + '°', cx, y + h * 0.60);

  // target heading bug
  const dDiff = ((hdgT - hdg + 540) % 360) - 180;
  const bugX  = cx + dDiff * pxPerDeg;
  if (bugX >= x && bugX <= x + w) {
    const bw = w * 0.018;
    const bh = h * 0.26;
    ctx.fillStyle = _c(style, 'selected');
    ctx.beginPath();
    ctx.moveTo(bugX,      y + bh);
    ctx.lineTo(bugX - bw, y);
    ctx.lineTo(bugX + bw, y);
    ctx.closePath();
    ctx.fill();
  }
}

/* ════════════════════════════════════════════════════════════
   ND MAP — Navigation Display (heading-up compass rose)
   ════════════════════════════════════════════════════════════ */
/* ── ND ARC mode (Airbus skin) ──────────────────────────────────────────────
   Forward compass arc, aircraft near the bottom, heading-up. Draws the gate-to-gate
   flight plan (green, Airbus F-PLN) with waypoint diamonds + labels, the active "TO"
   waypoint and its distance, GS/TAS, and range arcs — modelled on a real Airbus ND. */
function _drawNDArc(ctx, box, style, config = {}) {
  const { x, y, w, h } = box;
  const f       = _f(style);
  /* Font reference height — geometry follows h, but text shouldn't shrink when the display is
     squished (outside view halves the height; the width stays). Keeps labels legible there. */
  const fh      = Math.max(h, Math.min(w, h * 1.7));
  const ox      = x + w / 2, oy = y + h * 0.86;        // ownship near the bottom centre
  const R       = h * 0.74;                            // ownship → outer (compass) arc = selected range
  const rangeNm = config.range_nm ?? 20;
  const pxPerNm = R / rangeNm;
  const ARC     = 65;                                  // degrees of arc shown each side of straight-ahead
  const hdg     = S.hdg ?? 0, hdgRad = hdg * Math.PI / 180, cosH = Math.cos(hdgRad), sinH = Math.sin(hdgRad);
  const acLat   = S.lat ?? 0, acLon = S.lon ?? 0, cosAcLat = Math.cos(acLat * Math.PI / 180);
  const col     = (k) => _c(style, k);
  const a0 = (-90 - ARC) * Math.PI / 180, a1 = (-90 + ARC) * Math.PI / 180;

  ctx.save();
  ctx.fillStyle = col('bg'); ctx.fillRect(x, y, w, h);
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();

  /* ── EGPWS terrain backdrop — red (at/above) / amber (≤1000 ft below) / green (lower) vs own
     altitude. Self-hides at cruise (nothing within 2500 ft below). Clipped to the compass arc. ── */
  if (config.terrain !== false && S.lat != null && !S.wow) {   // blank on the ground — own alt ≈ field, so everything would read red
    ctx.save();
    ctx.beginPath(); ctx.moveTo(ox, oy); ctx.arc(ox, oy, R, a0, a1); ctx.closePath(); ctx.clip();
    const _alt = S.alt ?? 0, _cells = _ndTerrainGrid(acLat, acLon, rangeNm), _cw = (_ndTerr.step || 1) * pxPerNm + 1;
    for (const c of _cells) {
      const rel = c.elFt - _alt;
      let tcol;
      if      (rel >= -100)  tcol = 'rgba(208,48,48,0.50)';   // red  — at or above own altitude
      else if (rel >= -1000) tcol = 'rgba(216,168,40,0.42)';  // amber — within 1000 ft below
      else if (rel >= -2500) tcol = 'rgba(52,150,64,0.34)';   // green — lower (reference)
      else continue;                                          // well below → not painted
      const fwd = c.dN * cosH + c.dE * sinH, rgt = -c.dN * sinH + c.dE * cosH;
      if (fwd < -2) continue;                                 // behind the aircraft
      ctx.fillStyle = tcol;
      ctx.fillRect(ox + rgt * pxPerNm - _cw / 2, oy - fwd * pxPerNm - _cw / 2, _cw, _cw);
    }
    ctx.restore();
  }

  /* heading-up projection: aircraft at (ox,oy), forward → up, right → +x */
  const proj = (lat, lon) => {
    const dN = (lat - acLat) * 60, dE = (lon - acLon) * 60 * cosAcLat;
    const fwd = dN * cosH + dE * sinH, rgt = -dN * sinH + dE * cosH;
    return [ox + rgt * pxPerNm, oy - fwd * pxPerNm, fwd];
  };

  /* range arcs (dashed half-range) + outer compass arc */
  ctx.strokeStyle = 'rgba(180,210,225,0.22)'; ctx.lineWidth = 1; ctx.setLineDash([4, 5]);
  ctx.beginPath(); ctx.arc(ox, oy, R * 0.5, a0, a1); ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = col('dim'); ctx.lineWidth = 1.3;
  ctx.beginPath(); ctx.arc(ox, oy, R, a0, a1); ctx.stroke();

  /* heading ticks + labels around the arc (heading-up) */
  ctx.font = `${fh * 0.032}px ${f}`; ctx.fillStyle = col('white'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let d = 0; d < 360; d += 5) {
    const rel = ((d - hdg + 540) % 360) - 180; if (Math.abs(rel) > ARC) continue;
    const ang = (-90 + rel) * Math.PI / 180, c = Math.cos(ang), s = Math.sin(ang);
    const len = d % 10 === 0 ? 13 : 7;
    ctx.strokeStyle = col('dim'); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(ox + c * R, oy + s * R); ctx.lineTo(ox + c * (R - len), oy + s * (R - len)); ctx.stroke();
    if (d % 30 === 0) ctx.fillText(['N','03','06','E','12','15','S','21','24','W','30','33'][d / 30], ox + c * (R - len - h * 0.035), oy + s * (R - len - h * 0.035));
    else if (d % 10 === 0) ctx.fillText(String(d / 10).padStart(2, '0'), ox + c * (R - len - h * 0.032), oy + s * (R - len - h * 0.032));
  }
  /* lubber line + heading marker at top of arc */
  ctx.fillStyle = col('white');
  ctx.beginPath(); ctx.moveTo(ox, oy - R); ctx.lineTo(ox - 6, oy - R - 9); ctx.lineTo(ox + 6, oy - R - 9); ctx.closePath(); ctx.fill();

  /* ── flight plan (green F-PLN) ── */
  const route = S.flightPlan;                          // owned by core/flightplan.js
  let toWp = null;                                     // active "TO" waypoint = nearest fix ahead
  if (route?.legs?.length) {
    const P = route.legs.map(l => proj(l.lat, l.lon));
    ctx.strokeStyle = col('green'); ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.beginPath(); P.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();

    ctx.font = `${fh * 0.028}px ${f}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    route.legs.forEach((l, i) => {
      const [sx, sy, fwd] = P[i];
      if (l.id && fwd > 0.5 && (!toWp || fwd < toWp.fwd)) toWp = { id: l.id, fwd, dN: (l.lat - acLat) * 60, dE: (l.lon - acLon) * 60 * cosAcLat };
      if (!l.id || l.seg === 'dep' || l.seg === 'arr') return;
      if (sx < x - 20 || sx > x + w + 20 || sy < y - 20 || sy > y + h + 20) return;
      const sz = h * 0.013;
      ctx.strokeStyle = col('green'); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(sx, sy - sz); ctx.lineTo(sx + sz, sy); ctx.lineTo(sx, sy + sz); ctx.lineTo(sx - sz, sy); ctx.closePath(); ctx.stroke();
      ctx.fillStyle = col('green'); ctx.fillText(l.id, sx + sz + 3, sy);
    });

    /* ── Top of Descent — white circle + tick on the route where the descent path meets cruise ── */
    let _prof = null;
    try {
      const cruiseAlt = Math.max(S.alt ?? 0, S.altT ?? 0);   // the real cruise you descend from
      _prof = buildDescentPath(route.legs, cruiseAlt, S.mission?.arrival?.elevation ?? 0);
    } catch {}
    if (_prof && _prof.todDist > 0 && _prof.todDist < _prof.distToEnd[0]) {
      for (let i = 0; i < route.legs.length - 1; i++) {
        if (_prof.distToEnd[i] >= _prof.todDist && _prof.distToEnd[i + 1] < _prof.todDist) {
          const fr   = (_prof.distToEnd[i] - _prof.todDist) / ((_prof.distToEnd[i] - _prof.distToEnd[i + 1]) || 1);
          const tLat = route.legs[i].lat + fr * (route.legs[i + 1].lat - route.legs[i].lat);
          const tLon = route.legs[i].lon + fr * (route.legs[i + 1].lon - route.legs[i].lon);
          const [tx, ty] = proj(tLat, tLon);
          if (tx > x - 20 && tx < x + w + 20 && ty > y - 20 && ty < y + h + 20) {
            const r = h * 0.016;
            ctx.strokeStyle = col('white'); ctx.lineWidth = 1.6;
            ctx.beginPath(); ctx.arc(tx, ty, r, 0, Math.PI * 2); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(tx, ty + r); ctx.lineTo(tx, ty + r * 2.3); ctx.stroke();   // downward tick
            ctx.fillStyle = col('white'); ctx.font = `${fh * 0.026}px ${f}`;
            ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
            ctx.fillText('T/D', tx + r + 3, ty);
          }
          break;
        }
      }
    }
  }

  /* ── ownship (Airbus yellow aircraft) + heading line ── */
  ctx.strokeStyle = 'rgba(232,236,240,0.4)'; ctx.lineWidth = 1; ctx.setLineDash([5, 5]);
  ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox, oy - R); ctx.stroke(); ctx.setLineDash([]);
  const oz = h * 0.032, yel = '#e8c91e';                 // Airbus reference-symbol yellow (palette has no refSymbol key)
  ctx.strokeStyle = yel; ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(ox, oy - oz); ctx.lineTo(ox, oy + oz);                 // fuselage
  ctx.moveTo(ox - oz, oy - oz * 0.1); ctx.lineTo(ox + oz, oy - oz * 0.1);  // wings
  ctx.moveTo(ox - oz * 0.5, oy + oz); ctx.lineTo(ox + oz * 0.5, oy + oz);  // tailplane
  ctx.stroke(); ctx.lineCap = 'butt';

  /* ── data readouts.  Airbus ND convention throughout: labels white, values green, units cyan. ── */
  const C_LBL = col('white'), C_NUM = col('green'), C_UNIT = col('cyan');
  const _segs = (segs, anchorX, baseY, align) => {       // mixed-colour text, left- or right-anchored
    let total = 0; for (const s of segs) { ctx.font = s.font; total += ctx.measureText(s.t).width; }
    let cx = (align === 'right') ? anchorX - total : anchorX; ctx.textAlign = 'left';
    for (const s of segs) { ctx.font = s.font; ctx.fillStyle = s.c; ctx.fillText(s.t, cx, baseY); cx += ctx.measureText(s.t).width; }
  };
  ctx.textBaseline = 'alphabetic';
  const fGS = `${fh * 0.036}px ${f}`;
  _segs([{ t: 'GS ',  c: C_LBL, font: fGS }, { t: String(Math.round(S.gs ?? S.spd ?? 0)), c: C_NUM, font: fGS }], x + w*0.03, y + h*0.07, 'left');
  _segs([{ t: 'TAS ', c: C_LBL, font: fGS }, { t: String(Math.round(S.spd ?? 0)),         c: C_NUM, font: fGS }], x + w*0.30, y + h*0.07, 'left');
  if (toWp) {
    const distNm = Math.hypot(toWp.dN, toWp.dE);
    ctx.textAlign = 'right'; ctx.fillStyle = C_LBL; ctx.font = `${fh * 0.040}px ${f}`;   // active waypoint ident — white
    ctx.fillText(toWp.id, x + w * 0.97, y + h * 0.07);
    const fD = `${fh * 0.034}px ${f}`;
    _segs([{ t: distNm.toFixed(1), c: C_NUM, font: fD }, { t: ' NM', c: C_UNIT, font: fD }], x + w*0.97, y + h*0.12, 'right');
    if ((S.gs ?? S.spd) > 20) {
      const ete = distNm / (S.gs ?? S.spd) * 3600;
      ctx.textAlign = 'right'; ctx.fillStyle = C_NUM; ctx.font = fD;
      ctx.fillText(`${String(Math.floor(ete / 60)).padStart(2, '0')}:${String(Math.floor(ete % 60)).padStart(2, '0')}`, x + w * 0.97, y + h * 0.17);
    }
  }
  /* range number at the arc */
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillStyle = col('dim'); ctx.font = `${fh * 0.026}px ${f}`;
  ctx.fillText(String(rangeNm), ox + Math.cos(a1) * R + 4, oy + Math.sin(a1) * R);
  ctx.fillText(String(rangeNm / 2), ox + Math.cos(a1) * R * 0.5 + 4, oy + Math.sin(a1) * R * 0.5);

  /* ── VOR 1 / VOR 2 — tuned radio-nav stations: bottom-corner readouts + bearing pointers ── */
  const _vors = _tunedVORs();
  /* VOR1 = single needle with a filled triangle head; VOR2 = single needle with an open
     (outline) arrowhead. The same two heads appear as legends beside the readouts. */
  const _vorHead = (kind, color, hx, hy, bx, by, ux, uy) => {   // (hx,hy)=tip, (bx,by)=base centre, (ux,uy)=unit ⟂
    ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.6;
    if (kind === 'arrow') {                              // open chevron — the outline arrow
      ctx.beginPath();
      ctx.moveTo(bx - ux, by - uy); ctx.lineTo(hx, hy); ctx.lineTo(bx + ux, by + uy);
      ctx.stroke();
    } else {                                             // solid triangle
      ctx.beginPath();
      ctx.moveTo(hx, hy); ctx.lineTo(bx - ux, by - uy); ctx.lineTo(bx + ux, by + uy);
      ctx.closePath(); ctx.fill();
    }
  };
  const _vorPtr = (brg, color, kind) => {                // RMI-style bearing needle at the rose toward the station
    const rel = ((brg - hdg + 540) % 360) - 180; if (Math.abs(rel) > ARC) return;
    const ang = (-90 + rel) * Math.PI / 180, c = Math.cos(ang), s = Math.sin(ang);
    const rTip = R - 4, rTail = R * 0.77;                // visible needle, ~half the rose radius
    const hLen = h * 0.034, hHalf = h * 0.016;           // arrowhead size, scales with the ND
    const rMid = (rTip + rTail) / 2;                     // head sits mid-shaft, off the ring → never hides the rose numbers
    ctx.strokeStyle = color; ctx.lineWidth = 2.4;
    ctx.beginPath();                                     // continuous thin shaft, tip to tail
    ctx.moveTo(ox + c*rTip,  oy + s*rTip);
    ctx.lineTo(ox + c*rTail, oy + s*rTail);
    ctx.stroke();
    _vorHead(kind, color, ox + c*(rMid + hLen*0.5), oy + s*(rMid + hLen*0.5),
                          ox + c*(rMid - hLen*0.5), oy + s*(rMid - hLen*0.5), -s*hHalf, c*hHalf);
  };
  const _vorIcon = (cx, cy, kind, color) => {            // mini legend needle, vertical, head up
    const H = fh*0.024;
    ctx.strokeStyle = color; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(cx, cy + H); ctx.lineTo(cx, cy - H*0.4); ctx.stroke();   // shaft
    _vorHead(kind, color, cx, cy - H, cx, cy - H*0.35, H*0.45, 0);                       // head (tip up)
  };
  const _vorBox = (v, side, label, kind, color) => {     // colour follows the ND convention; icon keeps the needle colour
    if (!v) return;
    const lx = side < 0 ? x + w*0.03 : x + w*0.97;
    const labY = y + h*0.955, frqY = y + h*0.99, iconY = labY - fh*0.012, iw = fh*0.05;
    const bold = `bold ${fh*0.030}px ${f}`, reg = `${fh*0.026}px ${f}`;
    ctx.textBaseline = 'bottom';
    const lab = [{ t: label + ' ', c: C_LBL, font: bold }, { t: v.id, c: C_NUM, font: bold }];
    const frq = [{ t: v.freq.toFixed(2), c: C_NUM, font: reg }, { t: '  DME ', c: C_LBL, font: reg }, { t: v.dme.toFixed(1), c: C_NUM, font: reg }];
    if (side < 0) {
      _vorIcon(lx + iw*0.35, iconY, kind, color);
      _segs(lab, lx + iw, labY, 'left');
      _segs(frq, lx + iw, frqY, 'left');
    } else {
      _segs(lab, lx, labY, 'right');
      let lw = 0; for (const s of lab) { ctx.font = s.font; lw += ctx.measureText(s.t).width; }
      _vorIcon(lx - lw - iw*0.45, iconY, kind, color);
      _segs(frq, lx, frqY, 'right');
    }
  };
  if (_vors[0]) { _vorPtr(_vors[0].brg, col('white'), 'tri');   _vorBox(_vors[0], -1, 'VOR1', 'tri',   col('white')); }
  if (_vors[1]) { _vorPtr(_vors[1].brg, col('cyan'),  'arrow'); _vorBox(_vors[1],  1, 'VOR2', 'arrow', col('cyan')); }

  ctx.restore();
}

export function drawNDMap(ctx, box, style, config = {}) {
  if ((config.mode ?? 'rose') === 'arc') return _drawNDArc(ctx, box, style, config);
  const { x, y, w, h } = box;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const f  = _f(style);
  const r  = Math.min(w, h) * 0.38;
  const rangeNm   = config.range_nm ?? 20;
  const pxPerNm   = r / rangeNm;
  const hdgRad    = S.hdg * Math.PI / 180;
  const cosH      = Math.cos(hdgRad);
  const sinH      = Math.sin(hdgRad);
  const acLat     = S.lat ?? 0;
  const acLon     = S.lon ?? 0;
  const cosAcLat  = Math.cos(acLat * Math.PI / 180);

  ctx.fillStyle = '#030609';
  ctx.fillRect(x, y, w, h);

  /* Compass rose */
  ctx.strokeStyle = 'rgba(180,210,225,0.35)';
  ctx.lineWidth   = 1;

  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.font         = `${h * 0.025}px ${f}`;
  ctx.fillStyle    = 'rgba(200,220,230,0.65)';
  ctx.textAlign    = 'center';
  ctx.textBaseline = 'middle';

  const LBLS = ['N','3','6','E','12','15','S','21','24','W','30','33'];
  for (let d = 0; d < 360; d += 10) {
    /* Rose ticks rotate with heading (heading-up: aircraft hdg points up) */
    const rel = (d - S.hdg + 360) % 360;
    const rad = (rel - 90) * Math.PI / 180;
    const len = d % 30 === 0 ? 16 : 7;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(rad) * r,       cy + Math.sin(rad) * r);
    ctx.lineTo(cx + Math.cos(rad) * (r-len), cy + Math.sin(rad) * (r-len));
    ctx.stroke();
    if (d % 30 === 0) {
      const lr = r - len - h * 0.025;
      ctx.fillText(LBLS[d / 30], cx + Math.cos(rad) * lr, cy + Math.sin(rad) * lr);
    }
  }

  ctx.textBaseline = 'alphabetic';

  /* Helper: geo → screen (heading-up, aircraft at centre) */
  function _wptScreen(lat, lon) {
    const dN = (lat - acLat) * 60;
    const dE = (lon - acLon) * 60 * cosAcLat;
    const fwd =  dN * cosH + dE * sinH;
    const rgt = -dN * sinH + dE * cosH;
    return [cx + rgt * pxPerNm, cy - fwd * pxPerNm];
  }

  /* Waypoint route */
  const wpts = S.mission?.waypoints;
  if (wpts?.length) {
    /* Route line */
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth   = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    let started = false;
    for (const w of wpts) {
      const [sx, sy] = _wptScreen(w.lat, w.lon);
      if (!started) { ctx.moveTo(sx, sy); started = true; }
      else            ctx.lineTo(sx, sy);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    /* Waypoint symbols + labels */
    for (const wp of wpts) {
      const [sx, sy] = _wptScreen(wp.lat, wp.lon);
      const inside = sx >= x && sx <= x+w && sy >= y && sy <= y+h;
      if (!inside) continue;

      const isFAF = wp.type === 'FAF';
      const isMAP = wp.type === 'MAP';
      const sz    = h * 0.018;

      ctx.strokeStyle = isFAF ? _c(style, 'selected') : isMAP ? _c(style, 'caution') : _c(style, 'white');
      ctx.lineWidth   = 1.5;
      ctx.fillStyle   = 'transparent';

      /* Triangle symbol */
      ctx.beginPath();
      ctx.moveTo(sx,        sy - sz * 1.3);
      ctx.lineTo(sx + sz,   sy + sz * 0.7);
      ctx.lineTo(sx - sz,   sy + sz * 0.7);
      ctx.closePath();
      ctx.stroke();

      /* Name label */
      ctx.font      = `${h * 0.024}px ${f}`;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.textAlign = 'left';
      ctx.fillText(wp.name, sx + sz + 3, sy + sz * 0.4);

      /* Altitude constraint */
      if (wp.alt) {
        ctx.font      = `${h * 0.019}px ${f}`;
        ctx.fillStyle = 'rgba(200,220,230,0.45)';
        ctx.fillText(Math.round(wp.alt / 100) * 100, sx + sz + 3, sy + sz * 0.4 + h * 0.025);
      }
    }
  }

  /* Heading vector (aircraft → 6 NM ahead) */
  const [hx, hy] = _wptScreen(acLat + cosH * 6 / 60, acLon + sinH * 6 / (60 * cosAcLat));
  ctx.strokeStyle = 'rgba(0,200,100,0.65)';
  ctx.lineWidth   = 2;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(hx, hy);
  ctx.stroke();

  /* Aircraft symbol */
  ctx.fillStyle = '#e8ecf0';
  ctx.beginPath();
  ctx.arc(cx, cy, 4, 0, Math.PI * 2);
  ctx.fill();

  /* Data tags */
  ctx.font      = `${h * 0.028}px ${f}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(0,200,100,0.8)';
  ctx.fillText(`${Math.round(S.spd)}KT`, x + w * 0.04, y + h * 0.06);
  ctx.fillText(`FL${String(Math.round(S.alt / 100)).padStart(3, '0')}`, x + w * 0.04, y + h * 0.10);
  ctx.fillStyle = 'rgba(180,210,225,0.6)';
  ctx.fillText(`HDG ${String(Math.round(S.hdg)).padStart(3, '0')}`, x + w * 0.04, y + h * 0.14);

  /* Range ring label */
  ctx.font      = `${h * 0.022}px ${f}`;
  ctx.fillStyle = 'rgba(180,210,225,0.35)';
  ctx.textAlign = 'center';
  ctx.fillText(`${rangeNm}NM`, cx + r + w * 0.01, cy + h * 0.025);
}

/* ════════════════════════════════════════════════════════════
   FCU — Flight Control Unit (glareshield)
   Called with raw canvas W/H (not a box) — fills the canvas.
   ════════════════════════════════════════════════════════════ */
export function drawFCU(ctx, W, H, style) {
  const f = _MONO;

  ctx.fillStyle = '#181c24';
  ctx.fillRect(0, 0, W, H);

  // Bottom edge separator
  ctx.fillStyle = 'rgba(255,255,255,0.07)';
  ctx.fillRect(0, H - 1, W, 1);

  // ── Glareshield MASTER WARN / CAUT (left) — reflect real warnings + overspeed ──
  const mwW = W * 0.055;
  {
    const lim   = _vSpeeds();
    const alerts = activeAlerts();                                 // core/alerts.js — each alert's level
    const amber = alerts.some(a => a.level === 'caution');
    const red   = alerts.some(a => a.level === 'warning') || (lim?.vmo != null && S.spd > lim.vmo + 4);
    const flash = (Math.floor(Date.now() / 350) % 2) === 0;
    const lw = mwW * 0.80, lh = H * 0.36, lx = (mwW - lw) / 2;
    const lamp = (ly, on, onCol, label, steady) => {
      const lit = on && (steady || flash);
      ctx.fillStyle = lit ? onCol : 'rgba(255,255,255,0.035)';
      ctx.fillRect(lx, ly, lw, lh);
      ctx.strokeStyle = on ? onCol : 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 1;
      ctx.strokeRect(lx, ly, lw, lh);
      ctx.fillStyle = lit ? '#000' : (on ? onCol : 'rgba(200,210,225,0.34)');
      ctx.font = `bold ${H * 0.105}px ${f}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('MASTER', lx + lw / 2, ly + lh * 0.34);
      ctx.fillText(label,    lx + lw / 2, ly + lh * 0.66);
      ctx.textBaseline = 'alphabetic';
    };
    lamp(H * 0.10, red,   '#ff3b30', 'WARN', false);   // red — flashes
    lamp(H * 0.54, amber, '#ffb400', 'CAUT', true);    // amber — steady
  }

  // Section geometry — QNH after the master lights, then SPD/HDG/AP/ALT/V·S
  const padX  = W * 0.028;
  const inner = W - mwW - padX;

  const qnhW  = inner * 0.150;
  const spdW  = inner * 0.120;
  const hdgW  = inner * 0.120;
  const gapAP = inner * 0.025;
  const apW   = inner * 0.215;
  const gapAL = inner * 0.025;
  const altW  = inner * 0.175;
  const vsW   = inner * 0.170;

  const qnhX = mwW;
  const spdX = qnhX + qnhW;
  const hdgX = spdX + spdW;
  const apX  = hdgX + hdgW + gapAP;
  const altX = apX  + apW  + gapAL;
  const vsX  = altX + altW;
  _fcuZones = { qnh: [qnhX, qnhW], spd: [spdX, spdW], hdg: [hdgX, hdgW], alt: [altX, altW], vs: [vsX, vsW], h: H };   // the knobs' areas

  // Vertical separators between major sections
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth   = 1;
  for (const sx of [spdX, hdgX + hdgW + gapAP * 0.5, apX + apW + gapAL * 0.5]) {
    ctx.beginPath();
    ctx.moveTo(sx, H * 0.08);
    ctx.lineTo(sx, H * 0.92);
    ctx.stroke();
  }

  function _sec(label, value, x, sw, managed) {
    const cx  = x + sw / 2;
    const bw  = sw * 0.86;
    const bx  = x + (sw - bw) / 2;
    const by  = H * 0.10;          // display window at the top
    const bh  = H * 0.46;          // bigger display

    // Display window (top)
    ctx.fillStyle = '#090d14';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = 'rgba(200,212,228,0.11)';
    ctx.lineWidth   = 1;
    ctx.strokeRect(bx, by, bw, bh);

    // Label — small, top-left inside the window (Airbus)
    ctx.font      = `${H * 0.115}px ${f}`;
    ctx.fillStyle = 'rgba(175,188,205,0.55)';
    ctx.textAlign = 'left';
    ctx.fillText(label, bx + bw * 0.07, by + bh * 0.26);

    // Value — large, centred
    ctx.font      = `bold ${H * 0.350}px ${f}`;
    ctx.fillStyle = '#d4cba4';
    ctx.textAlign = 'center';
    ctx.fillText(value, cx, by + bh * 0.82);

    // FMS-managed dot — top-right of the window
    if (managed) {
      ctx.fillStyle = '#3ddc6e';
      ctx.beginPath(); ctx.arc(bx + bw - bw * 0.09, by + bh * 0.22, H * 0.045, 0, Math.PI * 2); ctx.fill();
    }

    // Rotary knob (bottom) — round selector
    const kr  = Math.min(sw * 0.42, H * 0.17);
    const kcy = H * 0.79;
    const kg  = ctx.createRadialGradient(cx, kcy - kr * 0.35, kr * 0.2, cx, kcy, kr);
    kg.addColorStop(0, '#3a4048'); kg.addColorStop(1, '#171b21');
    ctx.fillStyle = kg;
    ctx.beginPath(); ctx.arc(cx, kcy, kr, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(200,215,228,0.34)';
    ctx.lineWidth   = Math.max(1, H * 0.014);
    ctx.beginPath(); ctx.arc(cx, kcy, kr, 0, Math.PI * 2); ctx.stroke();
    // pointer notch at the top of the knob
    ctx.strokeStyle = 'rgba(220,228,238,0.72)';
    ctx.lineWidth   = Math.max(1, H * 0.020);
    ctx.lineCap     = 'round';
    ctx.beginPath();
    ctx.moveTo(cx, kcy - kr * 0.82);
    ctx.lineTo(cx, kcy - kr * 0.38);
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  /* Managed only counts as actively tracking when something flies it: SPD with the A/THR,
     HDG/ALT with the AP (no FD hand-fly loop). AP off → HDG/ALT revert to the selected value
     (dot drops); SPD keeps its managed dot while the A/THR is on. */
  const _spdM = S.spdManaged && S.athr, _navM = S.navManaged && S.ap, _altM = S.altManaged && S.ap;

  // ── QNH / baro ── (scroll to set hPa, click for STD — see the FCU handlers)
  _sec('QNH', S.baroStd ? 'Std' : String(Math.round(baroSubscale())), qnhX, qnhW, false);

  // ── Speed ──   ('---' with the managed dot when the A/THR flies the schedule; a selected Mach as ".78" under MACH)
  const _spdLbl = S.spdMach ? 'MACH' : 'SPD';
  _sec(_spdLbl, _spdM ? '---' : S.spdMach ? '.' + String(Math.round((S.machT ?? 0) * 100)).padStart(2, '0') : Math.round(S.spdT).toString(), spdX, spdW, _spdM);
  /* the SPD/MACH pushbutton — beside the knob, at its left: a round black button in a white ring, the label on two
     lines below it (the A320's — Markus) */
  {
    const r  = Math.min(spdW * 0.075, H * 0.055);                 // the button
    const bx = spdX + spdW * 0.16, by = H * 0.68;                 // its centre
    _fcuSpdMachHit = { x: bx - r * 1.8, y: by - r * 1.8, w: r * 3.6, h: r * 3.6 };   // the button, a little generous
    ctx.fillStyle = '#05070a';
    ctx.beginPath(); ctx.arc(bx, by, r, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(232,237,242,0.85)';                   // the white ring around it
    ctx.lineWidth   = Math.max(1, r * 0.28);
    ctx.beginPath(); ctx.arc(bx, by, r * 1.35, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(214,222,232,0.80)';
    ctx.font = `${H * 0.072}px ${f}`;
    ctx.textAlign = 'center';
    ctx.fillText('SPD',  bx, by + r * 1.35 + H * 0.085);
    ctx.fillText('MACH', bx, by + r * 1.35 + H * 0.160);
  }

  // ── Heading ──   ('---' with the managed dot when LNAV flies the lateral channel)
  const hdgDisp = String(Math.round(S.hdgT) % 360 || 360).padStart(3, '0');
  _sec('HDG', _navM ? '---' : hdgDisp, hdgX, hdgW, _navM);

  // ── Altitude ──
  _sec('ALT', String(Math.round(S.altT)).padStart(5, '0'), altX, altW, _altM);   // ALT keeps its value + managed dot

  // ── Vertical speed ── (selected V/S target in V/S mode, else dashes — Airbus)
  let vsDisp = '-----';
  if (S.vsSelected) {
    const v = Math.round((S.vsT ?? 0) / 100) * 100;
    vsDisp = (v >= 0 ? '+' : '-') + String(Math.abs(v)).padStart(4, '0');
  }
  _sec('V/S', vsDisp, vsX, vsW);

  // ── AP / A-THR buttons — 2×2 grid (top: AP1, AP2 · bottom: APPR, A/THR) ──
  const btns = [
    { label: 'AP 1',  lit: S.ap,   litCol: '#3ec55a' },   // 0 top-left
    { label: 'AP 2',  lit: false,  litCol: '#3ec55a' },   // 1 top-right
    { label: 'APPR',  lit: false,  litCol: '#4dc5dc' },   // 2 bottom-left
    { label: 'A/THR', lit: S.athr, litCol: '#3ec55a' },   // 3 bottom-right
  ];

  const cellW  = apW / 2;
  const cellH  = H * 0.34;
  const rowGap = H * 0.06;
  const gridY0 = H * 0.14;

  ctx.font = `bold ${H * 0.130}px ${f}`;   // set before measuring so the box hugs the text
  _fcuBtnHits = [];
  for (let i = 0; i < btns.length; i++) {
    const { label, lit, litCol } = btns[i];
    const col = i % 2, row = (i / 2) | 0;
    const bcx = apX + col * cellW + cellW / 2;          // cell centre
    const by  = gridY0 + row * (cellH + rowGap);
    const bwi = ctx.measureText(label).width + H * 0.14;   // narrow — just wraps the text
    const bx  = bcx - bwi / 2;
    _fcuBtnHits.push({ x: bx, y: by, w: bwi, h: cellH, idx: i });   // exact click target

    ctx.fillStyle   = lit ? `${litCol}1a` : 'rgba(255,255,255,0.025)';
    ctx.fillRect(bx, by, bwi, cellH);
    ctx.strokeStyle = lit ? litCol : 'rgba(255,255,255,0.16)';
    ctx.lineWidth   = lit ? 1.5 : 0.8;
    ctx.strokeRect(bx, by, bwi, cellH);

    const dotR = H * 0.026;
    ctx.fillStyle = lit ? litCol : 'rgba(255,255,255,0.07)';
    ctx.beginPath();
    ctx.arc(bcx, by + cellH * 0.30, dotR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = lit ? litCol : 'rgba(195,210,225,0.40)';
    ctx.textAlign = 'center';
    ctx.fillText(label, bcx, by + cellH * 0.76);
  }
}

/* ════════════════════════════════════════════════════════════
   ECAM EWD — Engine / Warning Display
   ════════════════════════════════════════════════════════════ */
/* No two engines read alike: each engine's character is the model's now (core/engine.js — its wear and its gauges'
   tolerances, engineReading); the display shows what each engine's gauge reads. */

/* Airbus EWD round engine gauge: a 270° scale arc with graduation ticks, amber/red
   radial limit ticks, a red band past the redline, a green needle, and the digital value
   in a box inside the dial. opts: { max, amber, red, ticks:[…], dec }. Line widths scale
   with r so it reads at any gauge size. */
function _ewdGauge(ctx, cx, cy, r, val, opts, grn, amb, red, f) {
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25, sweep = a1 - a0;
  const ang = v => a0 + Math.max(0, Math.min(1, v / opts.max)) * sweep;
  const P = (a, rr) => [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr];

  ctx.lineCap = 'butt';
  ctx.strokeStyle = 'rgba(232,237,242,0.26)'; ctx.lineWidth = Math.max(1, r * 0.05);   // scale arc
  ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.stroke();

  if (opts.red != null) {                                                              // red band past redline
    ctx.strokeStyle = red; ctx.lineWidth = Math.max(1.2, r * 0.06);
    ctx.beginPath(); ctx.arc(cx, cy, r, ang(opts.red), a1); ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(232,237,242,0.5)'; ctx.lineWidth = Math.max(1, r * 0.035);   // graduation ticks
  for (const g of (opts.ticks ?? [0, opts.max / 2, opts.max])) {
    const a = ang(g), p0 = P(a, r - r * 0.18), p1 = P(a, r);
    ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
  }

  for (const [thr, col] of [[opts.amber, amb], [opts.red, red]]) {                     // amber/red limit ticks
    if (thr == null) continue;
    const a = ang(thr), p0 = P(a, r - r * 0.22), p1 = P(a, r + r * 0.16);
    ctx.strokeStyle = col; ctx.lineWidth = Math.max(1.4, r * 0.06);
    ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
  }

  const over = opts.red != null && val >= opts.red, col = over ? red : grn;            // green needle + hub
  const na = ang(val), tip = P(na, r - r * 0.08);
  ctx.strokeStyle = col; ctx.lineWidth = Math.max(1.4, r * 0.055); ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(tip[0], tip[1]); ctx.stroke();
  ctx.fillStyle = col; ctx.beginPath(); ctx.arc(cx, cy, Math.max(1.4, r * 0.07), 0, Math.PI * 2); ctx.fill();
  ctx.lineCap = 'butt';

  const bw = r * 1.18, bh = r * 0.46, bx = cx - bw / 2, by = cy + r * 0.22;            // boxed digital value
  ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, r * 0.03); ctx.strokeRect(bx, by, bw, bh);
  ctx.fillStyle = col; ctx.textBaseline = 'middle';
  const v = Math.max(0, val);
  if ((opts.dec ?? 0) > 0) {
    const iv = Math.floor(v), dv = Math.round((v - iv) * 10);
    ctx.textAlign = 'right'; ctx.font = `bold ${(bh * 0.82).toFixed(1)}px ${f}`;
    ctx.fillText(String(iv), cx + bw * 0.06, by + bh / 2);
    ctx.textAlign = 'left';  ctx.font = `bold ${(bh * 0.55).toFixed(1)}px ${f}`;
    ctx.fillText('.' + dv, cx + bw * 0.08, by + bh * 0.58);
  } else {
    ctx.textAlign = 'center'; ctx.font = `bold ${(bh * 0.72).toFixed(1)}px ${f}`;
    ctx.fillText(String(Math.round(v)), cx, by + bh / 2);
  }
}

/* Engine/Warning Display page. The warning + memo zones are shared; the engine zone is
   family-specific — Airbus EWD (drawECAM) vs Boeing EICAS (drawEICAS). */
function _ewdPage(ctx, box, style, engineZone, forcePage) {
  const { x, y, w, h } = box;
  const f   = _MONO;
  const col = {
    grn: _c(style, 'engaged'), amb: _c(style, 'managed'), red: '#ff3b3b',
    wht: _c(style, 'white'),   dim: 'rgba(200,215,225,0.35)', cyn: '#4dc5dc',
  };

  ctx.fillStyle = '#030609';
  ctx.fillRect(x, y, w, h);

  const page = forcePage ?? S.ecamPage ?? 'status';
  if (page === 'elec') { _ecamElec(ctx, x, y, w, h, f, col.grn, col.amb, col.dim, col.cyn); return; }
  if (page === 'hyd')  { _ecamHyd (ctx, x, y, w, h, f, col.grn, col.amb, col.dim, col.cyn); return; }
  if (page === 'fuel') { drawFuelPage(ctx, x, y, w, h, f, { grn: col.grn, amb: col.amb, dim: col.dim, cyn: col.cyn }); return; }

  /* ── STATUS / ENGINE page — the Airbus E/WD: the engines on top; below, the warning and caution
     messages on the left and the memos on the right ─────────────────────────────────── */
  const engH = h * 0.60, lowY = y + engH, lowH = h - engH, msgW = w * 0.58;
  engineZone   (ctx, x, w, h, y, engH, col, f);
  ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x, lowY); ctx.lineTo(x + w, lowY);
  ctx.moveTo(x + msgW, lowY + h * 0.02); ctx.lineTo(x + msgW, y + h - h * 0.02); ctx.stroke();
  _ecamWarnZone(ctx, x, msgW, h, lowY, lowH, f, col);
  _ecamMemoZone(ctx, x + msgW, w - msgW, h, lowY, f, col);
}

export function drawECAM (ctx, box, style) { _ewdPage(ctx, box, style, _engineZoneAirbus); }
export function drawEICAS(ctx, box, style) { _ewdPage(ctx, box, style, _engineZoneBoeing); }

/* Centre-panel split: upper E/WD always shows engines+warnings+memo; lower SD shows the
   systems synoptic (elec/hyd). Both use the canonical renderer so the engine display matches
   the forward ECAM exactly. */
function _engZone() { return S.aircraft?.manufacturer === 'boeing' ? _engineZoneBoeing : _engineZoneAirbus; }
export function drawECAMUpper(ctx, box, style) { _ewdPage(ctx, box, style, _engZone(), 'status'); }
export function drawECAMLower(ctx, box, style) { _ewdPage(ctx, box, style, _engZone(), SD_PAGES.includes(S.ecamPage) ? S.ecamPage : 'elec'); }

/** The lower ECAM's (SD) synoptic pages, in the order Tab and a click step through them. */
export const SD_PAGES = ['elec', 'hyd', 'fuel'];
export const nextSdPage = (page) => SD_PAGES[(SD_PAGES.indexOf(page) + 1) % SD_PAGES.length];

/* The warning and caution messages (core/alerts.js activeAlerts): red warnings first, then amber
   cautions, at memo size; when they don't fit, the last line says how many more there are. */
function _ecamWarnZone(ctx, x, w, h, top, zoneH, f, col) {
  const alerts = activeAlerts();
  const fs = h * 0.038, step = h * 0.052;
  const fit = Math.max(1, Math.floor((zoneH - h * 0.03) / step));
  const shown = alerts.length > fit ? alerts.slice(0, fit - 1) : alerts;
  ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  shown.forEach((a, i) => {
    ctx.font = `bold ${fs}px ${f}`; ctx.fillStyle = a.level === 'warning' ? col.red : col.amb;
    ctx.fillText(a.text, x + w * 0.05, top + h * 0.055 + i * step);
  });
  if (shown.length < alerts.length) {
    ctx.font = `${fs}px ${f}`; ctx.fillStyle = col.wht;
    ctx.fillText(`\u25BC ${alerts.length - shown.length} MORE`, x + w * 0.05, top + h * 0.055 + shown.length * step);
  }
}

/* Shared memo zone — gear / flaps / belts / lights. */
function _ecamMemoZone(ctx, x, w, h, memoY, f, col) {
  const flapsLabel = ['CLEAN', 'CONF 1', 'CONF 2', 'CONF 3'][Math.min(S.flaps ?? 0, 3)];
  const gearLabel  = S.gear ? 'DN' : 'UP';
  const memos = [
    { lbl: 'GEAR',       val: gearLabel,  col: S.gear ? col.grn : col.wht },
    { lbl: 'FLAPS',      val: flapsLabel, col: S.flaps > 0 ? col.amb : col.grn },
    { lbl: 'SEAT BELTS', val: 'ON',       col: col.wht },
    { lbl: 'LDG LTS',    val: 'ON',       col: col.wht },
  ];
  const memoFs = h * 0.038, mCols = 1, memoW = w / mCols;
  ctx.textBaseline = 'alphabetic';
  memos.forEach((m, i) => {
    const mx = x + (i % mCols) * memoW + memoW * 0.04;
    const my = memoY + h * 0.055 + Math.floor(i / mCols) * h * 0.052;
    ctx.font = `${memoFs}px ${f}`; ctx.fillStyle = col.dim; ctx.textAlign = 'left';
    ctx.fillText(m.lbl, mx, my);
    ctx.font = `bold ${memoFs}px ${f}`; ctx.fillStyle = m.col;
    ctx.fillText(m.val, mx + memoW * 0.55, my);
  });
}

/* Per-engine running values (shared scatter), given the single commanded N1. */
function _ewdEngineVals(eng, cmd) {
  const live  = cmd > 1;
  const i     = eng - 1, e = S.engines?.[i];                                              // the engine's own values (core/engine.js),
  const n1raw = live ? Math.max(0, engineReading(i, 'n1') ?? cmd) : cmd;                  //   as its gauges read them
  const core  = engineReading(i, 'core');
  const n2raw = core != null ? Math.max(0, core) : live ? Math.max(0, 48 + 0.55 * n1raw) : 0;
  const egtR  = e?.egt != null ? engineReading(i, 'egt') : 350 + Math.pow(Math.max(0, n1raw) / 100, 1.5) * 500;
  const ffR   = e?.ff  != null ? engineReading(i, 'ff')  : 200 + Math.pow(Math.max(0, n1raw) / 100, 2) * 3000;
  /* Per-quantity display lag — each parameter has its own inertia: FF responds first,
     then N2, N1 trails it, EGT (thermal mass) lags most. */
  return {
    live,
    n1:  smooth(`ewd.n1.${eng}`,  n1raw, 0.9),
    n2:  smooth(`ewd.n2.${eng}`,  n2raw, 0.6),
    egt: smooth(`ewd.egt.${eng}`, egtR,  1.3),
    ff:  Math.round(smooth(`ewd.ff.${eng}`, ffR, 0.3)),
  };
}

/* One engine's actual N1 (S.engines[i]), and whether it has failed: running but short of power */
const _engN1     = (i) => +(S.engines?.[i]?.n1 ?? S.n1 ?? S.enginePower * 80);
const _engFailed = (i) => { const e = S.engines?.[i]; return !!e && e.state === 'running' && engineAvailable(e) < 1; };
const _coreLabel = () => (S.aircraft?.engine?.spools ?? 2) >= 3 ? 'N3' : 'N2';   // the core spool's name

/* Airbus EWD engine zone — N1 hero gauge + EGT below, digital N2/FF, value boxed low. */
function _engineZoneAirbus(ctx, x, w, h, engY, engH, col, f) {
  const { grn, amb, red, dim } = col;
  const n    = S.aircraft?.engine?.count ?? 2;
  const engW = w / n;
  const r1   = Math.min(0.42 * engW, 0.17 * engH);
  const r2   = r1 * 0.64;

  for (let i = 0; i < n; i++) {
    const ex = x + engW * i, cx = ex + engW / 2, eng = i + 1;
    const { n1, n2, egt, ff } = _ewdEngineVals(eng, _engN1(i));
    const failed = _engFailed(i);

    ctx.font = `${h * 0.034}px ${f}`; ctx.fillStyle = failed ? amb : dim; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(failed ? `ENG ${eng} FAIL` : `ENG ${eng}`, cx, engY + engH * 0.06);

    _ewdGauge(ctx, cx, engY + engH * 0.30, r1, n1,
              { max: 110,  red: 104,             ticks: [0, 55, 110],   dec: 1 }, grn, amb, red, f);
    _ewdGauge(ctx, cx, engY + engH * 0.66, r2, egt,
              { max: 1000, amber: 850, red: 950, ticks: [0, 500, 1000], dec: 0 }, grn, amb, red, f);

    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = grn;
    ctx.font = `bold ${h * 0.038}px ${f}`;
    ctx.fillText(_coreLabel() + ' ' + n2.toFixed(1), cx, engY + engH * 0.86);
    ctx.fillText('FF ' + ff,            cx, engY + engH * 0.95);

    if (i < n - 1) {
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath();
      ctx.moveTo(ex + engW, engY + h * 0.02);
      ctx.lineTo(ex + engW, engY + engH - h * 0.02);
      ctx.stroke();
    }
  }
}

/* Boeing EICAS engine zone — round gauges with the digital value in the CENTRE of the
   dial, a white pointer, and a green commanded-N1 bug on the rim (the Boeing tell). */
function _engineZoneBoeing(ctx, x, w, h, engY, engH, col, f) {
  const { wht, grn, amb, red, dim } = col;
  const n    = S.aircraft?.engine?.count ?? 2;
  const engW = w / n;
  const r1   = Math.min(0.44 * engW, 0.19 * engH);
  const r2   = r1 * 0.62;

  for (let i = 0; i < n; i++) {
    const ex = x + engW * i, cx = ex + engW / 2, eng = i + 1;
    const cmd = _engN1(i);
    const { live, n1, n2, egt, ff } = _ewdEngineVals(eng, cmd);

    _eicasGauge(ctx, cx, engY + engH * 0.30, r1, n1, live ? cmd : null,
                { max: 110,  amber: 100, red: 104, ticks: [0, 20, 40, 60, 80, 100], dec: 1, lbl: 'N1' },  wht, grn, amb, red, f);
    if (_engFailed(i)) {                                   // EICAS: ENG FAIL in amber, in the open bottom of the N1 dial
      ctx.font = `bold ${h * 0.030}px ${f}`; ctx.fillStyle = amb; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('ENG FAIL', cx, engY + engH * 0.30 + r1 * 0.72);
    }
    _eicasGauge(ctx, cx, engY + engH * 0.70, r2, egt, null,
                { max: 1000, amber: 850, red: 950, ticks: [0, 500, 1000],           dec: 0, lbl: 'EGT' }, wht, grn, amb, red, f);

    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = wht;
    ctx.font = `bold ${h * 0.036}px ${f}`;
    ctx.fillText(_coreLabel() + ' ' + n2.toFixed(1), cx, engY + engH * 0.90);
    ctx.fillText('FF ' + ff,            cx, engY + engH * 0.985);

    if (i < n - 1) {
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.beginPath();
      ctx.moveTo(ex + engW, engY + h * 0.02);
      ctx.lineTo(ex + engW, engY + engH - h * 0.02);
      ctx.stroke();
    }
  }
}

/* Boeing round engine gauge: white scale arc + ticks, amber/red bands near the top, a
   green commanded-value bug on the rim (if cmd given), a white pointer, and the digital
   value boxed in the CENTRE of the dial. opts: { max, amber, red, ticks, dec, lbl }. */
function _eicasGauge(ctx, cx, cy, r, val, cmd, opts, wht, grn, amb, red, f) {
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25, sweep = a1 - a0;
  const ang = v => a0 + Math.max(0, Math.min(1, v / opts.max)) * sweep;
  const P = (a, rr) => [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr];

  ctx.lineCap = 'butt';
  ctx.strokeStyle = 'rgba(232,237,242,0.5)'; ctx.lineWidth = Math.max(1.2, r * 0.055);   // scale arc
  ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.stroke();

  if (opts.amber != null) {                                                              // amber caution band
    ctx.strokeStyle = amb; ctx.lineWidth = Math.max(1.2, r * 0.055);
    ctx.beginPath(); ctx.arc(cx, cy, r, ang(opts.amber), ang(opts.red ?? opts.max)); ctx.stroke();
  }
  if (opts.red != null) {                                                                // red band past redline
    ctx.strokeStyle = red; ctx.lineWidth = Math.max(1.2, r * 0.055);
    ctx.beginPath(); ctx.arc(cx, cy, r, ang(opts.red), a1); ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(232,237,242,0.6)'; ctx.lineWidth = Math.max(1, r * 0.03);      // ticks
  for (const g of (opts.ticks ?? [0, opts.max / 2, opts.max])) {
    const a = ang(g), p0 = P(a, r - r * 0.15), p1 = P(a, r);
    ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
  }

  if (cmd != null) {                                                                     // commanded-N1 bug
    const a = ang(cmd), tip = P(a, r), o1 = P(a + 0.05, r + r * 0.17), o2 = P(a - 0.05, r + r * 0.17);
    ctx.fillStyle = grn;
    ctx.beginPath(); ctx.moveTo(tip[0], tip[1]); ctx.lineTo(o1[0], o1[1]); ctx.lineTo(o2[0], o2[1]); ctx.closePath(); ctx.fill();
  }

  const over = opts.red != null && val >= opts.red;                                      // white pointer
  const na = ang(val), pt0 = P(na, r * 0.30), pt1 = P(na, r - r * 0.06);
  ctx.strokeStyle = over ? red : wht; ctx.lineWidth = Math.max(1.4, r * 0.05); ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(pt0[0], pt0[1]); ctx.lineTo(pt1[0], pt1[1]); ctx.stroke();
  ctx.lineCap = 'butt';

  const bw = r * 1.3, bh = r * 0.52, bx = cx - bw / 2, by = cy - bh * 0.2;               // centred digital box
  ctx.strokeStyle = 'rgba(232,237,242,0.7)'; ctx.lineWidth = Math.max(1, r * 0.035);
  ctx.fillStyle = '#030609'; ctx.fillRect(bx, by, bw, bh); ctx.strokeRect(bx, by, bw, bh);
  ctx.fillStyle = over ? red : wht; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `bold ${(bh * 0.74).toFixed(1)}px ${f}`;
  ctx.fillText((opts.dec ?? 0) > 0 ? Math.max(0, val).toFixed(1) : String(Math.round(Math.max(0, val))), cx, by + bh / 2);

  if (opts.lbl) {                                                                        // label above the dial
    ctx.fillStyle = 'rgba(200,215,225,0.5)'; ctx.font = `${(r * 0.32).toFixed(1)}px ${f}`;
    ctx.fillText(opts.lbl, cx, cy - r - r * 0.20);
  }
}

/* ── ECAM ELEC synoptic ─────────────────────────────────────── */
/* The ELEC page — drawn from the aircraft's electrical layout (core/electrical.js) and its solution
   S.elec, so it shows the generators and buses the aircraft has. Rows, top to bottom: shared sources
   (APU GEN, EXT …) → the engine generators above their main bus → the tie line → the main AC buses →
   the other buses by depth below the mains → the battery bus with the batteries. A bus sits under the
   buses that feed it; an element's `pos: [x, y]` (fractions of the page) overrides. Lines and labels
   are green where power flows (fedBy), a bus label amber when it is unpowered. */
/** The ELEC page for any display: colours { grn, amb, dim, cyn }. */
export function drawElecPage(ctx, x, y, w, h, f, { grn, amb, dim, cyn }) { _ecamElec(ctx, x, y, w, h, f, grn, amb, dim, cyn); }

function _ecamElec(ctx, x, y, w, h, f, grn, amb, dim, cyn) {
  ctx.font = `bold ${h * 0.055}px ${f}`; ctx.fillStyle = cyn; ctx.textAlign = 'center';
  ctx.fillText('ELEC', x + w / 2, y + h * 0.06);

  const L    = electricalLayout();
  const E    = S.elec ?? solveElectrical(L);
  const src  = Object.fromEntries(L.sources.map(s => [s.id, s]));
  const bus  = Object.fromEntries(L.buses.map(b => [b.id, b]));
  const on   = (id) => !!E.sources?.[id]?.on;
  const pow  = (id) => !!E.buses?.[id]?.powered;
  const fed  = (id) => E.buses?.[id]?.fedBy ?? null;
  const px   = (fx) => x + w * fx, py = (fy) => y + h * fy;
  const pos  = {};                                       // id → [fx, fy]

  /* The rows */
  const mains   = L.buses.filter(b => b.role === 'main');
  const batBus  = L.buses.find(b => b.role === 'battery');
  const homeOf  = (sid) => mains.find(m => (m.feeds ?? [])[0] === sid);          // a generator's own bus
  const feedsMain = (sid) => mains.some(m => (m.feeds ?? []).includes(sid));
  const engGens = L.sources.filter(s => s.type === 'gen' && homeOf(s.id));
  const shared  = L.sources.filter(s => (s.type === 'gen' || s.type === 'ext') && !homeOf(s.id) && feedsMain(s.id));
  const sharedW = {};
  const bats    = L.sources.filter(s => s.type === 'bat');
  const others  = L.sources.filter(s => s.type !== 'bat' && !homeOf(s.id) && !feedsMain(s.id));   // backup generators, the RAT
  const targetsOf = (sid) => L.buses.filter(b => b.role !== 'main' && (b.feeds ?? []).includes(sid));
  mains.forEach((m, i) => { pos[m.id] = [(i + 1) / (mains.length + 1), 0.36]; });             // evenly across the page
  engGens.forEach(g => { pos[g.id] = [pos[homeOf(g.id).id][0], 0.23]; });
  /* Shared sources (APU GEN, EXT …) go into the gaps between the main buses — clear of the generators */
  const gx = mains.length > 1 ? mains.map(m => pos[m.id][0]) : [0.2, 0.8];
  const gaps = gx.slice(1).map((xr, i) => [gx[i], xr]);
  shared.forEach((s, i) => {
    const g = gaps[Math.min(gaps.length - 1, Math.floor(i * gaps.length / shared.length))];
    const inGap = shared.filter((_, j) => gaps[Math.min(gaps.length - 1, Math.floor(j * gaps.length / shared.length))] === g);
    const k = inGap.indexOf(s);
    pos[s.id] = [g[0] + (g[1] - g[0]) * (k + 1) / (inGap.length + 1), 0.13];
    sharedW[s.id] = Math.min(0.12, (g[1] - g[0]) / (inGap.length + 1) - 0.012);   // narrower when a gap is crowded
  });

  /* The other buses: depth below the mains (longest feed path), under the buses that feed them */
  const rest  = L.buses.filter(b => b.role !== 'main' && b.role !== 'battery');
  const depth = {};
  const dOf   = (id, seen = new Set()) => {
    if (bus[id]?.role === 'main') return 0;
    if (depth[id] != null) return depth[id];
    if (seen.has(id)) return 1;
    seen.add(id);
    const ds = (bus[id]?.feeds ?? []).filter(fd => bus[fd] && bus[fd].role !== 'battery').map(fd => dOf(fd, seen));
    return (depth[id] = 1 + (ds.length ? Math.max(...ds) : 0));
  };
  rest.forEach(b => dOf(b.id));
  const maxD = Math.max(0, ...rest.map(b => depth[b.id]));
  for (let d = 1; d <= maxD; d++) {
    const row = rest.filter(b => depth[b.id] === d).map(b => {
      const ups = (b.feeds ?? []).filter(fd => pos[fd] && bus[fd]);
      return { b, fx: ups.length ? ups.reduce((a, fd) => a + pos[fd][0], 0) / ups.length : 0.5 };
    }).sort((p, q) => p.fx - q.fx);
    for (let i = 1; i < row.length; i++) row[i].fx = Math.max(row[i].fx, row[i - 1].fx + 0.22);   // keep them apart
    const over = row.length ? row[row.length - 1].fx - 0.88 : 0;
    row.forEach(r => { pos[r.b.id] = [Math.max(0.12, r.fx - Math.max(0, over)), 0.36 + 0.15 * d]; });
  }
  const yBat = Math.max(0.66, 0.36 + 0.15 * (maxD + 1));
  if (batBus) pos[batBus.id] = [0.5, yBat];
  bats.forEach((s, i) => { pos[s.id] = [0.5 + (i - (bats.length - 1) / 2) * 0.26, yBat + 0.09]; });
  /* Backup generators, the RAT: under the first bus they feed, side by side (hints in the data win below) */
  others.forEach(s => {
    const t = targetsOf(s.id)[0];
    const sib = others.filter(o => targetsOf(o.id)[0] === t);
    const k = sib.indexOf(s);
    pos[s.id] = t && pos[t.id] ? [pos[t.id][0] + (k - (sib.length - 1) / 2) * 0.16, pos[t.id][1] + 0.08] : [0.5, 0.9];
  });
  for (const el of [...L.sources, ...L.buses]) if (el.pos) pos[el.id] = el.pos;   // the data's hints win

  /* Drawing helpers */
  const line = (a, b, live, lw = 1.5) => {
    ctx.strokeStyle = live ? grn : dim; ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(px(a[0]), py(a[1])); ctx.lineTo(px(b[0]), py(b[1])); ctx.stroke();
  };
  const box = (id, label, live, bw = 0.12, bh = 0.045, sub = []) => {
    const [fx, fy] = pos[id];
    ctx.strokeStyle = live ? grn : dim; ctx.lineWidth = 1.5;
    ctx.strokeRect(px(fx - bw / 2), py(fy - bh / 2), w * bw, h * bh);
    ctx.font = `${h * 0.028}px ${f}`; ctx.fillStyle = live ? grn : dim; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, px(fx), py(fy - (sub.length ? bh * 0.18 : 0)));
    sub.forEach((t, k) => ctx.fillText(t, px(fx), py(fy + bh * 0.22 + k * 0.028)));
    ctx.textBaseline = 'alphabetic';
  };
  const labels = [];                                     // bus labels — painted last, on a dark backing
  const bar = (id, half) => {
    const [fx, fy] = pos[id], live = pow(id);
    ctx.strokeStyle = live ? grn : dim; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(px(fx - half), py(fy)); ctx.lineTo(px(fx + half), py(fy)); ctx.stroke();
    labels.push({ text: bus[id].label ?? id, fx, fy: fy - 0.018, col: live ? grn : amb });
  };

  /* Generators → their bus; shared sources → the tie line → the mains */
  const yTie = 0.30;
  engGens.forEach(g => line([pos[g.id][0], pos[g.id][1] + 0.022], [pos[g.id][0], pos[homeOf(g.id).id][1]], fed(homeOf(g.id).id) === g.id));
  if (mains.length) {
    const viaTie = (m) => { const fb = fed(m.id); return !!fb && (shared.some(s => s.id === fb) || !!bus[fb]); };
    const tieLive = mains.some(viaTie);
    if (mains.length > 1 || shared.length) line([pos[mains[0].id][0], yTie], [pos[mains[mains.length - 1].id][0], yTie], tieLive);
    shared.forEach(s => line([pos[s.id][0], pos[s.id][1] + 0.022], [pos[s.id][0], yTie], on(s.id) && mains.some(m => fed(m.id) === s.id)));
    mains.forEach(m => line([pos[m.id][0], yTie], [pos[m.id][0], pos[m.id][1]], viaTie(m)));
  }

  /* Bus → bus: TR (AC → DC), INV (DC → AC), or a plain contactor — the normal path (the first bus
     among the feeds) and the one in use (fedBy); an unused backup path stays hidden. A line that
     skips a row is set off sideways, so it doesn't run over the bus between */
  for (const b of L.buses) for (const fd of (b.feeds ?? []).filter(fd => bus[fd])) {
    if (!pos[fd] || !pos[b.id]) continue;
    const live = fed(b.id) === fd;
    if (!live && (b.feeds ?? []).find(f => bus[f]) !== fd) continue;
    const skip = Math.abs(pos[fd][1] - pos[b.id][1]) > 0.2 ? 0.06 : 0;
    const a0 = [pos[fd][0] + skip, pos[fd][1]], a1 = [pos[b.id][0] + skip, pos[b.id][1]];
    line(a0, a1, live, 1.2);
    const kind = bus[fd].type === 'ac' && b.type === 'dc' ? 'TR' : bus[fd].type === 'dc' && b.type === 'ac' ? 'INV' : '';
    if (kind) {
      ctx.font = `${h * 0.022}px ${f}`; ctx.fillStyle = live ? grn : dim; ctx.textAlign = 'left';
      ctx.fillText(kind, px(a0[0] + (a1[0] - a0[0]) * 0.55) + w * 0.012, py(a0[1] + (a1[1] - a0[1]) * 0.55));
    }
  }
  /* Sources → the other buses they feed (batteries, backup generators, the RAT; the APU and ground
     power to a ground-service bus) — green where that bus is fed by them */
  for (const s of [...shared, ...bats, ...others]) for (const t of targetsOf(s.id)) {
    if (!pos[s.id] || !pos[t.id]) continue;
    const live = fed(t.id) === s.id;
    if (!live && s.type !== 'bat' && (t.feeds ?? [])[0] !== s.id) continue;   // its normal path or the one in use; a battery is always wired
    line(pos[s.id], pos[t.id], live, 1.2);
  }

  /* Buses, sources, batteries on top */
  const half = Math.min(0.13, 0.36 / (mains.length + 1));
  mains.forEach(m => bar(m.id, half));
  rest.forEach(b => bar(b.id, 0.08));
  if (batBus) bar(batBus.id, 0.10);
  engGens.forEach(s => box(s.id, s.label ?? s.id, on(s.id)));
  shared.forEach(s => box(s.id, s.label ?? s.id, on(s.id), sharedW[s.id]));
  others.forEach(s => box(s.id, s.label ?? s.id, on(s.id)));
  ctx.font = `${h * 0.030}px ${f}`; ctx.textAlign = 'center';
  for (const l of labels) {
    const tw = ctx.measureText(l.text).width;
    ctx.fillStyle = 'rgba(2,4,6,0.92)';
    ctx.fillRect(px(l.fx) - tw / 2 - 3, py(l.fy) - h * 0.026, tw + 6, h * 0.032);
    ctx.fillStyle = l.col; ctx.fillText(l.text, px(l.fx), py(l.fy));
  }
  bats.forEach(s => {
    const pct = Math.round(elecCharge(s.id)), v = (20 + pct / 100 * 8.5).toFixed(1);
    const live = on(s.id);
    box(s.id, s.label ?? s.id, live, 0.16, 0.07, [`${v}V  ${pct}%`]);
  });
}

/* ── ECAM HYD synoptic ──────────────────────────────────────── */
function _ecamHyd(ctx, x, y, w, h, f, grn, amb, dim, cyn) {
  drawHydPage(ctx, x, y, w, h, f, { grn, amb, dim, cyn });
}

/* ════════════════════════════════════════════════════════════
   FUEL PAGE — drawn from the aircraft's fuel layout (core/fuel-system.js fuelView): the fuel on
   board; the engines, each with the tank feeding it (amber SUCT when no pump does); the feed line
   with its crossfeed valve(s) (in line when open, across when closed); the tanks with their quantity
   and a fill bar; the pumps under their tank — green running, dim off, amber LO PR (on, no power),
   white the tank empty. Display-only: kg, no starvation (issues.md "Airliner fuel system").
   ════════════════════════════════════════════════════════════ */
export function drawFuelPage(ctx, x, y, w, h, f, { grn, amb, dim, cyn }) {
  const v = fuelView();
  ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.font = `bold ${h * 0.055}px ${f}`; ctx.fillStyle = cyn;
  ctx.fillText('FUEL', x + w / 2, y + h * 0.06);
  if (!v) {
    ctx.font = `${h * 0.04}px ${f}`; ctx.fillStyle = dim;
    ctx.fillText('NO FUEL SYSTEM', x + w / 2, y + h * 0.5);
    return;
  }
  const white = '#e8e8e8';
  ctx.font = `${h * 0.032}px ${f}`; ctx.textAlign = 'right'; ctx.fillStyle = white;
  ctx.fillText('FOB', x + w * 0.80, y + h * 0.06);
  ctx.font = `bold ${h * 0.040}px ${f}`; ctx.fillStyle = grn;
  ctx.fillText(`${Math.round(v.fob)}`, x + w * 0.93, y + h * 0.06);
  ctx.font = `${h * 0.026}px ${f}`; ctx.fillStyle = cyn;
  ctx.fillText('KG', x + w * 0.985, y + h * 0.06);

  /* Engines, spread over their side: the left ones over the left half, the right ones over the right */
  const engY = y + h * 0.15, lineY = y + h * 0.30;
  const bySide = (side) => v.engines.filter(e => e.side === side);
  const spread = (list, x0, x1) => list.map((e, i) => ({ ...e, ex: x0 + (x1 - x0) * (i + 1) / (list.length + 1) }));
  const engs = [...spread(bySide('left'), x + w * 0.05, x + w * 0.47), ...spread(bySide('right'), x + w * 0.53, x + w * 0.95)];
  const tankLabel = Object.fromEntries(v.tanks.map(t => [t.id, t.label]));
  ctx.textAlign = 'center';
  for (const e of engs) {
    ctx.font = `bold ${h * 0.032}px ${f}`; ctx.fillStyle = white;
    ctx.fillText(e.eng.replace('eng', 'ENG '), e.ex, engY);
    ctx.font = `${h * 0.026}px ${f}`;
    ctx.fillStyle = e.suction ? amb : grn;
    ctx.fillText(e.suction ? 'SUCT' : e.feeds.map(id => tankLabel[id] ?? id).join('+') || '—', e.ex, engY + h * 0.04);
    ctx.strokeStyle = e.feeds.length ? grn : dim; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(e.ex, engY + h * 0.055); ctx.lineTo(e.ex, lineY); ctx.stroke();
  }

  /* The feed line, split by the crossfeed valve(s) in the middle — side by side when there are several */
  const xfs = v.valves.filter(vv => vv.type === 'crossfeed');
  const r = h * 0.025, pitch = w * 0.16;
  const vx = xfs.map((_, i) => x + w / 2 + (i - (xfs.length - 1) / 2) * pitch);
  const stops = [x + w * 0.08, ...vx.flatMap(c => [c - r, c + r]), x + w * 0.92];
  ctx.strokeStyle = grn; ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < stops.length; i += 2) { ctx.moveTo(stops[i], lineY); ctx.lineTo(stops[i + 1], lineY); }
  ctx.stroke();
  xfs.forEach((xf, i) => {
    const cx = vx[i];
    ctx.strokeStyle = xf.open ? grn : white; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, lineY, r, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    if (xf.open) { ctx.moveTo(cx - r, lineY); ctx.lineTo(cx + r, lineY); }
    else         { ctx.moveTo(cx, lineY - r); ctx.lineTo(cx, lineY + r); }
    ctx.stroke();
    ctx.font = `${h * 0.024}px ${f}`; ctx.fillStyle = xf.open ? grn : white;
    ctx.fillText(xf.label, cx, lineY - r - h * 0.012);
  });

  /* Tanks, in layout order across the page; their pumps beneath */
  const n = v.tanks.length, top = y + h * 0.40, boxH = h * 0.24, gap = w * 0.03;
  const boxW = (w * 0.9 - gap * (n - 1)) / n;
  const stateCol = { run: grn, off: dim, fault: amb, empty: white };
  v.tanks.forEach((t, i) => {
    const bx = x + w * 0.05 + i * (boxW + gap), mid = bx + boxW / 2;
    const frac = t.capacityKg > 0 ? Math.max(0, Math.min(1, t.kg / t.capacityKg)) : 0;
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1;
    ctx.strokeRect(bx, top, boxW, boxH);
    ctx.fillStyle = 'rgba(93,212,126,0.18)';
    ctx.fillRect(bx + 1, top + boxH * (1 - frac), boxW - 2, boxH * frac);
    ctx.font = `bold ${h * 0.042}px ${f}`; ctx.fillStyle = grn;
    ctx.fillText(`${Math.round(t.kg)}`, mid, top + boxH * 0.55);
    ctx.font = `${h * 0.030}px ${f}`; ctx.fillStyle = white;
    ctx.fillText(t.label, mid, top + boxH + h * 0.04);
    v.pumps.filter(p => p.tank === t.id).forEach((p, k) => {
      ctx.font = `${h * 0.026}px ${f}`; ctx.fillStyle = stateCol[p.state];
      ctx.fillText(p.state === 'fault' ? `${p.label} LO PR` : p.label, mid, top + boxH + h * (0.085 + 0.038 * k));
    });
  });
}

/* ════════════════════════════════════════════════════════════
   HYD PAGE — drawn from the aircraft's hydraulic layout (core/hydraulics.js hydView): a column
   per system — its pressure bar (amber below 5/6 of nominal), the pressure, the name — and under
   it its pumps: green running, white standing by in AUTO, amber switched on but not delivering,
   dim off. One drawer for every display (the glass cockpit's lower ECAM and right screen).
   ════════════════════════════════════════════════════════════ */
const _HYD_COL = { green: '#5dd47e', blue: '#4dc5dc', yellow: '#ffb74d' };   // Airbus systems by colour; others white
export function drawHydPage(ctx, x, y, w, h, f, { grn, amb, dim, cyn }) {
  ctx.font = `bold ${h * 0.055}px ${f}`; ctx.fillStyle = cyn; ctx.textAlign = 'center';
  ctx.fillText('HYD', x + w / 2, y + h * 0.06);

  const systems = hydView();
  const n       = systems.length;
  const barTop  = y + h * 0.13;
  const barBot  = y + h * 0.60;
  const barH    = barBot - barTop;
  const barW    = Math.min(w * 0.10, w * 0.5 / Math.max(1, n));
  const colX    = (i) => x + w * (n > 1 ? 0.2 + 0.6 * i / (n - 1) : 0.5);
  const nomFrac = 5 / 6;                                       // the amber threshold, as a share of nominal

  /* The threshold — dashed, labelled with the first system's value */
  const thrY = barTop + barH * (1 - nomFrac);
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(x + w * 0.08, thrY); ctx.lineTo(x + w * 0.92, thrY); ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = `${h * 0.028}px ${f}`; ctx.fillStyle = dim; ctx.textAlign = 'left';
  if (n) ctx.fillText(String(Math.round(systems[0].nominal * nomFrac)), x + w * 0.02, thrY + h * 0.014);

  const stateCol = { run: grn, avail: '#e8e8e8', fault: amb, off: dim };
  systems.forEach((sys, i) => {
    const bx  = colX(i);
    const col = _HYD_COL[sys.id] ?? '#e8e8e8';
    const fillH = barH * Math.min(1, sys.psi / sys.nominal);

    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(bx - barW / 2, barTop, barW, barH);
    ctx.fillStyle = sys.lo ? amb : col;
    ctx.fillRect(bx - barW / 2, barBot - fillH, barW, fillH);

    ctx.textAlign = 'center';
    ctx.font = `bold ${h * 0.040}px ${f}`; ctx.fillStyle = sys.lo ? amb : col;
    ctx.fillText(Math.round(sys.psi), bx, barBot + h * 0.055);
    ctx.font = `${h * 0.032}px ${f}`; ctx.fillStyle = col;
    ctx.fillText(sys.label, bx, barBot + h * 0.095);

    /* Its pumps, one per line */
    ctx.font = `${h * 0.026}px ${f}`;
    sys.pumps.forEach((p, k) => {
      ctx.fillStyle = stateCol[p.state];
      ctx.fillText(p.label, bx, barBot + h * (0.145 + 0.04 * k));
    });
  });
}
