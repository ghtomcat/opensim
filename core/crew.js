/* ═══════════════════════════════════════════════════════════════
   OpenSim — core/crew.js
   All voice output: PF, PM, ATC, GPWS.
   Data-driven from aircraft.json + mission.json via S.aircraft / S.mission.
   ═══════════════════════════════════════════════════════════════ */

import { S, setState } from './state.js';
import { command } from './commands.js';
import { radioSpeech } from './callsign.js';
import { avionicsPowered } from './electrical.js';
import { playThroughChain, createRadioChain } from './radio.js';
import { getEngineBleedNode } from './sound.js';
import { audioContext, audioOutput, audioElement, speak, cancelSpeech } from './audio.js';
import { TRIGGER, ROCKET_EVENT, assertCovers, warnUnknown } from './vocab.js';
import { elevM as terrainElevM } from './elevation.js';
import { takeoffSpeeds } from './takeoff-perf.js';   // EGPWS look-ahead (3b) — same tile cache as the ND and the outside view

/* ── Voice handles ── */
let _pfVoice        = null;
let _pmVoice        = null;
let _atcVoice       = null;
let _narratorVoice  = null;   // deep cinematic narrator
let _narrator2Voice = null;   // second narrator (female)
let _crewLang = null;   // e.g. 'ru-RU' — null = browser default

/* ── State ── */
const _atcFired       = new Set();  // indices of fired ATC clearances
const _atcEndedAt     = {};         // idx → S.time when that clearance's audio ended
let _briefFired       = false;
let _briefLock        = false;
let _checklistLock    = false;
let _prevFlaps        = 0;
let _prevGear         = false;
let _prevSpd          = 0;
let _prevWow          = false;
let _prevComPowered   = false;
let _radioAtmosphere  = null;   // active radio chain while ATC speaks (TTS path)
const _pmFired        = new Set();   // altitude callout thresholds already fired
const _gpwsFired      = new Set();   // GPWS callout altitudes already fired
const _takeoffFired   = new Set();   // takeoff speed callouts already fired
/* Terrain GPWS (brick 3a) — radio-altitude + sink/closure envelope, repeats while active.
   Closure is the trend of a SMOOTHED radio altitude over a ~1.2 s window (the DEM is a stepwise
   nearest-pixel sample; a per-frame difference spiked to thousands of fpm even when climbing). */
let _gpwsRadioSm = null, _gpwsSmAt = 0, _gpwsTrendVal = 0, _gpwsTrendAt = 0, _gpwsTerrAt = 0, _gpwsTerrLvl = 0, _gpwsClosure = 0, _gpwsAboveSince = null;
/* Predictive EGPWS (brick 3b) — look-ahead along the track; shares the _gpwsTerrAt cadence */
let _egpwsLvl = 0, _egpwsScanAt = 0;

/* ── Active ambient Audio elements (stopped on resetCrew) ── */
const _ambientAudio = [];
/* ── Transmissions and clips playing (playRadio, _playFile) — stopped on resetCrew ── */
const _radio = new Set();
let _crewGen = 0;   // incremented on every resetCrew(); captured by pending timeouts
let _prevWarpFactor = 1;

/* ── Rocket event tracking ── */
let _prevVelMs        = 0;
let _prevDynQ         = 0;
let _prevRocketCoast  = false;
let _prevRocketStage  = 1;
let _prevRocketSECO   = false;
let _prevOrbit        = false;
let _secoTime          = -1;         // mission time when SECO occurred, -1 = not yet
let _prevActiveEngines = null;       // track engine count drops
let _prevCECO          = false;      // track G-triggered CECO
let _prevBoosterPhase   = null;   // track booster phase transitions
let _prevBoosterLanded  = false;
let _prevDragonSep      = false;
let _prevDragonDeorbit  = false;
let _prevDragonBlackout = false;
let _prevDragonSignal   = false;
let _prevDragonDrogue   = false;
let _prevDragonMains    = false;
let _prevDragonSplashdown = false;
const _rocketFired    = new Set();   // named rocket events already fired

/* ── Audio file map — override TTS for key phrases ── */
const AUDIO_FILES = {
  'grüezi':      'audio/grüezi.mp3',
  'good night':  'audio/good-night.mp3',
  'guete morge': 'audio/guete-morge.mp3',
};

/* ═══ Public API ══════════════════════════════════════════════ */

export function initCrew() {
  _loadVoices();
  window._testGPWS = (speech = 'minimums', red = false) => _playGPWS(speech, red);
  window._testWhoop = () => _whoopWhoop();   // hear the WHOOP-WHOOP siren from the console
}

/** Switch crew language — call after aircraft JSON loads */
export function setCrewLang(lang) {
  _crewLang = lang || null;
  const voices = speechSynthesis.getVoices();
  if (!voices.length) {
    setTimeout(() => setCrewLang(_crewLang), 300);
    return;
  }

  if (_crewLang) {
    const prefix = _crewLang.slice(0, 2).toLowerCase();
    const langVoices = voices.filter(v => v.lang.toLowerCase().startsWith(prefix));
    if (langVoices.length) {
      const pref = (names) => langVoices.find(v =>
        names.some(n => v.name.toLowerCase().includes(n.toLowerCase()))
      ) || null;
      _pfVoice  = pref(['Daniel', 'Alex', 'Tom', 'David']) || langVoices[0];
      _pmVoice  = pref(['Samantha', 'Karen', 'Moira', 'Fiona', 'Victoria', 'Allison', 'Ava', 'Susan', 'Zoe', 'Tessa', 'Veena', 'Serena', 'Kate'])
                || langVoices.find(v => v.name !== _pfVoice?.name && /samantha|karen|moira|fiona|victoria|allison|ava|susan|zoe|tessa|female|woman/i.test(v.name))
                || langVoices.find(v => v.name !== _pfVoice?.name)
                || langVoices[0];
      _atcVoice = pref(['Gordon', 'Tom', 'Oliver', 'Lee', 'Malcolm'])
                || langVoices.find(v => v.name !== _pfVoice?.name && v.name !== _pmVoice?.name)
                || langVoices[0];
      if (speechSynthesis.onvoiceschanged !== undefined)
        speechSynthesis.onvoiceschanged = () => setCrewLang(_crewLang);
      console.log('[crew] lang voices:', langVoices.map(v => v.name));
      console.log('[crew] PF:', _pfVoice?.name, '| PM:', _pmVoice?.name, '| ATC:', _atcVoice?.name);
      return;
    }
  }
  _loadVoices();   // revert to English voices
}

