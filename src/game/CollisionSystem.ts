import {
  COLLISION_RADIUS_M,
  COLLISION_RADIUS_X,
  COLLISION_SLOW_DURATION,
  COLLISION_SLOW_FACTOR,
  RUNNER_MAX_X,
} from '../constants';
import { AIRunnerState, RunnerState } from '../types';
import { clamp } from '../utils';

export interface CollisionResult {
  collided: boolean;
  pushX: number;
  otherName: string | null;
}

export class CollisionSystem {
  public slowTimer = 0;
  private cooldown = 0;
  private readonly resultScratch: CollisionResult = { collided: false, pushX: 0, otherName: null };

  public reset(): void {
    this.slowTimer = 0;
    this.cooldown = 0;
  }

  public getSpeedMultiplier(): number {
    return this.slowTimer > 0 ? COLLISION_SLOW_FACTOR : 1.0;
  }

  /**
   * Sweep-and-prune collision resolution using an already distance-sorted runner list.
   * Only checks immediate neighbors with |dz| <= COLLISION_RADIUS_M (zero N*N scan, zero allocations).
   */
  public resolve(
    realDt: number,
    player: RunnerState,
    sortedRunners: readonly RunnerState[],
    raceRealTimeSec = 10
  ): CollisionResult {
    if (this.slowTimer > 0) {
      this.slowTimer = Math.max(0, this.slowTimer - realDt);
    }
    if (this.cooldown > 0) {
      this.cooldown = Math.max(0, this.cooldown - realDt);
    }

    const inStartGrace = raceRealTimeSec < 2.8;
    const pushScale = inStartGrace ? 0.35 : 1.0;
    const sepStrength = inStartGrace ? 0.35 : 0.85;

    let collided = false;
    let totalPushX = 0;
    let hitName: string | null = null;

    const len = sortedRunners.length;
    for (let i = 0; i < len; i++) {
      const a = sortedRunners[i];
      for (let j = i + 1; j < len; j++) {
        const b = sortedRunners[j];
        const dm = b.distanceM - a.distanceM;
        if (dm > COLLISION_RADIUS_M) break; // Early exit: sorted by distanceM!

        const dx = a.x - b.x;
        if (dx > COLLISION_RADIUS_X || dx < -COLLISION_RADIUS_X) continue;

        if (a.isPlayer || b.isPlayer) {
          const other = a.isPlayer ? b : a;
          const pdx = player.x - other.x;
          const pdm = player.distanceM - other.distanceM;
          const nx = pdx / COLLISION_RADIUS_X;
          const nm = pdm / COLLISION_RADIUS_M;
          const distSq = nx * nx + nm * nm;

          if (distSq < 1.0) {
            const dist = Math.sqrt(Math.max(distSq, 0.0001));
            const overlap = 1.0 - dist;
            const dirX = Math.abs(pdx) > 0.02 ? Math.sign(pdx) : player.x >= 0 ? -1 : 1;
            const nudge = dirX * (0.35 + overlap * 0.55) * COLLISION_RADIUS_X * pushScale;

            player.x = clamp(player.x + nudge * Math.min(1, realDt * 14), -RUNNER_MAX_X, RUNNER_MAX_X);
            if (other.isAI) {
              other.x = clamp(other.x - nudge * 0.5 * Math.min(1, realDt * 14), -RUNNER_MAX_X, RUNNER_MAX_X);
              // Unified collision slowdown applies identically to Bots as well
              if (!inStartGrace) {
                (other as AIRunnerState).collisionSlowTimer = COLLISION_SLOW_DURATION;
              }
            }

            totalPushX += nudge;
            collided = true;
            hitName = other.name;
          }
        } else if (a.isAI && b.isAI) {
          const dirX = Math.abs(dx) > 0.02 ? Math.sign(dx) : (i & 1) === 0 ? 1 : -1;
          const sep = dirX * sepStrength * realDt;
          a.x = clamp(a.x + sep, -RUNNER_MAX_X, RUNNER_MAX_X);
          b.x = clamp(b.x - sep, -RUNNER_MAX_X, RUNNER_MAX_X);

          // Hard Bot-vs-Bot body bump triggers identical brief slowdown -> natural re-acceleration cost
          if (!inStartGrace && Math.abs(dx) < COLLISION_RADIUS_X * 0.6 && dm < COLLISION_RADIUS_M * 0.55) {
            const botA = a as AIRunnerState;
            const botB = b as AIRunnerState;
            if (botA.collisionSlowTimer <= 0) botA.collisionSlowTimer = COLLISION_SLOW_DURATION * 0.75;
            if (botB.collisionSlowTimer <= 0) botB.collisionSlowTimer = COLLISION_SLOW_DURATION * 0.75;
          }
        }
      }
    }

    if (collided && !inStartGrace && this.cooldown <= 0) {
      this.slowTimer = COLLISION_SLOW_DURATION;
      this.cooldown = 0.75;
    }

    this.resultScratch.collided = collided && !inStartGrace && this.cooldown >= 0.72;
    this.resultScratch.pushX = totalPushX;
    this.resultScratch.otherName = hitName;
    return this.resultScratch;
  }
}
