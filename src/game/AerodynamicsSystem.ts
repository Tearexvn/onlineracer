import { WIND_CONFIG } from '../config/balanceConfig';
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
  opacity: number; // 0 or 0.008..0.022
}

export interface DraftingCluster {
  active: boolean;
  minX: number;
  maxX: number;
  frontDistM: number;
  rearDistM: number;
  avgSpeedMps: number;
  memberCount: number;
  wakeLengthWorld: number;
}

export const MAX_DRAFTING_CLUSTERS = 16;

export class DraftingClusterSet {
  public readonly clusters: DraftingCluster[] = [];
  public count = 0;
  public readonly clusteredRunnerIds = new Set<string>();
  // Pre-allocated union-find buffers (max 64 runners -> zero GC)
  private readonly parent = new Int16Array(64);

  constructor() {
    for (let i = 0; i < MAX_DRAFTING_CLUSTERS; i++) {
      this.clusters.push({
        active: false,
        minX: 0,
        maxX: 0,
        frontDistM: 0,
        rearDistM: 0,
        avgSpeedMps: 0,
        memberCount: 0,
        wakeLengthWorld: 0,
      });
    }
  }

  private findRoot(i: number): number {
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]];
      i = this.parent[i];
    }
    return i;
  }

  /**
   * Builds merged `DraftingCluster`s from an ascending distance-sorted runner list (~6.6 Hz, zero GC).
   * Runners within `clusterMergeX` laterally and `clusterMergeWorldZ` longitudinally merge into
   * one contiguous drafting shadow zone.
   */
  public rebuild(sortedRunners: readonly RunnerState[], headwindMps = 0): void {
    this.count = 0;
    this.clusteredRunnerIds.clear();
    for (let i = 0; i < MAX_DRAFTING_CLUSTERS; i++) {
      this.clusters[i].active = false;
    }

    const n = Math.min(sortedRunners.length, 64);
    if (n < 2) return;

    for (let i = 0; i < n; i++) {
      this.parent[i] = i;
    }

    const mergeDistM = WIND_CONFIG.clusterMergeWorldZ / WORLD_Z_PER_METER;
    const mergeX = WIND_CONFIG.clusterMergeX;

    // Union nearby wake-generating runners using sorted forward window (O(N * k))
    for (let i = 0; i < n; i++) {
      const a = sortedRunners[i];
      if (a.finished || a.speedMps + headwindMps * 0.5 <= AERO_MIN_SPEED_MPS * 0.85) continue;

      for (let j = i + 1; j < n; j++) {
        const b = sortedRunners[j];
        if (b.distanceM - a.distanceM > mergeDistM) break;
        if (b.finished || b.speedMps + headwindMps * 0.5 <= AERO_MIN_SPEED_MPS * 0.85) continue;

        if (Math.abs(a.x - b.x) <= mergeX) {
          const ra = this.findRoot(i);
          const rb = this.findRoot(j);
          if (ra !== rb) this.parent[rb] = ra;
        }
      }
    }

    // Aggregate each connected component with memberCount >= 2 into pre-allocated slots
    for (let i = 0; i < n; i++) {
      if (this.parent[i] !== i) continue;
      let memberCount = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      let frontDistM = -Infinity;
      let rearDistM = Infinity;
      let speedSum = 0;

      for (let j = 0; j < n; j++) {
        if (this.findRoot(j) !== i) continue;
        const r = sortedRunners[j];
        memberCount++;
        if (r.x < minX) minX = r.x;
        if (r.x > maxX) maxX = r.x;
        if (r.distanceM > frontDistM) frontDistM = r.distanceM;
        if (r.distanceM < rearDistM) rearDistM = r.distanceM;
        speedSum += r.speedMps;
      }

      if (memberCount >= 2 && this.count < MAX_DRAFTING_CLUSTERS) {
        const avgSpeed = speedSum / memberCount;
        const intensity = clamp(
          (avgSpeed - AERO_MIN_SPEED_MPS) / (MAX_BASE_SPEED_MPS - AERO_MIN_SPEED_MPS),
          0,
          1
        );
        const c = this.clusters[this.count++];
        c.active = true;
        c.minX = minX - 0.32;
        c.maxX = maxX + 0.32;
        c.frontDistM = frontDistM;
        c.rearDistM = rearDistM;
        c.avgSpeedMps = avgSpeed;
        c.memberCount = memberCount;
        c.wakeLengthWorld = lerp(AERO_MIN_LENGTH_WORLD, AERO_MAX_LENGTH_WORLD, intensity) * 1.15;

        for (let j = 0; j < n; j++) {
          if (this.findRoot(j) === i) {
            this.clusteredRunnerIds.add(sortedRunners[j].id);
          }
        }
      }
    }
  }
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
 * Evaluates instantaneous aerodynamic zone (`draft` / `drag` / `normal`) with:
 * - Crosswind lateral wake skew (`wakeSkewRatio`: world m lateral shift per world m behind)
 * - Merged group drafting shadows (`clusters`: contiguous wind shadow behind packs of >=2 runners)
 * - Realistic tailwind attenuation (`draftEffectiveness < 0.15` -> slipstream fades out)
 * Zero object allocations.
 */
