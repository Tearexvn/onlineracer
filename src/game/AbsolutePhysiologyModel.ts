import {
  AEROBIC_CRUISE_SPEED_MPS,
  BALANCE_CONFIG,
  ELITE_SUSTAINABLE_SPEED_MPS,
  MAX_SPRINT_SPEED_MPS,
  MIN_JOG_SPEED_MPS,
  RECOVERY_PACE_SPEED_MPS,
} from '../config/balanceConfig';
import {
  AERO_DRAFT_STAMINA_MULT,
  HYDRATED_FATIGUE_MULTIPLIER,
  RACE_DISTANCE_M,
} from '../constants';
import { AeroZone } from '../types';
import { clamp } from '../utils';

export const HR_MAX_BPM = 195;

export interface AbsolutePhysiologyState {
  stamina: number;
  fatigue: number;
  bonked: boolean;
  hydratedTimer: number;
  heartRate: number;
  driftBpm: number;
  zone5DurationSec: number;
}

export interface AbsolutePhysiologyStepParams {
  realDt: number;
  distanceDeltaM: number;
  distanceM: number;
  effortSpeedMps: number;
  /** Tier sustainable Zone 4 pace (sec/km) from BALANCE_CONFIG.physiologyTiers; defaults to reference 200s */
  sustainablePaceSec?: number;
  aeroZone: AeroZone;
  /** Optional smoothed aero stamina multiplier (e.g. from Player AerodynamicsSystem) */
  aeroStaminaMultOverride?: number;
  missedAidStations: number;
  isDehydrated: boolean;
  weatherCardiacDriftMult?: number;
  weatherStaminaBaseMult?: number;
  windOpenAirStaminaMult?: number;
  extraStaminaMult?: number;
  extraFatigueMult?: number;
  accelStaminaCost: number;
  accelFatigueCost: number;
  accelHrBoostBpm: number;
  microHrVarBpm?: number;
}

export interface AbsolutePhysiologyStepResult {
  targetHR: number;
  isRedlining: boolean;
  zone5StaminaMult: number;
  zone5FatigueMult: number;
}

/**
 * Shared Aerodynamic Stamina Multiplier derived from BALANCE_CONFIG.turbulencePenaltyMult.
 * - Slipstream (`draft`): -18% stamina drain (`AERO_DRAFT_STAMINA_MULT = 0.82`)
 * - Turbulent wake (`drag`): harsher drain scaled by `turbulencePenaltyMult` (~1.19x at 1.75x)
 */
export function getAeroStaminaMultiplier(aeroZone: AeroZone): number {
  if (aeroZone === 'draft') return AERO_DRAFT_STAMINA_MULT;
  if (aeroZone === 'drag') {
    return 1 + 0.11 * BALANCE_CONFIG.turbulencePenaltyMult;
  }
  return 1.0;
}

/**
 * Shared Aerodynamic Fatigue Multiplier (turbulent wake slightly accelerates muscular fatigue).
 */
export function getAeroFatigueMultiplier(aeroZone: AeroZone): number {
  if (aeroZone === 'drag') {
    return 1 + 0.08 * BALANCE_CONFIG.turbulencePenaltyMult;
  }
  return 1.0;
}

/**
 * Shared Aerodynamic Heart Rate offset (bpm).
 */
export function getAeroHrOffset(aeroZone: AeroZone): number {
  if (aeroZone === 'draft') return -3.5;
  if (aeroZone === 'drag') {
    return 3.0 * (0.45 + 0.55 * BALANCE_CONFIG.turbulencePenaltyMult); // ~4.2 bpm at 1.75x
  }
  return 0;
}

/**
 * Shared absolute speed -> base effort Heart Rate curve (identical for Player & ALL 5 Bot tiers).
 *
 * Calibrated around `ELITE_SUSTAINABLE_SPEED_MPS` (~3:20 /km = 5.00 m/s):
 * - 6:32 /km (2.55 m/s) -> ~115 bpm (Zone 1)
 * - 5:00 /km (3.33 m/s) -> ~133 bpm (Zone 2)
 * - 4:15 /km (3.92 m/s) -> ~146 bpm (Zone 3 — easy & sustainable)
 * - 3:50 /km (4.35 m/s) -> ~155 bpm (Zone 3/4 border)
 * - 3:30 /km (4.76 m/s) -> ~165 bpm (Zone 4 steady)
 * - 3:20 /km (5.00 m/s) -> ~170 bpm (Zone 4 high — clean & hydrated stays in Zone 4!)
 * - 3:15 /km (5.13 m/s) -> ~175 bpm (Zone 5 boundary)
 * - 3:00 /km (5.56 m/s) -> ~192 bpm (Deep Zone 5)
 */
