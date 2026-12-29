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
  /** Dedicated anti-jitter cooldown (0.5s) for Player-vs-Remote-Player collisions */
  private remoteCooldown = 0;
  private readonly resultScratch: CollisionResult = { collided: false, pushX: 0, otherName: null };

  public reset(): void {
    this.slowTimer = 0;
    this.cooldown = 0;
    this.remoteCooldown = 0;
  }

  public getSpeedMultiplier(): number {
    return this.slowTimer > 0 ? COLLISION_SLOW_FACTOR : 1.0;
  }

  /**
   * Sweep-and-prune collision resolution using an already distance-sorted runner list.
   * Only checks immediate neighbors with |dz| <= COLLISION_RADIUS_M (zero N*N scan, zero allocations).
   * Applies soft-clamped lateral separation & 0.5s cooldown for real Remote Players to prevent network jitter.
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
    if (this.remoteCooldown > 0) {
      this.remoteCooldown = Math.max(0, this.remoteCooldown - realDt);
    }

    const inStartGrace = raceRealTimeSec < 2.8;
    const pushScale = inStartGrace ? 0.35 : 1.0;
    const sepStrength = inStartGrace ? 0.35 : 0.85;

    let collided = false;
    let collidedWithRemote = false;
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

            if (other.isRemote) {
              // Soft-clamped separation against remote human player (prevents lag teleporting)
              const softNudge = clamp(
                dirX * (0.2 + overlap * 0.32) * COLLISION_RADIUS_X * pushScale,
                -0.28,
                0.28
              );
              player.x = clamp(
                player.x + softNudge * Math.min(1, realDt * 9),
                -RUNNER_MAX_X,
                RUNNER_MAX_X
              );
              totalPushX += softNudge;
              collided = true;
              collidedWithRemote = true;
              hitName = other.name;
            } else {
              const nudge = dirX * (0.35 + overlap * 0.55) * COLLISION_RADIUS_X * pushScale;
              player.x = clamp(
                player.x + nudge * Math.min(1, realDt * 14),
                -RUNNER_MAX_X,
                RUNNER_MAX_X
              );
              if (other.isAI) {
                other.x = clamp(
                  other.x - nudge * 0.5 * Math.min(1, realDt * 14),
                  -RUNNER_MAX_X,
                  RUNNER_MAX_X
                );
                // Unified collision slowdown applies identically to Bots as well
                if (!inStartGrace) {
                  (other as AIRunnerState).collisionSlowTimer = COLLISION_SLOW_DURATION;
                }
              }
              totalPushX += nudge;
              collided = true;
              hitName = other.name;
            }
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

    let triggeredHit = false;
    if (collided && !inStartGrace) {
      if (collidedWithRemote) {
        if (this.remoteCooldown <= 0) {
          this.slowTimer = Math.max(this.slowTimer, COLLISION_SLOW_DURATION * 0.85);
          this.remoteCooldown = 0.5; // 0.5s anti-jitter cooldown (within 0.4–0.6s)
          triggeredHit = true;
        }
      } else if (this.cooldown <= 0) {
        this.slowTimer = COLLISION_SLOW_DURATION;
        this.cooldown = 0.75;
        triggeredHit = true;
      }
    }

    this.resultScratch.collided = triggeredHit;
    this.resultScratch.pushX = totalPushX;
    this.resultScratch.otherName = hitName;
    return this.resultScratch;
  }
}
