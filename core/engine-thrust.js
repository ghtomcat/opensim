/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/engine-thrust.js
   A turbofan's maximum thrust for the moment — from its engine file
   (engines/<model>.json, merged by core/engine-catalog.js into the
   aircraft's `engineSpec`). The physics, the TAC, the trim and the fuel
   flow read it; the lever / N1 share is applied by the reader.

   Two thrust models, chosen by the engine file's `thrust.model`:

   "density" (engines/generic-turbofan.json — every engine without its own
   file): performance.thrustMax shared by the engines × ρ/ρ₀. The sim's
   behaviour before the catalogue; no flat rating, no lapse with speed.

   "bartel-young+poll-schumann" (an engine with sourced values):
     · below Mach 0.2 — the takeoff run — Bartel & Young's takeoff thrust
       (2007; Schulz 2007, HAW Hamburg diploma thesis, eq. 2.8): the static
       takeoff thrust × a lapse in Mach and the pressure ratio, from the
       bypass ratio. Valid to M 0.4, within 1 % for two-shaft turbofans.
     · above Mach 0.4 — Poll & Schumann 2024 (Aeronautical Journal 128,
       doi 10.1017/aer.2024.92, §6–9): the thrust from the turbine entry
       temperature (TET), the Mach and the air, through the aircraft's
       design-optimum values (M_DO, (C_T)_DO, S_ref — its Tables 1–2).
       Valid above M 0.2. TR_EC from its eq. 42 — built from the certified
       static thrust and the bypass ratio, so the two models meet within
       ~3 % between M 0.2 and 0.4 (the Table 1 value, from eq. 45, would
       leave a 20 % step at M 0.4 for the 777).
     · between M 0.2 and 0.4: blended (smoothstep).
   The flat rating (both models): below the flat-rating temperature (the
   TCDS's, sea level; ISA + the same deviation aloft) the engine gives the
   thrust it gives at that temperature — the control lowers the TET; above
   it the TET is at its limit and the thrust falls (Poll & Schumann §7).
   Bartel & Young carry no temperature: their lapse × Poll & Schumann's
   temperature factor (h₄ at the actual over h₄ at the flat-rating
   temperature, the same Mach).
   The lever at full = the takeoff rating's TET at every speed; the climb
   and cruise ratings (TET × 0.92 / 0.88, eqs. 35–36) and their detents
   are a later step (issues.md, the engine catalogue).
   ═══════════════════════════════════════════════════════════════ */

import { S } from './state.js';
import { densityRatio, pressureRatio, oatC } from './airdata.js';

const GAMMA = 1.4, P_SL = 101325, T_SL = 288.15, K0 = 273.15;
const BLEND_LO = 0.2, BLEND_HI = 0.4;

/** The merged engine spec of an aircraft (core/engine-catalog.js), else its own engine block */
export const engineSpec = (ac = S.aircraft) => ac?.engineSpec ?? ac?.engine ?? {};

const _count = (ac) => Math.max(1, engineSpec(ac).count ?? ac?.engine?.count ?? 1);

/** The rated (static, sea-level, takeoff) thrust of one engine, N — the engine file's, else thrustMax shared */
export function ratedThrustN(ac = S.aircraft) {
  const t = engineSpec(ac).thrust;
  if (t?.takeoffN) return t.takeoffN;
  return (ac?.performance?.thrustMax ?? 1800) / _count(ac);
}

/* ── Bartel & Young: F/F_TO at a Mach and a pressure ratio (Schulz 2007, eq. 2.8) ──
   G, the gas generator function: B&Y's own values — 0.8 at a bypass ratio of 4, 1.1 at 8 (Schulz 2007,
   p. 40) — linear between, held outside. */
export function bartelYoungLapse(mach, delta, bpr) {
  const G = Math.max(0.8, Math.min(1.1, 0.8 + (bpr - 4) * 0.075));
  const d = delta;
  const A = -0.4327 * d * d + 1.3855 * d + 0.0472;
  const X =  0.1377 * d * d - 0.4374 * d + 1.3003;
  const Z =  0.9106 * d * d - 1.7736 * d + 1.8697;
  return A - 0.377 * (1 + bpr) / Math.sqrt((1 + 0.82 * bpr) * G) * Z * d * mach
           + (0.23 + 0.19 * Math.sqrt(bpr)) * X * d * mach * mach;
}

/* ── Poll & Schumann ── */
const _mEC = (bpr) => 0.515 + 0.042 * bpr - 0.0016 * bpr * bpr;                       // eq. 31
const _h2  = (M, mDO) => ((1 + 0.55 * M) / (1 + 0.55 * mDO)) * (mDO / M) ** 2;          // eq. 29: (C_T)ηB / (C_T)DO

/** TR_EC from eq. 42 — the certified static thrust (n · F₀₀) and the bypass ratio set the thrust at M 0.4 (eq. 37) */
export function trEC({ bpr, tetMaxK, nF00, mDO, ctDO, sRef }) {
  const mEC = _mEC(bpr);
  const ctRatio04 = 8.66 * (0.825 - 0.018 * bpr) * (nF00 / (P_SL * sRef * ctDO));           // eq. 38
  const h4at04 = 0.1311 * ((1 + 0.55 * mDO) / (mDO * mDO)) * ctRatio04;                      // eq. 40
  return (1.615 / (1 + 0.667 * h4at04)) * (tetMaxK / T_SL) / (0.915 + 0.424 * mEC - 0.530 * mEC * mEC);   // eq. 42
}

/** The throttle parameter T_R (eq. 32) and h₄ = C_T/(C_T)ηB (eq. 33) */
const _tR = (tetK, tAmbK, M, mEC, trec) => (1 / trec) * (tetK / tAmbK) / ((1 - 0.53 * (M - mEC) ** 2) * (1 + 0.2 * M * M));
const _h4 = (tR) => 1 + 2.5 * (tR - 1);

/** Total net thrust of the aircraft's engines, N (eqs. 29, 32, 33, 46) */
function _pollSchumannTotal(M, pAmb, tAmbK, p) {
  const tR = _tR(p.tetMaxK, tAmbK, M, p.mEC, p.trec);
  const cT = p.ctDO * _h2(M, p.mDO) * _h4(tR);
  return cT * (GAMMA / 2) * pAmb * M * M * p.sRef;
}

/* The engine's parameters for the two models, from the spec and the aircraft's installation — null when incomplete */
function _params(ac) {
  const sp = engineSpec(ac), t = sp.thrust, inst = sp.installation;
  if (t?.model !== 'bartel-young+poll-schumann' || !inst) return null;
  const n = _count(ac), bpr = t.bypassRatio;
  const p = { n, bpr, tetMaxK: t.tetMaxK, f00: t.takeoffN, flatC: t.flatRatedC ?? 15,
              mDO: inst.mDO, ctDO: inst.ctDO, sRef: inst.sRefM2, mEC: _mEC(bpr) };
  p.trec = trEC({ ...p, nF00: n * p.f00 });
  return p;
}

/**
 * The maximum thrust of one engine now, N — at full lever (the takeoff rating).
 *   cond: { altFt, mach, oatC } — defaults from S (the pressure and temperature from core/airdata.js)
 */
export function maxThrustN(ac = S.aircraft, cond = {}) {
  const altFt = cond.altFt ?? S.alt ?? 0;
  const p = _params(ac);
  if (!p) return ratedThrustN(ac) * densityRatio(altFt);                              // "density" — today's model

  const M      = Math.max(0, cond.mach ?? 0);
  const delta  = cond.delta ?? pressureRatio(altFt);
  const tAmbK  = (cond.oatC ?? oatC(altFt)) + K0;
  const isaK   = (altFt * 0.3048 < 11000 ? T_SL - 0.0065 * altFt * 0.3048 : 216.65);
  const flatK  = isaK + (p.flatC - 15);                                                // the flat rating, ISA + the same deviation aloft
  const tEffK  = Math.max(tAmbK, flatK);                                               // below it: the thrust of the flat-rating temperature

  let fBY = 0, fPS = 0;
  if (M < BLEND_HI) {
    const hot = _h4(_tR(p.tetMaxK, tEffK, M, p.mEC, p.trec)) / _h4(_tR(p.tetMaxK, flatK, M, p.mEC, p.trec));
    fBY = p.f00 * bartelYoungLapse(M, delta, p.bpr) * hot;
  }
  if (M > BLEND_LO) fPS = _pollSchumannTotal(M, delta * P_SL, tEffK, p) / p.n;
  if (M <= BLEND_LO) return Math.max(0, fBY);
  if (M >= BLEND_HI) return Math.max(0, fPS);
  const x = (M - BLEND_LO) / (BLEND_HI - BLEND_LO), w = x * x * (3 - 2 * x);
  return Math.max(0, (1 - w) * fBY + w * fPS);
}
