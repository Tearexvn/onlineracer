import {
  BALANCE_CONFIG,
  DYNAMIC_PACK_AGGRESSION_CONFIG,
  ELITE_PERSONALITY_CONFIG,
  MAX_SPRINT_SPEED_MPS,
  PACK_CONFIG,
  SKILL_LOADOUT_CONFIG,
} from '../config/balanceConfig';
import {
  AERO_DRAFT_END_RATIO,
  AERO_MIN_SPEED_MPS,
  AID_STATION_DISTANCES,
  AID_SUB_TABLE_OFFSETS_M,
  COLLISION_SLOW_FACTOR,
  HYDRATED_DURATION_REAL_S,
  HYDRATED_STAMINA_RESTORE,
  RACE_DISTANCE_M,
  RUNNER_MAX_X,
  WORLD_Z_PER_METER,
} from '../constants';
import {
  AIRunnerState,
  BOT_INCIDENT_BAITED,
  BOT_INCIDENT_MISSED_WATER,
  BOT_INCIDENT_ZONE5,
  BotTierId,
  RelativeWindSample,
  RunnerState,
  WeatherCondition,
} from '../types';
import { clamp, lerp } from '../utils';
import {
  AbsolutePhysiologyState,
  AbsolutePhysiologyStepResult,
  getAbsoluteMaxAchievableSpeed,
  stepAbsolutePhysiology,
} from './AbsolutePhysiologyModel';
import { AccelerationCostOutput, applyAccelerationCost } from './AccelerationCost';
import {
  computeWakeMetrics,
  DraftingClusterSet,
  evaluateInstantAeroZone,
} from './AerodynamicsSystem';
import { PackCoordinator, PackGuidanceOutput } from './PackCoordinator';
import {
  applyImmediateTailgateGuard,
  evaluateSpatialAvoidance,
  SpatialAvoidanceOutput,
} from './SpatialAvoidance';
import { applyLateralSteering, computeBotSteerInput } from './SteeringPhysics';

const DECISION_TICK_S = 0.15; // ~6.6 Hz tactical/psychology tick per bot

export type PlayerBaitType = 'none' | 'surge_bait' | 'break_draft_bait';

export interface PlayerBaitEvent {
  type: PlayerBaitType;
  targetSpeedMps: number;
  playerDistM: number;
  playerX: number;
}

/**
 * Zero-GC anti-spam detector for two-way tactical baiting (`surge_bait` & `break_draft_bait`).
 * - Requires a sustained real surge (>= +6% velocity or >= 16 sec/km faster than rolling ~4.5s avg
 *   held continuously for >= 1.5s) or a real lateral draft-break (>= 1.95m lane shift while a Bot
 *   was closely drafting behind + holding/increasing speed).
 * - Rapid W/S tap jitter decays the sustain timer immediately and NEVER triggers bait events.
 */
export class PlayerBaitTracker {
  private baselineSpeedMps = 0;
  private surgeSustainTimer = 0;
  private surgeEmitCooldown = 0;
  private breakDraftEmitCooldown = 0;

  private draftAnchorX = 0;
  private closelyDraftedTimer = 0;

  private readonly eventScratch: PlayerBaitEvent = {
    type: 'none',
    targetSpeedMps: 0,
    playerDistM: 0,
    playerX: 0,
  };

  public reset(): void {
    this.baselineSpeedMps = 0;
    this.surgeSustainTimer = 0;
    this.surgeEmitCooldown = 0;
    this.breakDraftEmitCooldown = 0;
    this.draftAnchorX = 0;
    this.closelyDraftedTimer = 0;
    this.eventScratch.type = 'none';
  }