export function computeAbsoluteBaseEffortHR(effortSpeedMps: number): number {
  if (effortSpeedMps <= ELITE_SUSTAINABLE_SPEED_MPS) {
    const frac = clamp(
      (effortSpeedMps - MIN_JOG_SPEED_MPS) / (ELITE_SUSTAINABLE_SPEED_MPS - MIN_JOG_SPEED_MPS),
      0,
      1
    );
    return 115 + frac * 55;
  }
  const over = clamp(
    (effortSpeedMps - ELITE_SUSTAINABLE_SPEED_MPS) /
      (MAX_SPRINT_SPEED_MPS - ELITE_SUSTAINABLE_SPEED_MPS),
    0,
    1.2
  );
  return 170 + over * 25;
}

/**
 * Shared Zone 5 redline multipliers (identical for Player & ALL 5 Bot tiers).
 * Uses BALANCE_CONFIG.zone5PenaltyMult (1.7–2.0x) once runner stays >175 bpm past grace window.
 */
export function computeZone5Penalties(
  heartRate: number,
  zone5DurationSec: number
): { isRedlining: boolean; staminaMult: number; fatigueMult: number; hrStrainBpm: number } {
  const grace = BALANCE_CONFIG.zone5GraceSec;
  if (heartRate > 175 && zone5DurationSec > grace) {
    const z5Depth = clamp((heartRate - 175) / (HR_MAX_BPM - 175), 0, 1);
    const ramp = clamp((zone5DurationSec - grace) / 1.6, 0, 1);
    const mult = BALANCE_CONFIG.zone5PenaltyMult;
    return {
      isRedlining: true,
      staminaMult: 1 + ramp * (0.35 + z5Depth * 0.25) * mult, // ~1.63x – 2.08x
      fatigueMult: 1 + ramp * (0.5 + z5Depth * 0.3) * mult, // ~1.90x – 2.44x
      hrStrainBpm: ramp * (1.8 + z5Depth * 2.2) * Math.max(1, mult - 0.65),
    };
  }
  return { isRedlining: false, staminaMult: 1.0, fatigueMult: 1.0, hrStrainBpm: 0 };
}

/**
 * Shared absolute maximum achievable speed cap based on Stamina bonk, Muscle Fatigue,
 * and the runner's physiological ceiling (`sustainablePaceSec` from BALANCE_CONFIG.physiologyTiers).
 */
export function getAbsoluteMaxAchievableSpeed(
  stamina: number,
  fatigue: number,
  bonked: boolean,
  sustainablePaceSec: number = BALANCE_CONFIG.eliteSustainablePaceSec
): number {
  const tierScale = (1000 / Math.max(150, sustainablePaceSec)) / ELITE_SUSTAINABLE_SPEED_MPS;
  if (bonked) {
    return Math.max(1.95, 3.05 * Math.min(1, tierScale)); // Capped until stamina recovers >= 15%
  }

  let maxSpeed = MAX_SPRINT_SPEED_MPS * tierScale;

  // Heavy legs penalty when Muscle Fatigue > 75%
  if (fatigue > 75) {
    const over = (fatigue - 75) / 25; // 0..1
    maxSpeed -= over * over * 2.1 * tierScale;
  } else if (fatigue > 58) {
    const mild = (fatigue - 58) / 17;
    maxSpeed -= mild * 0.22 * tierScale;
  }

  // Slight top-end drop when stamina is very low (< 20%)
  if (stamina < 20) {
    const lowRatio = (20 - stamina) / 20;
    maxSpeed -= lowRatio * 0.48 * tierScale;
  }

  return Math.max(Math.min(MIN_JOG_SPEED_MPS, maxSpeed), maxSpeed);
}

/**
 * Single Shared Absolute Physiology Step (zero-GC, mutates `state` and writes into `out`).
 *
 * Used identically by both the Player (via PacingSystem + HeartRateModel) and ALL 5 Bot tiers
 * (via BotPsychologyEngine) so everyone races with the exact same Elite physiological engine.
 */
