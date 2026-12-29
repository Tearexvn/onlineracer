import { RACE_DISTANCE_M } from '../constants';
import { AeroZone, SensationEffects, SensationTag } from '../types';

type MentalState = 'steady' | 'in_the_zone' | 'euphoria' | 'caught_pace' | 'distracted';

// Static pre-allocated tags (zero GC allocation per frame)
const TAG_STEADY: SensationTag = { id: 'steady', label: 'Ổn định', tone: 'neutral', group: 'mental' };
const TAG_IN_THE_ZONE: SensationTag = { id: 'in_the_zone', label: 'Vào guồng', tone: 'positive', group: 'mental' };
const TAG_EUPHORIA: SensationTag = { id: 'euphoria', label: 'Hưng phấn', tone: 'positive', group: 'mental' };
const TAG_CAUGHT_PACE: SensationTag = { id: 'caught_pace', label: 'Bị cuốn nhịp', tone: 'negative', group: 'mental' };
const TAG_DISTRACTED: SensationTag = { id: 'distracted', label: 'Lơ đãng', tone: 'negative', group: 'mental' };
const TAG_AERO_DRAFT: SensationTag = { id: 'aero_draft', label: 'Nhẹ nhàng', tone: 'positive', group: 'aero' };
const TAG_AERO_DRAG: SensationTag = { id: 'aero_drag', label: 'Nặng nề', tone: 'negative', group: 'aero' };
const TAG_SIDE_STITCH: SensationTag = { id: 'side_stitch', label: 'Xóc hông', tone: 'negative', group: 'body' };
const TAG_HEAVY_LEGS: SensationTag = { id: 'heavy_legs', label: 'Nặng chân', tone: 'negative', group: 'body' };
const TAG_DRY_THROAT: SensationTag = { id: 'dry_throat', label: 'Khô cổ', tone: 'negative', group: 'body' };

/**
 * Probabilistic 3-Slot Sensation System (separated from GPS Watch):
 * - Slot A (`mental_flow`, max 1, upgrade/replace): Ổn định -> Vào guồng / Hưng phấn / Bị cuốn nhịp / Lơ đãng
 * - Slot B (`aero`, independent): Nhẹ nhàng / Nặng nề
 * - Slot C (`body`, independent, stackable): Khô cổ, Nặng chân, Xóc hông
 *
 * Clean replacement & stacking rules:
 * - `Ổn định` disappears whenever upgraded/replaced by any other tag.
 * - Unrelated tags (e.g. `Khô cổ • Nặng chân`, `Vào guồng • Nhẹ nhàng`, `Hưng phấn • Nhẹ nhàng`)
 *   display cleanly side by side (up to 2 highest-priority tags).
 */
export class SensationSystem {
  // Slot A: Mental / Flow
  private mentalState: MentalState = 'steady';
  private mentalTimer = 0;
  private wasInZoneBeforeOverride = false;
  private steadyZoneAccumSec = 0;
  private quietRoadSec = 0;

  // Cooldowns so tags never spam or flicker
  private cdEuphoria = 0;
  private cdCaughtPace = 0;
  private cdDistracted = 0;
  private cdSideStitch = 0;

  // Slot C: Body / Physiology
  private hasDryThroat = false;
  private hasHeavyLegs = false;
  private sideStitchTimer = 0;
  private distSinceLastDrinkM = 0;
  private hydrationGraceTimer = 0; // 18s protection after successful water grab so Khô cổ never re-rolls immediately

  // Periodic probabilistic roll accumulator (rolls at 2 Hz for clean deterministic feel)
  private rollAccum = 0;
  private lastSpeedMps = 0;
  private rapidAccelAccum = 0;

  // Reusable zero-GC output scratch structures
  private readonly visibleTagsScratch: SensationTag[] = [TAG_STEADY];
  private readonly effectsScratch: SensationEffects = {
    visibleTags: this.visibleTagsScratch,
    paceBiasMps: 0,
    driftVarianceMult: 1,
    staminaDrainMult: 1,
    fatigueMult: 1,
    extraCardiacDriftBpm: 0,
    headBobMult: 1,
    fovBonusDeg: 0,
    hasInTheZone: false,
    hasDryThroat: false,
    hasHeavyLegs: false,
    hasSideStitch: false,
  };

