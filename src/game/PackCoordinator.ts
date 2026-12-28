import {
  DYNAMIC_PACK_AGGRESSION_CONFIG,
  PACK_CONFIG,
  PHYSIOLOGY_TIERS,
} from '../config/balanceConfig';
import { AID_STATION_DISTANCES, RUNNER_MAX_X } from '../constants';
import { AIRunnerState, BotPackId, BotTierId } from '../types';
import { clamp, lerp } from '../utils';

export interface PackState {
  id: 'lead_pack' | 'chase_pack';
  activeCount: number;
  hasElite: boolean;
  anchorDistM: number;
  anchorX: number;
  pullerId: string | null;
  lastRotationDistM: number;
  nextRotationSpanM: number;
  targetSpeedMps: number;
  dissolved: boolean;
}

export interface PackGuidanceOutput {
  active: boolean;
  isPuller: boolean;
  targetSpeedMps: number;
  targetX: number;
  packDissolved: boolean;
}

/**
 * Lightweight zero-GC Tactical Pack Coordinator running at AI tick cadence (~6.6 Hz).
 *
 * Manages `lead_pack` and `chase_pack`:
 * - Negative Split pace progression (controlled opening -> 2.8km squeeze -> 4.2km breakup)
 * - Puller/Drafter rotation every 340–540m to share aerodynamic drag naturally
 * - Anti-pileup staggered 2-column formation (5.2m longitudinal x 1.45m lateral) so drafters
 *   sit inside the slipstream pocket without colliding with packmates
 * - Dynamic drop detection (gap / Zone 5 / low stamina / heavy fatigue -> Chase Pack or Solo)
 */
export class PackCoordinator {
  public readonly leadPack: PackState = {
    id: 'lead_pack',
    activeCount: 0,
    hasElite: false,
    anchorDistM: 0,
    anchorX: -0.9,
    pullerId: null,
    lastRotationDistM: 0,
    nextRotationSpanM: 420,
    targetSpeedMps: 1000 / PACK_CONFIG.leadOpeningPaceEliteSec,
    dissolved: false,
  };

  public readonly chasePack: PackState = {
    id: 'chase_pack',
    activeCount: 0,
    hasElite: false,
    anchorDistM: 0,
    anchorX: 0.4,
    pullerId: null,
    lastRotationDistM: 0,
    nextRotationSpanM: 450,
    targetSpeedMps: 1000 / PACK_CONFIG.chaseOpeningPaceSec,
    dissolved: false,
  };

  // Dynamic top1Tier anchoring so Lead Pack & Chase Pack always scale cleanly to the race's strongest tier
  private top1Tier: BotTierId = 'elite';

  // Pre-allocated scratch arrays (zero per-frame GC allocation)
  private readonly leadMembers: AIRunnerState[] = [];
  private readonly chaseMembers: AIRunnerState[] = [];
  private tickAccum = 0;

  public reset(top1Tier: BotTierId = 'elite'): void {
    this.top1Tier = top1Tier;
    this.tickAccum = 0;
    const basePace = PHYSIOLOGY_TIERS[top1Tier].sustainablePaceSec;
    const leadStartPace = basePace + DYNAMIC_PACK_AGGRESSION_CONFIG.leadOpeningOffsetSec;
    const chaseStartPace = basePace + DYNAMIC_PACK_AGGRESSION_CONFIG.chaseOpeningOffsetSec;
    this.resetPack(this.leadPack, -0.9, 1000 / leadStartPace);
    this.resetPack(this.chasePack, 0.5, 1000 / chaseStartPace);
  }

  private resetPack(pack: PackState, startX: number, startSpeed: number): void {
    pack.activeCount = 0;
    pack.hasElite = false;
    pack.anchorDistM = 0;
    pack.anchorX = startX;
    pack.pullerId = null;
    pack.lastRotationDistM = 0;
    pack.nextRotationSpanM = lerp(
      PACK_CONFIG.pullerRotationMinM,
      PACK_CONFIG.pullerRotationMaxM,
      Math.random()
    );
    pack.targetSpeedMps = startSpeed;
    pack.dissolved = false;
  }

