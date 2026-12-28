import { HeartRateSnapshot, HRZoneNumber } from '../types';
import { clamp } from '../utils';
import {
  AbsolutePhysiologyState,
  AbsolutePhysiologyStepResult,
  HR_MAX_BPM,
} from './AbsolutePhysiologyModel';

export { HR_MAX_BPM };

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
 * of the watch's HR Zone arc so the indicator always sits inside the matching color band.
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
 * Player Heart Rate telemetry & countdown tracker backed by `AbsolutePhysiologyModel`.
 * Guarantees 100% identical HR lag, Cardiac Drift & Zone 5 physics between Player and all Bots.
 */
export class HeartRateModel {
  private currentHR = 90;
  private targetHR = 90;
  private elapsedSec = 0;

  // Race telemetry stats
  private raceHrSum = 0;
  private raceDurationSec = 0;
  private raceMaxHR = 90;

  // Reusable zero-GC snapshot scratch
  private readonly snapshotScratch: HeartRateSnapshot = {
    currentHR: 90,
    targetHR: 90,
    maxHR: HR_MAX_BPM,
    zone: 1,
    zoneColor: HR_ZONES[0].color,
    zoneLabel: HR_ZONES[0].label,
    isRedlining: false,
    staminaPenaltyMult: 1.0,
    fatiguePenaltyMult: 1.0,
    avgRaceHR: 90,
    maxRaceHR: 90,
  };

  public reset(): void {
    this.currentHR = 90;
    this.targetHR = 90;
    this.elapsedSec = 0;
    this.raceHrSum = 0;
    this.raceDurationSec = 0;
    this.raceMaxHR = 90;
  }

  public getMicroVariability(realDt: number): number {
    this.elapsedSec += realDt;
    return Math.sin(this.elapsedSec * 1.3) * 0.7;
  }

  /**
   * Gentle start-line heartbeat oscillation (85–95 bpm) during 3-2-1 countdown.
   */
  public updateCountdown(realDt: number, phys?: AbsolutePhysiologyState): HeartRateSnapshot {
    this.elapsedSec += realDt;
    const base = 90 + Math.sin(this.elapsedSec * 1.9) * 3.2 + Math.cos(this.elapsedSec * 0.7) * 1.4;
    this.targetHR = clamp(base, 85, 95);
    this.currentHR += (this.targetHR - this.currentHR) * Math.min(1, realDt * 2.0);
    if (phys) {
      phys.heartRate = this.currentHR;
    }
    return this.fillSnapshot(false, 1.0, 1.0);
  }

  /**
   * Synchronizes Player HR telemetry from a shared `stepAbsolutePhysiology` result.
   */
  public syncFromPhysiology(
    realDt: number,
    phys: AbsolutePhysiologyState,
    stepResult: AbsolutePhysiologyStepResult
  ): HeartRateSnapshot {
    this.currentHR = phys.heartRate;
    this.targetHR = stepResult.targetHR;

    this.raceHrSum += this.currentHR * realDt;
    this.raceDurationSec += realDt;
    if (this.currentHR > this.raceMaxHR) {
      this.raceMaxHR = this.currentHR;
    }

    return this.fillSnapshot(
      stepResult.isRedlining,
      stepResult.zone5StaminaMult,
      stepResult.zone5FatigueMult
    );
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

  private fillSnapshot(
    isRedlining: boolean,
    staminaPenaltyMult: number,
    fatiguePenaltyMult: number
  ): HeartRateSnapshot {
    const meta = classifyHRZone(this.currentHR);
    const avg =
      this.raceDurationSec > 0.1
        ? Math.round(this.raceHrSum / this.raceDurationSec)
        : Math.round(this.currentHR);
    const max = Math.round(Math.max(this.raceMaxHR, this.currentHR));

    const out = this.snapshotScratch;
    out.currentHR = Math.round(this.currentHR);
    out.targetHR = Math.round(this.targetHR);
    out.maxHR = HR_MAX_BPM;
    out.zone = meta.zone;
    out.zoneColor = meta.color;
    out.zoneLabel = meta.label;
    out.isRedlining = isRedlining;
    out.staminaPenaltyMult = staminaPenaltyMult;
    out.fatiguePenaltyMult = fatiguePenaltyMult;
    out.avgRaceHR = avg;
    out.maxRaceHR = max;
    return out;
  }
}