  public reset(): void {
    this.mentalState = 'steady';
    this.mentalTimer = 0;
    this.wasInZoneBeforeOverride = false;
    this.steadyZoneAccumSec = 0;
    this.quietRoadSec = 0;

    this.cdEuphoria = 0;
    this.cdCaughtPace = 0;
    this.cdDistracted = 0;
    this.cdSideStitch = 0;

    this.hasDryThroat = false;
    this.hasHeavyLegs = false;
    this.sideStitchTimer = 0;
    this.distSinceLastDrinkM = 0;
    this.hydrationGraceTimer = 0;

    this.rollAccum = 0;
    this.lastSpeedMps = 0;
    this.rapidAccelAccum = 0;
  }

  public notifyOvertakeOther(): void {
    this.quietRoadSec = 0;
    if (this.cdEuphoria <= 0 && Math.random() < 0.38) {
      this.triggerMentalOverride('euphoria', 5.5 + Math.random() * 4.5, 18);
    }
  }

  public notifyOvertakenByOther(): void {
    this.quietRoadSec = 0;
    if (this.cdCaughtPace <= 0 && this.mentalState !== 'euphoria' && Math.random() < 0.34) {
      this.triggerMentalOverride('caught_pace', 4.5 + Math.random() * 3.5, 18);
    }
  }

  public notifyKmMilestone(km: number): void {
    if (km >= 1 && km <= 4 && this.cdEuphoria <= 0 && Math.random() < 0.42) {
      this.triggerMentalOverride('euphoria', 5.5 + Math.random() * 4.0, 18);
    }
  }

  public notifyWaterGrabbed(currentSpeedMps: number): void {
    // Immediately clear Khô cổ, reset thirst distance, and grant 18s hydration grace period
    this.hasDryThroat = false;
    this.distSinceLastDrinkM = 0;
    this.hydrationGraceTimer = 18.0;

    // Low-probability side stitch if grabbing water while sprinting hard (> 4.45 m/s)
    if (currentSpeedMps > 4.45 && this.cdSideStitch <= 0 && Math.random() < 0.22) {
      this.sideStitchTimer = 5.5 + Math.random() * 2.5;
      this.cdSideStitch = 35;
    }
  }

  private triggerMentalOverride(state: 'euphoria' | 'caught_pace' | 'distracted', duration: number, cooldown: number): void {
    if (this.mentalState === 'in_the_zone') {
      this.wasInZoneBeforeOverride = true;
    }
    this.mentalState = state;
    this.mentalTimer = duration;
    if (state === 'euphoria') this.cdEuphoria = cooldown;
    if (state === 'caught_pace') this.cdCaughtPace = cooldown;
    if (state === 'distracted') this.cdDistracted = cooldown;
  }

