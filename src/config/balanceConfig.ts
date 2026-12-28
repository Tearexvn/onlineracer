import { BotSkillId, BotTierId } from '../types';

export type SkillLoadoutRates = Record<BotSkillId, number>;

/**
 * Central Gameplay Balance Configuration (Single Source of Truth).
 *
 * Every physiological threshold, mistake penalty multiplier (1.6x–2.0x),
 * Semi-Pro / Elite bad-day probability, two-way baiting parameter,
 * dynamic pack tactics (`pack`), and 6-skill rollout (`skillLoadout`)
 * lives here with short comments so balancing can be tuned in one place.
 */
export const BALANCE_CONFIG = {
  // ---------------- 1. SHARED PHYSIOLOGY CURVE & THIN TIER CEILINGS (PHYSIOLOGY_TIERS) ----------------
  /** Reference sustainable Zone 4 pace (~3:20 /km = 5.00 m/s) for the shared physiological curve */
  eliteSustainablePaceSec: 200,
  /** Maximum sprint pace ceiling at reference (~2:57 /km = 5.65 m/s) */
  maxSprintPaceSec: 177,
  /** Comfortable aerobic cruise pace at reference (~4:00 /km = 4.17 m/s) */
  aerobicCruisePaceSec: 240,
  /** Recovery pace threshold at reference (~4:45 /km = 3.51 m/s); slower than this restores stamina */
  recoveryPaceSec: 285,
  /** Minimum jog pace (~6:32 /km = 2.55 m/s) */
  minJogPaceSec: 392,
  /** Base muscle fatigue buildup per race meter before speed/hydration/Zone 5 multipliers */
  baseFatiguePerMeter: 0.0115,

  /**
   * Thin physiological ceiling spread (~3–5 sec/km per top tier) sharing the EXACT same
   * AbsolutePhysiologyModel curve (HR Lag, Cardiac Drift, Zone 5) and 1.6x–2.0x penalty multipliers:
   * Elite (3:17) > Player (3:21) > Semi-Pro (3:26) > Strong Amateur (3:55) > Amateur > Newbie
   */
  physiologyTiers: {
    elite: { sustainablePaceSec: 197 }, // ~3:17 /km (top sustainable Zone 4 ceiling)
    player: { sustainablePaceSec: 201 }, // ~3:21 /km (just 4s/km below Elite — winnable with clean tactics!)
    semi_pro: { sustainablePaceSec: 206 }, // ~3:26 /km (5s/km below Player; hangs 3–4km in Lead Pack via draft)
    strong_amateur: { sustainablePaceSec: 235 }, // ~3:55 /km (realistic ceiling; cracks around 2–3km in Lead Pack)
    amateur: { sustainablePaceSec: 295 }, // ~4:55 /km
    newbie: { sustainablePaceSec: 355 }, // ~5:55 /km
  },

  // ---------------- 2. MISTAKE PENALTY MULTIPLIERS (1.6x – 2.0x, SHARED PLAYER & BOT) ----------------
  /** Multiplier for Zone 5 (>175 bpm) redline stamina drain, muscle fatigue & HR strain (target 1.7–2.0) */
  zone5PenaltyMult: 1.8,
  /** Seconds continuously above 175 bpm before Zone 5 redline penalties ramp in */
  zone5GraceSec: 2.8,

  /** Multiplier for positive acceleration energy cost in applyAccelerationCost (target 1.6–1.9) */
  accelCostMult: 1.75,

  /** Multiplier for aerodynamic turbulent wake (V-wings / tail drag) stamina & HR penalty (target 1.6–1.9) */
  turbulencePenaltyMult: 1.75,

  /** Multiplier for dehydration / Khô cổ / missed 4-table aid station penalties (target 1.6–2.0) */
  dehydrationPenaltyMult: 1.8,

  // ---------------- 3. ELITE SMART PACING & BAD-DAY PROBABILITIES ----------------
  /** Fast Elite bots (<3:18 target) cruise around 3:18–3:29 /km and save <3:15 for final kick */
  eliteCruiseMinPaceSec: 198, // ~3:18 /km
  eliteCruiseMaxPaceSec: 209, // ~3:29 /km

  /** Probability a Semi-Pro bot rolls 1 clear "bad day" flaw in a race (target 10–15%) */
  semiProBadDayChance: 0.13,
  /** Probability an Elite bot rolls 1 mild "bad day" flaw in a race (target 3–6%) */
  eliteBadDayChance: 0.045,

  // ---------------- 4. TWO-WAY PSYCHOLOGY: SURGE & BREAK-DRAFT BAITING ----------------
  /** Minimum velocity increase (+6%) above rolling 4.5s average to count as a surge bait */
  surgeBaitMinPct: 0.06,
  /** Alternative pace jump (sec/km faster than rolling 4.5s average, ~0.27 min/km) to count as surge bait */
  surgeBaitMinPaceDropSec: 16,
  /** Minimum continuous seconds holding the surge to prevent W/S tap spam */
  surgeBaitSustainSec: 1.5,
  /** Minimum lateral shift (meters, ~0.72 of a 2.7m lane) while closely drafted to trigger break-draft bait */
  breakDraftMinShiftX: 1.95,
  /** Global cooldown (seconds) between emitting consecutive player bait events of the same type */
  playerBaitEmitCooldownSec: 4.0,

  /** Per-bot cooldown (seconds) between bait checks so spamming W/S cannot re-roll a bot */
  botBaitCooldownMinSec: 8.5,
  botBaitCooldownMaxSec: 12.0,
  /** Duration (seconds) a baited bot chases hard before realizing it overcooked */
  baitChaseMinSec: 5.0,
  baitChaseMaxSec: 9.0,
  /** Trailing longitudinal window behind player where bots can react to a bait (race meters) */
  baitMinBehindM: 0.8,
  baitMaxBehindM: 10.5,

  /** Bait bite probability range for Newbie / Amateur / Strong Amateur (inversely proportional to IQ) */
  baitChanceLowerMidMin: 0.30,
  baitChanceLowerMidMax: 0.65,
  /** Extra bite probability for lower/mid bots that also carry `ego_surge` flaw */
  baitChanceEgoBonus: 0.10,
  /** Bait bite probability for Semi-Pro bots (target 10–20%) */
  baitChanceSemiPro: 0.14,
  /** Bait bite probability for Elite bots (target 3–5%, extremely rare) */
  baitChanceElite: 0.04,

  // ---------------- 5. DYNAMIC PACK TACTICS (PACK_CONFIG) ----------------
  pack: {
    /** Independent per-bot probability of joining Lead Pack at race start */
    eliteLeadPackChance: 1.0, // ~100% of Elites lead the race
    semiProLeadPackChance: 0.70, // ~65–75% independent per Semi-Pro; rest start in Chase Pack
    strongAmateurLeadPackChance: 0.08, // ~5–10% bold Strong Amateurs gamble on Lead Pack
    strongAmateurChasePackChance: 0.20, // ~15–25% join Chase Pack; rest run Solo

    /** Probability of receiving `puller` vs `drafter` personality inside a pack */
    pullerChanceElite: 0.56,
    pullerChanceSemiPro: 0.42,
    pullerChanceStrongAmateur: 0.28,
    /** Distance (race meters) before healthy pullers rotate at the front (300–600m) */
    pullerRotationMinM: 340,
    pullerRotationMaxM: 540,

    /** Lead Pack Negative Split pace schedule when >=1 Elite is in the pack (calm 0–4.0km control!) */
    leadOpeningPaceEliteSec: 208, // ~3:28 /km (0 – 2.6km, Elite conserves cleanly in Zone 3–4)
    leadSqueezePaceEliteSec: 201, // ~3:21 /km (2.6 – 4.0km, tight pack before 1km endgame!)
    /** Lead Pack Negative Split pace schedule when Semi-Pro leads without Elite (Amateur Race) */
    leadOpeningPaceSemiProSec: 214, // ~3:34 /km (0 – 2.6km)
    leadSqueezePaceSemiProSec: 206, // ~3:26 /km (2.6 – 4.0km, right at Semi-Pro threshold)

    /** Race distance milestones for Lead Pack stages */
    leadSqueezeStartM: 2600, // Gentle Negative Split tightening
    leadBreakupStartM: 4000, // 4.0km pivot: Elite 1km endgame battle begins!

    /** Chase Pack pace schedule (controlled pack saving stamina for late surge) */
    chaseOpeningPaceSec: 226, // ~3:46 /km (within 3:35–3:55 /km)
    chaseSqueezePaceSec: 215, // ~3:35 /km (steady pickup after 2.8km)
    chaseSurgeStartM: 3650, // Final ~1.35km: fresh Chase Pack bots push to catch dropped Lead runners
    chaseSurgePaceSec: 205, // ~3:25 /km closing push when stamina reserve allows

    /** Anti-pileup formation spacing (safe outside COLLISION_RADIUS_M=2.6m & X=0.62m, inside slipstream!) */
    columnSpacingM: 3.8, // ~1.06 world m behind runner ahead -> dead center of draft pocket, zero bump
    columnLateralOffsetX: 1.45, // 2 clean staggered trains (> 2 * COLLISION_RADIUS_X)

    /** Dynamic drop conditions from Lead Pack -> Chase Pack / Solo */
    dropMinDistM: 750, // Allow peloton to merge cleanly after start grid before evaluating drops
    dropGapDistM: 28.0, // Clearly gapped (>28 race m behind slot while tiring, or >42m hard gap)
    dropLowStamina: 25, // Low stamina threshold to tactically drop & recover
    dropHeavyFatigue: 75, // Heavy muscle fatigue threshold to drop from Lead Pack
    dropZone5DurationSec: 5.0, // Sustained Zone 5 strain causes bot to crack and drop
    chaseRejoinWindowM: 60, // If dropped within 60m of Chase Pack, tuck into Chase Pack; else Solo
  },

  // ---------------- 6. STANDARDIZED 6-SKILL LOADOUT (SKILL_LOADOUT_CONFIG) ----------------
  skillLoadout: {
    /** Per-tier independent probability for each of the 6 core tactical skills */
    ratesByTier: {
      elite: {
        negative_split: 1.0,
        smart_kick: 1.0,
        smart_drafting: 1.0,
        composed_pacing: 1.0,
        station_discipline: 1.0,
        clean_overtake: 1.0,
      },
      semi_pro: {
        negative_split: 1.0,
        smart_kick: 1.0,
        smart_drafting: 1.0,
        composed_pacing: 1.0,
        station_discipline: 1.0,
        clean_overtake: 1.0,
      },
      strong_amateur: {
        smart_drafting: 0.42, // 35–50%
        composed_pacing: 0.36, // 30–45%
        negative_split: 0.30, // 25–35%
        smart_kick: 0.32, // 25–40%
        station_discipline: 0.42, // 35–50%
        clean_overtake: 0.36, // 30–45%
      },
      amateur: {
        smart_drafting: 0.18, // 10–25%
        composed_pacing: 0.16,
        negative_split: 0.14,
        smart_kick: 0.16,
        station_discipline: 0.20,
        clean_overtake: 0.15,
      },
      newbie: {
        smart_drafting: 0.05, // 0–10%
        composed_pacing: 0.04,
        negative_split: 0.03,
        smart_kick: 0.05,
        station_discipline: 0.06,
        clean_overtake: 0.04,
      },
    } as Record<BotTierId, SkillLoadoutRates>,

    /** Negative Split pacing amplitude (conserves early 0–2.8km, squeezes after 2.8–3.0km) */
    negSplitEarlyConservPct: 0.025, // -2.5% early conservation
    negSplitLateBoostPct: 0.045, // +4.5% late closing squeeze when stamina allows
    negSplitTransitionM: 2850, // ~2.85km split pivot point

    /** Smart Kick finishing parameters (400–900m adaptive launch based on IQ & stamina reserve) */
    smartKickMinDistM: 420,
    smartKickMaxDistM: 860,
    smartKickMaxBonusPct: 0.11, // Up to +11% surge toward line when fresh
  },

  // ---------------- 7. ELITE 2-PHASE TACTICAL PERSONALITIES (ELITE_PERSONALITY_CONFIG) ----------------
  elitePersonality: {
    /** Probability an Elite rolls `long_drive` vs `kick_specialist` for the final 1km (4.0–5.0km) */
    longDriveChance: 0.5,
    /** Probability an Elite rolls `controller` vs `patient` when reacting to early player surges */
    controllerChance: 0.5,

    /** `long_drive`: begins pressing hard at 4.0km to shed Semi-Pro, then final kick last 380–420m */
    longDriveStartM: 4000,
    longDrivePaceSec: 191, // ~3:11 /km sustained drive using saved 4km reserve (sheds Semi-Pro!)
    longDriveFinalKickDistM: 420, // Last 420m sharp kick
    longDriveFinalKickPaceSec: 181, // ~3:01 /km closing sprint

    /** `kick_specialist`: lurks in slipstream until 4.30–4.50km, then unleashes decisive full kick */
    kickSpecialistMinLaunchM: 4300,
    kickSpecialistMaxLaunchM: 4500,
    kickSpecialistKickPaceSec: 177, // ~2:57 /km explosive late surge using full saved tank

    /** `controller` early-surge coverage (km 1.2 – 3.95): shadows Player within ~8–12m if pace is safe */
    controllerActiveMinM: 1200,
    controllerActiveMaxM: 3950,
    controllerMaxAllowedLeadM: 9.5, // Shadows Player so Player cannot open >8–12m breakaway freely
    controllerSafePaceCeilingSec: 192, // ~3:12 /km; faster than this -> suicidal Zone 5 -> let Player burn!
    controllerMinStamina: 36, // Only covers early surges while healthy
    controllerMaxHR: 175.5, // Refuses to burn itself into Zone 5 chasing a reckless breakaway
  },

  // ---------------- 8. AMATEUR RACE 3-SCALE GENERATOR (AMATEUR_RACE_SCALE_CONFIG) ----------------
  amateurRaceScale: {
    /** Roll probabilities across the 3 Amateur Race scales (Pro Race is unaffected) */
    scaleWeights: {
      small: 0.35, // 35% Quy mô Nhỏ
      medium: 0.40, // 40% Quy mô Trung bình
      large: 0.25, // 25% Quy mô Lớn
    },

    /** Per-bot tier probability weights for each scale (all keep 25–30 total bots!) */
    tierWeightsByScale: {
      large: {
        elite: 0.055, // ~1–2 Elites avg (~1.5), natural 0 or 3 variance
        semi_pro: 0.165, // ~3–6 Semi-Pros avg (~4.5)
        strong_amateur: 0.25,
        amateur: 0.33,
        newbie: 0.20,
      },
      medium: {
        elite: 0.011, // Low Elite chance (~74% 0 Elites, ~22% 1 Elite)
        semi_pro: 0.058, // ~1–2 Semi-Pros avg (~1.6), natural 0 or 3 variance
        strong_amateur: 0.251,
        amateur: 0.41,
        newbie: 0.27,
      },
      small: {
        elite: 0.0004, // Ultra-rare ~1.1% per race for 1 "cao thủ đi dạo" (0.5–1.5% target)
        semi_pro: 0.0146, // Low ~0–1 Semi-Pro avg (~0.4)
        strong_amateur: 0.175, // ~3–6 Strong Amateurs avg (~4.8)
        amateur: 0.45,
        newbie: 0.36,
      },
    } as Record<'small' | 'medium' | 'large', Record<BotTierId, number>>,
  },

  // ---------------- 9. DYNAMIC TOP-1 ANCHORING & TOP-2 STEP-UP (DYNAMIC_PACK_AGGRESSION_CONFIG) ----------------
  dynamicPackAggression: {
    /** Thin physiological gap (sec/km) placing Player right below the race's actual `top1Tier` */
    playerGapBehindTop1Sec: 4, // ~3–5 sec/km slower than top1Tier.sustainablePaceSec

    /** Pack pace offsets (sec/km relative to `top1Tier.sustainablePaceSec`) so Lead/Chase scale cleanly */
    leadOpeningOffsetSec: 11, // e.g. Elite 3:28, Semi-Pro 3:37, Strong Amateur 4:06
    leadSqueezeOffsetSec: 4, // e.g. Elite 3:21, Semi-Pro 3:30, Strong Amateur 3:59
    chaseOpeningOffsetSec: 26, // ~15s/km slower than Lead opening (within 12–22s/km)
    chaseSqueezeOffsetSec: 18,
    chaseSurgeOffsetSec: 8,

    /** Non-Elite top1Tier 1km endgame pace offsets relative to `top1Tier.sustainablePaceSec` */
    top1LongDriveOffsetSec: -5,
    top1LongDriveKickOffsetSec: -14,
    top1KickSpecialistOffsetSec: -17,

    /** `top1Tier` pack participation (100% for Elite or small top1 groups; slight Chase split if >=4 non-Elite) */
    top1NonEliteLeadChanceWhenLarge: 0.82,

    /**
     * Top-2 Tier Step-up aggression (WITHOUT changing physiological ceiling!):
     * Higher tier pair -> higher Lead Pack aggression; strictly decreasing down the ladder.
     */
    top2StepUp: {
      elite_semi_pro: { leadChance: 0.70, chaseChance: 0.30 }, // 65–75% Lead Pack
      semi_pro_strong_amateur: { leadChance: 0.42, chaseChance: 0.30 }, // 35–50% Lead, 25–35% Chase
      strong_amateur_amateur: { leadChance: 0.28, chaseChance: 0.26 }, // 20–35% Lead, 20–30% Chase
      fallback: { leadChance: 0.22, chaseChance: 0.24 },
    },

    /** Top-3+ tiers return to very low pack ambition */
    lowerTierLeadChance: 0.03, // 0–5%
    lowerTierChaseChance: 0.08,

    /**
     * Small-race Strong Amateur contender skill boost (ONLY when top1Tier === 'strong_amateur'):
     * Boosts 1–2 highest-IQ Strong Amateurs to ~76% per-skill rollout (within 65–85%) for a real 1km duel!
     */
    strongAmateurContenderMaxCount: 2,
    strongAmateurContenderSkillRate: 0.76,
  },
} as const;