  /**
   * Throttled update (~6.6 Hz) called from BotPsychologyEngine.
   */
  public update(realDt: number, raceTimeSec: number, bots: AIRunnerState[]): void {
    this.tickAccum -= realDt;
    if (this.tickAccum > 0) return;
    this.tickAccum = 0.15;

    // 1. Collect active members of Lead Pack and Chase Pack into scratch arrays
    this.leadMembers.length = 0;
    this.chaseMembers.length = 0;

    let leadHasElite = false;
    for (let i = 0; i < bots.length; i++) {
      const b = bots[i];
      if (b.finished) continue;
      if (b.currentPack === 'lead_pack') {
        this.leadMembers.push(b);
        if (b.tier === 'elite') leadHasElite = true;
      } else if (b.currentPack === 'chase_pack') {
        this.chaseMembers.push(b);
      }
    }

    this.leadPack.hasElite = leadHasElite;

    // 2. Update Chase Pack first so we know its live anchor for Lead Pack drop re-joining
    this.updateSinglePack(this.chasePack, this.chaseMembers, raceTimeSec);

    // 3. Update Lead Pack (computes anchor, puller rotation, pace, and evaluates drops)
    this.updateSinglePack(this.leadPack, this.leadMembers, raceTimeSec);

    // 4. Evaluate dynamic Lead Pack drops (only after pack forms past dropMinDistM & before breakup)
    if (
      !this.leadPack.dissolved &&
      raceTimeSec > 45 &&
      this.leadPack.anchorDistM >= PACK_CONFIG.dropMinDistM &&
      this.leadMembers.length > 1
    ) {
      // Don't falsely drop healthy pack riders purely for lateral detouring across an aid station
      // (approach starts at -261m before stationBaseM, 4th table ends at +72m, merge completes ~+140m)
      let nearAidStation = false;
      for (let s = 0; s < AID_STATION_DISTANCES.length; s++) {
        const stM = AID_STATION_DISTANCES[s];
        if (this.leadPack.anchorDistM >= stM - 310 && this.leadPack.anchorDistM <= stM + 150) {
          nearAidStation = true;
          break;
        }
      }

      let droppedAny = false;
      for (let i = 0; i < this.leadMembers.length; i++) {
        const b = this.leadMembers[i];
        // Measure gap behind THIS runner's assigned formation slot (never penalize pack length!)
        const slot = Math.max(0, b.packSlotIndex);
        const col = slot === 0 ? 0 : (slot - 1) % 2;
        const row = slot === 0 ? 0 : Math.floor((slot - 1) / 2) + 1;
        const idealDistM =
          this.leadPack.anchorDistM -
          row * PACK_CONFIG.columnSpacingM -
          (col === 1 ? PACK_CONFIG.columnSpacingM * 0.45 : 0);

        const gapBehindSlot = idealDistM - b.distanceM;
        const severelyStrained =
          b.bonked ||
          b.stamina < PACK_CONFIG.dropLowStamina ||
          b.fatigue >= PACK_CONFIG.dropHeavyFatigue ||
          b.zone5DurationSec >= PACK_CONFIG.dropZone5DurationSec ||
          (b.missedStations > 0 && b.stamina < 45);

        const gappedOut =
          !nearAidStation &&
          ((gapBehindSlot > PACK_CONFIG.dropGapDistM && b.stamina < 52) ||
            gapBehindSlot > PACK_CONFIG.dropGapDistM + 14);

        if (gappedOut || severelyStrained) {
          b.droppedFromLeadAtM = b.distanceM;
          const nearChase =
            this.chasePack.activeCount > 0 &&
            Math.abs(b.distanceM - this.chasePack.anchorDistM) <= PACK_CONFIG.chaseRejoinWindowM;
          b.currentPack = nearChase ? 'chase_pack' : 'solo';
          if (b.currentPack === 'chase_pack') {
            b.packRole = 'drafter';
          } else {
            b.packRole = 'none';
          }
          droppedAny = true;
        }
      }

      // Re-index lead slots cleanly if someone dropped
      if (droppedAny) {
        this.leadMembers.length = 0;
        for (let i = 0; i < bots.length; i++) {
          const b = bots[i];
          if (!b.finished && b.currentPack === 'lead_pack') {
            this.leadMembers.push(b);
          }
        }
        this.assignFormationSlots(this.leadPack, this.leadMembers);
      }
    }
  }