  public update(params: {
    realDt: number;
    distanceDeltaM: number;
    distanceM: number;
    currentSpeedMps: number;
    stamina: number;
    fatigue: number;
    bonked: boolean;
    hrZone: number;
    aeroZone: AeroZone;
    missedAidStations: number;
    unattendedSec: number;
    playerAdjustingPace: boolean;
    weatherDryThroatProbMult?: number;
  }): SensationEffects {
    const {
      realDt,
      distanceDeltaM,
      distanceM,
      currentSpeedMps,
      stamina,
      fatigue,
      bonked,
      hrZone,
      aeroZone,
      missedAidStations,
      unattendedSec,
      playerAdjustingPace,
      weatherDryThroatProbMult = 1.0,
    } = params;

    // Update cooldowns & timers
    if (this.cdEuphoria > 0) this.cdEuphoria = Math.max(0, this.cdEuphoria - realDt);
    if (this.cdCaughtPace > 0) this.cdCaughtPace = Math.max(0, this.cdCaughtPace - realDt);
    if (this.cdDistracted > 0) this.cdDistracted = Math.max(0, this.cdDistracted - realDt);
    if (this.cdSideStitch > 0) this.cdSideStitch = Math.max(0, this.cdSideStitch - realDt);
    if (this.sideStitchTimer > 0) this.sideStitchTimer = Math.max(0, this.sideStitchTimer - realDt);
    if (this.hydrationGraceTimer > 0) {
      this.hydrationGraceTimer = Math.max(0, this.hydrationGraceTimer - realDt);
      this.hasDryThroat = false;
    }

    this.distSinceLastDrinkM += distanceDeltaM;
    this.quietRoadSec += realDt;

    // Detect sudden violent acceleration for low-probability Side Stitch
    const speedDelta = currentSpeedMps - this.lastSpeedMps;
    this.lastSpeedMps = currentSpeedMps;
    if (speedDelta > 0.015) {
      this.rapidAccelAccum += speedDelta;
    } else {
      this.rapidAccelAccum = Math.max(0, this.rapidAccelAccum - realDt * 0.45);
    }
    if (this.rapidAccelAccum > 0.95 && this.cdSideStitch <= 0) {
      this.rapidAccelAccum = 0;
      if (Math.random() < 0.16) {
        this.sideStitchTimer = 5.0 + Math.random() * 3.0;
        this.cdSideStitch = 38;
      }
    }

    // Track steady aerobic rhythm eligibility for `Vào guồng` (Zone 3–4, not bonked, fatigue < 72%)
    const eligibleForFlow =
      !bonked && (hrZone === 3 || hrZone === 4) && fatigue < 72 && Math.abs(speedDelta) < 0.08;
    if (eligibleForFlow) {
      this.steadyZoneAccumSec += realDt;
    } else {
      this.steadyZoneAccumSec = Math.max(0, this.steadyZoneAccumSec - realDt * 2.2);
      if (this.mentalState === 'in_the_zone' && (bonked || hrZone === 5 || fatigue >= 78)) {
        this.mentalState = 'steady';
        this.wasInZoneBeforeOverride = false;
      }
    }

    // Clear `Lơ đãng` early if player refocuses and adjusts pace
    if (this.mentalState === 'distracted' && playerAdjustingPace) {
      this.mentalTimer = Math.min(this.mentalTimer, 0.8);
    }

    // Countdown temporary mental overrides
    if (
      this.mentalState === 'euphoria' ||
      this.mentalState === 'caught_pace' ||
      this.mentalState === 'distracted'
    ) {
      this.mentalTimer -= realDt;
      if (this.mentalTimer <= 0) {
        if (this.wasInZoneBeforeOverride && eligibleForFlow) {
          this.mentalState = 'in_the_zone';
        } else {
          this.mentalState = 'steady';
        }
        this.wasInZoneBeforeOverride = false;
      }
    }

    // Probabilistic roll tick at 2 Hz (every 0.5s)
    this.rollAccum += realDt;
    if (this.rollAccum >= 0.5) {
      this.rollAccum -= 0.5;

      // 1. Roll `Vào guồng` upgrade from `Ổn định` after 15–22s steady Zone 3–4
      if (this.mentalState === 'steady' && this.steadyZoneAccumSec >= 15) {
        const prob = this.steadyZoneAccumSec >= 22 ? 0.35 : 0.16;
        if (Math.random() < prob) {
          this.mentalState = 'in_the_zone';
        }
      }

      // 2. Roll `Hưng phấn` in final 500m
      if (
        RACE_DISTANCE_M - distanceM <= 500 &&
        RACE_DISTANCE_M - distanceM > 80 &&
        this.cdEuphoria <= 0 &&
        !bonked &&
        Math.random() < 0.22
      ) {
        this.triggerMentalOverride('euphoria', 6.5 + Math.random() * 3.5, 25);
      }

      // 3. Roll `Lơ đãng` on quiet open road when player ignores pace
      if (
        (this.mentalState === 'steady' || this.mentalState === 'in_the_zone') &&
        this.cdDistracted <= 0 &&
        this.quietRoadSec > 12 &&
        unattendedSec > 9 &&
        distanceM > 350 &&
        RACE_DISTANCE_M - distanceM > 600
      ) {
        if (Math.random() < 0.08) {
          this.triggerMentalOverride('distracted', 5.5 + Math.random() * 4.5, 22);
        }
      }

      // 4. Roll `Khô cổ` (Dry Throat) ONLY when outside post-drink grace period (scaled by Weather heat/humidity)
      if (!this.hasDryThroat && this.hydrationGraceTimer <= 0) {
        const baseDryProb =
          missedAidStations > 0
            ? 0.16 + missedAidStations * 0.12
            : this.distSinceLastDrinkM > 1900
              ? 0.09
              : 0;
        const dryProb = baseDryProb * weatherDryThroatProbMult;
        if (dryProb > 0 && Math.random() < dryProb) {
          this.hasDryThroat = true;
        }
      }

      // 5. Roll `Nặng chân` (Heavy Legs) when fatigue > 65% or stamina < 25%
      if (!this.hasHeavyLegs) {
        if (fatigue > 78 || bonked) {
          this.hasHeavyLegs = true;
        } else if (fatigue > 65 || stamina < 25) {
          if (Math.random() < 0.22) {
            this.hasHeavyLegs = true;
          }
        }
      } else if (fatigue < 58 && stamina > 35 && !bonked) {
        this.hasHeavyLegs = false;
      }
    }

    return this.buildEffects(aeroZone, currentSpeedMps);
  }