/** Called every frame by loop.js */
export function tickCrew(prevAlt, currAlt) {
  const ac = S.aircraft;
  const ms = S.mission;
  if (!ac || !ms) return;

  /* Stop ambient audio if time warp increased — audio is no longer time-synchronised */
  const currWarp = S.warpFactor ?? 1;
  if (currWarp > 1 && currWarp > _prevWarpFactor && _ambientAudio.length > 0) {
    for (const a of _ambientAudio) { try { a.stop(); } catch {} }
    _ambientAudio.length = 0;
  }
  _prevWarpFactor = currWarp;

  _checkPMCallouts(prevAlt, currAlt, ac);
  _checkGPWS(prevAlt, currAlt, ac);
  _checkPredictiveTerrain();   // EGPWS look-ahead (3b) first — shares the cadence, takes priority
  _checkTerrainGPWS();
  _checkChecklist(prevAlt, currAlt, ac);
  _checkATC(prevAlt, currAlt, ms);
  _checkApproachBrief(prevAlt, currAlt, ms);
  _checkTakeoffCallouts(ac);

  _prevSpd        = S.spd ?? 0;
  _prevWow        = S.wow ?? false;
  _prevComPowered = comPowered();

  /* Advance rocket prev-state for event edge detection */
  if (ac.vehicleType === 'rocket') {
    const alt_m  = (S.alt ?? 0) * 0.3048;
    const vel_ms = (S.spd ?? 0) * 0.5144;
    const rho    = _rhoSimple(alt_m);
    _prevVelMs        = vel_ms;
    _prevDynQ         = 0.5 * rho * vel_ms * vel_ms;
    _prevRocketCoast  = S.rocketCoast  ?? false;
    _prevRocketStage  = S.rocketStage  ?? 1;
    if (!_prevRocketSECO && (S.rocketSECO ?? false)) _secoTime = S.time ?? 0;
    _prevRocketSECO    = S.rocketSECO   ?? false;
    _prevOrbit         = _isInOrbit();
    _prevActiveEngines    = S.rocketActiveEngines ?? null;
    _prevCECO             = S.rocketCECO          ?? false;
    _prevBoosterPhase     = S.booster?.phase   ?? null;
    _prevBoosterLanded    = S.booster?.landed  ?? false;
    _prevDragonSep        = S.dragonSep       ?? false;
    _prevDragonDeorbit    = S.dragonDeorbit   ?? false;
    _prevDragonBlackout   = S.dragonBlackout  ?? false;
    _prevDragonSignal     = S.dragonSignal    ?? false;
    _prevDragonDrogue     = S.dragonDrogue    ?? false;
    _prevDragonMains      = S.dragonMains     ?? false;
    _prevDragonSplashdown = S.dragonSplashdown ?? false;
  }
}

export function resetCrew() {
  /* Invalidate all pending ambient audio timeouts, then stop active elements */
  _crewGen++;
  for (const a of _ambientAudio) { try { if (typeof a.stop === 'function') a.stop(); else { a.pause(); a.src = ''; } } catch {} }
  _ambientAudio.length = 0;
  for (const r of _radio) { try { r.stop(); } catch {} }
  _radio.clear();
  /* Kill any lingering TTS queue and radio atmosphere from previous mission */
  try { cancelSpeech(); } catch {}
  _stopRadioAtmosphere();

  _atcFired.clear();
  for (const k in _atcEndedAt) delete _atcEndedAt[k];
  _briefFired = false;
  _briefLock  = false;
  _checklistLock = false;
  _prevFlaps  = 0;
  _prevGear   = false;
  _prevSpd    = 0;
  _prevWow    = false;
  _pmFired.clear();
  _gpwsFired.clear();
  _gpwsRadioSm = null; _gpwsSmAt = 0; _gpwsTrendVal = 0; _gpwsTrendAt = 0; _gpwsTerrAt = 0; _gpwsTerrLvl = 0; _gpwsClosure = 0; _gpwsAboveSince = null;
  _egpwsLvl = 0; _egpwsScanAt = 0;
  _takeoffFired.clear();
  _rocketFired.clear();
  _prevComPowered = false;
  _prevVelMs = 0; _prevDynQ = 0;
  _prevRocketCoast = false; _prevRocketStage = 1;
  _prevRocketSECO = false; _prevOrbit = false;
  _secoTime = -1;
  _prevActiveEngines = null;
  _prevCECO = false;
  _prevBoosterPhase = null; _prevBoosterLanded = false;
  _prevDragonSep = false;
  _prevDragonDeorbit = false; _prevDragonBlackout = false;
  _prevDragonSignal  = false; _prevDragonDrogue   = false;
  _prevDragonMains   = false; _prevDragonSplashdown = false;
  _prevWarpFactor = 1;
}

/* ── Direct speech ── */
export function speakPF(text, opts = {})        { _speak(text, _pfVoice,        { rate: 0.92, pitch: 0.88, ...opts }); }
export function speakPM(text, opts = {})        { _speak(text, _pmVoice,        { rate: 0.92, pitch: 1.18, ...opts }); }
export function speakATC(text, opts = {})       { _speak(text, _atcVoice,       { rate: 1.00, pitch: 1.00, volume: 1.0, ...opts }); }
export function speakNarrator(text, opts = {})  { _speak(text, _narratorVoice,  { rate: 0.95, pitch: 0.88, volume: 1.0, ...opts }); }
export function speakNarrator2(text, opts = {}) { _speak(text, _narrator2Voice, { rate: 0.95, pitch: 1.08, volume: 1.0, ...opts }); }

/** Challenge / response: PF speaks, then PM confirms after a pause */
export function sndCrew(pfText, pmText, delayMs = 750) {
  const u = _makeUtt(pfText, _pfVoice, { rate: 0.92, pitch: 0.88 });
  u.onend = () => setTimeout(() => speakPM(pmText), delayMs);
  _safeSpeak(u);
}

/* ═══ Private ════════════════════════════════════════════════ */

/**
 * The takeoff callouts with their speeds: a fixed `spd` (kt IAS), or `at` a takeoff speed ('v1' | 'vr' | 'v2')
 * from core/takeoff-perf.js — computed per aircraft, so the call comes where the PFD shows it. Each gets a
 * `key` (its `at`, or its speed) for the fired set. V1 and VR within 1 kt of each other become one call,
 * "V one, rotate" — as crews say it when the two speeds are equal (stage 1: always).
 */
export function resolveTakeoffCallouts(callouts, speeds) {
  const out = [];
  for (const c of callouts ?? []) {
    const spd = c.at ? speeds?.[c.at] : c.spd;
    if (spd == null || !Number.isFinite(spd)) continue;   // a takeoff speed this aircraft doesn't have
    out.push({ ...c, spd, key: c.at ?? c.spd });
  }
  const v1 = out.find(c => c.at === 'v1'), vr = out.find(c => c.at === 'vr');
  if (v1 && vr && Math.abs(vr.spd - v1.spd) < 1) {
    v1.speech = `${v1.speech}, ${vr.speech}`;
    out.splice(out.indexOf(vr), 1);
  }
  return out;
}

/**
 * The takeoff callouts whose speed the indicated airspeed has just passed (upward, not yet fired): each with
 * `speak` — false for a callout at or below Vr ("rotate") passed with the wheels off the ground. Such a callout
 * belongs to the takeoff roll: an aircraft that lifted off below it would hear "rotate" in the air.
 */
export function takeoffCalloutsCrossed(callouts, prevSpd, spd, wow, vr, fired = new Set()) {
  return (callouts ?? []).filter(c => prevSpd < c.spd && spd >= c.spd && !fired.has(c.key ?? c.spd))
                         .map(c => ({ ...c, speak: wow || vr == null || c.spd > vr }));
}

function _checkTakeoffCallouts(ac) {
  const currSpd = S.spd ?? 0;
  const currWow = S.wow ?? false;

  /* Reset when stopped on ground — allows multiple takeoffs per session */
  if (currWow && currSpd < 5 && _takeoffFired.size > 0) {
    _takeoffFired.clear();
    return;
  }

  /* Speed-based callouts (ascending) */
  const speeds = S.takeoffData ?? takeoffSpeeds(ac);   // the plan's (core/takeoff-plan.js — V1 from the balanced field), else stage 1's
  for (const c of takeoffCalloutsCrossed(resolveTakeoffCallouts(ac.takeoffCallouts, speeds), _prevSpd, currSpd, currWow, speeds?.vr, _takeoffFired)) {
    _takeoffFired.add(c.key);
    if (!c.speak) continue;                              // passed in the air — a "rotate" after lift-off says nothing
    const speak = c.voice === 'pf' ? speakPF : speakPM;
    setTimeout(() => speak(c.speech), 200);
  }

  /* Positive rate: WoW releases with climbing VS */
  if (_prevWow && !currWow && (S.vs ?? 0) > 50 && !_takeoffFired.has('positive_rate')) {
    _takeoffFired.add('positive_rate');
    setTimeout(() => speakPM('positive rate'), 400);
  }
}

