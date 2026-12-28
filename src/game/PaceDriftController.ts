import { MAX_BASE_SPEED_MPS, MIN_SPEED_MPS } from '../constants';
import { AeroZone } from '../types';
import { clamp, lerp } from '../utils';

export interface PaceDriftOutput {
  /** Base target speed after organic drift + sensation bias (before aero & turn speed penalty) */
  effortTargetSpeedMps: number;
  /** Smooth aerodynamic speed multiplier (1.022 in draft, 0.975 in drag, 1.0 normal) */
  aeroSpeedMultiplier: number;
  /** Seconds since player last adjusted W/S */
  unattendedSec: number;
}

/**
 * Simulates realistic, non-periodic human pace drift:
 * - Multi-layer smoothed random-walk (fast micro-fluctuation 2–4.5s + slow macro wander 6–18s)
 * - No repetitive sine waves; unpredictable in both faster and slower directions
 * - Accumulates gently if player stops adjusting W/S, and quiets briefly when player corrects pace
 * - Couples directly with Aerodynamics (vacuum +2.2% speed, turbulent drag -2.5% speed)
 *   and Sensation/Physiology biases without showing any hint arrows to the player.
 */
export class PaceDriftController {
  // Micro-fluctuation layer (2.0 – 4.5s intervals)
  private microCurrent = 0;
  private microTarget = 0;
  private microTimer = 2.5;

  // Macro wander layer (6.0 – 18.0s intervals)
  private macroCurrent = 0;
  private macroTarget = 0;
  private macroTimer = 9.0;

  // Unattended drift accumulator (grows softly if player ignores W/S)
  private unattendedSec = 0;
  private focusQuietTimer = 0;
  private accumulatedWander = 0;
  private wanderDirection = 1;

  // Smooth aerodynamic speed multiplier
  private aeroSpeedMult = 1.0;

  public reset(): void {
    this.microCurrent = 0;
    this.microTarget = (Math.random() - 0.5) * 0.05;
    this.microTimer = 2.0 + Math.random() * 2.5;

    this.macroCurrent = 0;
    this.macroTarget = (Math.random() - 0.5) * 0.14;
    this.macroTimer = 6.0 + Math.random() * 10.0;

    this.unattendedSec = 0;
    this.focusQuietTimer = 0;
    this.accumulatedWander = 0;
    this.wanderDirection = Math.random() < 0.5 ? 1 : -1;
    this.aeroSpeedMult = 1.0;
  }

  /**
   * Called whenever player actively adjusts W / S.
   * Smoothly absorbs current drift into their new rhythm and quiets distraction wander briefly.
   */
  public notifyPlayerPaceInput(): void {
    this.unattendedSec = 0;
    this.focusQuietTimer = 3.8;
    this.accumulatedWander *= 0.25;
  }

  public update(params: {
    realDt: number;
    baseTargetSpeedMps: number;
    aeroZone: AeroZone;
    fatigue: number;
    stamina: number;
    sensationPaceBiasMps: number;
    driftVarianceMult: number;
    playerAdjustingPace: boolean;
    maxSpeedMps?: number;
  }): PaceDriftOutput {
    const {
      realDt,
      baseTargetSpeedMps,
      aeroZone,
      fatigue,
      stamina,
      sensationPaceBiasMps,
      driftVarianceMult,
      playerAdjustingPace,
      maxSpeedMps = MAX_BASE_SPEED_MPS,
    } = params;

    if (playerAdjustingPace) {
      this.notifyPlayerPaceInput();
    } else {
      this.unattendedSec += realDt;
      if (this.focusQuietTimer > 0) {
        this.focusQuietTimer = Math.max(0, this.focusQuietTimer - realDt);
      }
    }

    // 1. Micro random fluctuation (2.0 – 4.5s irregular re-rolls)
    this.microTimer -= realDt;
    if (this.microTimer <= 0) {
      this.microTimer = 2.0 + Math.random() * 2.5;
      this.microTarget = (Math.random() * 2 - 1) * 0.032;
    }
    this.microCurrent = lerp(this.microCurrent, this.microTarget, Math.min(1, realDt * 1.4));

    // 2. Macro random-walk drift (6.0 – 18.0s irregular re-rolls, both faster & slower)
    this.macroTimer -= realDt;
    if (this.macroTimer <= 0) {
      this.macroTimer = 6.0 + Math.random() * 12.0;
      // Slightly more likely to drift slower when fatigued, otherwise genuinely bidirectional
      const fatiguePull = fatigue > 55 ? -((fatigue - 55) / 45) * 0.055 : 0;
      const rawStep = (Math.random() * 2 - 1) * 0.095 + fatiguePull;
      this.macroTarget = clamp(rawStep, -0.14, 0.115);
      // Randomly flip long unattended wander direction occasionally
      if (Math.random() < 0.45) {
        this.wanderDirection = Math.random() < (fatigue > 50 ? 0.68 : 0.48) ? -1 : 1;
      }
    }
    this.macroCurrent = lerp(this.macroCurrent, this.macroTarget, Math.min(1, realDt * 0.42));

    // 3. Gradual unattended drift accumulation if player hasn't checked/adjusted pace for > 6s
    if (this.unattendedSec > 6.0 && this.focusQuietTimer <= 0) {
      const growthRate = 0.0065 * driftVarianceMult;
      this.accumulatedWander = clamp(
        this.accumulatedWander + this.wanderDirection * growthRate * realDt,
        -0.16,
        0.13
      );
    } else {
      this.accumulatedWander = lerp(this.accumulatedWander, 0, Math.min(1, realDt * 0.8));
    }

    // Focus quiet damping right after manual W/S correction
    const focusFactor = this.focusQuietTimer > 0 ? 0.35 : 1.0;

    // Fatigue / low stamina subtle natural slow-down bias
    const physFadeBias =
      (fatigue > 62 ? -((fatigue - 62) / 38) * 0.065 : 0) +
      (stamina < 25 ? -((25 - stamina) / 25) * 0.055 : 0);

    const totalDriftMps =
      (this.microCurrent + this.macroCurrent * focusFactor + this.accumulatedWander) *
        driftVarianceMult +
      sensationPaceBiasMps +
      physFadeBias;

    const effortTargetSpeedMps = clamp(
      baseTargetSpeedMps + totalDriftMps,
      MIN_SPEED_MPS,
      maxSpeedMps
    );

    // 4. Direct Aerodynamic Speed Coupling:
    // - Slipstream (vacuum): +2.2% velocity boost
    // - Turbulent wake (drag): -2.5% velocity drop
    const targetAeroMult =
      aeroZone === 'draft' ? 1.022 : aeroZone === 'drag' ? 0.975 : 1.0;
    this.aeroSpeedMult = lerp(this.aeroSpeedMult, targetAeroMult, Math.min(1, realDt * 3.2));

    return {
      effortTargetSpeedMps,
      aeroSpeedMultiplier: this.aeroSpeedMult,
      unattendedSec: this.unattendedSec,
    };
  }
}
