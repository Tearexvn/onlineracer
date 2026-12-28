import {
  MAX_BASE_SPEED_MPS,
  MIN_SPEED_MPS,
  RACE_DISTANCE_M,
} from '../constants';
import { AeroZone, HeartRateSnapshot, HRZoneNumber } from '../types';
import { clamp } from '../utils';

export const HR_MAX_BPM = 195;

export interface HRZoneMeta {
  zone: HRZoneNumber;
  minBpm: number;
  maxBpm: number;
  color: string;
  label: string;
}

export const HR_ZONES: readonly HRZoneMeta[] = [
  { zone: 1, minBpm: 90, maxBpm: 117, color: '#94a3b8', label: 'Khởi động' },
  { zone: 2, minBpm: 117, maxBpm: 136, color: '#38bdf8', label: 'Dễ / Bền' },
  { zone: 3, minBpm: 136, maxBpm: 156, color: '#22c55e', label: 'Nhịp độ' },
  { zone: 4, minBpm: 156, maxBpm: 175, color: '#f97316', label: 'Ngưỡng' },
  { zone: 5, minBpm: 175, maxBpm: HR_MAX_BPM, color: '#ef4444', label: 'Quá ngưỡng' },
];

export function classifyHRZone(hr: number): HRZoneMeta {
  if (hr < 117) return HR_ZONES[0];
  if (hr <= 136) return HR_ZONES[1];
  if (hr <= 156) return HR_ZONES[2];
  if (hr <= 175) return HR_ZONES[3];
  return HR_ZONES[4];
}

/**
 * Maps current BPM piecewise-linearly to 0..1 across the 5 equal visual segments
 * of the watch's top HR Zone arc so the indicator always sits inside the matching color band.
 */
export function getHRNormalizedArcPosition(hr: number): number {
  const bounds = [88, 117, 136, 156, 175, HR_MAX_BPM];
  const clamped = clamp(hr, bounds[0], bounds[5]);
  for (let i = 0; i < 5; i++) {
    if (clamped <= bounds[i + 1] || i === 4) {
      const segFrac = clamp((clamped - bounds[i]) / (bounds[i + 1] - bounds[i]), 0, 1);
      return (i + segFrac) / 5;
    }
  }
  return 1;
}

/**
 * Realistic physiological Heart Rate model with:
 * - Pre-race start-line baseline (85–95 bpm)
 * - Asymmetric physiological HR lag (5–12 real seconds to chase pace changes)
 * - Cardiac Drift (+5 to +15 bpm) driven by distance, muscle fatigue & missed aid stations
 * - Hydration cooling (-4 to -8 bpm & reduced drift for 18s after water grab)
 * - Aerodynamic effort adjustment (drafting lowers HR slightly, drag raises HR slightly)
 * - Zone 5 (>175 bpm) redline penalties after 3.5s continuous exposure
 */
export class HeartRateModel {
  private currentHR = 90;
  private targetHR = 90;
  private elapsedSec = 0;

  // Drift accumulator (decays slightly only when hydrated; otherwise builds steadily)
  private driftBpm = 0;
  private zone5DurationSec = 0;

  // Race telemetry stats
  private raceHrSum = 0;
  private raceDurationSec = 0;
  private raceMaxHR = 90;

  public reset(): void {
    this.currentHR = 90;
    this.targetHR = 90;
    this.elapsedSec = 0;
    this.driftBpm = 0;
    this.zone5DurationSec = 0;
    this.raceHrSum = 0;
    this.raceDurationSec = 0;
    this.raceMaxHR = 90;
  }

  /**
   * Gentle start-line heartbeat oscillation (85–95 bpm) during 3-2-1 countdown.
   */
  public updateCountdown(realDt: number): HeartRateSnapshot {
    this.elapsedSec += realDt;
    const base = 90 + Math.sin(this.elapsedSec * 1.9) * 3.2 + Math.cos(this.elapsedSec * 0.7) * 1.4;
    this.targetHR = clamp(base, 85, 95);
    this.currentHR += (this.targetHR - this.currentHR) * Math.min(1, realDt * 2.0);
    return this.buildSnapshot(false);
  }

