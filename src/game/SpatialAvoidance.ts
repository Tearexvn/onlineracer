import { BOT_AVOIDANCE_CONFIG } from '../config/balanceConfig';
import { RUNNER_MAX_X, WORLD_Z_PER_METER } from '../constants';
import { AIRunnerState, RunnerState } from '../types';
import { clamp } from '../utils';

export interface SpatialAvoidanceOutput {
  targetX: number;
  desiredSpeedMps: number;
  laneOverridden: boolean;
  speedYielded: boolean;
}

// Derived race-meter windows (precomputed once at module load, zero runtime division)
const FORWARD_LOOKAHEAD_M = BOT_AVOIDANCE_CONFIG.forwardLookaheadWorldM / WORLD_Z_PER_METER; // ~20.7m
const SAFE_FOLLOW_GAP_M = BOT_AVOIDANCE_CONFIG.safeFollowGapWorldM / WORLD_Z_PER_METER; // ~4.57m
const BLIND_BEHIND_M = BOT_AVOIDANCE_CONFIG.blindSpotBehindWorldM / WORLD_Z_PER_METER; // ~5.54m
const BLIND_AHEAD_M = BOT_AVOIDANCE_CONFIG.blindSpotAheadWorldM / WORLD_Z_PER_METER; // ~7.50m
const LANE_BOUND_X = RUNNER_MAX_X - 0.4;

/**
 * Binary search for first runner index with `distanceM >= minDistM` inside ascending-sorted array.
 */
function lowerBoundIndex(sortedRunners: readonly RunnerState[], minDistM: number): number {
  let lo = 0;
  let hi = sortedRunners.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sortedRunners[mid].distanceM < minDistM) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Checks whether shifting into `candidateX` is clear of side-by-side blind-spot runners
 * AND clear of immediate slower obstacles straight ahead. Zero allocations.
 */
