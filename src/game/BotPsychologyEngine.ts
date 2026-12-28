import {
  AERO_DRAFT_END_RATIO,
  AERO_DRAFT_STAMINA_MULT,
  AERO_DRAG_STAMINA_MULT,
  AERO_MIN_SPEED_MPS,
  AID_STATION_DISTANCES,
  HYDRATED_DURATION_REAL_S,
  HYDRATED_FATIGUE_MULTIPLIER,
  HYDRATED_STAMINA_RESTORE,
  RACE_DISTANCE_M,
  RUNNER_MAX_X,
  WORLD_Z_PER_METER,
} from '../constants';
import { AIRunnerState, RunnerState } from '../types';
import { clamp, lerp } from '../utils';
import { computeWakeMetrics, evaluateInstantAeroZone } from './AerodynamicsSystem';
import { applyLateralSteering, computeBotSteerInput } from './SteeringPhysics';

const DECISION_TICK_S = 0.15; // ~6.6 Hz tactical/psychology tick per bot

/**
 * Simulates realistic physiology + IQ-driven psychology & tactics for all 15–30 AI bots.
 * Uses staggered ~6.6 Hz decision ticks + lightweight per-frame physics so 30 bots run at 60 FPS.
 */
export class BotPsychologyEngine {
  public update(
    realDt: number,
    raceDt: number,
    raceTimeSec: number,
    bots: AIRunnerState[],
    allRunners: readonly RunnerState[]
  ): void {
    for (const bot of bots) {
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
        this.runBotDecisionTick(bot, raceTimeSec, allRunners);
      }

      // 2. Per-Frame Timers
      if (bot.hydratedTimer > 0) {
        bot.hydratedTimer = Math.max(0, bot.hydratedTimer - realDt);
      }
      if (bot.egoSurgeTimer > 0) {
        bot.egoSurgeTimer = Math.max(0, bot.egoSurgeTimer - realDt);
      }
      if (bot.stationBrakeTimer > 0) {
        bot.stationBrakeTimer = Math.max(0, bot.stationBrakeTimer - realDt);
      }
      if (bot.laneDecisionCooldown > 0) {
        bot.laneDecisionCooldown = Math.max(0, bot.laneDecisionCooldown - realDt);
      }

      // 3. Shared Lateral Steering Physics (identical inertia & maxLateralSpeed as Player!)
      const steerInput = computeBotSteerInput(bot.x, bot.targetX);
      const steerOutcome = applyLateralSteering(bot, steerInput, realDt);

      // 4. Apply Physiological Cap + Aero Speed Coupling (effortSpeed vs turn-penalized forward speed)
      const physCap = this.getBotPhysiologicalCap(bot);
      const aeroSpeedMult =
        bot.aeroZone === 'draft' ? 1.022 : bot.aeroZone === 'drag' ? 0.975 : 1.0;

      let effortTarget = Math.min(bot.desiredSpeedMps, physCap);
      if (bot.stationBrakeTimer > 0) {
        effortTarget *= 0.82;
      }

      // Smooth effort speed (used for Stamina, Fatigue, Heart Rate — NOT reduced by turning!)
      const prevEffort = bot.speedMps / Math.max(0.9, steerOutcome.forwardSpeedFactor * aeroSpeedMult);
      const accelRate = effortTarget > prevEffort ? 2.6 : 3.4;
      const effortSpeed = lerp(
        Number.isFinite(prevEffort) && prevEffort > 0.1 ? prevEffort : bot.speedMps,
        effortTarget,
        Math.min(1, realDt * accelRate)
      );

      // Actual forward progress suffers 4–6% turning dip & receives aero vacuum/drag speed effect
      bot.speedMps = effortSpeed * aeroSpeedMult * steerOutcome.forwardSpeedFactor;

      const distDelta = bot.speedMps * raceDt;
      bot.distanceM += distDelta;

      // 5. Shared Realistic Physiology Update (uses effortSpeed, NOT turn-penalized speed)
      this.updateBotPhysiology(bot, realDt, distDelta, effortSpeed);

      bot.stridePhase += realDt * bot.speedMps * 3.1;

      if (bot.distanceM >= RACE_DISTANCE_M) {
        bot.finished = true;
        bot.finishTimeSec = raceTimeSec;
      }
    }
  }

  private runBotDecisionTick(
    bot: AIRunnerState,
    raceTimeSec: number,
    allRunners: readonly RunnerState[]
  ): void {
    const progress = clamp(bot.distanceM / RACE_DISTANCE_M, 0, 1);
    const sk = bot.skills;
    const fl = bot.flaws;

    // 1. Evaluate Aerodynamic Zone (binary-search forward neighbor window, zero GC)
    bot.aeroZone = evaluateInstantAeroZone(bot, allRunners);

    // 2. Base Target Pace + Positive/Negative Pacing Modifiers
    let paceMult = 1.0;

    // A. Elite / Negative Split Strategy
    if (sk.includes('negative_split')) {
      if (progress < 0.5) {
        paceMult -= bot.negativeSplitPct;
      } else if (progress >= 0.6) {
        const build = clamp((progress - 0.6) / 0.4, 0, 1);
        paceMult += bot.negativeSplitPct * 1.45 * build;
      }
    }

    // B. Flaw: Early Blowup (first 500m – 1.5km)
    if (fl.includes('early_blowup') && bot.distanceM > 0 && bot.distanceM < bot.blowupEndM) {
      const fadeOut = 1 - clamp((bot.distanceM - bot.blowupEndM * 0.55) / (bot.blowupEndM * 0.45), 0, 1);
      paceMult += bot.blowupPct * (0.45 + 0.55 * fadeOut);
    }

    // C. Flaw: Erratic Pacing (irregular surging waves)
    if (fl.includes('erratic_pacing')) {
      const wave =
        Math.sin(raceTimeSec * bot.erraticFreq + bot.noiseOffset) * 0.65 +
        Math.cos(raceTimeSec * bot.erraticFreq * 1.7 + bot.noiseOffset * 2.1) * 0.35;
      paceMult += wave * bot.erraticAmp;
    } else {
      paceMult += Math.sin(raceTimeSec * 0.05 + bot.noiseOffset) * bot.pacingNoise;
    }

    // D. Flaw: Ego Surge when closely overtaken by player or another runner
    if (fl.includes('ego_surge') && !sk.includes('composed_pacing') && raceTimeSec > 12) {
      const vulnerableSegment = progress < 0.35 || progress > 0.68;
      if (vulnerableSegment && bot.egoSurgeTimer <= 0 && bot.stamina > 22) {
        for (let i = 0; i < allRunners.length; i++) {
          const other = allRunners[i];
          if (other.id === bot.id) continue;
          const dm = other.distanceM - bot.distanceM;
          if (dm > 5.0) break; // Sorted ascending -> early exit!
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
        else break; // Sorted ascending -> early exit!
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

    // F. Skill: Composed Pacing / Elite HR Zone 4 Guard
    if ((sk.includes('composed_pacing') || bot.tier === 'elite') && progress < 0.88) {
      if (bot.heartRate > 175) {
        const excess = clamp((bot.heartRate - 175) / 15, 0, 1);
        paceMult -= excess * (bot.tier === 'elite' ? 0.045 : 0.035);
      }
    }

    // G. Skill: Smart Finishing Kick (final 300–500m)
    const remainingM = RACE_DISTANCE_M - bot.distanceM;
    if (sk.includes('smart_kick') && remainingM > 0 && remainingM < (bot.tier === 'elite' ? 480 : 380)) {
      if (bot.stamina > 18 && bot.fatigue < 86) {
        const reserveFactor = clamp(bot.stamina / 45, 0.35, 1.0);
        const kickBonus = (bot.tier === 'elite' ? 0.13 : 0.095) * reserveFactor;
        paceMult += kickBonus;
      }
    }

    let desiredSpeed = bot.baseSpeedMps * clamp(paceMult, 0.68, 1.32);

    // 3. Aid Station Logic (1.5km, 3.0km, 4.2km)
    let handlingStation = false;
    if (bot.handledStations < AID_STATION_DISTANCES.length) {
      const nextStationM = AID_STATION_DISTANCES[bot.handledStations];
      const distToStation = nextStationM - bot.distanceM;

      const hasStationDisc = sk.includes('station_discipline');
      const hasStationPanic = fl.includes('station_panic');
      const approachDist = hasStationDisc ? 225 : hasStationPanic ? 75 : 165;
      if (distToStation > -20 && distToStation < approachDist) {
        handlingStation = true;
        if (hasStationDisc) {
          bot.targetX = 3.15 + (bot.bibNumber % 3) * 0.35;
        } else if (hasStationPanic) {
          if (bot.bibNumber % 2 === 0) {
            bot.targetX = 3.4;
          }
        } else {
          bot.targetX = 2.8 + (bot.bibNumber % 3) * 0.4;
        }
      }

      if (distToStation <= 0) {
        bot.handledStations += 1;
        const inAidLane = bot.x >= 2.0;
        let successChance = 0.72;
        if (hasStationDisc) successChance = 0.96;
        else if (hasStationPanic) successChance = 0.36;

        if (inAidLane && Math.random() < successChance) {
          bot.stamina = clamp(bot.stamina + HYDRATED_STAMINA_RESTORE, 0, 100);
          bot.bonked = bot.stamina < 12 ? bot.bonked : false;
          bot.hydratedTimer = HYDRATED_DURATION_REAL_S;
          if (hasStationPanic && Math.random() < 0.55) {
            bot.stationBrakeTimer = 1.4;
          }
        } else {
          bot.missedStations += 1;
        }
      }
    }

    // 4. Tactical Lane Selection with Lane Decision Cooldown (1.2 – 2.2s)
    if (!handlingStation && raceTimeSec > 3.5 && bot.laneDecisionCooldown <= 0) {
      let laneChosen = false;

      // A. Clean Overtake (forward neighbor window only via sorted array!)
      if (sk.includes('clean_overtake')) {
        const maxLookM = bot.distanceM + 5.8 / WORLD_Z_PER_METER;
        for (let i = 0; i < allRunners.length; i++) {
          const other = allRunners[i];
          if (other.distanceM > maxLookM) break;
          if (other.distanceM <= bot.distanceM + 2.0 || other.id === bot.id || other.finished) continue;
          const dx = other.x - bot.x;
          if (Math.abs(dx) < 0.9 && other.speedMps < desiredSpeed - 0.16) {
            const preferLeft = other.x > 0 ? -1 : 1;
            bot.targetX = clamp(other.x + preferLeft * 1.55, -RUNNER_MAX_X + 0.45, RUNNER_MAX_X - 0.45);
            bot.laneDecisionCooldown = 1.2 + Math.random() * 0.8;
            laneChosen = true;
            break;
          }
        }
      }

      // B. Smart Drafting (forward neighbor window only!)
      if (!laneChosen && sk.includes('smart_drafting')) {
        let bestLeader: RunnerState | null = null;
        let bestScore = Infinity;
        const maxDraftM = bot.distanceM + 7.4 / WORLD_Z_PER_METER;

        for (let i = 0; i < allRunners.length; i++) {
          const lead = allRunners[i];
          if (lead.distanceM > maxDraftM) break;
          if (lead.distanceM <= bot.distanceM + 3.0 || lead.id === bot.id || lead.finished) continue;
          if (lead.speedMps <= AERO_MIN_SPEED_MPS) continue;

          const diff = lead.speedMps - desiredSpeed;
          if (diff < -0.22 || diff > 0.4) continue;

          const dx = Math.abs(lead.x - bot.x);
          if (dx > 2.5) continue;

          const dzWorld = (lead.distanceM - bot.distanceM) * WORLD_Z_PER_METER;
          const score = dzWorld * 0.55 + dx * 1.3 + Math.abs(diff) * 4.5;
          if (score < bestScore) {
            bestScore = score;
            bestLeader = lead;
          }
        }

        if (bestLeader) {
          laneChosen = true;
          const wake = computeWakeMetrics(bestLeader.speedMps);
          const dzWorld = (bestLeader.distanceM - bot.distanceM) * WORLD_Z_PER_METER;
          const idealDz = Math.min(2.1, Math.max(1.2, wake.lengthWorld * AERO_DRAFT_END_RATIO * 0.55));

          const nextTargetX = clamp(bestLeader.x, -RUNNER_MAX_X + 0.45, RUNNER_MAX_X - 0.45);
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

      // C. Naive / Casual gentle drift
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

    bot.desiredSpeedMps = desiredSpeed;
  }

  private getBotPhysiologicalCap(bot: AIRunnerState): number {
    if (bot.bonked) {
      return Math.max(1.95, bot.baseSpeedMps * 0.72);
    }

    let cap = bot.baseSpeedMps * 1.28;
    // Heavy legs above 78% muscle fatigue
    if (bot.fatigue > 78) {
      const over = (bot.fatigue - 78) / 22;
      cap = Math.min(cap, bot.baseSpeedMps * (1.0 - over * over * 0.28));
    }
    return Math.max(1.9, cap);
  }

  private updateBotPhysiology(
    bot: AIRunnerState,
    realDt: number,
    distDeltaM: number,
    effortSpeedMps: number
  ): void {
    // Effort ratio uses effortSpeedMps (pre-turn forward speed so steering doesn't save stamina!)
    const effortRatio = effortSpeedMps / Math.max(1.8, bot.baseSpeedMps);

    // 1. Simplified Realistic Heart Rate (with lag, drift, hydration, aero)
    const aeroHr = bot.aeroZone === 'draft' ? -3.5 : bot.aeroZone === 'drag' ? 3.0 : 0;
    const progress = clamp(bot.distanceM / RACE_DISTANCE_M, 0, 1);
    const drift = clamp(progress * 5.0 + (bot.fatigue / 100) * 6.0 + bot.missedStations * 2.5, 0, 15);
    const hydroRelief = bot.hydratedTimer > 0 ? -6.0 : 0;

    // Steady at own target pace -> Zone 4 (~164 bpm); +15% blowup -> Zone 5 (>182 bpm)
    const targetHr = clamp(
      163 + (effortRatio - 1.0) * 115 + aeroHr + drift + hydroRelief,
      90,
      195
    );
    const tau = targetHr >= bot.heartRate ? 6.5 : 9.0;
    bot.heartRate += (targetHr - bot.heartRate) * (1 - Math.exp(-realDt / tau));

    // Zone 5 redline penalty (same concept as player!)
    const inZone5 = bot.heartRate > 175;
    const z5Depth = inZone5 ? clamp((bot.heartRate - 175) / 20, 0, 1) : 0;
    const z5StamMult = inZone5 ? 1.35 + z5Depth * 0.25 : 1.0;
    const z5FatMult = inZone5 ? 1.5 + z5Depth * 0.3 : 1.0;

    // 2. Stamina (affected by aero zone & Zone 5 penalty)
    const aeroStamMult =
      bot.aeroZone === 'draft'
        ? AERO_DRAFT_STAMINA_MULT
        : bot.aeroZone === 'drag'
          ? AERO_DRAG_STAMINA_MULT
          : 1.0;

    if (effortRatio <= 0.88) {
      bot.stamina = clamp(bot.stamina + 1.8 * realDt, 0, 100);
    } else if (effortRatio <= 1.02) {
      const drain = (0.24 / bot.fatigueResist) * aeroStamMult * z5StamMult;
      bot.stamina = clamp(bot.stamina - drain * realDt, 0, 100);
    } else {
      const over = effortRatio - 1.02;
      const drain = ((0.32 + over * 7.5 + over * over * 24) / bot.fatigueResist) * aeroStamMult * z5StamMult;
      bot.stamina = clamp(bot.stamina - drain * realDt, 0, 100);
    }

    if (bot.stamina <= 0.2) {
      bot.stamina = 0;
      bot.bonked = true;
    } else if (bot.bonked && bot.stamina >= 16) {
      bot.bonked = false;
    }

    // 3. Muscle Fatigue (scaled by tier fatigue resistance, hydration, low stamina & Zone 5)
    let fatMult = (1 / bot.fatigueResist) * z5FatMult;
    if (effortRatio > 1.03) {
      fatMult *= 1 + (effortRatio - 1.03) * 2.8;
    }
    if (bot.stamina < 28 && effortRatio > 0.9) {
      fatMult *= 1.55;
    }
    if (bot.hydratedTimer > 0) {
      fatMult *= HYDRATED_FATIGUE_MULTIPLIER;
    }

    bot.fatigue = clamp(bot.fatigue + distDeltaM * 0.0125 * fatMult, 0, 100);
  }
}
