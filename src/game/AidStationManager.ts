import {
  AID_BASE_SWEET_HALF_WIDTH,
  AID_COMPOSURE_MIN_SCALE,
  AID_COMPOSURE_SHRINK_PER_STACK,
  AID_LANE_MIN_X,
  AID_STATION_DISTANCES,
  AID_SUB_TABLE_END_OFFSET,
  AID_SUB_TABLE_OFFSETS_M,
  AID_SUB_TABLE_START_OFFSET,
  AID_WARNING_DISTANCE,
} from '../constants';
import { AidStationPromptState, SubTableStatus } from '../types';

export type WaterAttemptResult = 'none' | 'success' | 'miss';

interface StationRuntimeState {
  completed: boolean; // True once ANY 1 of the 4 sub-tables is grabbed
  failed: boolean; // True once all 4 sub-tables are passed without grabbing
  composureStacks: number; // 0..3 local to this station
  subTables: SubTableStatus[]; // length 4
}

/**
 * Manages the 3 official Aid Stations (1.5km, 3.0km, 4.2km), each split into 4 separate
 * spaced sub-tables with:
 * - Narrower base capture window (~25% smaller than before)
 * - Strictly 1 press allowed per sub-table
 * - Composure penalty on missed press (shrinks next table's sweet spot without speeding cursor!)
 * - Composure recovery on consciously skipping a table without pressing (-1 stack)
 * - Completing ANY 1 of the 4 tables completes the entire station & resets thirst counter
 */
export class AidStationManager {
  private stations: StationRuntimeState[] = [];
  private unquenchedMissedCount = 0;
  public successCount = 0;

  public prompt: AidStationPromptState = {
    active: false,
    stationIndex: -1,
    subTableIndex: -1,
    subTableCount: AID_SUB_TABLE_OFFSETS_M.length,
    subTableStatus: 'pending',
    composurePenaltyStacks: 0,
    cursorPos: 0,
    sweetStart: 0.39,
    sweetEnd: 0.61,
  };

  private cursorDir = 1;
  private missLockFlashTimer = 0; // Brief 0.38s visual lock feedback after missed_press
  private readonly warningScratch = { stationKm: '', metersLeft: 0 };

  constructor() {
    this.reset();
  }

  public reset(): void {
    this.stations = AID_STATION_DISTANCES.map(() => ({
      completed: false,
      failed: false,
      composureStacks: 0,
      subTables: ['pending', 'pending', 'pending', 'pending'],
    }));
    this.unquenchedMissedCount = 0;
    this.successCount = 0;
    this.prompt.active = false;
    this.prompt.stationIndex = -1;
    this.prompt.subTableIndex = -1;
    this.prompt.subTableStatus = 'pending';
    this.prompt.composurePenaltyStacks = 0;
    this.prompt.cursorPos = 0;
    this.cursorDir = 1;
    this.missLockFlashTimer = 0;
  }

  /**
   * Returns how many aid stations have been missed SINCE the runner's last successful drink.
   */
  public getMissedCount(): number {
    return this.unquenchedMissedCount;
  }

  public getStationState(stationIdx: number): StationRuntimeState | undefined {
    return this.stations[stationIdx];
  }

  /**
   * Returns remaining distance (meters) if player is within 200m ahead of Table 1/4 of an unfinished station.
   */
  public getUpcomingWarning(distanceM: number): { stationKm: string; metersLeft: number } | null {
    for (let i = 0; i < AID_STATION_DISTANCES.length; i++) {
      const st = this.stations[i];
      if (st.completed || st.failed) continue;
      const firstTableM = AID_STATION_DISTANCES[i] + AID_SUB_TABLE_OFFSETS_M[0];
      const delta = firstTableM - distanceM;
      if (delta > 0 && delta <= AID_WARNING_DISTANCE) {
        this.warningScratch.stationKm = (AID_STATION_DISTANCES[i] / 1000).toFixed(1);
        this.warningScratch.metersLeft = Math.round(delta);
        return this.warningScratch;
      }
    }
    return null;
  }

  /**
   * Computes sweet-spot half-width for a given composure stack count & speed.
   * Never speeds up cursor; only narrows the sweet zone on composure penalties.
   */
  private computeSweetHalfWidth(composureStacks: number, speedMps: number): number {
    const speedPenalty = Math.max(0, (speedMps - 4.35) * 0.032);
    const baseHalf = Math.max(0.068, AID_BASE_SWEET_HALF_WIDTH - speedPenalty);
    const composureScale = Math.max(
      AID_COMPOSURE_MIN_SCALE,
      Math.pow(1 - AID_COMPOSURE_SHRINK_PER_STACK, composureStacks)
    );
    return baseHalf * composureScale;
  }