  private updateSinglePack(pack: PackState, members: AIRunnerState[], raceTimeSec: number): void {
    pack.activeCount = members.length;
    if (members.length === 0) {
      pack.pullerId = null;
      return;
    }

    // Sort pack members descending by distanceM (in-place insertion sort, N <= 15)
    for (let i = 1; i < members.length; i++) {
      const key = members[i];
      const keyDist = key.distanceM;
      let j = i - 1;
      while (j >= 0 && members[j].distanceM < keyDist) {
        members[j + 1] = members[j];
        j--;
      }
      members[j + 1] = key;
    }

    // Anchor distance uses ~35th percentile of pack so 1-2 runaway early-blowup bots
    // never yank the entire peloton's anchor away from healthy pack riders!
    const anchorIdx = members.length >= 4 ? Math.floor(members.length * 0.35) : members.length >= 2 ? 1 : 0;
    pack.anchorDistM = members[anchorIdx].distanceM;

    // Check breakup milestone
    if (pack.id === 'lead_pack') {
      pack.dissolved = pack.anchorDistM >= PACK_CONFIG.leadBreakupStartM;
    } else {
      pack.dissolved = pack.anchorDistM >= 4350;
    }

    // Compute Negative Split packTargetSpeedMps
    pack.targetSpeedMps = this.computePackTargetSpeed(pack);

    // Choose / rotate active puller every 340–540m among healthy pullers
    let currentPuller: AIRunnerState | null = null;
    if (pack.pullerId !== null) {
      for (let i = 0; i < members.length; i++) {
        if (members[i].id === pack.pullerId) {
          currentPuller = members[i];
          break;
        }
      }
    }

    const pullerFatigued =
      !currentPuller ||
      currentPuller.stamina < 40 ||
      currentPuller.fatigue > 70 ||
      currentPuller.zone5DurationSec > 2.2 ||
      currentPuller.distanceM < pack.anchorDistM - 9;

    const rotationDue =
      pack.anchorDistM - pack.lastRotationDistM >= pack.nextRotationSpanM && members.length >= 2;

    if (pullerFatigued || rotationDue) {
      let bestCandidate: AIRunnerState | null = null;
      let bestScore = -Infinity;

      for (let i = 0; i < members.length; i++) {
        const b = members[i];
        if (rotationDue && b.id === pack.pullerId && members.length >= 2) continue;
        if (b.bonked || b.stamina < 30) continue;

        const roleBonus = b.packRole === 'puller' ? 35 : 0;
        const skillBonus = b.skills.includes('composed_pacing') ? 15 : 0;
        const tierBonus = b.tier === this.top1Tier ? 14 : b.tier === 'semi_pro' ? 8 : 0;
        const freshness = b.stamina * 0.5 - b.fatigue * 0.35;
        const proximityPenalty = Math.max(0, pack.anchorDistM - b.distanceM) * 1.4;
        const score = roleBonus + skillBonus + tierBonus + freshness - proximityPenalty;

        if (score > bestScore) {
          bestScore = score;
          bestCandidate = b;
        }
      }

      if (bestCandidate) {
        pack.pullerId = bestCandidate.id;
        pack.lastRotationDistM = pack.anchorDistM;
        pack.nextRotationSpanM = lerp(
          PACK_CONFIG.pullerRotationMinM,
          PACK_CONFIG.pullerRotationMaxM,
          Math.random()
        );
      } else if (members.length > 0) {
        pack.pullerId = members[0].id;
      }
    }

    // Keep pack lane X centered away from the right-hand aid lane (x >= 2.0) while cruising
    const desiredAnchorX = pack.id === 'lead_pack' ? -0.95 : 0.35;
    if (raceTimeSec > 4.0) {
      pack.anchorX = lerp(pack.anchorX, desiredAnchorX, 0.08);
    }

    this.assignFormationSlots(pack, members);
  }