function _checkPMCallouts(prev, curr, ac) {
  if (!ac.pmCallouts) return;
  if (curr >= prev) return;   // only on descent
  const fieldElev = S.mission?.arrival?.elevation ?? S.mission?.departure?.elevation ?? 0;
  for (const { alt, speech } of ac.pmCallouts) {
    const abs = alt + fieldElev;
    if (prev > abs && curr <= abs && !_pmFired.has(alt)) {
      _pmFired.add(alt);
      setTimeout(() => speakPM(speech), 600);
    }
  }
}

function _checkGPWS(prev, curr, ac) {
  if (!ac.gpws) return;
  if (curr >= prev) return;
  const fieldElev = S.mission?.arrival?.elevation ?? S.mission?.departure?.elevation ?? 0;
  for (const { alt, speech, red } of ac.gpws) {
    const abs = alt + fieldElev;
    const key = `${alt}_${speech}`;   // key per callout, not per alt — two can share an alt (e.g. "two hundred" + "minimum")
    if (prev > abs && curr <= abs && !_gpwsFired.has(key)) {
      _gpwsFired.add(key);
      const isMin = /minimum/i.test(speech);
      const delay = isMin ? 1000 : 200;   // stagger "minimum" after the height callout at the same alt
      setTimeout(() => _playGPWS(speech, red), delay);
      /* PF answers the decision-altitude callout — "minimum(s)" → "continue" */
      if (isMin) setTimeout(() => speakPF('continue'), delay + 900);
    }
  }
}

/* ── Terrain GPWS (brick 3a) — reactive sink-rate + terrain-closure warnings off the real
   Mapbox terrain (S.terrainElevFt). Radio altitude = alt − terrain; the closure rate captures
   BOTH own sink and rising terrain below (so it fires even in level flight toward a slope).
   Smoothed to ride out DEM-sampling jitter. Repeats every ~1.4 s while in the envelope; the
   thresholds widen with altitude so a normal ~700 fpm approach stays silent. ── */
function _checkTerrainGPWS() {
  /* No GPWS/EGPWS on aircraft without a gpws config (WWII/period warbirds had none) */
  if (!S.aircraft?.gpws) { _gpwsRadioSm = null; _gpwsTerrLvl = 0; _gpwsClosure = 0; _gpwsAboveSince = null; return; }
  const terr = S.terrainElevFt;
  const now  = performance.now();
  if (terr == null || S.wow) { _gpwsRadioSm = null; _gpwsTerrLvl = 0; _gpwsClosure = 0; _gpwsAboveSince = null; return; }
  const radioAlt = (S.alt ?? 0) - terr;

  /* Closure = the trend of the SMOOTHED radio altitude over a ~1.2 s window. A per-frame diff on
     the nearest-pixel DEM sample reads thousands of fpm of "closure" from cell-stepping alone (it
     logged +7000 fpm while the aircraft was climbing AWAY from the ground). */
  if (_gpwsRadioSm == null) { _gpwsRadioSm = radioAlt; _gpwsTrendVal = radioAlt; _gpwsTrendAt = now; _gpwsSmAt = now; _gpwsClosure = 0; }
  _gpwsRadioSm += (radioAlt - _gpwsRadioSm) * Math.min(1, (now - _gpwsSmAt) / 350);   // ~0.35 s tau
  _gpwsSmAt = now;
  if (now - _gpwsTrendAt >= 1200) {
    _gpwsClosure = (_gpwsTrendVal - _gpwsRadioSm) / ((now - _gpwsTrendAt) / 60000);    // fpm the radio alt is shrinking (sink + terrain rise)
    _gpwsTrendVal = _gpwsRadioSm; _gpwsTrendAt = now;
  }
  const closure = _gpwsClosure;

  /* Envelope only in the proximity band, above the flare */
  if (radioAlt <= 30 || radioAlt >= 2500) { _gpwsTerrLvl = 0; return; }
  const cThresh = 1000 + radioAlt * 1.8;   // caution closure (fpm)
  const wThresh = 1500 + radioAlt * 2.6;   // warning closure (fpm)

  const lvl = closure > wThresh ? 2 : closure > cThresh ? 1 : 0;
  if (lvl === 0) { _gpwsTerrLvl = 0; _gpwsAboveSince = null; return; }
  _gpwsTerrLvl = lvl;
  if (_gpwsAboveSince == null) _gpwsAboveSince = now;

  /* Mode 1 (SINK RATE, from the clean own-VS) vs Mode 2 (TERRAIN closure, from the noisy stepped
     DEM sample). Mode 1 fires immediately. Mode 2 is (a) inhibited in the landing config — gear
     down = committed to the published approach that clears the terrain — and (b) must PERSIST
     ~1.4 s, so a one-off DEM step (crossing a shoreline: terr 0→142 ft) doesn't trigger while a
     real rising slope (sustained over many windows) does. */
  const sinkDriven = -(S.vs ?? 0) > closure * 0.6;
  if (!sinkDriven) {
    if (S.gear) return;
    if (now - _gpwsAboveSince < 1400) return;
  }

  /* Fixed ~1.4 s cadence between utterances (the WHOOP-WHOOP period); the timer survives short
     dips so jitter can't machine-gun the callout. */
  if (now - _gpwsTerrAt < 1400) return;
  _gpwsTerrAt = now;

  if (lvl === 2) { _whoopWhoop(); setTimeout(() => _playGPWS('pull up', true), 700); }   // "WHOOP WHOOP … PULL UP"
  else _playGPWS(sinkDriven ? 'sink rate' : 'terrain', true);
}

/* ── Predictive EGPWS (brick 3b) — look-ahead terrain. Samples the Mapbox DEM along the ground
   track and warns when terrain RISES into the projected flight path ahead, BEFORE you're in it
   (3a only catches terrain already coming up underneath). "caution terrain" (amber) → "terrain
   ahead, pull up" (red, + whoop). Shares the 3a cadence so the two never talk over each other. ── */
