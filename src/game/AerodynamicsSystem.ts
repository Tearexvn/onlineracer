import {
  AERO_DRAFT_END_RATIO,
  AERO_DRAFT_STAMINA_MULT,
  AERO_DRAG_STAMINA_MULT,
  AERO_FLARE_X,
  AERO_MAX_LENGTH_WORLD,
  AERO_MAX_OPACITY,
  AERO_MIN_DZ_WORLD,
  AERO_MIN_LENGTH_WORLD,
  AERO_MIN_OPACITY,
  AERO_MIN_SPEED_MPS,
  AERO_RIBBON_BAND_HALF,
  AERO_SHOULDER_X,
  AERO_STATE_DEBOUNCE_S,
  MAX_BASE_SPEED_MPS,
  WORLD_Z_PER_METER,
} from '../constants';
import { AeroEvaluation, AeroZone, RunnerState } from '../types';
import { clamp, lerp } from '../utils';

export interface WakeMetrics {
  active: boolean;
  intensity: number; // 0..1
  lengthWorld: number; // 0 or 2.5..7.6 world meters
  opacity: number; // 0 or 0.08..0.21
}

/**
 * Computes wake intensity, length, and opacity for a runner based on speed.
 */
export function computeWakeMetrics(speedMps: number): WakeMetrics {
  if (speedMps <= AERO_MIN_SPEED_MPS) {
    return { active: false, intensity: 0, lengthWorld: 0, opacity: 0 };
  }
  const intensity = clamp(
    (speedMps - AERO_MIN_SPEED_MPS) / (MAX_BASE_SPEED_MPS - AERO_MIN_SPEED_MPS),
    0,
    1
  );
  // Subtle fade-in just above threshold so ribbons don't pop harshly
  const ramp = clamp((speedMps - AERO_MIN_SPEED_MPS) / 0.25, 0, 1);
  return {
    active: true,
    intensity,
    lengthWorld: lerp(AERO_MIN_LENGTH_WORLD, AERO_MAX_LENGTH_WORLD, intensity),
    opacity: lerp(AERO_MIN_OPACITY, AERO_MAX_OPACITY, intensity) * ramp,
  };
}

/**
 * Computes the lateral X offset of each V-ribbon centerline at normalized longitudinal fraction u (0..1).
 */
export function getWakeRibbonOffsetX(u: number): number {
  return AERO_SHOULDER_X + u * AERO_FLARE_X;
}

/**
 * Fast O(N) in-place Insertion Sort for nearly-sorted runner arrays (zero allocation).
 * Keeps runners ordered ascending by `distanceM`.
 */
export function sortRunnersByDistance(runners: RunnerState[]): void {
  const n = runners.length;
  for (let i = 1; i < n; i++) {
    const key = runners[i];
    const keyDist = key.distanceM;
    let j = i - 1;
    while (j >= 0 && runners[j].distanceM > keyDist) {
      runners[j + 1] = runners[j];
      j--;
    }
    runners[j + 1] = key;
  }
}

/**
 * Evaluates the instantaneous aerodynamic zone of `follower` using a `sortedRunners` array
 * (ascending by `distanceM`). Only scans the immediate forward window `0 < dzWorld <= AERO_MAX_LENGTH_WORLD`.
 * Zero object allocations.
 */
export function evaluateInstantAeroZone(
  follower: RunnerState,
  sortedRunners: readonly RunnerState[]
): AeroZone {
  let inDrag = false;
  const maxOuterX = AERO_SHOULDER_X + AERO_FLARE_X + AERO_RIBBON_BAND_HALF;
  const followerDist = follower.distanceM;
  const maxDistM = followerDist + AERO_MAX_LENGTH_WORLD / WORLD_Z_PER_METER;
  const minDistM = followerDist + AERO_MIN_DZ_WORLD / WORLD_Z_PER_METER;

  // Binary search to first runner with distanceM >= minDistM (skips all runners behind!)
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

  for (let i = lo; i < sortedRunners.length; i++) {
    const lead = sortedRunners[i];
    if (lead.distanceM > maxDistM) break; // Early exit past wake window!
    if (lead.id === follower.id || lead.speedMps <= AERO_MIN_SPEED_MPS) continue;

    const dx = Math.abs(follower.x - lead.x);
    if (dx > maxOuterX) continue;

    const dzWorld = (lead.distanceM - followerDist) * WORLD_Z_PER_METER;
    const intensity = clamp(
      (lead.speedMps - AERO_MIN_SPEED_MPS) / (MAX_BASE_SPEED_MPS - AERO_MIN_SPEED_MPS),
      0,
      1
    );
    const wakeLen = lerp(AERO_MIN_LENGTH_WORLD, AERO_MAX_LENGTH_WORLD, intensity);
    if (dzWorld > wakeLen) continue;

    const u = dzWorld / wakeLen;
    const ribbonX = getWakeRibbonOffsetX(u);
    if (dx > ribbonX + AERO_RIBBON_BAND_HALF) continue;

    if (u <= AERO_DRAFT_END_RATIO) {
      const innerPocketHalf = Math.max(0.3, ribbonX - 0.11);
      if (dx <= innerPocketHalf) {
        return 'draft';
      }
      inDrag = true;
    } else {
      inDrag = true;
    }
  }

  return inDrag ? 'drag' : 'normal';
}

/**
 * Manages smoothed/debounced aerodynamic state for the player (reusable return scratch object).
 */
export class AerodynamicsSystem {
  private currentZone: AeroZone = 'normal';
  private pendingZone: AeroZone = 'normal';
  private pendingTimer = 0;
  private smoothedMultiplier = 1.0;
  private readonly evalScratch: AeroEvaluation = {
    zone: 'normal',
    rawZone: 'normal',
    staminaDrainMultiplier: 1.0,
  };

  public reset(): void {
    this.currentZone = 'normal';
    this.pendingZone = 'normal';
    this.pendingTimer = 0;
    this.smoothedMultiplier = 1.0;
  }

  public updatePlayer(
    realDt: number,
    player: RunnerState,
    sortedRunners: readonly RunnerState[]
  ): AeroEvaluation {
    const rawZone = evaluateInstantAeroZone(player, sortedRunners);

    if (rawZone !== this.currentZone) {
      if (rawZone === this.pendingZone) {
        this.pendingTimer += realDt;
        if (this.pendingTimer >= AERO_STATE_DEBOUNCE_S) {
          this.currentZone = rawZone;
          this.pendingTimer = 0;
        }
      } else {
        this.pendingZone = rawZone;
        this.pendingTimer = realDt;
      }
    } else {
      this.pendingZone = rawZone;
      this.pendingTimer = 0;
    }

    const targetMult =
      this.currentZone === 'draft'
        ? AERO_DRAFT_STAMINA_MULT
        : this.currentZone === 'drag'
          ? AERO_DRAG_STAMINA_MULT
          : 1.0;

    this.smoothedMultiplier = lerp(
      this.smoothedMultiplier,
      targetMult,
      Math.min(1, realDt * 6.5)
    );

    this.evalScratch.zone = this.currentZone;
    this.evalScratch.rawZone = rawZone;
    this.evalScratch.staminaDrainMultiplier = this.smoothedMultiplier;
    return this.evalScratch;
  }
}