  public update(
    realDt: number,
    player: RunnerState,
    playerEffortSpeedMps: number,
    bots: readonly AIRunnerState[],
    raceRealTimeSec: number
  ): PlayerBaitEvent {
    const out = this.eventScratch;
    out.type = 'none';
    out.targetSpeedMps = playerEffortSpeedMps;
    out.playerDistM = player.distanceM;
    out.playerX = player.x;

    if (realDt <= 0 || raceRealTimeSec < 4.5 || playerEffortSpeedMps < 2.2) {
      this.baselineSpeedMps = playerEffortSpeedMps;
      this.surgeSustainTimer = 0;
      return out;
    }

    if (this.surgeEmitCooldown > 0) {
      this.surgeEmitCooldown = Math.max(0, this.surgeEmitCooldown - realDt);
    }
    if (this.breakDraftEmitCooldown > 0) {
      this.breakDraftEmitCooldown = Math.max(0, this.breakDraftEmitCooldown - realDt);
    }

    if (this.baselineSpeedMps < 1.0) {
      this.baselineSpeedMps = playerEffortSpeedMps;
    }

    // 1. Check Surge Bait against rolling ~4.5s EMA baseline
    const speedRatio = playerEffortSpeedMps / this.baselineSpeedMps;
    const baselinePaceSec = 1000 / Math.max(1.5, this.baselineSpeedMps);
    const currentPaceSec = 1000 / Math.max(1.5, playerEffortSpeedMps);
    const paceDropSec = baselinePaceSec - currentPaceSec;

    const isSurging =
      speedRatio >= 1 + BALANCE_CONFIG.surgeBaitMinPct ||
      paceDropSec >= BALANCE_CONFIG.surgeBaitMinPaceDropSec;

    if (isSurging) {
      this.surgeSustainTimer += realDt;
    } else {
      // Rapid decay prevents W/S micro-tap spam from accumulating timer
      this.surgeSustainTimer = Math.max(0, this.surgeSustainTimer - realDt * 3.5);
    }

    const emaTau = isSurging ? 6.5 : 4.5;
    const alpha = 1 - Math.exp(-realDt / emaTau);
    this.baselineSpeedMps += (playerEffortSpeedMps - this.baselineSpeedMps) * alpha;

    if (
      this.surgeSustainTimer >= BALANCE_CONFIG.surgeBaitSustainSec &&
      this.surgeEmitCooldown <= 0
    ) {
      this.surgeSustainTimer = 0;
      this.surgeEmitCooldown = BALANCE_CONFIG.playerBaitEmitCooldownSec;
      out.type = 'surge_bait';
      out.targetSpeedMps = playerEffortSpeedMps;
      return out;
    }

    // 2. Check Break-Draft Bait (a Bot was tucked closely behind Player, then Player shifts >= 1.95m)
    let hasCloseDrafter = false;
    if (player.speedMps > AERO_MIN_SPEED_MPS) {
      for (let i = 0; i < bots.length; i++) {
        const b = bots[i];
        if (b.finished) continue;
        const behindM = player.distanceM - b.distanceM;
        if (
          behindM >= BALANCE_CONFIG.baitMinBehindM &&
          behindM <= BALANCE_CONFIG.baitMaxBehindM &&
          Math.abs(b.x - player.x) <= 0.95
        ) {
          hasCloseDrafter = true;
          break;
        }
      }
    }

    if (hasCloseDrafter) {
      if (this.closelyDraftedTimer <= 0.05) {
        this.draftAnchorX = player.x;
      } else if (Math.abs(player.lateralVelocity) < 0.35) {
        this.draftAnchorX = lerp(this.draftAnchorX, player.x, Math.min(1, realDt * 1.4));
      }
      this.closelyDraftedTimer = 1.6;
    } else if (this.closelyDraftedTimer > 0) {
      this.closelyDraftedTimer = Math.max(0, this.closelyDraftedTimer - realDt);
    }

    if (
      this.closelyDraftedTimer > 0 &&
      this.breakDraftEmitCooldown <= 0 &&
      Math.abs(player.x - this.draftAnchorX) >= BALANCE_CONFIG.breakDraftMinShiftX &&
      playerEffortSpeedMps >= this.baselineSpeedMps * 0.985
    ) {
      this.closelyDraftedTimer = 0;
      this.breakDraftEmitCooldown = BALANCE_CONFIG.playerBaitEmitCooldownSec;
      out.type = 'break_draft_bait';
      out.targetSpeedMps = Math.max(playerEffortSpeedMps, this.baselineSpeedMps * 1.035);
      return out;
    }

    return out;
  }
}

/**
 * Simulates unified Absolute Elite Physiology + Dynamic Pack Tactics (`PackCoordinator`)
 * + 6-Skill Tactical Execution + Two-Way Baiting for all 15–30 AI bots.
 *
 * ZERO hidden tier buffs or per-tier physiology normalization: every Bot runs the exact same
 * `stepAbsolutePhysiology`, `applyAccelerationCost`, `SteeringPhysics`, and `1.6x–2.0x`
 * mistake penalty multipliers as the Player.
 */
export class BotPsychologyEngine {
  public readonly packs = new PackCoordinator();

  private readonly accelScratch: AccelerationCostOutput = {
    accelMps2: 0,
    staminaCost: 0,
    fatigueCost: 0,
    hrBoostBpm: 0,
  };

  private readonly physScratch: AbsolutePhysiologyState = {
    stamina: 100,
    fatigue: 0,
    bonked: false,
    hydratedTimer: 0,
    heartRate: 90,
    driftBpm: 0,
    zone5DurationSec: 0,
  };

  private readonly physOutScratch: AbsolutePhysiologyStepResult = {
    targetHR: 90,
    isRedlining: false,
    zone5StaminaMult: 1,
    zone5FatigueMult: 1,
  };

  private readonly packGuideScratch: PackGuidanceOutput = {
    active: false,
    isPuller: false,
    targetSpeedMps: 0,
    targetX: 0,
    packDissolved: false,
  };

  private readonly avoidScratch: SpatialAvoidanceOutput = {
    targetX: 0,
    desiredSpeedMps: 0,
    laneOverridden: false,
    speedYielded: false,
  };

  public reset(top1Tier: BotTierId = 'elite', leadReferencePaceSec?: number): void {
    this.packs.reset(top1Tier, leadReferencePaceSec);
  }