function _checkPredictiveTerrain() {
  const now = performance.now();
  if (now - _egpwsScanAt < 220) return;            // the DEM scan is the cost — ~4–5×/s is plenty
  _egpwsScanAt = now;
  if (S.wow || S.terrainElevFt == null) { _egpwsLvl = 0; return; }
  const spd = S.spd ?? 0;
  if (spd < 50) { _egpwsLvl = 0; return; }          // need forward motion to look ahead

  const alt    = S.alt ?? 0;
  const field  = S.fieldElev ?? 0;
  const lat0   = S.lat ?? 0, lon0 = S.lon ?? 0;
  const hdg    = (S.hdg ?? 0) * Math.PI / 180;
  const cosLat = Math.cos(lat0 * Math.PI / 180) || 1;
  const nmPerMin  = spd / 60;
  const horizonNm = Math.min(6, Math.max(1.5, nmPerMin));        // ~60 s of track ahead
  const vsProj    = Math.max(-2000, Math.min(1200, S.vs ?? 0));  // project the current flight path, clamped

  let worst = null;
  for (let d = 0.3; d <= horizonNm; d += 0.3) {
    const tM = terrainElevM(lat0 + (d / 60) * Math.cos(hdg),
                            lon0 + (d / 60) * Math.sin(hdg) / cosLat);
    if (tM == null) continue;
    const terr = tM / 0.3048;
    if (terr < field + 100) continue;               // ignore terrain ≈ destination field (no runway nuisance)
    const ttSec     = (d / nmPerMin) * 60;
    const clearance = (alt + vsProj * (d / nmPerMin)) - terr;    // (where we'll be over this point) − terrain
    if (worst == null || clearance < worst.clearance) worst = { clearance, ttSec };
  }
  if (!worst) { _egpwsLvl = 0; return; }

  const lvl = (worst.clearance < 150 && worst.ttSec < 30) ? 2
            : (worst.clearance < 500 && worst.ttSec < 60) ? 1 : 0;
  if (lvl === 0) { _egpwsLvl = 0; return; }
  /* Landing config (gear down) → committed to the approach; the terrain ahead is the approach
     environment (the field lies beyond/below it). Inhibit the look-ahead CAUTION like the EGPWS
     terrain-clearance floor — the imminent "terrain ahead, pull up" (lvl 2) still fires. */
  if (lvl === 1 && S.gear) { _egpwsLvl = lvl; return; }

  if (now - _gpwsTerrAt < 1400) { _egpwsLvl = lvl; return; }     // shared cadence — never overlaps 3a
  _gpwsTerrAt = now; _egpwsLvl = lvl;
  if (lvl === 2) { _whoopWhoop(); setTimeout(() => _playGPWS('terrain ahead pull up', true), 700); }
  else _playGPWS('caution terrain', true);
}

/* ── "WHOOP WHOOP" siren (synthesised) — two fast upward sweeps that precede the PULL UP voice,
   the way the Sundstrand/Honeywell GPWS does. Pure Web Audio, no sample needed. ── */
function _whoopWhoop() {
  const ctx = audioContext();
  if (!ctx) return;
  const t0 = ctx.currentTime;
  const whoop = 0.30, gap = 0.06;
  const out = ctx.createGain();
  out.gain.value = 0.7;
  out.connect(audioOutput());
  for (let i = 0; i < 2; i++) {
    const t = t0 + i * (whoop + gap);
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(360, t);
    osc.frequency.exponentialRampToValueAtTime(1200, t + whoop);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1.0, t + 0.03);
    g.gain.setValueAtTime(1.0, t + whoop - 0.04);
    g.gain.exponentialRampToValueAtTime(0.0001, t + whoop);
    osc.connect(g); g.connect(out);
    osc.start(t); osc.stop(t + whoop + 0.02);
  }
}

/* ── GPWS audio chain ───────────────────────────────────────────
   Tries assets/gpws/<slug>.mp3 first; falls back to TTS.
   Chain: highpass(300) → lowpass(3400) → compressor → soft-clip → gain
   ─────────────────────────────────────────────────────────────── */
const _gpwsCache = new Map();   // slug → AudioBuffer | 'missing'

function _gpwsSlug(speech) {
  return speech.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/, '');
}

function _buildGPWSCurve() {
  const n = 512, k = 60;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    c[i] = (Math.PI + k) * x / (Math.PI + k * Math.abs(x));
  }
  return c;
}

async function _playGPWS(speech, red = false) {
  const slug = _gpwsSlug(speech);
  const ctx  = audioContext();

  let buf = _gpwsCache.get(slug);

  if (!buf) {
    try {
      const resp = await fetch(`assets/gpws/${slug}.mp3`);
      if (!resp.ok) throw new Error('not found');
      const ab  = await resp.arrayBuffer();
      buf = await ctx.decodeAudioData(ab);
      _gpwsCache.set(slug, buf);
    } catch {
      _gpwsCache.set(slug, 'missing');
      buf = 'missing';
    }
  }

  if (buf === 'missing' || !ctx) {
    const pitch = red ? 1.4 : 1.2;
    _speak(speech, null, { rate: 1.0, pitch, volume: 1.0 });
    return;
  }

  const src  = ctx.createBufferSource();
  src.buffer = buf;

  const hp   = ctx.createBiquadFilter();
  hp.type    = 'highpass';
  hp.frequency.value = 300;

  const lp   = ctx.createBiquadFilter();
  lp.type    = 'lowpass';
  lp.frequency.value = 3400;

  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.knee.value      = 3;
  comp.ratio.value     = 14;
  comp.attack.value    = 0.003;
  comp.release.value   = 0.10;

  const shaper  = ctx.createWaveShaper();
  shaper.curve  = _buildGPWSCurve();

  const gain    = ctx.createGain();
  gain.gain.value = red ? 1.6 : 1.4;

  src.connect(hp);
  hp.connect(lp);
  lp.connect(comp);
  comp.connect(shaper);
  shaper.connect(gain);
  gain.connect(audioOutput());
  src.start();
}

function _checkChecklist(prev, curr, ac) {
  if (!ac.checklist || _checklistLock) return;
  if (curr >= prev) return;

  const { flaps, gear } = ac.checklist;
  const fieldElev = S.mission?.arrival?.elevation ?? S.mission?.departure?.elevation ?? 0;

  /* Gear down */
  if (gear) {
    const gearAbs = gear.alt + fieldElev;
    if (prev > gearAbs && curr <= gearAbs && !S.gear && S.prevGear === false) {
      _checklistLock = true;
      command('gear', 'down', { source: 'crew' });   // the PM's gear-down — through the gear's command, recorded
      sndCrew(gear.pf, gear.pm, 800);
      setTimeout(() => { _checklistLock = false; }, 4000);
      return;
    }
  }

  /* Flaps — find next config not yet set */
  if (flaps) {
    for (const step of flaps) {
      const stepAbs = step.alt + fieldElev;
      if (prev > stepAbs && curr <= stepAbs && S.flaps < step.config) {
        _checklistLock = true;
        command('flaps', step.config, { source: 'crew' });   // the PM's flap call — through the flaps' command, recorded
        sndCrew(step.pf, step.pm, 800);
        setTimeout(() => { _checklistLock = false; }, 4000);
        return;
      }
    }
  }
}

/* ── Resolve voice params for a clearance voice name ── */
function _voiceFor(voiceName) {
  const female = S.mission?.crewVoice === 'female';
  switch (voiceName) {
    case 'pm':        return { voice: _pmVoice,                          rate: 0.92, pitch: 1.18, volume: 0.9  };
    case 'crew':      return { voice: female ? _pmVoice : _pfVoice,      rate: 0.92, pitch: 0.88, volume: 0.9  };
    case 'narrator':
    case 'nar1':      return { voice: _narratorVoice,                    rate: 0.95, pitch: 0.88, volume: 1.0  };
    case 'narrator2':
    case 'nar2':      return { voice: _narrator2Voice,                   rate: 0.95, pitch: 1.08, volume: 1.0  };
    default:          return { voice: _atcVoice,                         rate: 1.00, pitch: 1.00, volume: 1.0  };
  }
}

/* ── PTT click — short filtered noise transient, heard in cockpit ── */
function _pttClick() {
  const ctx = audioContext();
  if (!ctx) return;
  const dur  = 0.009;
  const buf  = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++)
    data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 1.4);
  const src  = ctx.createBufferSource();
  const hpf  = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  src.buffer = buf;
  hpf.type   = 'highpass'; hpf.frequency.value = 700;
  gain.gain.value = 0.28;
  src.connect(hpf); hpf.connect(gain); gain.connect(audioOutput());
  src.start();
}