  /**
   * Updates physiological heart rate during active racing and returns live snapshot + Zone 5 penalties.
   */
  public updateRacing(params: {
    realDt: number;
    currentSpeedMps: number;
    distanceM: number;
    fatigue: number;
    hydratedTimer: number;
    missedAidStations: number;
    aeroZone: AeroZone;
    extraCardiacDriftBpm?: number;
  }): HeartRateSnapshot {
    const {
      realDt,
      currentSpeedMps,
      distanceM,
      fatigue,
      hydratedTimer,
      missedAidStations,
      aeroZone,
      extraCardiacDriftBpm = 0,
    } = params;

    this.elapsedSec += realDt;

    // 1. Base effort HR from current running speed (Min 2.55 m/s -> ~122 bpm; Threshold 3.85 -> ~160 bpm; Max 5.35 -> ~194 bpm)
    const speedNorm = clamp(
      (currentSpeedMps - MIN_SPEED_MPS) / (MAX_BASE_SPEED_MPS - MIN_SPEED_MPS),
      0,
      1
    );
    const baseEffortHR = 122 + speedNorm * 66 + Math.pow(speedNorm, 1.55) * 6;

    // 2. Aerodynamic effort modifier
    const aeroOffset = aeroZone === 'draft' ? -3.5 : aeroZone === 'drag' ? 3.0 : 0;

    // 3. Cardiac Drift (+5 to +15 bpm across second half, fatigue, missed aid stations, & dry throat)
    const progress = clamp(distanceM / RACE_DISTANCE_M, 0, 1);
    const secondHalfProgress = clamp((progress - 0.3) / 0.7, 0, 1);
    const desiredDrift = clamp(
      secondHalfProgress * 5.0 +
        (fatigue / 100) * 6.5 +
        missedAidStations * 2.5 +
        extraCardiacDriftBpm,
      0,
      17.5
    );

    // Hydration slows drift progression cleanly during the 18s buff window
    const driftRate = hydratedTimer > 0 ? 0.045 : 0.14;
    this.driftBpm += (desiredDrift - this.driftBpm) * Math.min(1, realDt * driftRate);

    // 4. Hydration temporary cooling relief (-6 bpm tapering smoothly over final 3s)
    const hydrationRelief =
      hydratedTimer > 0 ? -6.2 * clamp(hydratedTimer / 3.0, 0, 1) : 0;

    // Subtle organic beat-to-beat variability
    const microVar = Math.sin(this.elapsedSec * 1.3) * 0.7;

    this.targetHR = clamp(
      baseEffortHR + aeroOffset + this.driftBpm + hydrationRelief + microVar,
      88,
      HR_MAX_BPM
    );

    // 5. Physiological HR Lag (5–12s real time; rises slightly faster than it recovers)
    const tau = this.targetHR >= this.currentHR ? 6.2 : 9.2;
    const alpha = 1 - Math.exp(-realDt / tau);
    this.currentHR = clamp(this.currentHR + (this.targetHR - this.currentHR) * alpha, 85, HR_MAX_BPM);

    // 6. Track Zone 5 continuous redline exposure (> 175 bpm)
    if (this.currentHR > 175) {
      this.zone5DurationSec += realDt;
    } else {
      this.zone5DurationSec = Math.max(0, this.zone5DurationSec - realDt * 2.8);
    }

    // 7. Accumulate race-wide HR stats
    this.raceHrSum += this.currentHR * realDt;
    this.raceDurationSec += realDt;
    if (this.currentHR > this.raceMaxHR) {
      this.raceMaxHR = this.currentHR;
    }

    return this.buildSnapshot(true);
  }

  public getRaceSummaryStats(): { avgHR: number; maxHR: number } {
    const avg =
      this.raceDurationSec > 0.1
        ? Math.round(this.raceHrSum / this.raceDurationSec)
        : Math.round(this.currentHR);
    return {
      avgHR: avg,
      maxHR: Math.round(Math.max(this.raceMaxHR, this.currentHR)),
    };
  }

  private buildSnapshot(allowPenalties: boolean): HeartRateSnapshot {
    const rounded = Math.round(this.currentHR);
    const meta = classifyHRZone(this.currentHR);

    let isRedlining = false;
    let staminaPenaltyMult = 1.0;
    let fatiguePenaltyMult = 1.0;

    if (allowPenalties && this.currentHR > 175 && this.zone5DurationSec > 3.5) {
      isRedlining = true;
      const z5Depth = clamp((this.currentHR - 175) / (HR_MAX_BPM - 175), 0, 1);
      const ramp = clamp((this.zone5DurationSec - 3.5) / 1.5, 0, 1);
      // Stamina drains 1.35x – 1.60x faster; Muscle Fatigue rises 1.50x – 1.80x faster
      staminaPenaltyMult = 1 + ramp * (0.35 + z5Depth * 0.25);
      fatiguePenaltyMult = 1 + ramp * (0.5 + z5Depth * 0.3);
    }

    const stats = this.getRaceSummaryStats();

    return {
      currentHR: rounded,
      targetHR: Math.round(this.targetHR),
      maxHR: HR_MAX_BPM,
      zone: meta.zone,
      zoneColor: meta.color,
      zoneLabel: meta.label,
      isRedlining,
      staminaPenaltyMult,
      fatiguePenaltyMult,
      avgRaceHR: stats.avgHR,
      maxRaceHR: stats.maxHR,
    };
  }
}