  /**
   * Updates the 4-sub-table state machine & active timing prompt.
   * Returns true if player just passed all 4 tables of a station without grabbing water.
   */
  public update(realDt: number, distanceM: number, playerX: number, speedMps: number): boolean {
    if (this.missLockFlashTimer > 0) {
      this.missLockFlashTimer = Math.max(0, this.missLockFlashTimer - realDt);
    }

    let missedEntireStation = false;
    let foundActiveTable = false;
    const subCount = AID_SUB_TABLE_OFFSETS_M.length;

    for (let sIdx = 0; sIdx < AID_STATION_DISTANCES.length; sIdx++) {
      const st = this.stations[sIdx];
      if (st.completed || st.failed) continue;

      const stationBaseM = AID_STATION_DISTANCES[sIdx];

      // 1. Mark any pending sub-tables that the runner has completely passed as 'skipped'
      //    Skipping without pressing recovers 1 composure stack!
      for (let tIdx = 0; tIdx < subCount; tIdx++) {
        if (st.subTables[tIdx] !== 'pending') continue;
        const tableCenterM = stationBaseM + AID_SUB_TABLE_OFFSETS_M[tIdx];
        if (distanceM > tableCenterM + AID_SUB_TABLE_END_OFFSET) {
          st.subTables[tIdx] = 'skipped';
          if (st.composureStacks > 0) {
            st.composureStacks = Math.max(0, st.composureStacks - 1);
          }
        }
      }

      // 2. Check if all 4 sub-tables have ended without a grab -> station missed
      let allDone = true;
      for (let tIdx = 0; tIdx < subCount; tIdx++) {
        if (st.subTables[tIdx] === 'pending') {
          allDone = false;
          break;
        }
      }
      if (allDone) {
        st.failed = true;
        this.unquenchedMissedCount += 1;
        missedEntireStation = true;
        if (this.prompt.stationIndex === sIdx) {
          this.prompt.active = false;
          this.prompt.stationIndex = -1;
          this.prompt.subTableIndex = -1;
        }
        continue;
      }

      // 3. Check if player is in the right aid lane inside an active sub-table capture window
      if (playerX >= AID_LANE_MIN_X) {
        for (let tIdx = 0; tIdx < subCount; tIdx++) {
          const tableStatus = st.subTables[tIdx];
          if (tableStatus !== 'pending' && !(tableStatus === 'missed_press' && this.missLockFlashTimer > 0)) {
            continue;
          }

          const tableCenterM = stationBaseM + AID_SUB_TABLE_OFFSETS_M[tIdx];
          const rel = distanceM - tableCenterM;

          if (rel >= AID_SUB_TABLE_START_OFFSET && rel <= AID_SUB_TABLE_END_OFFSET) {
            foundActiveTable = true;
            const enteringNewTable =
              !this.prompt.active ||
              this.prompt.stationIndex !== sIdx ||
              this.prompt.subTableIndex !== tIdx;

            if (enteringNewTable) {
              this.prompt.active = true;
              this.prompt.stationIndex = sIdx;
              this.prompt.subTableIndex = tIdx;
              this.prompt.subTableStatus = tableStatus;
              this.prompt.composurePenaltyStacks = st.composureStacks;
              this.prompt.cursorPos = 0.08;
              this.cursorDir = 1;

              const halfW = this.computeSweetHalfWidth(st.composureStacks, speedMps);
              this.prompt.sweetStart = 0.5 - halfW;
              this.prompt.sweetEnd = 0.5 + halfW;
            } else {
              this.prompt.subTableStatus = tableStatus;
              this.prompt.composurePenaltyStacks = st.composureStacks;

              // Constant smooth cursor speed (NEVER accelerated by composurePenaltyStacks!)
              if (tableStatus === 'pending') {
                const cursorSpeed = 1.02 + Math.max(0, speedMps - 3.3) * 0.22;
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
            break;
          }
        }
      }
    }

    if (!foundActiveTable) {
      this.prompt.active = false;
    }

    return missedEntireStation;
  }

  /**
   * Triggered when player presses [Space] or mobile water button.
   * Strictly max 1 press per sub-table!
   */
  public attemptGrab(): WaterAttemptResult {
    if (
      !this.prompt.active ||
      this.prompt.stationIndex < 0 ||
      this.prompt.subTableIndex < 0
    ) {
      return 'none';
    }

    const st = this.stations[this.prompt.stationIndex];
    const tIdx = this.prompt.subTableIndex;

    // Locked if already pressed or skipped
    if (!st || st.completed || st.subTables[tIdx] !== 'pending') {
      return 'none';
    }

    const hit =
      this.prompt.cursorPos >= this.prompt.sweetStart &&
      this.prompt.cursorPos <= this.prompt.sweetEnd;

    if (hit) {
      // Grabbed! Complete the entire station immediately & quench thirst
      st.subTables[tIdx] = 'grabbed';
      for (let k = tIdx + 1; k < st.subTables.length; k++) {
        if (st.subTables[k] === 'pending') st.subTables[k] = 'skipped';
      }
      st.completed = true;
      st.composureStacks = 0;
      this.successCount += 1;
      this.unquenchedMissedCount = 0;

      this.prompt.active = false;
      this.prompt.stationIndex = -1;
      this.prompt.subTableIndex = -1;
      this.prompt.subTableStatus = 'grabbed';
      this.missLockFlashTimer = 0;
      return 'success';
    }

    // Missed press: lock this table, add 1 composure penalty stack (up to 3), show brief lock flash
    st.subTables[tIdx] = 'missed_press';
    st.composureStacks = Math.min(3, st.composureStacks + 1);
    this.prompt.subTableStatus = 'missed_press';
    this.prompt.composurePenaltyStacks = st.composureStacks;
    this.missLockFlashTimer = 0.38;
    return 'miss';
  }
}