  private buildEffects(aeroZone: AeroZone, currentSpeedMps: number): SensationEffects {
    const hasSideStitch = this.sideStitchTimer > 0;
    const tags = this.visibleTagsScratch;
    tags.length = 0;

    // Priority order: Body -> Aero -> Mental (max 2 tags, zero array allocation)
    if (hasSideStitch && tags.length < 2) tags.push(TAG_SIDE_STITCH);
    if (this.hasHeavyLegs && tags.length < 2) tags.push(TAG_HEAVY_LEGS);
    if (this.hasDryThroat && tags.length < 2) tags.push(TAG_DRY_THROAT);

    if (tags.length < 2) {
      if (aeroZone === 'draft') tags.push(TAG_AERO_DRAFT);
      else if (aeroZone === 'drag') tags.push(TAG_AERO_DRAG);
    }

    if (tags.length < 2) {
      if (this.mentalState === 'euphoria') tags.push(TAG_EUPHORIA);
      else if (this.mentalState === 'caught_pace') tags.push(TAG_CAUGHT_PACE);
      else if (this.mentalState === 'distracted') tags.push(TAG_DISTRACTED);
      else if (this.mentalState === 'in_the_zone') tags.push(TAG_IN_THE_ZONE);
    }

    if (tags.length === 0) {
      tags.push(TAG_STEADY);
    }

    // Compute subtle gameplay modifiers from active sensations
    let paceBiasMps = 0;
    let driftVarianceMult = 1.0;
    let staminaDrainMult = 1.0;
    let fatigueMult = 1.0;
    let extraCardiacDriftBpm = 0;
    let headBobMult = 1.0;
    let fovBonusDeg = 0;

    if (this.mentalState === 'in_the_zone') {
      driftVarianceMult *= 0.45;
      headBobMult *= 0.86;
    } else if (this.mentalState === 'euphoria') {
      paceBiasMps += 0.08;
      fovBonusDeg += 1.3;
    } else if (this.mentalState === 'caught_pace') {
      paceBiasMps += 0.095;
    } else if (this.mentalState === 'distracted') {
      paceBiasMps -= 0.085;
      driftVarianceMult *= 1.35;
    }

    if (aeroZone === 'draft') {
      headBobMult *= 0.9;
    } else if (aeroZone === 'drag') {
      headBobMult *= 1.12;
    }

    if (this.hasDryThroat) {
      // Dehydration HR drift, stamina & fatigue penalties are applied uniformly inside
      // AbsolutePhysiologyModel via BALANCE_CONFIG.dehydrationPenaltyMult (no double-counting).
      paceBiasMps -= 0.045;
    }

    if (this.hasHeavyLegs) {
      paceBiasMps -= 0.07;
      headBobMult *= 1.18;
    }

    if (hasSideStitch) {
      paceBiasMps -= 0.13;
      headBobMult *= 1.15;
      if (currentSpeedMps > 4.25) {
        staminaDrainMult *= 1.18;
      }
    }

    const out = this.effectsScratch;
    out.paceBiasMps = paceBiasMps;
    out.driftVarianceMult = driftVarianceMult;
    out.staminaDrainMult = staminaDrainMult;
    out.fatigueMult = fatigueMult;
    out.extraCardiacDriftBpm = extraCardiacDriftBpm;
    out.headBobMult = headBobMult;
    out.fovBonusDeg = fovBonusDeg;
    out.hasInTheZone = this.mentalState === 'in_the_zone';
    out.hasDryThroat = this.hasDryThroat;
    out.hasHeavyLegs = this.hasHeavyLegs;
    out.hasSideStitch = hasSideStitch;
    return out;
  }
}