/* ── Radio atmosphere for TTS ATC voice (TTS can't be filtered directly) ── */
async function _startRadioAtmosphere(profileName) {
  _stopRadioAtmosphere();
  try {
    const ctx = audioContext();
    if (!ctx) return;
    const chain  = await createRadioChain(ctx, profileName);
    const silence = ctx.createGain();
    silence.gain.value = 0;   // no voice source — only noise/crackle generators run
    silence.connect(chain.input);
    chain.output.connect(audioOutput());
    _radioAtmosphere = chain;
  } catch (e) {
    console.warn('[crew] radio atmosphere:', e.message);
  }
}

function _stopRadioAtmosphere() {
  if (!_radioAtmosphere) return;
  const chain = _radioAtmosphere;
  _radioAtmosphere = null;
  chain.squelchTail();
  setTimeout(() => chain.destroy(), 500);
}

/* ── COM power state — the avionics bus (core/electrical.js: the rule for every light aircraft's screens and radio, from its
   data — no panel names). The radio panel (display/com.js) goes dark with it. ── */
export function comPowered() {
  return !S.aircraft || avionicsPowered();
}

/* ── Evaluate a structured trigger object ── */
const _TRIGGERS = {
  [TRIGGER.TIME]:        (tr) => (S.time ?? 0) >= tr.t,
  [TRIGGER.AIRBORNE]:    ()   => !(S.wow ?? false)
                               && (S.alt ?? 0) > ((S.mission?.departure?.elevation ?? 0) + 150),
  [TRIGGER.ALT_FT]:      (tr) => (S.alt ?? 0) >= tr.min,
  [TRIGGER.ALT_KM]:      (tr) => (S.alt ?? 0) * 0.0003048 >= tr.min,
  [TRIGGER.GLOAD]:       (tr) => (S.rocketG ?? 0) >= tr.min,
  [TRIGGER.VELOCITY]:    (tr) => (S.spd ?? 0) * 0.5144 >= tr.min,   // m/s threshold — abort-mode transitions, SECO approach (robust to timing)
  [TRIGGER.MECO]:        ()   => !!(S.rocketMECO),
  [TRIGGER.MECO_S2]:     ()   => !!(S.rocketMECO2),
  [TRIGGER.S2_IGNITION]: ()   => !!(S.rocketS2Ignition),
  [TRIGGER.S3_IGNITION]: ()   => !!(S.rocketS3Ignition),
  [TRIGGER.SECO]:        ()   => !!(S.rocketSECO),
  [TRIGGER.CECO]:        ()   => !!(S.rocketCECO),
  [TRIGGER.TLI]:         ()   => !!(S.rocketTLI),
  [TRIGGER.LOI]:         ()   => !!(S.rocketLOI),
  [TRIGGER.TEI]:         ()   => !!(S.rocketTEI),
  [TRIGGER.COM_ACTIVE]:  ()   => comPowered() && !_prevComPowered,
  [TRIGGER.AFTER]:       (tr) => {
    const endT = _atcEndedAt[tr.idx];
    return endT !== undefined && (S.time ?? 0) >= endT + (tr.delay ?? 1);
  },
};
assertCovers(_TRIGGERS, TRIGGER, 'core/crew.js _TRIGGERS');

function _evalTrigger(tr) {
  const fn = _TRIGGERS[tr.type];
  if (!fn) { warnUnknown('trigger type', tr.type); return false; }
  return fn(tr);
}

