import {
  AID_LANE_MIN_X,
  AID_STATION_DISTANCES,
  AID_WARNING_DISTANCE,
  AID_ZONE_END_OFFSET,
  AID_ZONE_START_OFFSET,
} from '../constants';
import { AidStationPromptState } from '../types';

export type WaterAttemptResult = 'none' | 'success' | 'miss';

export class AidStationManager {
  private handledStations = new Set<number>();
  public successCount = 0;

  public prompt: AidStationPromptState = {
    active: false,
    stationIndex: -1,
    cursorPos: 0,
    sweetStart: 0.36,
    sweetEnd: 0.64,
  };

  private cursorDir = 1;

  public reset(): void {
    this.handledStations.clear();
    this.successCount = 0;
    this.prompt.active = false;
    this.prompt.stationIndex = -1;
    this.prompt.cursorPos = 0;
    this.cursorDir = 1;
  }

  /**
   * Returns how many aid stations have been passed/attempted without receiving water.
   */
  public getMissedCount(): number {
    return Math.max(0, this.handledStations.size - this.successCount);
  }

  /**
   * Returns remaining distance (meters) if player is within 200m ahead of an unhandled aid station.
   */
  public getUpcomingWarning(distanceM: number): { stationKm: string; metersLeft: number } | null {
    for (let i = 0; i < AID_STATION_DISTANCES.length; i++) {
      if (this.handledStations.has(i)) continue;
      const stationM = AID_STATION_DISTANCES[i];
      const delta = stationM - distanceM;
      if (delta > 0 && delta <= AID_WARNING_DISTANCE) {
        return {
          stationKm: (stationM / 1000).toFixed(1),
          metersLeft: Math.round(delta),
        };
      }
    }
    return null;
  }

  /**
   * Updates active timing prompt if player is in the aid lane inside the station capture window.
   * Returns true if player just passed an unhandled station without grabbing water.
   */
  public update(realDt: number, distanceM: number, playerX: number, speedMps: number): boolean {
    let missedByPassing = false;
    let foundActive = false;

    for (let i = 0; i < AID_STATION_DISTANCES.length; i++) {
      if (this.handledStations.has(i)) continue;
      const stationM = AID_STATION_DISTANCES[i];
      const rel = distanceM - stationM;

      if (rel > AID_ZONE_END_OFFSET) {
        // Passed the station completely without grabbing water
        this.handledStations.add(i);
        if (this.prompt.stationIndex === i) {
          this.prompt.active = false;
          this.prompt.stationIndex = -1;
        }
        missedByPassing = true;
        continue;
      }

      if (rel >= AID_ZONE_START_OFFSET && rel <= AID_ZONE_END_OFFSET) {
        // Player must be in the right-hand aid lane to see and grab water
        if (playerX >= AID_LANE_MIN_X) {
          foundActive = true;
          if (!this.prompt.active || this.prompt.stationIndex !== i) {
            this.prompt.active = true;
            this.prompt.stationIndex = i;
            this.prompt.cursorPos = 0.08;
            this.cursorDir = 1;
            // Slightly tighter sweet spot if sprinting too fast through the aid station
            const speedPenalty = Math.max(0, (speedMps - 4.3) * 0.06);
            const halfWidth = Math.max(0.085, 0.145 - speedPenalty);
            this.prompt.sweetStart = 0.5 - halfWidth;
            this.prompt.sweetEnd = 0.5 + halfWidth;
          } else {
            // Move cursor smoothly back and forth (faster if running faster)
            const cursorSpeed = 0.95 + Math.max(0, speedMps - 3.2) * 0.28;
            this.prompt.cursorPos += this.cursorDir * cursorSpeed * realDt;
            if (this.prompt.cursorPos >= 1) {
              this.prompt.cursorPos = 1;
              this.cursorDir = -1;
            } else if (this.prompt.cursorPos <= 0) {
              this.prompt.cursorPos = 0;
              this.cursorDir = 1;
            }
          }
        }
      }
    }

    if (!foundActive) {
      this.prompt.active = false;
    }

    return missedByPassing;
  }

  /**
   * Triggered when player presses [Space].
   */
  public attemptGrab(): WaterAttemptResult {
    if (!this.prompt.active || this.prompt.stationIndex < 0) {
      return 'none';
    }

    const idx = this.prompt.stationIndex;
    this.handledStations.add(idx);

    const hit =
      this.prompt.cursorPos >= this.prompt.sweetStart &&
      this.prompt.cursorPos <= this.prompt.sweetEnd;

    this.prompt.active = false;
    this.prompt.stationIndex = -1;

    if (hit) {
      this.successCount += 1;
      return 'success';
    }
    return 'miss';
  }
}