export function stepAbsolutePhysiology(
  state: AbsolutePhysiologyState,
  params: AbsolutePhysiologyStepParams,
  out: AbsolutePhysiologyStepResult
): AbsolutePhysiologyStepResult {
  const {
    realDt,
    distanceDeltaM,
    distanceM,
    effortSpeedMps,
    sustainablePaceSec = BALANCE_CONFIG.eliteSustainablePaceSec,
    aeroZone,
    missedAidStations,
    isDehydrated,
    weatherCardiacDriftMult = 1.0,
    weatherStaminaBaseMult = 1.0,
    windOpenAirStaminaMult = 1.0,
    extraStaminaMult = 1.0,
    extraFatigueMult = 1.0,
    accelStaminaCost,
    accelFatigueCost,
    accelHrBoostBpm,
    microHrVarBpm = 0,
  } = params;

  if (state.hydratedTimer > 0) {
    state.hydratedTimer = Math.max(0, state.hydratedTimer - realDt);
  }

  // Map runner's absolute speed onto the single shared physiological curve via thin tier ceiling
  // (preserves exact HR Lag, Cardiac Drift, Zone 5 @ 175 bpm & all 4 1.6x–2.0x mistake penalties!)
  const runnerSustainableSpeed = 1000 / Math.max(150, sustainablePaceSec);
  const curveSpeedMps = effortSpeedMps * (ELITE_SUSTAINABLE_SPEED_MPS / runnerSustainableSpeed);

  const dehyActive = isDehydrated || missedAidStations > 0;
  const dehyMult = BALANCE_CONFIG.dehydrationPenaltyMult;

  // ---------------- 1. REALISTIC HEART RATE (LAG + CARDIAC DRIFT + ZONE 5) ----------------
  const baseEffortHR = computeAbsoluteBaseEffortHR(curveSpeedMps);
  const aeroHrOffset = getAeroHrOffset(aeroZone);

  const progress = clamp(distanceM / RACE_DISTANCE_M, 0, 1);
  const secondHalfProgress = clamp((progress - 0.3) / 0.7, 0, 1);
  const missedDrift = missedAidStations * 2.5 * dehyMult;
  const dryThroatDrift = isDehydrated ? 3.0 * dehyMult : 0;

  const desiredDrift = clamp(
    (secondHalfProgress * 3.8 + (state.fatigue / 100) * 5.2) * weatherCardiacDriftMult +
      missedDrift * Math.max(1.0, weatherCardiacDriftMult) +
      dryThroatDrift,
    0,
    24.0
  );

  // Hydration slows drift progression cleanly during the 18s buff window
  const driftRate = state.hydratedTimer > 0 ? 0.045 : dehyActive ? 0.22 : 0.14;
  state.driftBpm += (desiredDrift - state.driftBpm) * Math.min(1, realDt * driftRate);

  const hydrationRelief =
    state.hydratedTimer > 0 ? -6.2 * clamp(state.hydratedTimer / 3.0, 0, 1) : 0;

  // Current Zone 5 penalty & extra thermal/cardiac strain
  const z5 = computeZone5Penalties(state.heartRate, state.zone5DurationSec);

  const targetHR = clamp(
    baseEffortHR +
      aeroHrOffset +
      state.driftBpm +
      hydrationRelief +
      accelHrBoostBpm +
      z5.hrStrainBpm +
      microHrVarBpm,
    88,
    HR_MAX_BPM
  );

  // Physiological HR lag (rises faster than it recovers: 6.2s up, 9.2s down)
  const tau = targetHR >= state.heartRate ? 6.2 : 9.2;
  const alpha = 1 - Math.exp(-realDt / tau);
  state.heartRate = clamp(state.heartRate + (targetHR - state.heartRate) * alpha, 85, HR_MAX_BPM);

  if (state.heartRate > 175) {
    state.zone5DurationSec += realDt;
  } else {
    state.zone5DurationSec = Math.max(0, state.zone5DurationSec - realDt * 2.6);
  }

  // Re-evaluate Zone 5 multipliers after HR update
  const z5Now = computeZone5Penalties(state.heartRate, state.zone5DurationSec);

  // ---------------- 2. ABSOLUTE STAMINA CURVE (ELITE CEILING @ ~3:20 /KM) ----------------
  const aeroStamMult =
    params.aeroStaminaMultOverride !== undefined
      ? params.aeroStaminaMultOverride
      : getAeroStaminaMultiplier(aeroZone);
  const dehyStamMult = dehyActive ? 1 + 0.1 * dehyMult : 1.0; // ~1.18x when dehydrated
  // Drafting shields runner from most headwind resistance; open-air pays full wind stamina cost
  const effectiveWindStamMult =
    aeroZone === 'draft' && windOpenAirStaminaMult > 1.0
      ? 1 + (windOpenAirStaminaMult - 1.0) * 0.22
      : windOpenAirStaminaMult;
  const totalStamMult =
    aeroStamMult *
    z5Now.staminaMult *
    dehyStamMult *
    weatherStaminaBaseMult *
    effectiveWindStamMult *
    extraStaminaMult;

  if (curveSpeedMps <= RECOVERY_PACE_SPEED_MPS) {
    // Recovery pace: actively restores stamina (reduced slightly if dehydrated)
    const recIntensity = clamp(
      (RECOVERY_PACE_SPEED_MPS - curveSpeedMps) / (RECOVERY_PACE_SPEED_MPS - MIN_JOG_SPEED_MPS),
      0,
      1
    );
    const recoverRate = (1.05 + recIntensity * 2.35) / (dehyActive ? 1.15 : 1.0);
    state.stamina = clamp(state.stamina + recoverRate * realDt, 0, 100);
  } else if (curveSpeedMps <= AEROBIC_CRUISE_SPEED_MPS) {
    // Easy-steady aerobic zone: very gentle drain (~0.00 -> 0.18%/s)
    const ratio =
      (curveSpeedMps - RECOVERY_PACE_SPEED_MPS) /
      (AEROBIC_CRUISE_SPEED_MPS - RECOVERY_PACE_SPEED_MPS);
    const drainRate = ratio * 0.18 * totalStamMult;
    state.stamina = clamp(state.stamina - drainRate * realDt, 0, 100);
  } else if (curveSpeedMps <= ELITE_SUSTAINABLE_SPEED_MPS) {
    // Tempo -> Tier Sustainable Threshold: smooth ramp (0.18 -> 0.78%/s)
    const ratio =
      (curveSpeedMps - AEROBIC_CRUISE_SPEED_MPS) /
      (ELITE_SUSTAINABLE_SPEED_MPS - AEROBIC_CRUISE_SPEED_MPS);
    const drainRate = (0.18 + ratio * 0.36 + ratio * ratio * 0.24) * totalStamMult;
    state.stamina = clamp(state.stamina - drainRate * realDt, 0, 100);
  } else {
    // Above Tier Sustainable Threshold: steep anaerobic burn
    const over = clamp(
      (curveSpeedMps - ELITE_SUSTAINABLE_SPEED_MPS) /
        (MAX_SPRINT_SPEED_MPS - ELITE_SUSTAINABLE_SPEED_MPS),
      0,
      1.3
    );
    const drainRate = (0.78 + over * 2.15 + over * over * 3.2) * totalStamMult;
    state.stamina = clamp(state.stamina - drainRate * realDt, 0, 100);
  }

  // Shared positive acceleration stamina cost (0 on free drafting lift)
  if (accelStaminaCost > 0) {
    state.stamina = clamp(state.stamina - accelStaminaCost, 0, 100);
  }

  // Bonk state hysteresis
  if (state.stamina <= 0.1) {
    state.stamina = 0;
    state.bonked = true;
  } else if (state.bonked && state.stamina >= 15) {
    state.bonked = false;
  }

  // ---------------- 3. ABSOLUTE MUSCLE FATIGUE CURVE ----------------
  let effortFatMult = 1.0;
  if (curveSpeedMps <= RECOVERY_PACE_SPEED_MPS) {
    effortFatMult = 0.52;
  } else if (curveSpeedMps <= AEROBIC_CRUISE_SPEED_MPS) {
    const ratio =
      (curveSpeedMps - RECOVERY_PACE_SPEED_MPS) /
      (AEROBIC_CRUISE_SPEED_MPS - RECOVERY_PACE_SPEED_MPS);
    effortFatMult = 0.52 + ratio * 0.33; // 0.52 -> 0.85
  } else if (curveSpeedMps <= ELITE_SUSTAINABLE_SPEED_MPS) {
    const ratio =
      (curveSpeedMps - AEROBIC_CRUISE_SPEED_MPS) /
      (ELITE_SUSTAINABLE_SPEED_MPS - AEROBIC_CRUISE_SPEED_MPS);
    effortFatMult = 0.85 + ratio * 0.43; // 0.85 -> 1.28
  } else {
    const over = clamp(
      (curveSpeedMps - ELITE_SUSTAINABLE_SPEED_MPS) /
        (MAX_SPRINT_SPEED_MPS - ELITE_SUSTAINABLE_SPEED_MPS),
      0,
      1.3
    );
    effortFatMult = 1.28 + over * 1.65;
  }

  // Pushing hard while Stamina is low rapidly spikes muscle fatigue
  if (state.stamina < 30 && curveSpeedMps > RECOVERY_PACE_SPEED_MPS) {
    const lowRatio = (30 - state.stamina) / 30;
    effortFatMult += lowRatio * 1.75;
  }

  if (state.hydratedTimer > 0) {
    effortFatMult *= HYDRATED_FATIGUE_MULTIPLIER;
  }

  const dehyFatMult = dehyActive ? 1 + 0.12 * dehyMult : 1.0; // ~1.22x when dehydrated
  const aeroFatMult = getAeroFatigueMultiplier(aeroZone);

  effortFatMult *= z5Now.fatigueMult * dehyFatMult * aeroFatMult * extraFatigueMult;

  state.fatigue = clamp(
    state.fatigue +
      distanceDeltaM * BALANCE_CONFIG.baseFatiguePerMeter * effortFatMult +
      accelFatigueCost,
    0,
    100
  );

  out.targetHR = targetHR;
  out.isRedlining = z5Now.isRedlining;
  out.zone5StaminaMult = z5Now.staminaMult;
  out.zone5FatigueMult = z5Now.fatigueMult;
  return out;
}