export function evaluateInstantAeroZone(
  follower: RunnerState,
  sortedRunners: readonly RunnerState[],
  wakeSkewRatio = 0,
  draftEffectiveness = 1.0,
  clusters?: DraftingClusterSet
): AeroZone {
  // Strong tailwind matching or exceeding running speed removes slipstream pocket
  if (draftEffectiveness < 0.15) {
    return 'normal';
  }

  let inDrag = false;
  const followerDist = follower.distanceM;

  // 1. Check Merged Drafting Clusters first (contiguous group shadow skewed by crosswind!)
  if (clusters && clusters.count > 0) {
    for (let i = 0; i < clusters.count; i++) {
      const c = clusters.clusters[i];
      if (!c.active) continue;

      // Runner tucked behind or inside the rear leeward shadow of a multi-runner cluster
      const dzRearWorld = (c.rearDistM - followerDist) * WORLD_Z_PER_METER;
      const dzFrontWorld = (c.frontDistM - followerDist) * WORLD_Z_PER_METER;
      if (dzFrontWorld < AERO_MIN_DZ_WORLD) continue;
      if (dzRearWorld > c.wakeLengthWorld) continue;

      // Effective longitudinal depth behind the shielding front of the cluster
      const effectiveDz = dzRearWorld > 0 ? dzRearWorld : dzFrontWorld * 0.5;
      const u = clamp(effectiveDz / c.wakeLengthWorld, 0, 1);
      const skewX = effectiveDz * wakeSkewRatio;
      const shadowMinX = c.minX + skewX - u * 0.18;
      const shadowMaxX = c.maxX + skewX + u * 0.18;

      if (follower.x >= shadowMinX && follower.x <= shadowMaxX) {
        if (u <= AERO_DRAFT_END_RATIO + 0.05) {
          return 'draft';
        }
        inDrag = true;
      } else if (
        follower.x >= shadowMinX - AERO_RIBBON_BAND_HALF &&
        follower.x <= shadowMaxX + AERO_RIBBON_BAND_HALF
      ) {
        inDrag = true;
      }
    }
  }

  // 2. Check Individual Runners (skewed downwind by `dzWorld * wakeSkewRatio`)
  const maxSkewExtra = Math.abs(wakeSkewRatio) * AERO_MAX_LENGTH_WORLD;
  const maxOuterX = AERO_SHOULDER_X + AERO_FLARE_X + AERO_RIBBON_BAND_HALF + maxSkewExtra;
  const maxDistM = followerDist + AERO_MAX_LENGTH_WORLD / WORLD_Z_PER_METER;
  const minDistM = followerDist + AERO_MIN_DZ_WORLD / WORLD_Z_PER_METER;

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
    if (lead.distanceM > maxDistM) break;
    if (lead.id === follower.id || lead.speedMps <= AERO_MIN_SPEED_MPS) continue;

    if (Math.abs(follower.x - lead.x) > maxOuterX) continue;

    const dzWorld = (lead.distanceM - followerDist) * WORLD_Z_PER_METER;
    const intensity = clamp(
      (lead.speedMps - AERO_MIN_SPEED_MPS) / (MAX_BASE_SPEED_MPS - AERO_MIN_SPEED_MPS),
      0,
      1
    );
    const wakeLen = lerp(AERO_MIN_LENGTH_WORLD, AERO_MAX_LENGTH_WORLD, intensity);
    if (dzWorld > wakeLen) continue;

    // Crosswind shifts the wake centerline sideways linearly with distance behind runner
    const skewedCenterX = lead.x + dzWorld * wakeSkewRatio;
    const dx = Math.abs(follower.x - skewedCenterX);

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
 * Manages smoothed/debounced aerodynamic state for the player (reusable scratch object).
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
    sortedRunners: readonly RunnerState[],
    wakeSkewRatio = 0,
    draftEffectiveness = 1.0,
    clusters?: DraftingClusterSet
  ): AeroEvaluation {
    const rawZone = evaluateInstantAeroZone(
      player,
      sortedRunners,
      wakeSkewRatio,
      draftEffectiveness,
      clusters
    );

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

    // Scale drafting savings naturally with relative headwind/tailwind strength
    const effDraftSave = (1 - AERO_DRAFT_STAMINA_MULT) * clamp(draftEffectiveness, 0, 1.35);
    const targetMult =
      this.currentZone === 'draft'
        ? clamp(1 - effDraftSave, 0.74, 1.0)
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