  private assignFormationSlots(pack: PackState, members: AIRunnerState[]): void {
    let slot = 1;
    for (let i = 0; i < members.length; i++) {
      const b = members[i];
      if (b.id === pack.pullerId) {
        b.packSlotIndex = 0;
      } else {
        b.packSlotIndex = slot++;
      }
    }
  }

  private computePackTargetSpeed(pack: PackState): number {
    const d = pack.anchorDistM;
    const top1Pace = PHYSIOLOGY_TIERS[this.top1Tier].sustainablePaceSec;
    const dyn = DYNAMIC_PACK_AGGRESSION_CONFIG;

    if (pack.id === 'lead_pack') {
      // Scale Lead Pack pace cleanly to actual `top1Tier` (Elite 3:28->3:21, Semi-Pro 3:37->3:30, Strong Amateur 4:06->3:59)
      const openPace =
        this.top1Tier === 'elite'
          ? PACK_CONFIG.leadOpeningPaceEliteSec
          : top1Pace + dyn.leadOpeningOffsetSec;
      const squeezePace =
        this.top1Tier === 'elite'
          ? PACK_CONFIG.leadSqueezePaceEliteSec
          : top1Pace + dyn.leadSqueezeOffsetSec;

      if (d <= PACK_CONFIG.leadSqueezeStartM) {
        const ramp = clamp(d / PACK_CONFIG.leadSqueezeStartM, 0, 1);
        const pace = lerp(openPace + 1.5, openPace - 1.5, ramp);
        return 1000 / pace;
      }

      const squeezeFrac = clamp(
        (d - PACK_CONFIG.leadSqueezeStartM) /
          (PACK_CONFIG.leadBreakupStartM - PACK_CONFIG.leadSqueezeStartM),
        0,
        1
      );
      const pace = lerp(openPace - 1.5, squeezePace, squeezeFrac);
      return 1000 / pace;
    }

    // Chase Pack pace schedule (~12–22s/km slower than Lead Pack, scaled to `top1Tier`)
    const chaseOpen =
      this.top1Tier === 'elite'
        ? PACK_CONFIG.chaseOpeningPaceSec
        : top1Pace + dyn.chaseOpeningOffsetSec;
    const chaseSqueeze =
      this.top1Tier === 'elite'
        ? PACK_CONFIG.chaseSqueezePaceSec
        : top1Pace + dyn.chaseSqueezeOffsetSec;
    const chaseSurge =
      this.top1Tier === 'elite'
        ? PACK_CONFIG.chaseSurgePaceSec
        : top1Pace + dyn.chaseSurgeOffsetSec;

    if (d <= PACK_CONFIG.leadSqueezeStartM) {
      const ramp = clamp(d / PACK_CONFIG.leadSqueezeStartM, 0, 1);
      const pace = lerp(chaseOpen + 2, chaseOpen - 2, ramp);
      return 1000 / pace;
    }

    if (d <= PACK_CONFIG.chaseSurgeStartM) {
      const frac = clamp(
        (d - PACK_CONFIG.leadSqueezeStartM) /
          (PACK_CONFIG.chaseSurgeStartM - PACK_CONFIG.leadSqueezeStartM),
        0,
        1
      );
      const pace = lerp(chaseOpen - 2, chaseSqueeze, frac);
      return 1000 / pace;
    }

    // Final 1.35km Chase Pack surge to hunt down dropped Lead Pack runners
    const surgeFrac = clamp((d - PACK_CONFIG.chaseSurgeStartM) / 900, 0, 1);
    const pace = lerp(chaseSqueeze, chaseSurge, surgeFrac);
    return 1000 / pace;
  }