  public update(
    realDt: number,
    raceDt: number,
    raceTimeSec: number,
    bots: AIRunnerState[],
    allRunners: readonly RunnerState[],
    baitEvent?: PlayerBaitEvent,
    weather?: WeatherCondition,
    relWind?: RelativeWindSample,
    clusters?: DraftingClusterSet
  ): void {
    // 0. Update Pack Coordinator (~6.6 Hz throttled, zero GC) & Player Two-Way Bait Event
    this.packs.update(realDt, raceTimeSec, bots);

    if (baitEvent && baitEvent.type !== 'none') {
      this.evaluateBaitEvent(baitEvent, bots);
    }

    const wetTurnMult = weather ? weather.wetTurnPenaltyMult : 1.0;
    const wetAccelMult = weather ? weather.wetAccelCostMult : 1.0;
    const weatherDriftMult = weather ? weather.cardiacDriftMult : 1.0;
    const weatherStamMult = weather ? weather.staminaBaseMult : 1.0;
    const windStamMult = relWind ? relWind.openAirStaminaMult : 1.0;
    const windSpeedMult = relWind ? relWind.openAirSpeedMult : 1.0;
    const wakeSkewRatio = relWind ? relWind.wakeSkewRatio : 0;
    const draftEff = relWind ? relWind.draftEffectiveness : 1.0;

    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      if (bot.finished) {
        bot.speedMps = lerp(bot.speedMps, 1.8, Math.min(1, realDt * 2.2));
        bot.distanceM += bot.speedMps * raceDt * 0.35;
        bot.stridePhase += realDt * bot.speedMps * 2.3;
        continue;
      }

      // 1. Staggered Tactical & Psychological Decision Tick (~6.6 Hz)
      bot.decisionTimer -= realDt;
      if (bot.decisionTimer <= 0) {
        bot.decisionTimer = DECISION_TICK_S + Math.random() * 0.03;
        this.runBotDecisionTick(bot, raceTimeSec, allRunners, wakeSkewRatio, draftEff, clusters);
      }

      // 2. Per-Frame Timers
      if (bot.egoSurgeTimer > 0) {
        bot.egoSurgeTimer = Math.max(0, bot.egoSurgeTimer - realDt);
      }
      if (bot.baitCooldown > 0) {
        bot.baitCooldown = Math.max(0, bot.baitCooldown - realDt);
      }
      if (bot.baitedTimer > 0) {
        bot.baitedTimer = Math.max(0, bot.baitedTimer - realDt);
      }
      if (bot.stationBrakeTimer > 0) {
        bot.stationBrakeTimer = Math.max(0, bot.stationBrakeTimer - realDt);
      }
      if (bot.collisionSlowTimer > 0) {
        bot.collisionSlowTimer = Math.max(0, bot.collisionSlowTimer - realDt);
      }
      if (bot.laneDecisionCooldown > 0) {
        bot.laneDecisionCooldown = Math.max(0, bot.laneDecisionCooldown - realDt);
      }

      // 3. Shared Lateral Steering Physics (identical inertia, wet-road grip & maxLateralSpeed as Player)
      const steerInput = computeBotSteerInput(bot.x, bot.targetX);
      const steerOutcome = applyLateralSteering(bot, steerInput, realDt, wetTurnMult);

      // 4. Shared Absolute Physiological Cap using THIS bot's individual VO2max ceiling + Tailgate Guard (>150m)
      const botSustPace = bot.sustainablePaceSec;
      const physCap = getAbsoluteMaxAchievableSpeed(
        bot.stamina,
        bot.fatigue,
        bot.bonked,
        botSustPace
      );
      const aeroSpeedMult =
        bot.aeroZone === 'draft'
          ? 1 + 0.022 * clamp(draftEff, 0, 1.3)
          : bot.aeroZone === 'drag'
            ? 0.975
            : 1.0;
      const effectiveWindSpeedMult =
        bot.aeroZone === 'draft' && windSpeedMult < 1.0
          ? 1 + (windSpeedMult - 1.0) * 0.25
          : windSpeedMult;
      const collisionMult = bot.collisionSlowTimer > 0 ? COLLISION_SLOW_FACTOR : 1.0;

      const guardedDesiredSpeed = applyImmediateTailgateGuard(
        bot,
        bot.desiredSpeedMps,
        allRunners
      );
      let effortTarget = Math.min(guardedDesiredSpeed, physCap) * collisionMult;
      if (bot.stationBrakeTimer > 0) {
        effortTarget *= 0.82;
      }

      const prevEffort = bot.prevEffortSpeedMps > 0.1 ? bot.prevEffortSpeedMps : bot.speedMps;
      const accelRate = effortTarget > prevEffort ? 3.0 : 4.0;
      const effortSpeed = lerp(prevEffort, effortTarget, Math.min(1, realDt * accelRate));

      // Shared positive acceleration energy cost (scaled by BALANCE_CONFIG.accelCostMult * wet road factor)
      const accelCost = applyAccelerationCost(
        effortSpeed,
        prevEffort,
        realDt,
        this.accelScratch,
        wetAccelMult
      );
      bot.prevEffortSpeedMps = effortSpeed;

      // Actual forward progress suffers turning dip & receives aero vacuum/drag + headwind/tailwind effect
      bot.speedMps =
        effortSpeed * aeroSpeedMult * effectiveWindSpeedMult * steerOutcome.forwardSpeedFactor;

      const distDelta = bot.speedMps * raceDt;
      bot.distanceM += distDelta;

      // Record halfway 2.5km split for Negative Split verification
      if (bot.firstHalfSplitTimeSec === null && bot.distanceM >= RACE_DISTANCE_M * 0.5) {
        bot.firstHalfSplitTimeSec = raceTimeSec;
      }

      // 5. Shared Absolute Elite Physiology Step (100% identical Weather & Wind effects as Player!)
      const p = this.physScratch;
      p.stamina = bot.stamina;
      p.fatigue = bot.fatigue;
      p.bonked = bot.bonked;
      p.hydratedTimer = bot.hydratedTimer;
      p.heartRate = bot.heartRate;
      p.driftBpm = bot.driftBpm;
      p.zone5DurationSec = bot.zone5DurationSec;

      stepAbsolutePhysiology(
        p,
        {
          realDt,
          distanceDeltaM: distDelta,
          distanceM: bot.distanceM,
          effortSpeedMps: effortSpeed,
          sustainablePaceSec: botSustPace,
          aeroZone: bot.aeroZone,
          missedAidStations: bot.missedStations,
          isDehydrated: bot.missedStations > 0,
          weatherCardiacDriftMult: weatherDriftMult,
          weatherStaminaBaseMult: weatherStamMult,
          windOpenAirStaminaMult: windStamMult,
          accelStaminaCost: accelCost.staminaCost,
          accelFatigueCost: accelCost.fatigueCost,
          accelHrBoostBpm: accelCost.hrBoostBpm,
        },
        this.physOutScratch
      );

      bot.stamina = p.stamina;
      bot.fatigue = p.fatigue;
      bot.bonked = p.bonked;
      bot.hydratedTimer = p.hydratedTimer;
      bot.heartRate = p.heartRate;
      bot.driftBpm = p.driftBpm;
      bot.zone5DurationSec = p.zone5DurationSec;

      // Record mid-race Zone 5 overload incident (exclude controlled final finishing kicks unless bonked)
      if (
        (bot.zone5DurationSec >= 4.5 && bot.distanceM < RACE_DISTANCE_M - 550) ||
        (bot.zone5DurationSec >= 4.5 && bot.bonked)
      ) {
        bot.incidentFlags |= BOT_INCIDENT_ZONE5;
      }

      bot.stridePhase += realDt * bot.speedMps * 3.1;

      if (bot.distanceM >= RACE_DISTANCE_M) {
        bot.finished = true;
        bot.finishTimeSec = raceTimeSec;
      }
    }
  }

  /**
   * Evaluates trailing/nearby bots against a verified anti-spam Player bait event.
   * Applies per-bot cooldown (8.5–12s) immediately on evaluation so W/S spamming cannot cheese bots.
   */
  public evaluateBaitEvent(event: PlayerBaitEvent, bots: AIRunnerState[]): number {
    let triggeredCount = 0;
    const minBehind = event.type === 'break_draft_bait' ? BALANCE_CONFIG.baitMinBehindM : -1.0;
    const maxBehind = BALANCE_CONFIG.baitMaxBehindM;
    const maxDx = event.type === 'break_draft_bait' ? 3.2 : 2.6;

    for (let i = 0; i < bots.length; i++) {
      const bot = bots[i];
      if (bot.finished || bot.bonked || bot.baitCooldown > 0 || bot.baitedTimer > 0) continue;

      const behindM = event.playerDistM - bot.distanceM;
      if (behindM < minBehind || behindM > maxBehind) continue;
      if (Math.abs(bot.x - event.playerX) > maxDx) continue;

      // Always apply per-bot cooldown on evaluation so spamming cannot re-roll the same Bot
      bot.baitCooldown = lerp(
        BALANCE_CONFIG.botBaitCooldownMinSec,
        BALANCE_CONFIG.botBaitCooldownMaxSec,
        Math.random()
      );

      let biteProb: number;
      if (bot.tier === 'elite') {
        biteProb = BALANCE_CONFIG.baitChanceElite + (bot.hadBadDay ? 0.02 : 0);
      } else if (bot.tier === 'semi_pro') {
        biteProb = BALANCE_CONFIG.baitChanceSemiPro + (bot.hadBadDay ? 0.04 : 0);
      } else {
        const iqNorm = clamp((bot.iq - 15) / 70, 0, 1);
        biteProb = lerp(
          BALANCE_CONFIG.baitChanceLowerMidMax,
          BALANCE_CONFIG.baitChanceLowerMidMin,
          iqNorm
        );
        if (bot.flaws.includes('ego_surge')) {
          biteProb = Math.min(0.72, biteProb + BALANCE_CONFIG.baitChanceEgoBonus);
        }
      }

      if (Math.random() < biteProb) {
        triggeredCount++;
        bot.baitedTimer = lerp(
          BALANCE_CONFIG.baitChaseMinSec,
          BALANCE_CONFIG.baitChaseMaxSec,
          Math.random()
        );
        const chaseFloor = bot.eliteCruiseSpeedMps * 1.07;
        bot.baitedTargetSpeedMps = clamp(
          Math.max(event.targetSpeedMps * 1.015, chaseFloor),
          chaseFloor,
          MAX_SPRINT_SPEED_MPS
        );
        bot.incidentFlags |= BOT_INCIDENT_BAITED;

        if (event.type === 'break_draft_bait' && bot.laneDecisionCooldown <= 0.3) {
          bot.targetX = clamp(event.playerX, -RUNNER_MAX_X + 0.45, RUNNER_MAX_X - 0.45);
          bot.laneDecisionCooldown = 1.4;
        }
      }
    }

    return triggeredCount;
  }

  private runBotDecisionTick(
    bot: AIRunnerState,
    raceTimeSec: number,
    allRunners: readonly RunnerState[],
    wakeSkewRatio = 0,
    draftEffectiveness = 1.0,
    clusters?: DraftingClusterSet
  ): void {
    const progress = clamp(bot.distanceM / RACE_DISTANCE_M, 0, 1);
    const sk = bot.skills;
    const fl = bot.flaws;

    const hasDraft = sk.includes('smart_drafting');
    const hasComposed = sk.includes('composed_pacing');
    const hasNegSplit = sk.includes('negative_split');
    const hasSmartKick = sk.includes('smart_kick');
    const hasCleanOvertake = sk.includes('clean_overtake');
    // Bad-day `station_panic` impairs execution even when Bot owns all 6/6 skills
    const effectiveStationDisc = sk.includes('station_discipline') && !fl.includes('station_panic');
    const hasStationPanic = fl.includes('station_panic');

    // 1. Evaluate Aerodynamic Zone (crosswind-skewed + merged DraftingClusters, zero GC)
    bot.aeroZone = evaluateInstantAeroZone(
      bot,
      allRunners,
      wakeSkewRatio,
      draftEffectiveness,
      clusters
    );

    // 2. Query Pack Coordinator guidance (with crosswind echelon shift for smart drafters)
    const guide = this.packs.getPackGuidance(bot, raceTimeSec, this.packGuideScratch, wakeSkewRatio);
    const ownPackState = this.packs.getPackState(bot.currentPack);

    // Determine base target speed (Pack rhythm vs Solo / Dissolved Breakup rhythm)
    let cruiseBase: number;
    if (guide.active) {
      cruiseBase = guide.targetSpeedMps;
    } else if (guide.packDissolved && ownPackState) {
      // After 4.0km breakup, pack riders race at full closing rhythm anchored to their own VO2max!
      const competitiveBase = Math.max(
        ownPackState.targetSpeedMps,
        1000 / (bot.sustainablePaceSec + 1.0)
      );
      cruiseBase = competitiveBase;
    } else {
      cruiseBase = bot.tier === 'elite' ? bot.eliteCruiseSpeedMps : bot.baseSpeedMps;
      // If Bot dropped from Lead Pack to Solo while exhausted, settle cleanly to recover
      // (composed 6/6 runners ease gently ~0.96x instead of collapsing abruptly)
      if (bot.droppedFromLeadAtM !== null && (bot.stamina < 28 || bot.fatigue > 76)) {
        cruiseBase *= hasComposed ? 0.96 : 0.91;
      }
    }

    let paceMult = 1.0;

    // A. Negative Split Strategy (conserves early 0–2.85km, squeezes after 2.85km if stamina allows)
    if (hasNegSplit && !guide.active) {
      const pivotM = SKILL_LOADOUT_CONFIG.negSplitTransitionM;
      if (bot.distanceM < pivotM) {
        paceMult -= bot.negativeSplitPct;
      } else {
        const build = clamp((bot.distanceM - pivotM) / (RACE_DISTANCE_M - pivotM), 0, 1);
        const reserve = clamp((bot.stamina - 18) / 45, 0.25, 1.0);
        paceMult += SKILL_LOADOUT_CONFIG.negSplitLateBoostPct * build * reserve;
      }
    } else if (!hasNegSplit && guide.active && bot.currentPack === 'lead_pack') {
      // Unskilled challenger in Lead Pack pushes slightly too eagerly early without negative_split discipline
      if (bot.distanceM < PACK_CONFIG.leadSqueezeStartM) {
        paceMult += 0.016;
      }
    }

    // B. Flaw: Early Blowup (first 500m – 1.5km; can also occur on Semi-Pro / Elite bad day)
    const inEarlyBlowup =
      fl.includes('early_blowup') && bot.distanceM > 0 && bot.distanceM < bot.blowupEndM;
    if (inEarlyBlowup) {
      const fadeOut =
        1 - clamp((bot.distanceM - bot.blowupEndM * 0.55) / (bot.blowupEndM * 0.45), 0, 1);
      paceMult += bot.blowupPct * (0.45 + 0.55 * fadeOut);
    }

    // C. Flaw / Skill: Erratic Pacing vs Composed Pacing
    if (fl.includes('erratic_pacing')) {
      const wave =
        Math.sin(raceTimeSec * bot.erraticFreq + bot.noiseOffset) * 0.65 +
        Math.cos(raceTimeSec * bot.erraticFreq * 1.7 + bot.noiseOffset * 2.1) * 0.35;
      paceMult += wave * bot.erraticAmp;
    } else if (!hasComposed) {
      // Lack of composed_pacing produces uneven micro-surges (triggering accelCostMult!)
      const uneven =
        Math.sin(raceTimeSec * 0.22 + bot.noiseOffset) * 0.65 +
        Math.cos(raceTimeSec * 0.39 + bot.noiseOffset * 1.7) * 0.35;
      paceMult += uneven * bot.pacingNoise;
    } else {
      paceMult += Math.sin(raceTimeSec * 0.05 + bot.noiseOffset) * bot.pacingNoise;
    }

    // D. Flaw: Ego Surge when closely overtaken
    if (fl.includes('ego_surge') && !hasComposed && raceTimeSec > 12) {
      const vulnerableSegment = progress < 0.35 || progress > 0.68;
      if (vulnerableSegment && bot.egoSurgeTimer <= 0 && bot.stamina > 22) {
        for (let i = 0; i < allRunners.length; i++) {
          const other = allRunners[i];
          if (other.id === bot.id) continue;
          const dm = other.distanceM - bot.distanceM;
          if (dm > 5.0) break;
          if (dm > 0.5 && Math.abs(other.x - bot.x) < 2.2 && other.speedMps > bot.speedMps + 0.15) {
            if (Math.random() < 0.24) {
              bot.egoSurgeTimer = 5 + Math.random() * 7;
              bot.egoSurgeBoost = 0.09 + (1 - bot.iq / 100) * 0.11;
            }
            break;
          }
        }
      }
    }
    if (bot.egoSurgeTimer > 0) {
      paceMult += bot.egoSurgeBoost;
    }

    // E. Flaw: Mental Fade ("hitting the wall" in km 3–4 when fatigued or passed repeatedly)
    if (fl.includes('mental_fade') && progress > 0.52) {
      let countAhead = 0;
      for (let i = allRunners.length - 1; i >= 0; i--) {
        if (allRunners[i].distanceM > bot.distanceM) countAhead++;
        else break;
      }
      if (bot.lastCheckedAheadIds > 0 && countAhead > bot.lastCheckedAheadIds) {
        bot.recentPassesCount += countAhead - bot.lastCheckedAheadIds;
      }
      bot.lastCheckedAheadIds = countAhead;

      if (bot.fatigue > 68 || bot.recentPassesCount >= 4) {
        bot.mentalFadeActive = true;
      }
      if (bot.mentalFadeActive) {
        const severity = 0.06 + (1 - bot.iq / 100) * 0.12;
        paceMult -= severity;
      }
    }

    // F. Skill: Composed Pacing Zone 4 HR Guard (bypassed when baited, in early blowup, or final 1km endgame)
    const hrGuardActive =
      hasComposed && progress < 0.8 && bot.baitedTimer <= 0 && !inEarlyBlowup;
    if (hrGuardActive && bot.heartRate > 173) {
      const excess = clamp((bot.heartRate - 173) / 14, 0, 1);
      paceMult -= excess * (bot.tier === 'elite' ? 0.05 : 0.042);
    }

    let desiredSpeed = cruiseBase * clamp(paceMult, 0.68, 1.3);

    // G1. TOP-1 LEADER 2-PHASE TACTICAL PERSONALITY (Elite always, plus Semi-Pro / Strong Amateur
    //     leaders when they are the race's `top1Tier` with `endgameStyle` assigned):
    // - Phase 1 (0–4.0km): Calm Lead Pack control; Elite `controller` shadows safe early Player surges.
    // - Phase 2 (4.0–5.0km): `long_drive` stretches from 4.0km + final kick; `kick_specialist` lurks
    //   in slipstream until 4.3–4.5km then unleashes decisive closing burst!
    let controllerShadowTargetX: number | null = null;
    if (bot.endgameStyle && !bot.bonked && !inEarlyBlowup) {
      const cfg = ELITE_PERSONALITY_CONFIG;
      const dyn = DYNAMIC_PACK_AGGRESSION_CONFIG;
      const remainingM = RACE_DISTANCE_M - bot.distanceM;
      const isElite = bot.tier === 'elite';
      // Derived directly from THIS bot's individual VO2max sustainable ceiling!
      const ownPace = bot.sustainablePaceSec;

      if (bot.distanceM < cfg.longDriveStartM) {
        // Phase 1: Early Player Surge Response (Elite `controller` vs `patient`)
        if (
          isElite &&
          bot.surgeResponse === 'controller' &&
          !bot.hadBadDay &&
          bot.distanceM >= cfg.controllerActiveMinM &&
          bot.distanceM <= cfg.controllerActiveMaxM &&
          bot.stamina >= cfg.controllerMinStamina &&
          bot.heartRate < cfg.controllerMaxHR
        ) {
          let playerRef: RunnerState | null = null;
          for (let i = 0; i < allRunners.length; i++) {
            if (allRunners[i].isPlayer) {
              playerRef = allRunners[i];
              break;
            }
          }
          if (playerRef && !playerRef.finished) {
            const gapToPlayer = playerRef.distanceM - bot.distanceM;
            const safeMaxSpeed = 1000 / (ownPace - 5);
            if (
              gapToPlayer >= 4.0 &&
              gapToPlayer <= 26.0 &&
              playerRef.speedMps <= safeMaxSpeed
            ) {
              const targetGap = cfg.controllerMaxAllowedLeadM * 0.72;
              const bridgeAdjust = clamp((gapToPlayer - targetGap) * 0.048, -0.06, 0.24);
              const coverSpeed = Math.min(safeMaxSpeed, playerRef.speedMps + bridgeAdjust);
              desiredSpeed = Math.max(desiredSpeed, coverSpeed);
              if (gapToPlayer <= 13.0) {
                controllerShadowTargetX = clamp(
                  playerRef.x,
                  -RUNNER_MAX_X + 0.5,
                  RUNNER_MAX_X - 0.5
                );
              }
            }
          }
        }
      } else {
        // Phase 2 (4.0–5.0km): Randomized Endgame scaled directly to THIS bot's VO2max ceiling!
        const reserve = clamp((bot.stamina - 14) / 42, 0.28, 1.0);
        const iqSharp = 0.88 + clamp((bot.iq - 65) / 35, 0, 1) * 0.12;

        const drivePaceSec = ownPace + dyn.top1LongDriveOffsetSec;
        const driveKickPaceSec = ownPace + dyn.top1LongDriveKickOffsetSec;
        const specialistKickPaceSec = ownPace + dyn.top1KickSpecialistOffsetSec;

        if (bot.endgameStyle === 'long_drive') {
          if (remainingM <= cfg.longDriveFinalKickDistM && bot.stamina > 16) {
            const kickProg = clamp(1 - remainingM / cfg.longDriveFinalKickDistM, 0, 1);
            const driveSpd = 1000 / drivePaceSec;
            const finalKickSpd = 1000 / driveKickPaceSec;
            desiredSpeed = Math.max(
              desiredSpeed,
              lerp(driveSpd, finalKickSpd, kickProg * reserve * iqSharp)
            );
          } else {
            const driveProg = clamp((bot.distanceM - cfg.longDriveStartM) / 450, 0, 1);
            const driveTarget = lerp(
              1000 / (ownPace + 4),
              1000 / drivePaceSec,
              driveProg * reserve
            );
            desiredSpeed = Math.max(desiredSpeed, driveTarget);
          }
        } else {
          // `kick_specialist`: lurk in slipstream until 4.30–4.50km, then unleash decisive burst!
          const launchM = bot.eliteKickLaunchM ?? 4400;
          if (bot.distanceM >= launchM && bot.stamina > 16) {
            const kickSpan = Math.max(250, RACE_DISTANCE_M - launchM);
            const kickProg = clamp((bot.distanceM - launchM) / kickSpan, 0, 1);
            const kickTarget = lerp(
              1000 / (ownPace - 1),
              1000 / specialistKickPaceSec,
              (0.35 + 0.65 * kickProg) * reserve * iqSharp
            );
            desiredSpeed = Math.max(desiredSpeed, kickTarget);
          } else {
            const lurkMinSpeed = 1000 / (ownPace + 12);
            const lurkCap = 1000 / (ownPace - 1);
            let frontLeader: RunnerState | null = null;
            for (let i = 0; i < allRunners.length; i++) {
              const r = allRunners[i];
              if (r.id === bot.id || r.finished) continue;
              const ahead = r.distanceM - bot.distanceM;
              if (ahead > 15) break;
              if (ahead >= 1.8 && r.speedMps >= lurkMinSpeed) {
                frontLeader = r;
                break;
              }
            }
            if (frontLeader) {
              desiredSpeed = Math.max(desiredSpeed, Math.min(frontLeader.speedMps, lurkCap));
              controllerShadowTargetX = clamp(
                frontLeader.x,
                -RUNNER_MAX_X + 0.5,
                RUNNER_MAX_X - 0.5
              );
            }
          }
        }
      }
    }

    // G2. Skill: Adaptive Smart Finishing Kick for non-top1-endgame bots (420–860m final stretch)
    const remainingM = RACE_DISTANCE_M - bot.distanceM;
    if (
      !bot.endgameStyle &&
      hasSmartKick &&
      remainingM > 0 &&
      remainingM <= SKILL_LOADOUT_CONFIG.smartKickMaxDistM
    ) {
      const staminaFreshness = clamp((bot.stamina - 20) / 48, 0, 1);
      const iqTiming = clamp((bot.iq - 60) / 40, 0, 1);
      const kickStartM = lerp(
        SKILL_LOADOUT_CONFIG.smartKickMinDistM,
        SKILL_LOADOUT_CONFIG.smartKickMaxDistM,
        staminaFreshness * 0.72 + iqTiming * 0.28
      );

      if (remainingM <= kickStartM && bot.stamina > 18 && bot.fatigue < 86 && !bot.bonked) {
        const kickProgress = clamp(1 - remainingM / kickStartM, 0, 1);
        const reserveFactor = clamp((bot.stamina - 15) / 40, 0.25, 1.0);
        const iqSharpness = 0.86 + iqTiming * 0.16;
        const kickPct =
          SKILL_LOADOUT_CONFIG.smartKickMaxBonusPct *
          (0.32 + 0.68 * kickProgress) *
          reserveFactor *
          iqSharpness;

        const kickSpeed = Math.max(
          desiredSpeed * (1 + kickPct),
          1000 / (bot.sustainablePaceSec - 13 * kickProgress * reserveFactor)
        );
        if (bot.stamina < 24 && remainingM > 180) {
          desiredSpeed = Math.max(desiredSpeed, Math.min(kickSpeed, 1000 / (bot.sustainablePaceSec + 2)));
        } else {
          desiredSpeed = Math.max(desiredSpeed, kickSpeed);
        }
      }
    }

    // H. Active Two-Way Bait Chase Override (bot chases player's surge/break-draft even into Zone 5!)
    if (bot.baitedTimer > 0) {
      desiredSpeed = Math.max(desiredSpeed, bot.baitedTargetSpeedMps);
    }

    desiredSpeed = clamp(desiredSpeed, 1.9, MAX_SPRINT_SPEED_MPS);

    // 3. 4-Sub-Table Aid Station Logic + Composure Stacks (1.5km, 3.0km, 4.2km)
    let handlingStation = false;
    if (bot.currentStationIdx < AID_STATION_DISTANCES.length) {
      const stationBaseM = AID_STATION_DISTANCES[bot.currentStationIdx];
      const firstTableM = stationBaseM + AID_SUB_TABLE_OFFSETS_M[0];
      const lastTableM = stationBaseM + AID_SUB_TABLE_OFFSETS_M[AID_SUB_TABLE_OFFSETS_M.length - 1];
      const distToFirst = firstTableM - bot.distanceM;

      const approachDist = effectiveStationDisc ? 225 : hasStationPanic ? 85 : 155;

      if (!bot.stationCompleted && distToFirst < approachDist && bot.distanceM <= lastTableM + 12) {
        handlingStation = true;
        if (effectiveStationDisc) {
          // Spread across full aid lane (2.35 / 3.25 / 4.15 -> >0.62m clearance to prevent pack bumps)
          bot.targetX = 2.35 + (bot.bibNumber % 3) * 0.9;
        } else if (hasStationPanic) {
          if (bot.bibNumber % 2 === 0 || bot.tier === 'semi_pro' || bot.tier === 'elite') {
            bot.targetX = 3.4;
          }
        } else {
          bot.targetX = 2.3 + (bot.bibNumber % 3) * 0.85;
        }
      }

      // Process each of the 4 separate sub-tables sequentially
      while (bot.currentSubTableIdx < AID_SUB_TABLE_OFFSETS_M.length) {
        const tableCenterM = stationBaseM + AID_SUB_TABLE_OFFSETS_M[bot.currentSubTableIdx];
        if (bot.distanceM < tableCenterM) break;

        if (!bot.stationCompleted) {
          const inAidLane = bot.x >= 2.0;
          const smartSkip =
            bot.composureStacks > 0 &&
            (effectiveStationDisc || bot.iq >= 65) &&
            !hasStationPanic &&
            bot.currentSubTableIdx < AID_SUB_TABLE_OFFSETS_M.length - 1;

          if (smartSkip) {
            bot.composureStacks = Math.max(0, bot.composureStacks - 1);
          } else if (inAidLane) {
            const baseChance = effectiveStationDisc ? 0.86 : hasStationPanic ? 0.34 : 0.6;
            const composureScale = Math.max(0.42, Math.pow(0.75, bot.composureStacks));
            if (Math.random() < baseChance * composureScale) {
              bot.stationCompleted = true;
              bot.composureStacks = 0;
              bot.missedStations = 0;
              bot.stamina = clamp(bot.stamina + HYDRATED_STAMINA_RESTORE, 0, 100);
              if (bot.stamina >= 12) bot.bonked = false;
              bot.hydratedTimer = HYDRATED_DURATION_REAL_S;
              if (hasStationPanic && Math.random() < 0.5) {
                bot.stationBrakeTimer = 1.2;
              }
            } else {
              bot.composureStacks = Math.min(3, bot.composureStacks + 1);
            }
          }
        }
        bot.currentSubTableIdx += 1;
      }

      if (bot.currentSubTableIdx >= AID_SUB_TABLE_OFFSETS_M.length) {
        if (!bot.stationCompleted) {
          bot.missedStations += 1;
          bot.incidentFlags |= BOT_INCIDENT_MISSED_WATER;
        }
        bot.currentStationIdx += 1;
        bot.currentSubTableIdx = 0;
        bot.stationCompleted = false;
        bot.composureStacks = 0;
      }
    }

    // 4. Tactical Lane Selection with Anti-Pileup Pack Formation & Cooldown (1.0 – 2.2s)
    if (!handlingStation && raceTimeSec > 3.2 && bot.laneDecisionCooldown <= 0) {
      let laneChosen = false;

      // A. Clean Overtake (forward neighbor window only via sorted array!)
      if (hasCleanOvertake) {
        const maxLookM = bot.distanceM + 5.8 / WORLD_Z_PER_METER;
        for (let i = 0; i < allRunners.length; i++) {
          const other = allRunners[i];
          if (other.distanceM > maxLookM) break;
          if (other.distanceM <= bot.distanceM + 2.0 || other.id === bot.id || other.finished)
            continue;
          const dx = other.x - bot.x;
          if (Math.abs(dx) < 0.9 && other.speedMps < desiredSpeed - 0.16) {
            const preferLeft = other.x > 0 ? -1 : 1;
            bot.targetX = clamp(
              other.x + preferLeft * 1.55,
              -RUNNER_MAX_X + 0.45,
              RUNNER_MAX_X - 0.45
            );
            bot.laneDecisionCooldown = 1.1 + Math.random() * 0.7;
            laneChosen = true;
            break;
          }
        }
      }

      // B0. Elite Controller / Kick Specialist Shadowing Lane Alignment
      if (!laneChosen && controllerShadowTargetX !== null) {
        if (Math.abs(controllerShadowTargetX - bot.targetX) > 0.25) {
          bot.targetX = controllerShadowTargetX;
          bot.laneDecisionCooldown = 0.95 + Math.random() * 0.45;
        }
        laneChosen = true;
      }

      // B. Active Pack Formation Alignment (staggered 2-column train prevents pileups!)
      if (!laneChosen && guide.active) {
        if (Math.abs(guide.targetX - bot.targetX) > 0.22) {
          bot.targetX = guide.targetX;
          bot.laneDecisionCooldown = hasDraft
            ? 0.95 + Math.random() * 0.55
            : 1.35 + Math.random() * 0.75;
        }
        laneChosen = true;
      }

      // C. Independent Smart Drafting (for Solo runners or after 4.2km pack breakup!)
      if (!laneChosen && hasDraft) {
        let bestLeader: RunnerState | null = null;
        let bestScore = Infinity;
        const maxDraftM = bot.distanceM + 7.4 / WORLD_Z_PER_METER;

        for (let i = 0; i < allRunners.length; i++) {
          const lead = allRunners[i];
          if (lead.distanceM > maxDraftM) break;
          if (lead.distanceM <= bot.distanceM + 3.0 || lead.id === bot.id || lead.finished)
            continue;
          if (lead.speedMps <= AERO_MIN_SPEED_MPS) continue;

          const diff = lead.speedMps - desiredSpeed;
          if (diff < -0.22 || diff > 0.35) continue;

          const dx = Math.abs(lead.x - bot.x);
          if (dx > 2.5) continue;

          const dzWorld = (lead.distanceM - bot.distanceM) * WORLD_Z_PER_METER;
          const score = dzWorld * 0.55 + dx * 1.3 + Math.abs(diff) * 4.5;
          if (score < bestScore) {
            bestScore = score;
            bestLeader = lead;
          }
        }

        if (bestLeader && draftEffectiveness >= 0.2) {
          laneChosen = true;
          const wake = computeWakeMetrics(bestLeader.speedMps);
          const dzWorld = (bestLeader.distanceM - bot.distanceM) * WORLD_Z_PER_METER;
          const idealDz = Math.min(
            2.1,
            Math.max(1.2, wake.lengthWorld * AERO_DRAFT_END_RATIO * 0.55)
          );

          // Smart drafters tuck leeward (downwind) into the crosswind-skewed shadow!
          const skewedDraftX = bestLeader.x + dzWorld * wakeSkewRatio;
          const nextTargetX = clamp(skewedDraftX, -RUNNER_MAX_X + 0.45, RUNNER_MAX_X - 0.45);
          if (Math.abs(nextTargetX - bot.targetX) > 0.25) {
            bot.targetX = nextTargetX;
            bot.laneDecisionCooldown = 1.2 + Math.random() * 0.7;
          }
          if (dzWorld > idealDz + 0.45) {
            desiredSpeed = Math.min(bestLeader.speedMps + 0.12, desiredSpeed * 1.03);
          } else if (dzWorld < 1.05) {
            desiredSpeed = Math.min(desiredSpeed, bestLeader.speedMps * 0.97);
          } else {
            desiredSpeed = lerp(desiredSpeed, bestLeader.speedMps, 0.45);
          }
        } else if (bot.aeroZone === 'drag') {
          const shift = bot.x >= 0 ? -1.15 : 1.15;
          bot.targetX = clamp(bot.x + shift, -RUNNER_MAX_X + 0.45, RUNNER_MAX_X - 0.45);
          bot.laneDecisionCooldown = 1.5 + Math.random() * 0.7;
          laneChosen = true;
        }
      }

      // D. Naive / Casual gentle drift
      if (!laneChosen && Math.random() < (fl.includes('erratic_pacing') ? 0.14 : 0.04)) {
        const wander = fl.includes('erratic_pacing') ? 2.1 : 1.2;
        bot.targetX = clamp(
          bot.preferredX + (Math.random() - 0.5) * wander,
          -RUNNER_MAX_X + 0.5,
          RUNNER_MAX_X - 0.5
        );
        bot.laneDecisionCooldown = 1.6 + Math.random() * 0.9;
      }
    }

    // 5. Active Spatial Collision Avoidance (> 150m): Forward Lookahead + Blind-Spot Side Clearance
    //    Applies cleanly to open road, overtaking, pack formation, AND 4-table aid station entries!
    const avoid = evaluateSpatialAvoidance(
      bot,
      bot.targetX,
      desiredSpeed,
      allRunners,
      handlingStation,
      this.avoidScratch
    );
    if (avoid.laneOverridden) {
      bot.targetX = avoid.targetX;
    }
    bot.desiredSpeedMps = avoid.desiredSpeedMps;
  }
}
