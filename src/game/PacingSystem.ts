import {
  AEROBIC_CRUISE_SPEED_MPS,
  ELITE_SUSTAINABLE_SPEED_MPS,
  PHYSIOLOGY_TIERS,
  RECOVERY_PACE_SPEED_MPS,
} from '../config/balanceConfig';
import {
  HYDRATED_DURATION_REAL_S,
  HYDRATED_STAMINA_RESTORE,
} from '../constants';
import { AeroZone } from '../types';
import { clamp } from '../utils';
import {
  AbsolutePhysiologyState,
  AbsolutePhysiologyStepResult,
  getAbsoluteMaxAchievableSpeed,
  stepAbsolutePhysiology,
} from './AbsolutePhysiologyModel';

export interface EffortInfo {
  label: string;
  colorClass: string;
  warning: string | null;
}

/**
 * Player Pacing & Physiology facade backed by the shared `AbsolutePhysiologyModel`
 * (100% identical Elite ceiling, Zone 5, turbulence, acceleration & dehydration rules as Bots).
 */
export class PacingSystem {
  /** Dynamic sustainable Zone 4 pace (sec/km) anchored ~4s/km below the race's actual `top1Tier` */
  public sustainablePaceSec: number = PHYSIOLOGY_TIERS.player.sustainablePaceSec;

  public readonly phys: AbsolutePhysiologyState = {
    stamina: 100,
    fatigue: 0,
    bonked: false,
    hydratedTimer: 0,
    heartRate: 90,
    driftBpm: 0,
    zone5DurationSec: 0,
  };

  private readonly stepOutScratch: AbsolutePhysiologyStepResult = {
    targetHR: 90,
    isRedlining: false,
    zone5StaminaMult: 1,
    zone5FatigueMult: 1,
  };

  public get stamina(): number {
    return this.phys.stamina;
  }
  public set stamina(v: number) {
    this.phys.stamina = v;
  }

  public get fatigue(): number {
    return this.phys.fatigue;
  }
  public set fatigue(v: number) {
    this.phys.fatigue = v;
  }

  public get bonked(): boolean {
    return this.phys.bonked;
  }
  public set bonked(v: boolean) {
    this.phys.bonked = v;
  }

  public get hydratedTimer(): number {
    return this.phys.hydratedTimer;
  }
  public set hydratedTimer(v: number) {
    this.phys.hydratedTimer = v;
  }

  public reset(sustainablePaceSec: number = PHYSIOLOGY_TIERS.player.sustainablePaceSec): void {
    this.sustainablePaceSec = sustainablePaceSec;
    this.phys.stamina = 100;
    this.phys.fatigue = 0;
    this.phys.bonked = false;
    this.phys.hydratedTimer = 0;
    this.phys.heartRate = 90;
    this.phys.driftBpm = 0;
    this.phys.zone5DurationSec = 0;
  }

  public applyWaterSuccess(): void {
    this.phys.stamina = clamp(this.phys.stamina + HYDRATED_STAMINA_RESTORE, 0, 100);
    if (this.phys.stamina >= 12) {
      this.phys.bonked = false;
    }
    this.phys.hydratedTimer = HYDRATED_DURATION_REAL_S;
  }

  /**
   * Computes current maximum achievable speed using the shared Elite ceiling model.
   */
  public getMaxAchievableSpeed(): number {
    return getAbsoluteMaxAchievableSpeed(
      this.phys.stamina,
      this.phys.fatigue,
      this.phys.bonked,
      this.sustainablePaceSec
    );
  }

  /**
   * Advances shared absolute Stamina, Muscle Fatigue, & Heart Rate in one zero-GC step
   * using Player's dynamically anchored ceiling (`this.sustainablePaceSec`).
   */
  public stepSharedPhysiology(params: {
    realDt: number;
    distanceDeltaM: number;
    distanceM: number;
    effortSpeedMps: number;
    aeroZone: AeroZone;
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
  }): AbsolutePhysiologyStepResult {
    return stepAbsolutePhysiology(
      this.phys,
      {
        ...params,
        sustainablePaceSec: this.sustainablePaceSec,
      },
      this.stepOutScratch
    );
  }

  public getEffortInfo(currentSpeedMps: number): EffortInfo {
    let warning: string | null = null;
    if (this.phys.bonked) {
      warning = 'Hết thể lực! Giảm tốc để hồi phục.';
    } else if (this.phys.fatigue >= 88) {
      warning = 'Nguy cơ căng cơ / chuột rút! Nặng chân rõ rệt.';
    } else if (this.phys.fatigue >= 78) {
      warning = 'Độ mỏi cơ cao — bắt đầu nặng chân.';
    } else if (this.phys.stamina <= 20) {
      warning = 'Thể lực thấp! Đừng ép tốc độ quá cao.';
    }

    const tierScale = (1000 / Math.max(150, this.sustainablePaceSec)) / ELITE_SUSTAINABLE_SPEED_MPS;

    if (this.phys.bonked) {
      return { label: 'Cạn lực', colorClass: 'text-rose-400', warning };
    }
    if (currentSpeedMps <= RECOVERY_PACE_SPEED_MPS * tierScale) {
      return { label: 'Hồi sức', colorClass: 'text-sky-400', warning };
    }
    if (currentSpeedMps <= (AEROBIC_CRUISE_SPEED_MPS + 0.15) * tierScale) {
      return { label: 'Nhịp êm', colorClass: 'text-emerald-400', warning };
    }
    if (currentSpeedMps <= (ELITE_SUSTAINABLE_SPEED_MPS + 0.08) * tierScale) {
      return { label: 'Ngưỡng đua', colorClass: 'text-amber-400', warning };
    }
    return { label: 'Nước rút', colorClass: 'text-rose-400', warning };
  }
}