  /**
   * Computes pack speed & anti-pileup staggered formation lane guidance for a Bot (zero-GC).
   */
  public getPackGuidance(
    bot: AIRunnerState,
    raceTimeSec: number,
    out: PackGuidanceOutput
  ): PackGuidanceOutput {
    out.active = false;
    out.isPuller = false;
    out.targetSpeedMps = bot.baseSpeedMps;
    out.targetX = bot.targetX;
    out.packDissolved = false;

    if (bot.currentPack === 'solo') return out;

    const pack: PackState = bot.currentPack === 'lead_pack' ? this.leadPack : this.chasePack;
    if (pack.activeCount <= 0) return out;

    out.packDissolved = pack.dissolved;
    if (pack.dissolved) {
      // Pack has entered final breakup (4.2km+): bots race individually using smart_kick!
      return out;
    }

    out.active = true;
    const isPuller = bot.packSlotIndex === 0;
    out.isPuller = isPuller;

    const hasDraftSkill = bot.skills.includes('smart_drafting');
    const colOffset =
      pack.anchorX <= 0 ? PACK_CONFIG.columnLateralOffsetX : -PACK_CONFIG.columnLateralOffsetX;

    if (isPuller) {
      out.targetX = clamp(pack.anchorX, -RUNNER_MAX_X + 0.55, RUNNER_MAX_X - 0.55);
      // Slight gentle lead cushion so drafters sit cleanly behind puller
      const aheadOfAnchor = bot.distanceM - pack.anchorDistM;
      const pullCorrection = clamp((3.2 - aheadOfAnchor) * 0.03, -0.1, 0.12);
      out.targetSpeedMps = pack.targetSpeedMps + pullCorrection;
      return out;
    }

    // Staggered 2-column drafting train (safe outside collision radius, squarely inside slipstream!)
    const slot = Math.max(1, bot.packSlotIndex);
    const col = (slot - 1) % 2; // 0 = directly behind puller, 1 = parallel offset train
    const row = Math.floor((slot - 1) / 2) + 1;

    const baseColX = col === 0 ? pack.anchorX : pack.anchorX + colOffset;

    // Bots WITHOUT `smart_drafting` drift laterally in/out of the slipstream pocket organically
    const lateralImperfection = hasDraftSkill
      ? Math.sin(raceTimeSec * 0.25 + bot.noiseOffset) * 0.07
      : Math.sin(raceTimeSec * 0.72 + bot.noiseOffset) * 0.78;

    out.targetX = clamp(baseColX + lateralImperfection, -RUNNER_MAX_X + 0.55, RUNNER_MAX_X - 0.55);

    const idealDistM =
      pack.anchorDistM -
      row * PACK_CONFIG.columnSpacingM -
      (col === 1 ? PACK_CONFIG.columnSpacingM * 0.45 : 0);

    const distError = idealDistM - bot.distanceM; // >0 means behind slot -> speed up gently

    // Composed drafters hold smooth pace (can bridge gentle start-grid/aid-station gaps when fresh);
    // unskilled pack riders yo-yo slightly (eating accelCostMult!)
    const canBridge = bot.stamina > 45 && distError > 3;
    const maxCorr = bot.skills.includes('composed_pacing') ? (canBridge ? 0.3 : 0.14) : 0.28;
    const gain = bot.skills.includes('composed_pacing') ? 0.052 : 0.082;
    const speedCorrection = clamp(distError * gain, -0.16, maxCorr);

    out.targetSpeedMps = pack.targetSpeedMps + speedCorrection;
    return out;
  }

  public getPackState(packId: BotPackId): PackState | null {
    if (packId === 'lead_pack') return this.leadPack;
    if (packId === 'chase_pack') return this.chasePack;
    return null;
  }
}