/** Convenience aliases to sub-blocks inside BALANCE_CONFIG */
export const PHYSIOLOGY_TIERS = BALANCE_CONFIG.physiologyTiers;
export const PACK_CONFIG = BALANCE_CONFIG.pack;
export const SKILL_LOADOUT_CONFIG = BALANCE_CONFIG.skillLoadout;
export const ELITE_PERSONALITY_CONFIG = BALANCE_CONFIG.elitePersonality;
export const AMATEUR_RACE_SCALE_CONFIG = BALANCE_CONFIG.amateurRaceScale;
export const DYNAMIC_PACK_AGGRESSION_CONFIG = BALANCE_CONFIG.dynamicPackAggression;

/**
 * Resolves the Player's sustainable Zone 4 pace (sec/km) anchored ~3–5s/km behind `top1Tier`.
 */
export function resolvePlayerSustainablePaceSec(top1Tier: BotTierId): number {
  const top1Pace = PHYSIOLOGY_TIERS[top1Tier].sustainablePaceSec;
  return top1Pace + DYNAMIC_PACK_AGGRESSION_CONFIG.playerGapBehindTop1Sec;
}

// Derived absolute speed constants (m/s) from BALANCE_CONFIG
export const ELITE_SUSTAINABLE_SPEED_MPS = 1000 / BALANCE_CONFIG.eliteSustainablePaceSec; // 5.00 m/s
export const MAX_SPRINT_SPEED_MPS = 1000 / BALANCE_CONFIG.maxSprintPaceSec; // ~5.65 m/s
export const AEROBIC_CRUISE_SPEED_MPS = 1000 / BALANCE_CONFIG.aerobicCruisePaceSec; // ~4.17 m/s
export const RECOVERY_PACE_SPEED_MPS = 1000 / BALANCE_CONFIG.recoveryPaceSec; // ~3.51 m/s
export const MIN_JOG_SPEED_MPS = 1000 / BALANCE_CONFIG.minJogPaceSec; // ~2.55 m/s