function _checkATC(prev, curr, ms) {
  if (!ms.atcClearances) return;

  ms.atcClearances.forEach((clr, idx) => {
    if (_atcFired.has(idx)) return;

    let fire = false;
    if (clr.trigger) {
      fire = _evalTrigger(clr.trigger);
    } else if (clr.t !== undefined) {
      fire = (S.time >= clr.t);
    } else if (clr.alt !== undefined) {
      fire = (curr < prev && prev > clr.alt && curr <= clr.alt);
    } else if (clr.event !== undefined) {
      fire = _checkRocketEvent(clr.event, clr, prev, curr);
    }
    if (!fire) return;
    _atcFired.add(idx);
    console.log(`[crew] ATC fire idx=${idx} t=${(S.time??0).toFixed(1)} gen=${_crewGen}`, clr.trigger ?? clr.t ?? clr.event ?? clr.alt ?? '?');

    const capturedIdx = idx;
    const delay = clr.delay ?? 200;

    /* Ambient background audio — decoded into memory so startTime is exact and
       no error-retry loop can occur (unlike HTML5 Audio with preload=none).     */
    if (clr.audio !== undefined && clr.voice === 'ambient') {
      /* Skip playback during time warp — audio duration is wall-clock, not sim-time */
      if ((S.warpFactor ?? 1) > 1) { _atcEndedAt[capturedIdx] = S.time; return; }
      const _gen   = _crewGen;
      const _dueAt = (S.time ?? 0) + (clr.delay ?? 0) / 1000;   // mission time the recording should start
      setTimeout(async () => {
        if (_crewGen !== _gen) return;
        try {
          const resp = await fetch(clr.audio);
          if (!resp.ok || _crewGen !== _gen) return;
          const ab  = await resp.arrayBuffer();
          if (_crewGen !== _gen) return;
          const ctx = audioContext();
          if (!ctx) return;
          const buf = await ctx.decodeAudioData(ab);
          if (_crewGen !== _gen) return;

          /* Fetch + decode take seconds on a long file (Apollo 8's 22-min reel: ~3 s).
             Skip the mission time that passed meanwhile, so the recording stays on the clock. */
          const lag      = Math.max(0, (S.time ?? 0) - _dueAt);
          const startOff = (clr.startTime ?? 0) + lag;
          const maxPlay  = Math.min(buf.duration - startOff,
                                    (clr.duration ?? (buf.duration - (clr.startTime ?? 0))) - lag);
          if (maxPlay <= 0) { _atcEndedAt[capturedIdx] = S.time; return; }
          const vol      = clr.volume ?? 0.2;

          const src  = ctx.createBufferSource();
          src.buffer = buf;
          src.loop   = false;
          const gain = ctx.createGain();
          gain.gain.value = vol;
          src.connect(gain);
          gain.connect(audioOutput());

          const handle = { stop() { try { src.stop(); } catch {} try { gain.disconnect(); } catch {} } };
          _ambientAudio.push(handle);

          const _removeAmbient = () => {
            const i = _ambientAudio.indexOf(handle);
            if (i >= 0) _ambientAudio.splice(i, 1);
            handle.stop();
          };

          src.onended = () => { _removeAmbient(); };

          /* Schedule fade + stop in AudioContext time — avoids setTimeout drift
             and the Chrome bug where onended doesn't fire on natural buffer end. */
          const t0      = ctx.currentTime;
          const fadeLen = Math.min(2, maxPlay * 0.15);
          gain.gain.setValueAtTime(vol, t0);
          gain.gain.setValueAtTime(vol, t0 + maxPlay - fadeLen);
          gain.gain.linearRampToValueAtTime(0, t0 + maxPlay);
          src.start(t0, startOff);
          src.stop(t0 + maxPlay);   // explicit stop → onended always fires
        } catch (e) {
          console.warn('[crew] ambient load failed:', clr.audio, e.message);
        }
        _atcEndedAt[capturedIdx] = S.time;
      }, clr.delay ?? 0);
      return;
    }

    /* Pre-recorded audio — route through radio chain; fall back to TTS if missing */
    if (clr.audio !== undefined) {
      const charKey = clr.speaker ?? clr.voice;
      const char    = charKey ? S.mission?.characters?.[charKey] : null;
      const profile = clr.commProfile ?? char?.commProfile ?? S.mission?.commProfile ?? 'vhf-aviation';
      const _gen = _crewGen;
      setTimeout(async () => {
        if (_crewGen !== _gen) return;
        const exists = await fetch(clr.audio, { method: 'HEAD' })
          .then(r => r.ok).catch(() => false);
        if (_crewGen !== _gen) return;
        if (exists) {
          playRadio(clr.audio, { profile, onEnded: () => { _atcEndedAt[capturedIdx] = S.time; } });
        } else if (clr.text) {
          const vp = _voiceFor(charKey);
          const u  = _makeUtt(clr.text, vp.voice, { rate: vp.rate, pitch: vp.pitch, volume: vp.volume });
          u.onend = () => { _atcEndedAt[capturedIdx] = S.time; };
          _safeSpeak(u);
        } else {
          _atcEndedAt[capturedIdx] = S.time;
        }
      }, delay);
      return;
    }

    /* TTS single-voice */
    if (clr.text !== undefined) {
      const _gen = _crewGen;
      const vp = _voiceFor(clr.voice);
      const u  = _makeUtt(clr.text, vp.voice, { rate: vp.rate, pitch: vp.pitch, volume: vp.volume });
      u.onend = () => { _atcEndedAt[capturedIdx] = S.time; };
      setTimeout(() => { if (_crewGen === _gen) _safeSpeak(u); }, delay);
      return;
    }

    /* TTS call-response: { pm, atc, ack } — PM calls, ATC responds, PM acknowledges.
       pmAudio / atcAudio / ackAudio override TTS with pre-recorded files.
       PM + ack: in-cockpit (direct, PTT click). ATC: radio chain + engine bleed. */
    const pmText   = clr.pm  ?? '';
    const atcText  = clr.atc ?? '';
    const ackText  = clr.ack ?? '';
    const pmAudio  = clr.pmAudio  ?? null;
    const atcAudio = clr.atcAudio ?? null;
    const ackAudio = clr.ackAudio ?? null;
    const profile  = clr.commProfile ?? S.mission?.commProfile ?? 'vhf-aviation';
    const _gen = _crewGen;

    if (!comPowered()) return;

    const _head = url => fetch(url, { method: 'HEAD' }).then(r => r.ok).catch(() => false);

    /* Step 3 — PM acknowledges (in-cockpit, direct) */
    const _doAck = () => {
      if (_crewGen !== _gen) return;
      const done = () => { _atcEndedAt[capturedIdx] = S.time; };
      if (!ackText && !ackAudio) { done(); return; }
      setTimeout(() => {
        if (_crewGen !== _gen) return;
        _pttClick();
        setTimeout(async () => {
          if (_crewGen !== _gen) return;
          if (ackAudio && await _head(ackAudio)) {
            _playFile(ackAudio, () => { _pttClick(); done(); });
          } else if (ackText) {
            const u = _makeUtt(ackText, _pmVoice, { rate: 0.92, pitch: 1.18 });
            u.onend = () => { _pttClick(); done(); };
            _safeSpeak(u);
          } else { done(); }
        }, 80);
      }, 600);
    };

    /* Step 2 — ATC responds (over radio chain, variable delay) */
    const _doAtc = () => {
      if (_crewGen !== _gen) return;
      const delay = Math.floor(800 + Math.random() * 600);   // 0.8–1.4 s
      setTimeout(async () => {
        if (_crewGen !== _gen) return;
        const afterAtc = () => { _stopRadioAtmosphere(); _doAck(); };

        if (atcAudio && await _head(atcAudio)) {
          /* Pre-recorded file — playRadio builds its own chain + engine bleed */
          playRadio(atcAudio, { profile, onEnded: afterAtc });
          return;
        }

        /* TTS fallback — atmosphere opens, brief pause, then voice */
        _startRadioAtmosphere(profile);
        await new Promise(r => setTimeout(r, 150));
        if (_crewGen !== _gen) return;
        const lower   = atcText.toLowerCase();
        const fileKey = Object.keys(AUDIO_FILES).find(k => lower.includes(k));
        if (fileKey) {
          const i = lower.indexOf(fileKey);
          const pre  = atcText.slice(0, i).trim();
          const post = atcText.slice(i + fileKey.length).trim();
          const chain = post
            ? () => setTimeout(() => { const u = _makeUtt(post, _atcVoice, { rate: 1.08, pitch: 0.78 }); u.onend = afterAtc; _safeSpeak(u); }, 400)
            : afterAtc;
          const atcU = _makeUtt(pre || '.', _atcVoice, { rate: 1.08, pitch: 0.78 });
          atcU.onend = () => setTimeout(() => _playFile(AUDIO_FILES[fileKey], chain), 300);
          _safeSpeak(atcU);
        } else {
          const atcU = _makeUtt(atcText, _atcVoice, { rate: 1.00, pitch: 1.00, volume: 1.0 });
          atcU.onend = afterAtc;
          _safeSpeak(atcU);
        }
      }, delay);
    };

    /* Step 1 — PM calls (in-cockpit, direct) — PTT click, 80 ms, voice */
    _pttClick();
    setTimeout(async () => {
      if (_crewGen !== _gen) return;
      const afterPM = () => { _pttClick(); _doAtc(); };
      if (pmAudio && await _head(pmAudio)) {
        _playFile(pmAudio, afterPM);
      } else {
        const pmU = _makeUtt(pmText, _pmVoice, { rate: 0.92, pitch: 1.18 });
        pmU.onend = afterPM;
        _safeSpeak(pmU);
      }
    }, 80);
  });
}

/* ── Rocket event detection ── */

function _slowToRealtime() {
  setState({ warpFactor: 1 });
}

function _rhoSimple(alt_m) {
  if (alt_m <= 11000)  return 1.225 * Math.pow((288.15 - 6.5e-3 * alt_m) / 288.15, 4.2559);
  if (alt_m <= 25000)  return 0.3639 * Math.exp(-(alt_m - 11000) / 6341.6);
  if (alt_m <= 86000)  return 0.01   * Math.exp(-(alt_m - 25000) / 7200);
  return 0;
}

function _isInOrbit() {
  const alt_m  = (S.alt ?? 0) * 0.3048;
  const vel_ms = (S.spd ?? 0) * 0.5144;
  const vOrb   = Math.sqrt(3.986004418e14 / (6371000 + alt_m));
  return (S.rocketSECO ?? false) && vel_ms >= vOrb * 0.99 && Math.abs(S.pitch ?? 90) < 8;
}

/* Rocket events: name → condition. c = { clr, prevAlt, currAlt, alt_m, vel_ms, dynQ }.
   slow: drop time warp to real time when the event fires (engine and staging events). */
