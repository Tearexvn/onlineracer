import { BALANCE_CONFIG } from '../config/balanceConfig';
import { clamp } from '../utils';

/**
 * Shared Positive Acceleration Energy Cost applied identically to Player & all 5 Bot tiers.
 *
 * Uses `effortSpeedMps` (runner's muscular propulsion speed, excluding free aero slipstream boost
 * and pre-turn forward dip) so:
 * - Free drafting speed lift incurs ZERO acceleration penalty.
 * - Accelerating hard with W, yo-yo erratic pacing, or accelerating back up after a collision
 *   slowdown incurs stamina/fatigue/HR cost scaled by `BALANCE_CONFIG.accelCostMult` (1.6x–1.9x).
 */
export const ACCEL_DEADZONE_MPS2 = 0.06; // Ignores tiny organic drift micro-wobbles
export const ACCEL_STAMINA_COST_FACTOR = 1.15; // Base stamina drain before BALANCE_CONFIG.accelCostMult
export const ACCEL_FATIGUE_COST_FACTOR = 0.22; // Base fatigue buildup before BALANCE_CONFIG.accelCostMult
export const ACCEL_HR_BOOST_FACTOR = 3.8; // Base HR target bump before BALANCE_CONFIG.accelCostMult
export const ACCEL_HR_BOOST_MAX = 8.5;

export interface AccelerationCostOutput {
  accelMps2: number;
  staminaCost: number;
  fatigueCost: number;
  hrBoostBpm: number;
}

/**
 * Writes the acceleration energy cost into `out` (zero-GC scratch object).
 */
export function applyAccelerationCost(
  effortSpeedMps: number,
  prevEffortSpeedMps: number,
  realDt: number,
  out: AccelerationCostOutput,
  wetAccelCostMult = 1.0
): AccelerationCostOutput {
  if (realDt <= 0.0001 || prevEffortSpeedMps <= 0.2) {
    out.accelMps2 = 0;
    out.staminaCost = 0;
    out.fatigueCost = 0;
    out.hrBoostBpm = 0;
    return out;
  }

  const rawAccel = (effortSpeedMps - prevEffortSpeedMps) / realDt;
  if (rawAccel <= ACCEL_DEADZONE_MPS2) {
    out.accelMps2 = 0;
    out.staminaCost = 0;
    out.fatigueCost = 0;
    out.hrBoostBpm = 0;
    return out;
  }

  // Cap extreme single-frame spikes cleanly and scale uniformly by BALANCE_CONFIG.accelCostMult * wet road factor
  const excess = clamp(rawAccel - ACCEL_DEADZONE_MPS2, 0, 2.2);
  const mult = BALANCE_CONFIG.accelCostMult * wetAccelCostMult;
  out.accelMps2 = rawAccel;
  out.staminaCost = excess * ACCEL_STAMINA_COST_FACTOR * mult * realDt;
  out.fatigueCost = excess * ACCEL_FATIGUE_COST_FACTOR * mult * realDt;
  out.hrBoostBpm = clamp(excess * ACCEL_HR_BOOST_FACTOR * mult, 0, ACCEL_HR_BOOST_MAX);
  return out;
}
