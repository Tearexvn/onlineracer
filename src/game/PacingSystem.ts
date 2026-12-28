import {
  HYDRATED_DURATION_REAL_S,
  HYDRATED_FATIGUE_MULTIPLIER,
  HYDRATED_STAMINA_RESTORE,
  MAX_BASE_SPEED_MPS,
  MIN_SPEED_MPS,
  RECOVERY_SPEED_MPS,
  THRESHOLD_SPEED_MPS,
} from '../constants';
import { clamp } from '../utils';

export interface EffortInfo {
  label: string;
  colorClass: string;
  warning: string | null;
}

export class PacingSystem {
  public stamina = 100; // 0..100
  public fatigue = 0; // 0..100
  public bonked = false;
  public hydratedTimer = 0; // real seconds remaining

  public reset(): void {
    this.stamina = 100;
    this.fatigue = 0;
    this.bonked = false;
    this.hydratedTimer = 0;
  }

  public applyWaterSuccess(): void {
    this.stamina = clamp(this.stamina + HYDRATED_STAMINA_RESTORE, 0, 100);
    if (this.stamina >= 12) {
      this.bonked = false;
    }
    this.hydratedTimer = HYDRATED_DURATION_REAL_S;
  }

  /**
   * Computes current maximum achievable speed based on stamina bonk & muscle fatigue.
   */
  public getMaxAchievableSpeed(): number {
    if (this.bonked) {
      // Severely capped when out of stamina until recovered
      return 3.05; // ~5:27 /km
    }

    let maxSpeed = MAX_BASE_SPEED_MPS;

    // Heavy legs penalty when Muscle Fatigue > 75%
    if (this.fatigue > 75) {
      const over = (this.fatigue - 75) / 25; // 0..1
      // At 100% fatigue, top speed drops from 5.35 down to ~3.45 m/s (~4:50 /km)
      maxSpeed -= over * over * 1.9;
    } else if (this.fatigue > 55) {
      // Mild gradual fade between 55% and 75%
      const mild = (this.fatigue - 55) / 20;
      maxSpeed -= mild * 0.28;
    }

    // Slight top-end reduction when stamina is very low (< 20%)
    if (this.stamina < 20) {
      const lowRatio = (20 - this.stamina) / 20;
      maxSpeed -= lowRatio * 0.45;
    }

    return Math.max(MIN_SPEED_MPS, maxSpeed);
  }

  /**
   * Updates Stamina & Muscle Fatigue using real delta time (seconds) and race distance delta (meters).
   * `staminaDrainMultiplier` combines aerodynamic slipstream/drag & HR Zone 5 penalty.
   * `fatigueBuildMultiplier` applies HR Zone 5 redline fatigue amplification.
   */
  public update(
    realDt: number,
    distanceDeltaM: number,
    currentSpeedMps: number,
    staminaDrainMultiplier = 1.0,
    fatigueBuildMultiplier = 1.0
  ): void {
    if (this.hydratedTimer > 0) {
      this.hydratedTimer = Math.max(0, this.hydratedTimer - realDt);
    }

    // 1. Stamina update (per real second)
    if (currentSpeedMps <= RECOVERY_SPEED_MPS) {
      // Easy/recovery pace -> recover stamina
      const recoveryIntensity = (RECOVERY_SPEED_MPS - currentSpeedMps) / (RECOVERY_SPEED_MPS - MIN_SPEED_MPS);
      const recoverRate = 1.0 + recoveryIntensity * 2.2; // 1.0% to 3.2% per real sec
      this.stamina = clamp(this.stamina + recoverRate * realDt, 0, 100);
    } else if (currentSpeedMps <= THRESHOLD_SPEED_MPS) {
      // Sustainable aerobic cruise -> very slow stamina drain
      const ratio = (currentSpeedMps - RECOVERY_SPEED_MPS) / (THRESHOLD_SPEED_MPS - RECOVERY_SPEED_MPS);
      const drainRate = ratio * 0.38 * staminaDrainMultiplier; // up to ~0.38%/s
      this.stamina = clamp(this.stamina - drainRate * realDt, 0, 100);
    } else {
      // Above threshold -> nonlinear stamina drain (sprinting burns fast!)
      const over = (currentSpeedMps - THRESHOLD_SPEED_MPS) / (MAX_BASE_SPEED_MPS - THRESHOLD_SPEED_MPS);
      const drainRate = (0.42 + over * 1.85 + over * over * 2.6) * staminaDrainMultiplier;
      this.stamina = clamp(this.stamina - drainRate * realDt, 0, 100);
    }

    // Bonk state hysteresis
    if (this.stamina <= 0.1) {
      this.stamina = 0;
      this.bonked = true;
    } else if (this.bonked && this.stamina >= 15) {
      this.bonked = false;
    }

    // 2. Muscle Fatigue update (accumulates with distance + amplified when pushing hard / low stamina)
    // Base accumulation: ~1.35% per 100m (67.5% over 5km at steady pace without water)
    const basePerMeter = 0.0135;
    let effortMult = 1.0;

    if (currentSpeedMps > THRESHOLD_SPEED_MPS) {
      const over = (currentSpeedMps - THRESHOLD_SPEED_MPS) / (MAX_BASE_SPEED_MPS - THRESHOLD_SPEED_MPS);
      effortMult += over * 1.15;
    } else if (currentSpeedMps < RECOVERY_SPEED_MPS) {
      effortMult = 0.55;
    }

    // Pushing hard while Stamina is low rapidly spikes muscle fatigue
    if (this.stamina < 30 && currentSpeedMps > RECOVERY_SPEED_MPS) {
      const lowStaminaFactor = (30 - this.stamina) / 30;
      effortMult += lowStaminaFactor * 1.65;
    }

    // Hydrated buff significantly reduces fatigue buildup
    if (this.hydratedTimer > 0) {
      effortMult *= HYDRATED_FATIGUE_MULTIPLIER;
    }

    // Apply HR Zone 5 over-threshold fatigue multiplier
    effortMult *= fatigueBuildMultiplier;

    this.fatigue = clamp(this.fatigue + distanceDeltaM * basePerMeter * effortMult, 0, 100);
  }

  public getEffortInfo(currentSpeedMps: number): EffortInfo {
    let warning: string | null = null;
    if (this.bonked) {
      warning = 'Hết thể lực! Giảm tốc để hồi phục.';
    } else if (this.fatigue >= 88) {
      warning = 'Nguy cơ căng cơ / chuột rút! Nặng chân rõ rệt.';
    } else if (this.fatigue >= 78) {
      warning = 'Độ mỏi cơ cao — bắt đầu nặng chân.';
    } else if (this.stamina <= 20) {
      warning = 'Thể lực thấp! Đừng ép tốc độ quá cao.';
    }

    if (this.bonked) {
      return { label: 'Cạn lực', colorClass: 'text-rose-400', warning };
    }
    if (currentSpeedMps <= RECOVERY_SPEED_MPS) {
      return { label: 'Hồi sức', colorClass: 'text-sky-400', warning };
    }
    if (currentSpeedMps <= THRESHOLD_SPEED_MPS + 0.15) {
      return { label: 'Nhịp đều', colorClass: 'text-emerald-400', warning };
    }
    if (currentSpeedMps <= 4.55) {
      return { label: 'Ngưỡng cao', colorClass: 'text-amber-400', warning };
    }
    return { label: 'Bứt tốc', colorClass: 'text-rose-400', warning };
  }
}