const _ROCKET_EVENTS = {
  [ROCKET_EVENT.SUPERSONIC]: { when: (c) => c.vel_ms > 340 && _prevVelMs <= 340 },

  /* Q has peaked: currently falling and was above 10 kPa (well past transonic) */
  [ROCKET_EVENT.MAXQ]: { when: (c) => _prevDynQ > 10000 && c.dynQ < _prevDynQ * 0.985 },

  /* Fires when stage 1 has burned ~40% of its propellant */
  [ROCKET_EVENT.STAGE1_NOMINAL]: { when: () => {
    if ((S.rocketStage ?? 1) !== 1) return false;
    const perf  = S.aircraft?.performance ?? {};
    const s1    = perf.stages?.[0] ?? {};
    const s2    = perf.stages?.[1] ?? {};
    const mWet  = perf.massWet ?? 28000;
    const b1    = (s1.massDry ?? 0) + (s2.massWet ?? 0) + (perf.payload ?? 0) + 5;
    const prop1 = mWet - b1;
    return (S.rocketMass ?? mWet) <= mWet - prop1 * 0.4;
  } },

  /* Stage 1 just started coasting (burnout) */
  [ROCKET_EVENT.MECO]: { slow: true,
    when: () => (S.rocketCoast ?? false) && !_prevRocketCoast && (S.rocketStage ?? 1) === 1 },

  /* Coast just started (booster falls away) — same tick as meco, separate uid tracking */
  [ROCKET_EVENT.STAGESEP]: { slow: true,
    when: () => (S.rocketCoast ?? false) && !_prevRocketCoast && (S.rocketStage ?? 1) === 1 },

  /* S-II burnout — coast starts while stage index is 2 */
  [ROCKET_EVENT.MECO_S2]: { slow: true,
    when: () => (S.rocketCoast ?? false) && !_prevRocketCoast && (S.rocketStage ?? 1) === 2 },

  /* S-II lights up — stage just advanced from 1 to 2, no longer coasting */
  [ROCKET_EVENT.S2_IGNITION]: { slow: true,
    when: () => (S.rocketStage ?? 1) === 2 && _prevRocketStage === 1 && !(S.rocketCoast ?? false) },

  /* S-IVB lights up — stage just advanced from 2 to 3, no longer coasting */
  [ROCKET_EVENT.S3_IGNITION]: { slow: true,
    when: () => (S.rocketStage ?? 1) === 3 && _prevRocketStage === 2 && !(S.rocketCoast ?? false) },

  [ROCKET_EVENT.SECO]: { slow: true, when: () => (S.rocketSECO ?? false) && !_prevRocketSECO },

  [ROCKET_EVENT.ORBIT]: { when: () => _isInOrbit() && !_prevOrbit },

  /* Unplanned engine loss — active count dropped, NOT triggered by auto-CECO */
  [ROCKET_EVENT.ENGINE_OUT]: { when: () => {
    const stgCfg  = (S.aircraft?.performance?.stages ?? [])[(S.rocketStage ?? 1) - 1] ?? {};
    const total   = stgCfg.engineCount ?? 1;
    const active  = S.rocketActiveEngines ?? total;
    const prevAct = _prevActiveEngines ?? total;
    return active < prevAct && !S.rocketCECO && !_prevCECO;
  } },

  /* G-triggered center engine cutoff — planned, not a failure */
  [ROCKET_EVENT.CECO]: { when: () => (S.rocketCECO ?? false) && !_prevCECO },

  /* Stage 1 engine failure at low altitude — vehicle falling back (F1 Flight 1: T+25s fire) */
  [ROCKET_EVENT.ENGINE_FAILURE_ASCENT]: { when: () => (S.rocketStage ?? 1) === 1
      && !(S.rocketCoast ?? false)
      && !(S.rocketSECO ?? false)
      && (S.time ?? 0) > 65
      && (S.alt ?? 0) < 164000   /* below 50 km */
      && (S.vs  ?? 0) < -2000 }, /* descending > 10 m/s */

  /* Stage 2 vehicle tumbling / separation collision — strong nose-down (F1 Flight 3) */
  [ROCKET_EVENT.STAGE2_ANOMALY]: { when: () => (S.rocketStage ?? 1) >= 2
      && !(S.rocketCoast ?? false)
      && !(S.rocketSECO ?? false)
      && (S.pitch ?? 90) < -25 }, /* FPA < -25°: clearly falling away */

  /* G-load or dynamic pressure exceeds design limit */
  [ROCKET_EVENT.STRUCTURAL_FAILURE]: { when: () => {
    const gLim = S.aircraft?.performance?.gLimit ?? 8;
    const qLim = S.aircraft?.performance?.qLimit ?? 50000;
    return (S.rocketG ?? 0) > gLim || (S.rocketDynQ ?? 0) > qLim;
  } },

  /* Fires if SECO occurred but orbital velocity was never achieved after 60 s */
  [ROCKET_EVENT.ORBIT_ANOMALY]: { when: () => _secoTime >= 0
      && !_rocketFired.has(ROCKET_EVENT.ORBIT)
      && !_isInOrbit()
      && (S.time ?? 0) - _secoTime > 60 },

  /* Only fire on the ascending pass through the threshold (km) */
  [ROCKET_EVENT.ALT]: { when: (c) => {
    const altKm = c.alt_m / 1000;
    const tgt   = c.clr.alt_km ?? 0;
    return altKm >= tgt && (c.alt_m - c.vel_ms * 0.1) / 1000 < tgt;
  } },

  /* Fires on the descending pass through a threshold (ft) */
  [ROCKET_EVENT.ALT_DESC]: { when: (c) => {
    const tgt_ft = c.clr.alt_ft ?? 0;
    return c.currAlt <= tgt_ft && c.prevAlt > tgt_ft;
  } },

  [ROCKET_EVENT.BOOSTER_FLIP]:      { when: () => S.booster?.active && S.booster?.phase === 'flip' && _prevBoosterPhase === null },
  [ROCKET_EVENT.BOOSTER_BOOSTBACK]: { when: () => S.booster?.phase === 'boostback' && _prevBoosterPhase === 'flip' },
  [ROCKET_EVENT.BOOSTER_COAST]:     { when: () => S.booster?.phase === 'coast' && _prevBoosterPhase === 'boostback' },
  /* 'glide' phase = grid fins deployed, entering atmosphere */
  [ROCKET_EVENT.BOOSTER_ENTRY]:     { when: () => S.booster?.phase === 'glide' && _prevBoosterPhase === 'coast' },
  [ROCKET_EVENT.BOOSTER_LANDING_BURN]: { when: () => S.booster?.phase === 'landing' && _prevBoosterPhase === 'glide' },
  [ROCKET_EVENT.BOOSTER_LANDING]:   { when: () => (S.booster?.landed ?? false) && !_prevBoosterLanded },

  [ROCKET_EVENT.DRAGONSEP]:  { when: () => (S.dragonSep ?? false) && !_prevDragonSep },
  [ROCKET_EVENT.DEORBIT]:    { when: () => (S.dragonDeorbit ?? false) && !_prevDragonDeorbit },
  [ROCKET_EVENT.BLACKOUT]:   { when: () => (S.dragonBlackout ?? false) && !_prevDragonBlackout },
  [ROCKET_EVENT.SIGNAL]:     { when: () => (S.dragonSignal ?? false) && !_prevDragonSignal },
  [ROCKET_EVENT.DROGUE]:     { when: () => (S.dragonDrogue ?? false) && !_prevDragonDrogue },
  [ROCKET_EVENT.MAINS]:      { when: () => (S.dragonMains ?? false) && !_prevDragonMains },
  [ROCKET_EVENT.SPLASHDOWN]: { when: () => (S.dragonSplashdown ?? false) && !_prevDragonSplashdown },
};
assertCovers(_ROCKET_EVENTS, ROCKET_EVENT, 'core/crew.js _ROCKET_EVENTS');

function _checkRocketEvent(event, clr, prevAlt = 0, currAlt = 0) {
  /* Each named event fires at most once per mission.
     For events reused with different delays (e.g. two 'stagesep' entries),
     the clearance's "uid" (mission JSON) tells them apart. */
  const uid = clr.uid ?? event;
  if (_rocketFired.has(uid)) return false;

  const ev = _ROCKET_EVENTS[event];
  if (!ev) { warnUnknown('rocket event', event); return false; }

  const alt_m  = (S.alt ?? 0) * 0.3048;
  const vel_ms = (S.spd ?? 0) * 0.5144;
  const rho    = _rhoSimple(alt_m);
  const dynQ   = 0.5 * rho * vel_ms * vel_ms;

  if (!ev.when({ clr, prevAlt, currAlt, alt_m, vel_ms, dynQ })) return false;
  _rocketFired.add(uid);
  if (ev.slow) _slowToRealtime();
  return true;
}