function isLaneClear(
  candidateX: number,
  bot: AIRunnerState,
  desiredSpeedMps: number,
  sortedRunners: readonly RunnerState[],
  startIdx: number,
  maxScanDistM: number
): boolean {
  const clearX = BOT_AVOIDANCE_CONFIG.sideClearanceX;
  const sameLaneX = BOT_AVOIDANCE_CONFIG.sameLaneHalfWidthX;

  for (let i = startIdx; i < sortedRunners.length; i++) {
    const other = sortedRunners[i];
    if (other.distanceM > maxScanDistM) break;
    if (other.id === bot.id || other.finished) continue;

    const dm = other.distanceM - bot.distanceM;
    const dxToCand = Math.abs(other.x - candidateX);

    // 1. Blind-spot side-by-side check: [-BLIND_BEHIND_M .. +BLIND_AHEAD_M]
    if (dm >= -BLIND_BEHIND_M && dm <= BLIND_AHEAD_M) {
      if (dxToCand < clearX) return false;
      // Also ensure nobody is directly between bot.x and candidateX (swept transition path!)
      const minPathX = Math.min(bot.x, candidateX) - 0.55;
      const maxPathX = Math.max(bot.x, candidateX) + 0.55;
      if (other.x >= minPathX && other.x <= maxPathX && Math.abs(dm) <= SAFE_FOLLOW_GAP_M * 0.9) {
        return false;
      }
    }

    // 2. Immediate forward block in candidate lane
    if (dm > 0.3 && dm <= FORWARD_LOOKAHEAD_M * 0.72 && dxToCand < sameLaneX) {
      if (other.speedMps < desiredSpeedMps - 0.05 || dm < SAFE_FOLLOW_GAP_M) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Checks whether the lateral transition from `bot.x` toward `proposedTargetX`
 * crosses through a runner riding in the bot's blind spot (`[-BLIND_BEHIND_M .. +BLIND_AHEAD_M]`).
 */
function hasBlindSpotConflict(
  bot: AIRunnerState,
  proposedTargetX: number,
  sortedRunners: readonly RunnerState[],
  startIdx: number
): boolean {
  const dir = Math.sign(proposedTargetX - bot.x);
  if (dir === 0) return false;

  const checkNearX = bot.x + dir * 0.38;
  const checkFarX = bot.x + dir * Math.min(Math.abs(proposedTargetX - bot.x) + 0.45, 1.85);
  const loX = Math.min(checkNearX, checkFarX);
  const hiX = Math.max(checkNearX, checkFarX);
  const maxDistM = bot.distanceM + BLIND_AHEAD_M;

  for (let i = startIdx; i < sortedRunners.length; i++) {
    const other = sortedRunners[i];
    if (other.distanceM > maxDistM) break;
    if (other.id === bot.id || other.finished) continue;

    const dm = other.distanceM - bot.distanceM;
    if (dm < -BLIND_BEHIND_M) continue;

    if (other.x >= loX && other.x <= hiX) {
      return true;
    }
  }
  return false;
}

/**
 * Lightweight 2D `(x, z)` Spatial Collision Avoidance (runs at AI ~6.6 Hz, zero GC).
 *
 * - Inactive during natural start-line pack jostling (`distanceM <= 150m`).
 * - Past 150m:
 *   1. Forward Lookahead: detects slower runners ahead in same lane -> steers early into clear
 *      side lane via SteeringPhysics, or smoothly yields speed to safe follow gap if boxed in.
 *   2. Blind-Spot Clearance: before executing ANY lateral lane change (overtake, drafting, pack
 *      formation, or aid station entry), verifies side lane is clear; holds lane & nudges pace
 *      to clear past side-by-side runner instead of swerving into them.
 *   3. Tier Realism: Elite/Semi-Pro ~99% compliant; lower tiers clean on open road with tiny
 *      realistic hesitation chance when crowded near 4-table aid stations.
 */
export function evaluateSpatialAvoidance(
  bot: AIRunnerState,
  proposedTargetX: number,
  desiredSpeedMps: number,
  sortedRunners: readonly RunnerState[],
  nearAidStation: boolean,
  out: SpatialAvoidanceOutput
): SpatialAvoidanceOutput {
  out.targetX = proposedTargetX;
  out.desiredSpeedMps = desiredSpeedMps;
  out.laneOverridden = false;
  out.speedYielded = false;

  // Preserve natural start-line pack jostling during 0..150m
  if (bot.distanceM <= BOT_AVOIDANCE_CONFIG.startPhaseMeters) {
    return out;
  }

  // Tier-based compliance (Elite/Semi-Pro ~99%+; lower tiers very clean with slight aid-station hesitation)
  const compliance = nearAidStation
    ? BOT_AVOIDANCE_CONFIG.complianceNearStation[bot.tier]
    : BOT_AVOIDANCE_CONFIG.complianceOpenRoad[bot.tier];
  if (compliance < 0.999 && Math.random() > compliance) {
    return out;
  }

  const startIdx = lowerBoundIndex(sortedRunners, bot.distanceM - BLIND_BEHIND_M);
  const maxScanDistM = bot.distanceM + FORWARD_LOOKAHEAD_M;

  // ---------------- STEP 1: FORWARD OBSTACLE LOOKAHEAD ----------------
  let closestBlocker: RunnerState | null = null;
  let closestDm = Infinity;

  for (let i = startIdx; i < sortedRunners.length; i++) {
    const other = sortedRunners[i];
    if (other.distanceM > maxScanDistM) break;
    if (other.id === bot.id || other.finished) continue;

    const dm = other.distanceM - bot.distanceM;
    if (dm <= 0.35) continue;

    if (Math.abs(other.x - bot.x) < BOT_AVOIDANCE_CONFIG.sameLaneHalfWidthX) {
      const closingFast = other.speedMps < desiredSpeedMps - 0.04;
      const tooClose = dm < SAFE_FOLLOW_GAP_M * 1.15;
      if ((closingFast || tooClose) && dm < closestDm) {
        closestDm = dm;
        closestBlocker = other;
      }
    }
  }

  if (closestBlocker !== null) {
    const shift = BOT_AVOIDANCE_CONFIG.overtakeShiftX;
    // Prefer side with more open road (or right when heading into aid station)
    const preferRight = nearAidStation ? true : closestBlocker.x <= 0;
    const cand1 = clamp(
      closestBlocker.x + (preferRight ? shift : -shift),
      -LANE_BOUND_X,
      LANE_BOUND_X
    );
    const cand2 = clamp(
      closestBlocker.x + (preferRight ? -shift : shift),
      -LANE_BOUND_X,
      LANE_BOUND_X
    );

    const cand1Valid =
      Math.abs(cand1 - closestBlocker.x) >= 1.05 &&
      isLaneClear(cand1, bot, desiredSpeedMps, sortedRunners, startIdx, maxScanDistM);
    const cand2Valid =
      !cand1Valid &&
      Math.abs(cand2 - closestBlocker.x) >= 1.05 &&
      isLaneClear(cand2, bot, desiredSpeedMps, sortedRunners, startIdx, maxScanDistM);

    if (cand1Valid) {
      out.targetX = cand1;
      out.laneOverridden = true;
    } else if (cand2Valid) {
      out.targetX = cand2;
      out.laneOverridden = true;
    } else {
      // Boxed in on both sides -> yield speed smoothly to maintain safe follow gap (~1.28 world m)
      const yieldFactor = closestDm < SAFE_FOLLOW_GAP_M ? 0.91 : 0.985;
      out.desiredSpeedMps = Math.min(desiredSpeedMps, Math.max(1.9, closestBlocker.speedMps * yieldFactor));
      out.targetX = bot.x; // Hold current lane safely while waiting for gap
      out.laneOverridden = true;
      out.speedYielded = true;
      return out;
    }
  }

  // ---------------- STEP 2: BLIND-SPOT SIDE CLEARANCE BEFORE LATERAL SHIFT ----------------
  if (Math.abs(out.targetX - bot.x) > 0.35) {
    if (hasBlindSpotConflict(bot, out.targetX, sortedRunners, startIdx)) {
      // Delay lane shift so Bot doesn't swerve sideways into a runner riding alongside!
      out.targetX = bot.x;
      out.laneOverridden = true;
      // Gently clear past or tuck behind depending on whether road straight ahead is open
      if (closestBlocker === null && bot.stamina > 30) {
        out.desiredSpeedMps = desiredSpeedMps * 1.02;
      } else {
        out.desiredSpeedMps = desiredSpeedMps * 0.97;
        out.speedYielded = true;
      }
    }
  }

  return out;
}

/**
 * Ultra-light per-frame tailgate brake safety net (past 150m, checks only 1–3 immediate forward neighbors).
 * Prevents sudden rear-end collisions between 6.6 Hz AI decision ticks if another runner cuts in abruptly.
 */
export function applyImmediateTailgateGuard(
  bot: AIRunnerState,
  desiredSpeedMps: number,
  sortedRunners: readonly RunnerState[]
): number {
  if (bot.distanceM <= BOT_AVOIDANCE_CONFIG.startPhaseMeters) return desiredSpeedMps;
  if (bot.tier !== 'elite' && bot.tier !== 'semi_pro' && bot.iq < 55) return desiredSpeedMps;

  const startIdx = lowerBoundIndex(sortedRunners, bot.distanceM + 0.25);
  const guardDistM = SAFE_FOLLOW_GAP_M * 0.88; // ~4.0 race meters (~1.12 world m > 0.73 collision radius!)
  const maxDistM = bot.distanceM + guardDistM;

  for (let i = startIdx; i < sortedRunners.length; i++) {
    const other = sortedRunners[i];
    if (other.distanceM > maxDistM) break;
    if (other.id === bot.id || other.finished) continue;

    if (Math.abs(other.x - bot.x) < 0.76 && other.speedMps < desiredSpeedMps) {
      return Math.min(desiredSpeedMps, Math.max(1.9, other.speedMps * 0.94));
    }
  }
  return desiredSpeedMps;
}