function _checkApproachBrief(prev, curr, ms) {
  if (!ms.approachBrief || _briefFired || _briefLock) return;
  if (!ms.approachBriefAlt) return;
  if (curr >= prev) return;

  if (prev > ms.approachBriefAlt && curr <= ms.approachBriefAlt) {
    _briefFired = true;
    /* Small delay — let PM callout finish first */
    setTimeout(() => _runBrief(ms.approachBrief, 0), 1800);
  }
}

function _runBrief(steps, i) {
  if (i >= steps.length) return;
  const { v, t } = steps[i];
  const voice = v === 'pf' ? _pfVoice : _pmVoice;
  const opts  = v === 'pf'
    ? { rate: 0.92, pitch: 0.88 }
    : { rate: 0.92, pitch: 1.18 };
  const u = _makeUtt(t, voice, opts);
  u.onend = () => setTimeout(() => _runBrief(steps, i + 1), 600);
  _safeSpeak(u);
}

/* ── Voice loader ── */
function _loadVoices() {
  const assign = () => {
    const voices = speechSynthesis.getVoices();
    if (!voices.length) return;

    const pref = (names) => voices.find(v =>
      names.some(n => v.name.toLowerCase().includes(n.toLowerCase()))
    ) || null;

    _pfVoice  = pref(['Daniel', 'Alex', 'Tom', 'David'])   || voices.find(v => !v.name.includes('Google')) || voices[0];
    _pmVoice  = pref(['Samantha', 'Karen', 'Moira', 'Fiona', 'Victoria', 'Allison', 'Ava', 'Susan', 'Zoe', 'Tessa', 'Veena', 'Serena', 'Kate'])
              || voices.find(v => v.name !== _pfVoice?.name && /samantha|karen|moira|fiona|victoria|allison|ava|susan|zoe|tessa|female|woman/i.test(v.name))
              || voices.find(v => v.name !== _pfVoice?.name) || voices[0];
    _atcVoice = pref(['Gordon', 'Tom', 'Oliver', 'Lee', 'Malcolm', 'Alex'])
              || voices.find(v => v.name !== _pfVoice?.name && v.name !== _pmVoice?.name
                               && v.lang.startsWith('en') && !v.name.match(/Fred|Ralph|Albert|Bruce/i))
              || _pfVoice;
    /* Narrator (SpaceX webcast host — male, "John") — professional, clear, slightly warm */
    _narratorVoice  = pref(['Oliver', 'Lee', 'Malcolm', 'Fred', 'Ralph', 'Bruce', 'Albert'])
                    || voices.find(v => v.name !== _pfVoice?.name && v.name !== _atcVoice?.name
                                     && v.lang.startsWith('en'))
                    || _pfVoice;
    /* Narrator 2 (SpaceX webcast host — female, "Lauren") — professional, clear, enthusiastic */
    _narrator2Voice = pref(['Serena', 'Kate', 'Martha', 'Helena', 'Veena', 'Tessa'])
                    || voices.find(v => v.name !== _pmVoice?.name && v.name !== _pfVoice?.name
                                     && v.lang.startsWith('en') && /female|woman|serena|kate|martha|helena/i.test(v.name))
                    || _pmVoice;
    console.log('[crew] _loadVoices — en voices:', voices.filter(v=>v.lang.startsWith('en')).map(v=>v.name));
    console.log('[crew] PF:', _pfVoice?.name, '| PM:', _pmVoice?.name, '| ATC:', _atcVoice?.name, '| NAR:', _narratorVoice?.name, '| NAR2:', _narrator2Voice?.name);
  };

  if (speechSynthesis.onvoiceschanged !== undefined) {
    speechSynthesis.onvoiceschanged = () => setCrewLang(_crewLang);
  }
  assign();
}

/* ── Speech helpers ── */
function _speak(text, voice, { rate = 1, pitch = 1, volume = 0.9 } = {}) {
  const u = _makeUtt(text, voice, { rate, pitch, volume });
  _safeSpeak(u);
}

function _makeUtt(text, voice, { rate = 1, pitch = 1, volume = 0.9 } = {}) {
  const u = new SpeechSynthesisUtterance(radioSpeech(text));   // the registration in radio form (core/callsign.js)
  if (voice) u.voice = voice;
  else if (_crewLang) u.lang = _crewLang;  // only hint language when using browser default voice
  u.rate   = rate;
  u.pitch  = pitch;
  u.volume = volume;
  return u;
}

function _safeSpeak(utt) {
  if (typeof speechSynthesis === 'undefined') return;
  console.log(`[crew] speak: "${utt.text.slice(0, 60)}" pending=${speechSynthesis.pending} speaking=${speechSynthesis.speaking}`);
  speak(utt);
}

function _playFile(src, onended) {
  const a = audioElement(src);
  const _gen = _crewGen;
  const handle = { stop() { a.pause(); a.src = ''; } };
  _radio.add(handle);
  a.volume = 0.9;
  a.onended = () => { _radio.delete(handle); if (_crewGen === _gen) onended?.(); };
  a.play().catch(() => { _radio.delete(handle); if (_crewGen === _gen) onended?.(); });
}

/* ── Radio chain playback ───────────────────────────────────────
   Plays an MP3 through the mission's commProfile radio chain.
   Falls back to plain Audio if Web Audio isn't available.
   ─────────────────────────────────────────────────────────────── */
/* Cockpit environments that blend engine noise into received comms */
const COCKPIT_PROFILES = {
  'vhf-aviation':    { bleedLevel: 0.025 }, // subtle engine under received ATC voice
  'cockpit-bf109':   { bleedLevel: 0.04 },
  'cockpit-c172':    { bleedLevel: 0.05 },
  'capsule-dragon':  { bleedLevel: 0.04 },
  'ip-spacex-crew':  { bleedLevel: 0.035 }, // Dragon life-support fan + thruster bleed
  'arc-5':           { bleedLevel: 0.09 },
};

export async function playRadio(src, { profile, onEnded } = {}) {
  const profileName = profile
    ?? S.mission?.commProfile
    ?? 'vhf-aviation';

  /* The transmission belongs to this mission: resetCrew() stops it, and a stopped one
     doesn't report its end into the next mission's script */
  const _gen  = _crewGen;
  const _done = () => { if (_crewGen === _gen) onEnded?.(); };
  try {
    /* The shared context (core/audio.js) — the same one sound.js plays the engine on,
       so the engine bleed node can be mixed in */
    const ctx          = audioContext();
    const bleedCfg     = COCKPIT_PROFILES[profileName];
    const envBleedNode = bleedCfg ? getEngineBleedNode() : null;

    if (!ctx) throw new Error('no AudioContext');

    let handle = null;
    handle = await playThroughChain(ctx, src, {
      profileName,
      destination:  audioOutput(),
      envBleedNode,
      bleedLevel:   bleedCfg?.bleedLevel ?? 0.08,
      onEnded: () => { if (handle) _radio.delete(handle); _done(); },
    });
    if (_crewGen !== _gen) { handle.stop(); return; }   // the mission ended while it loaded
    _radio.add(handle);
  } catch (e) {
    console.warn('[crew] radio chain failed, falling back:', e.message);
    if (_crewGen === _gen) _playFile(src, onEnded);
  }
}
