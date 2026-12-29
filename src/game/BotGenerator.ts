import {
  AMATEUR_RACE_SCALE_CONFIG,
  BALANCE_CONFIG,
  DYNAMIC_PACK_AGGRESSION_CONFIG,
  ELITE_PERSONALITY_CONFIG,
  GOLDEN_CONTENDER_CONFIG,
  PACK_CONFIG,
  sampleTruncatedNormal,
  SKILL_LOADOUT_CONFIG,
  VO2MAX_CONFIG,
  vo2maxToSustainablePaceSec,
} from '../config/balanceConfig';
import { BOT_TIERS, BOT_TOURNAMENTS } from '../config/catalogs';
import { RUNNER_MAX_X } from '../constants';
import {
  AIRunnerState,
  AmateurRaceScale,
  BOT_INCIDENT_BAD_DAY,
  BotFlawId,
  BotPackId,
  BotPackRole,
  BotSkillId,
  BotTierId,
  BotTournamentId,
  EliteEndgameStyle,
  EliteSurgeResponse,
} from '../types';
import { clamp, lerp } from '../utils';

const BOT_NAME_POOL = [
  'Minh Tuấn',
  'Hoàng Nam',
  'Lan Anh',
  'Quốc Bảo',
  'Thảo Vy',
  'Đức Anh',
  'Hải Đăng',
  'Khánh Linh',
  'Việt Hùng',
  'Ngọc Mai',
  'Gia Huy',
  'Phương Nhi',
  'Trung Kiên',
  'Thanh Tùng',
  'Yến Nhi',
  'Tuấn Kiệt',
  'Bích Ngọc',
  'Mạnh Quân',
  'Anh Thư',
  'Đăng Khoa',
  'Thu Hà',
  'Quang Minh',
  'Hồng Nhung',
  'Văn Khánh',
  'Diệu Linh',
  'Thành Đạt',
  'Trúc Quỳnh',
  'Nhật Minh',
  'Bảo Trâm',
  'Công Vinh',
  'Hoài An',
  'Tấn Phát',
  'Kim Ngân',
  'Phúc Lâm',
  'Kỳ Duyên',
  'Hữu Phước',
];

const SINGLET_COLORS = [
  0xef4444,
  0x3b82f6,
  0xf59e0b,
  0x8b5cf6,
  0xec4899,
  0x06b6d4,
  0xf97316,
  0x84cc16,
  0x6366f1,
  0x14b8a6,
  0xe11d48,
  0x0ea5e9,
  0xd946ef,
  0xeab308,
  0x22c55e,
  0x0284c7,
  0xdc2626,
  0x7c3aed,
];

const ALL_SIX_SKILLS: readonly BotSkillId[] = [
  'negative_split',
  'smart_kick',
  'smart_drafting',
  'composed_pacing',
  'station_discipline',
  'clean_overtake',
];

const TIER_RANK_DESC: readonly BotTierId[] = [
  'elite',
  'semi_pro',
  'strong_amateur',
  'amateur',
  'newbie',
];

const FLAW_LABELS: Record<BotFlawId, string> = {
  early_blowup: 'Bung sức sớm',
  erratic_pacing: 'Pacing hỗn loạn',
  ego_surge: 'Cay cú bám đuổi',
  station_panic: 'Rối nhịp trạm nước',
  mental_fade: 'Dễ chạm tường',
  wind_naive: 'Ít né gió cản',
};

const SKILL_LABELS: Record<BotSkillId, string> = {
  smart_drafting: 'Núp gió chiến thuật',
  composed_pacing: 'Cái đầu lạnh',
  station_discipline: 'Kỷ luật trạm nước',
  negative_split: 'Negative Split',
  clean_overtake: 'Vượt gọn gàng',
  smart_kick: 'Nước rút cuối',
};

export interface GeneratedField {
  bots: AIRunnerState[];
  playerStartX: number;
  playerStartDistanceM: number;
  playerStartRow: 1 | 2;
  raceScale: AmateurRaceScale | null; // null for Pro Race
  top1Tier: BotTierId;
  top2Tier: BotTierId | null;
  playerVO2max: number;
  playerSustainablePaceSec: number;
  leadReferencePaceSec: number;
  goldenContenderCount: 2 | 3 | 4 | 5;
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function rollAmateurScale(): AmateurRaceScale {
  const w = AMATEUR_RACE_SCALE_CONFIG.scaleWeights;
  const r = Math.random();
  if (r < w.small) return 'small';
  if (r < w.small + w.medium) return 'medium';
  return 'large';
}

function rollTier(weights: Record<BotTierId, number>): BotTierId {
  const order: BotTierId[] = ['newbie', 'amateur', 'strong_amateur', 'semi_pro', 'elite'];
  const r = Math.random();
  let acc = 0;
  for (const tier of order) {
    acc += weights[tier];
    if (r <= acc) return tier;
  }
  return order[order.length - 1];
}

function rollIQForTier(tier: BotTierId): number {
  const spec = BOT_TIERS[tier];
  if (tier === 'newbie' && Math.random() < 0.1) {
    return Math.round(lerp(58, 76, Math.random()));
  }
  const u = (Math.random() + Math.random()) * 0.5;
  return Math.round(lerp(spec.iqMin, spec.iqMax, u));
}

function rollTraitsAndSkills(
  tier: BotTierId,
  iq: number,
  skillRateOverride?: number
): {
  flaws: BotFlawId[];
  skills: BotSkillId[];
  hadBadDay: boolean;
  blowupPct: number;
  blowupEndM: number;
  erraticAmp: number;
  erraticFreq: number;
  negativeSplitPct: number;
  pacingNoise: number;
  traitSummary: string;
} {
  const rates = SKILL_LOADOUT_CONFIG.ratesByTier[tier];

  // ---------------- SEMI-PRO & ELITE: 100% GUARANTEED FULL 6/6 SKILLS ----------------
  if (tier === 'semi_pro' || tier === 'elite') {
    const skills: BotSkillId[] = [...ALL_SIX_SKILLS];
    const flaws: BotFlawId[] = [];

    const badDayChance =
      tier === 'elite' ? BALANCE_CONFIG.eliteBadDayChance : BALANCE_CONFIG.semiProBadDayChance;
    const hadBadDay = Math.random() < badDayChance;

    let blowupPct = 0;
    let blowupEndM = 0;
    let erraticAmp = 0;
    let erraticFreq = 0;

    if (hadBadDay) {
      const roll = Math.random();
      if (roll < 0.4) {
        flaws.push('early_blowup');
        blowupPct =
          tier === 'elite' ? lerp(0.055, 0.085, Math.random()) : lerp(0.06, 0.1, Math.random());
        blowupEndM = lerp(850, 1400, Math.random());
      } else if (roll < 0.72) {
        flaws.push('station_panic');
      } else {
        flaws.push('erratic_pacing');
        erraticAmp =
          tier === 'elite' ? lerp(0.045, 0.065, Math.random()) : lerp(0.05, 0.08, Math.random());
        erraticFreq = lerp(0.05, 0.09, Math.random());
      }
    }

    const negSplitPct = lerp(
      SKILL_LOADOUT_CONFIG.negSplitEarlyConservPct,
      SKILL_LOADOUT_CONFIG.negSplitLateBoostPct * 0.85,
      Math.random()
    );

    return {
      flaws,
      skills,
      hadBadDay,
      blowupPct,
      blowupEndM,
      erraticAmp,
      erraticFreq,
      negativeSplitPct: negSplitPct,
      pacingNoise:
        tier === 'elite' ? lerp(0.006, 0.013, Math.random()) : lerp(0.014, 0.024, Math.random()),
      traitSummary: `IQ ${iq}`,
    };
  }

  // ---------------- LOWER & MID TIERS: PROBABILISTIC SKILL LOADOUT ----------------
  const iqNorm = clamp(iq / 100, 0.1, 0.95);
  const lowFactor = 1 - iqNorm;

  const skills: BotSkillId[] = [];
  for (let i = 0; i < ALL_SIX_SKILLS.length; i++) {
    const skillId = ALL_SIX_SKILLS[i];
    const prob = skillRateOverride !== undefined ? skillRateOverride : rates[skillId];
    if (Math.random() < prob) {
      skills.push(skillId);
    }
  }

  const flaws: BotFlawId[] = [];
  if (!skills.includes('composed_pacing') && Math.random() < lowFactor * 0.74) {
    flaws.push('early_blowup');
  }
  if (!skills.includes('composed_pacing') && Math.random() < lowFactor * 0.72) {
    flaws.push('erratic_pacing');
  }
  if (!skills.includes('composed_pacing') && Math.random() < lowFactor * 0.65) {
    flaws.push('ego_surge');
  }
  if (!skills.includes('station_discipline') && Math.random() < lowFactor * 0.62) {
    flaws.push('station_panic');
  }
  if (skillRateOverride === undefined && Math.random() < lowFactor * 0.66) {
    flaws.push('mental_fade');
  }
  if (!skills.includes('smart_drafting') && Math.random() < lowFactor * 0.72) {
    flaws.push('wind_naive');
  }

  const blowupPct = flaws.includes('early_blowup')
    ? clamp(lerp(0.08, 0.24, lowFactor) + (Math.random() - 0.5) * 0.03, 0.08, 0.25)
    : 0;
  const blowupEndM = flaws.includes('early_blowup') ? lerp(650, 1450, Math.random()) : 0;

  const erraticAmp = flaws.includes('erratic_pacing')
    ? clamp(lerp(0.045, 0.145, lowFactor), 0.04, 0.15)
    : 0;
  const erraticFreq = lerp(0.045, 0.11, Math.random());

  const negativeSplitPct = skills.includes('negative_split')
    ? lerp(0.02, 0.038, Math.random())
    : 0;

  const pacingNoise = skills.includes('composed_pacing')
    ? lerp(0.015, 0.025, lowFactor)
    : lerp(0.028, 0.052, lowFactor);

  const highlightTags: string[] = [];
  if (flaws.length > 0) {
    highlightTags.push(...flaws.slice(0, 2).map((f) => FLAW_LABELS[f]));
  } else if (skills.length > 0) {
    highlightTags.push(...skills.slice(0, 2).map((s) => SKILL_LABELS[s]));
  }

  return {
    flaws,
    skills,
    hadBadDay: false,
    blowupPct,
    blowupEndM,
    erraticAmp,
    erraticFreq,
    negativeSplitPct,
    pacingNoise,
    traitSummary: highlightTags.length > 0 ? `IQ ${iq} • ${highlightTags.join(' • ')}` : `IQ ${iq}`,
  };
}

function getTop2AggressionRates(
  top1: BotTierId,
  top2: BotTierId
): { leadChance: number; chaseChance: number } {
  const table = DYNAMIC_PACK_AGGRESSION_CONFIG.top2StepUp;
  if (top1 === 'elite' && top2 === 'semi_pro') return table.elite_semi_pro;
  if (top1 === 'semi_pro' && top2 === 'strong_amateur') return table.semi_pro_strong_amateur;
  if (top1 === 'strong_amateur' && top2 === 'amateur') return table.strong_amateur_amateur;
  return table.fallback;
}

function assignTop1EndgamePersonality(bot: AIRunnerState, includeSurgeResponse: boolean): void {
  const style: EliteEndgameStyle =
    Math.random() < ELITE_PERSONALITY_CONFIG.longDriveChance ? 'long_drive' : 'kick_specialist';
  bot.endgameStyle = style;
  bot.eliteKickLaunchM =
    style === 'long_drive'
      ? ELITE_PERSONALITY_CONFIG.longDriveStartM
      : Math.round(
          lerp(
            ELITE_PERSONALITY_CONFIG.kickSpecialistMinLaunchM,
            ELITE_PERSONALITY_CONFIG.kickSpecialistMaxLaunchM,
            Math.random()
          )
        );
  if (includeSurgeResponse) {
    const resp: EliteSurgeResponse =
      Math.random() < ELITE_PERSONALITY_CONFIG.controllerChance ? 'controller' : 'patient';
    bot.surgeResponse = resp;
  }
}

/**
 * 4-Step Dynamic Race Field Generator:
 * 1. Roll Amateur Race scale (Small / Medium / Large) while keeping 25–30 bots (Pro Race untouched: 15 bots).
 * 2. Spawn bots strictly from scale probabilities (guarding against 100% Newbie field).
 * 3. Scan actual bots to resolve `top1Tier`, `top2Tier`, and `playerSustainablePaceSec` (anchored ~4s/km below top1Tier).
 * 4. Apply `Top-2 Tier Step-up` pack aggression (ZERO physiological buff for top2Tier!) and
 *    boost 1–2 highest-IQ Strong Amateurs when `top1Tier === 'strong_amateur'`.
 */
export function generateTournamentField(
  tournamentId: BotTournamentId,
  remotePlayerCount = 0,
  forcedScale?: AmateurRaceScale,
  forcedSharedVO2max?: number
): GeneratedField {
  const spec = BOT_TOURNAMENTS[tournamentId];
  const baseCount =
    spec.minBots === spec.maxBots
      ? spec.minBots
      : spec.minBots + Math.floor(Math.random() * (spec.maxBots - spec.minBots + 1));

  const botCount = Math.max(8, baseCount - remotePlayerCount);

  // ---------------- STEP 1: ROLL AMATEUR RACE SCALE (PRO RACE UNTOUCHED) ----------------
  const raceScale: AmateurRaceScale | null =
    tournamentId === 'amateur_race' ? (forcedScale ?? rollAmateurScale()) : null;
  const tierWeights =
    raceScale !== null
      ? AMATEUR_RACE_SCALE_CONFIG.tierWeightsByScale[raceScale]
      : spec.tierWeights;

  // ---------------- STEP 2: ROLL TIERS & SPAWN BOTS ----------------
  const rolledTiers: BotTierId[] = [];
  for (let i = 0; i < botCount; i++) {
    rolledTiers.push(rollTier(tierWeights));
  }

  // Prevent degenerate 100% Newbie field
  if (!rolledTiers.some((t) => t !== 'newbie')) {
    rolledTiers[0] = 'amateur';
    if (rolledTiers.length > 1) rolledTiers[1] = 'amateur';
  }

  const shuffledNames = shuffle(BOT_NAME_POOL);
  const bots: AIRunnerState[] = [];

  for (let i = 0; i < botCount; i++) {
    const tier = rolledTiers[i];
    const iq = rollIQForTier(tier);
    const traits = rollTraitsAndSkills(tier, iq);

    // Roll individual bell-curve VO2max (with light overlap across adjacent tiers)
    const vo2Dist = VO2MAX_CONFIG.tiers[tier];
    const vo2max = sampleTruncatedNormal(vo2Dist.mean, vo2Dist.stdDev, vo2Dist.min, vo2Dist.max);
    const sustainablePaceSec = vo2maxToSustainablePaceSec(vo2max);

    // Natural solo/cruise pace derived directly from this Bot's individual VO2max
    // (eliminates artificial finish-time clustering while keeping authentic tier rhythm)
    const naturalOffsetSec =
      tier === 'elite' || tier === 'semi_pro'
        ? lerp(1.0, 6.5, Math.random())
        : tier === 'strong_amateur'
          ? lerp(4.0, 14.0, Math.random())
          : lerp(6.0, 18.0, Math.random());
    const baseSpeedMps = 1000 / (sustainablePaceSec + naturalOffsetSec);
    const eliteCruiseSpeedMps = 1000 / (sustainablePaceSec + lerp(2.0, 6.0, Math.random()));

    const bot: AIRunnerState = {
      id: `bot-${i + 1}`,
      name: shuffledNames[i % shuffledNames.length],
      bibNumber: 101 + i,
      isPlayer: false,
      isAI: true,
      isRemote: false,
      color: SINGLET_COLORS[i % SINGLET_COLORS.length],
      distanceM: 0,
      x: 0,
      targetX: 0,
      lateralVelocity: 0,
      speedMps: 0,
      finished: false,
      finishTimeSec: null,
      stridePhase: Math.random() * Math.PI * 2,

      tier,
      iq,
      vo2max,
      sustainablePaceSec,
      baseSpeedMps,
      eliteCruiseSpeedMps,
      hadBadDay: traits.hadBadDay,
      fatigueResist: 1.0,
      flaws: traits.flaws,
      skills: traits.skills,
      traitSummary: traits.traitSummary,

      blowupPct: traits.blowupPct,
      blowupEndM: traits.blowupEndM,
      erraticAmp: traits.erraticAmp,
      erraticFreq: traits.erraticFreq,
      negativeSplitPct: traits.negativeSplitPct,
      pacingNoise: traits.pacingNoise,

      stamina: 100,
      fatigue: 0,
      heartRate: 88 + Math.random() * 6,
      driftBpm: 0,
      zone5DurationSec: 0,
      bonked: false,
      hydratedTimer: 0,
      prevEffortSpeedMps: 0,
      collisionSlowTimer: 0,
      currentStationIdx: 0,
      currentSubTableIdx: 0,
      stationCompleted: false,
      composureStacks: 0,
      missedStations: 0,
      aeroZone: 'normal',

      initialPack: 'solo',
      currentPack: 'solo',
      packRole: 'none',
      droppedFromLeadAtM: null,
      packSlotIndex: 0,
      firstHalfSplitTimeSec: null,
      isTop2Challenger: false,
      isSmallRaceContender: false,
      isGoldenContender: false,

      egoSurgeTimer: 0,
      egoSurgeBoost: 0,
      baitCooldown: 0,
      baitedTimer: 0,
      baitedTargetSpeedMps: 0,
      incidentFlags: traits.hadBadDay ? BOT_INCIDENT_BAD_DAY : 0,
      mentalFadeActive: false,
      recentPassesCount: 0,
      lastCheckedAheadIds: 0,
      stationBrakeTimer: 0,
      preferredX: 0,
      decisionTimer: Math.random() * 0.16,
      laneDecisionCooldown: 0.8 + Math.random() * 1.2,
      desiredSpeedMps: eliteCruiseSpeedMps,
      noiseOffset: Math.random() * 100,
    };

    if (tier === 'elite') {
      assignTop1EndgamePersonality(bot, true);
    }

    bots.push(bot);
  }

  // ---------------- STEP 3: DETECT ACTUAL `top1Tier`, `top2Tier` & LOCK GOLDEN CONTENDERS ----------------
  const presentTiers: BotTierId[] = [];
  for (let i = 0; i < TIER_RANK_DESC.length; i++) {
    const t = TIER_RANK_DESC[i];
    if (bots.some((b) => b.tier === t)) {
      presentTiers.push(t);
    }
  }
  const top1Tier: BotTierId = presentTiers[0] ?? 'amateur';
  const top2Tier: BotTierId | null = presentTiers.length >= 2 ? presentTiers[1] : null;

  // Helper to sync derived speed fields whenever a Bot's VO2max is finalized
  const applyBotVO2max = (b: AIRunnerState, newVO2: number): void => {
    b.vo2max = Math.round(newVO2 * 10) / 10;
    b.sustainablePaceSec = vo2maxToSustainablePaceSec(b.vo2max);
    const naturalOffsetSec =
      b.tier === 'elite' || b.tier === 'semi_pro'
        ? lerp(1.0, 6.0, Math.random())
        : b.tier === 'strong_amateur'
          ? lerp(4.0, 12.0, Math.random())
          : lerp(6.0, 16.0, Math.random());
    b.baseSpeedMps = 1000 / (b.sustainablePaceSec + naturalOffsetSec);
    b.eliteCruiseSpeedMps = 1000 / (b.sustainablePaceSec + lerp(2.0, 5.5, Math.random()));
  };

  // Roll 2..5 Golden Contenders ("Gương mặt vàng": Player + 1..4 top Bots) from BALANCE_CONFIG.goldenContender.countWeights
  const cw = GOLDEN_CONTENDER_CONFIG.countWeights;
  const gRoll = Math.random();
  const goldenContenderCount: 2 | 3 | 4 | 5 =
    gRoll < cw[2]
      ? 2
      : gRoll < cw[2] + cw[3]
        ? 3
        : gRoll < cw[2] + cw[3] + cw[4]
          ? 4
          : 5;
  const goldenBotSlots = Math.min(bots.length, goldenContenderCount - 1);

  const tierOrderScore: Record<BotTierId, number> = {
    elite: 5,
    semi_pro: 4,
    strong_amateur: 3,
    amateur: 2,
    newbie: 1,
  };

  // Rank candidates by (tier DESC, vo2max DESC) so top1Tier is prioritized; overflows cleanly to top2Tier if top1 has 1 bot
  const rankedForGolden = [...bots].sort((a, b) => {
    const tDiff = tierOrderScore[b.tier] - tierOrderScore[a.tier];
    if (tDiff !== 0) return tDiff;
    return b.vo2max - a.vo2max;
  });

  const goldenBots = rankedForGolden.slice(0, goldenBotSlots);

  // Anchor VO2max preserves natural race-to-race diversity based on the race's strongest rolled runner
  // (or locks cleanly to room's `forcedSharedVO2max` in synchronized Quick Match Online rooms)
  const topDist = VO2MAX_CONFIG.tiers[top1Tier];
  const anchorVO2 =
    forcedSharedVO2max !== undefined
      ? Math.round(forcedSharedVO2max * 10) / 10
      : clamp(Math.round(goldenBots[0].vo2max * 10) / 10, topDist.min + 0.4, topDist.max);

  // Compute exact allowable VO2max half-spread from local curve slope so theoretical 5km gap <= 2.8s (<= 3.0s!)
  const localSecPerKmPerVO2 = Math.max(
    0.5,
    Math.abs(
      vo2maxToSustainablePaceSec(anchorVO2 - 0.5) - vo2maxToSustainablePaceSec(anchorVO2 + 0.5)
    )
  );
  const maxPaceSpreadPerKm = GOLDEN_CONTENDER_CONFIG.maxTheoretical5kGapSec / 5.0;
  const maxHalfVO2 = Math.min(0.25, (maxPaceSpreadPerKm / localSecPerKmPerVO2) * 0.48);

  const sampleNearAnchor = (): number => {
    if (maxHalfVO2 < 0.05) return anchorVO2;
    const offset = (Math.random() * 2 - 1) * maxHalfVO2;
    return Math.round((anchorVO2 + offset) * 10) / 10;
  };

  // Assign tightly locked VO2max to Player + 1..4 Golden Bots
  // In Quick Match Online, index 0 (Player) stays strictly locked to `anchorVO2 === forcedSharedVO2max`.
  const goldenVO2Values: number[] = [
    forcedSharedVO2max !== undefined ? anchorVO2 : sampleNearAnchor(),
  ];
  for (let i = 0; i < goldenBots.length; i++) {
    goldenVO2Values.push(sampleNearAnchor());
  }

  // Strict guarantee pass: pull any rounded outlier 0.1 toward anchor until theoretical 5km gap <= maxTheoretical5kGapSec
  for (let guard = 0; guard < 24; guard++) {
    let minPace = Infinity;
    let maxPace = -Infinity;
    let minIdx = 0;
    let maxIdx = 0;
    for (let i = 0; i < goldenVO2Values.length; i++) {
      const p = vo2maxToSustainablePaceSec(goldenVO2Values[i]);
      if (p < minPace) {
        minPace = p;
        minIdx = i;
      }
      if (p > maxPace) {
        maxPace = p;
        maxIdx = i;
      }
    }
    if ((maxPace - minPace) * 5.0 <= GOLDEN_CONTENDER_CONFIG.maxTheoretical5kGapSec) break;
    // Never drift index 0 when `forcedSharedVO2max` is enforced across Quick Match players
    const adjustIdx =
      forcedSharedVO2max !== undefined && minIdx === 0
        ? maxIdx
        : forcedSharedVO2max !== undefined && maxIdx === 0
          ? minIdx
          : Math.abs(goldenVO2Values[minIdx] - anchorVO2) >=
              Math.abs(goldenVO2Values[maxIdx] - anchorVO2)
            ? minIdx
            : maxIdx;
    if (adjustIdx === minIdx) {
      goldenVO2Values[minIdx] = Math.round((goldenVO2Values[minIdx] - 0.1) * 10) / 10;
    } else {
      goldenVO2Values[maxIdx] = Math.round((goldenVO2Values[maxIdx] + 0.1) * 10) / 10;
    }
  }

  const playerVO2max = goldenVO2Values[0];
  const playerSustainablePaceSec = vo2maxToSustainablePaceSec(playerVO2max);

  for (let i = 0; i < goldenBots.length; i++) {
    const gb = goldenBots[i];
    gb.isGoldenContender = true;
    applyBotVO2max(gb, goldenVO2Values[i + 1]);
  }

  // Hard ceiling cap on ALL non-Golden Bots so NO outside Bot can ever exceed the Golden group's VO2max!
  const minGoldenVO2 = Math.min(...goldenVO2Values);
  const nonGoldenMaxVO2 = Math.max(
    31.0,
    Math.floor((minGoldenVO2 - GOLDEN_CONTENDER_CONFIG.nonGoldenMarginVO2) * 10) / 10
  );

  for (let i = 0; i < bots.length; i++) {
    const b = bots[i];
    if (b.isGoldenContender) continue;
    if (b.vo2max > nonGoldenMaxVO2) {
      const cappedVO2 = clamp(
        nonGoldenMaxVO2 - Math.random() * 0.7,
        VO2MAX_CONFIG.tiers[b.tier].min,
        nonGoldenMaxVO2
      );
      applyBotVO2max(b, cappedVO2);
    }
  }

  const goldenAvgVO2 =
    goldenVO2Values.reduce((sum, v) => sum + v, 0) / goldenVO2Values.length;
  const leadReferencePaceSec = vo2maxToSustainablePaceSec(goldenAvgVO2);

  // ---------------- STEP 4A: SMALL-RACE STRONG AMATEUR CONTENDER BOOST (1–2 TOP IQ) ----------------
  if (top1Tier === 'strong_amateur') {
    const saList = bots
      .filter((b) => b.tier === 'strong_amateur')
      .sort((a, b) => b.iq - a.iq);
    const boostCount = Math.min(
      saList.length,
      DYNAMIC_PACK_AGGRESSION_CONFIG.strongAmateurContenderMaxCount
    );
    for (let i = 0; i < boostCount; i++) {
      const contender = saList[i];
      const boosted = rollTraitsAndSkills(
        'strong_amateur',
        contender.iq,
        DYNAMIC_PACK_AGGRESSION_CONFIG.strongAmateurContenderSkillRate
      );
      contender.isSmallRaceContender = true;
      contender.skills = boosted.skills;
      contender.flaws = boosted.flaws;
      contender.blowupPct = boosted.blowupPct;
      contender.blowupEndM = boosted.blowupEndM;
      contender.erraticAmp = boosted.erraticAmp;
      contender.erraticFreq = boosted.erraticFreq;
      contender.negativeSplitPct = boosted.negativeSplitPct;
      contender.pacingNoise = boosted.pacingNoise;
      contender.traitSummary = boosted.traitSummary;
      assignTop1EndgamePersonality(contender, false);
    }
  }

  // ---------------- STEP 4B: TOP-2 TIER STEP-UP PACK ASSIGNMENT ----------------
  const top1Bots = bots.filter((b) => b.tier === top1Tier);
  let top1LeadAssigned = 0;

  for (let i = 0; i < bots.length; i++) {
    const b = bots[i];
    let pack: BotPackId = 'solo';
    let role: BotPackRole = 'none';

    if (b.tier === top1Tier || b.isGoldenContender) {
      if (top1Tier === 'elite' || top1Bots.length < 4 || b.isSmallRaceContender || b.isGoldenContender) {
        pack = 'lead_pack';
      } else {
        // When >=4 non-Elite bots share top1Tier, keep majority in Lead Pack & a few in Chase Pack
        const mustLead = top1LeadAssigned < 2;
        pack =
          mustLead || Math.random() < DYNAMIC_PACK_AGGRESSION_CONFIG.top1NonEliteLeadChanceWhenLarge
            ? 'lead_pack'
            : 'chase_pack';
      }
      if (pack === 'lead_pack') top1LeadAssigned++;

      const pullChance =
        top1Tier === 'elite'
          ? PACK_CONFIG.pullerChanceElite
          : top1Tier === 'semi_pro'
            ? PACK_CONFIG.pullerChanceSemiPro
            : 0.45;
      role = Math.random() < pullChance ? 'puller' : 'drafter';

      // Non-Elite top1Tier / Golden leaders in Lead Pack also get 1km endgame personality (`long_drive`/`kick_specialist`)
      if (b.tier !== 'elite' && pack === 'lead_pack' && !b.endgameStyle) {
        assignTop1EndgamePersonality(b, false);
      }
    } else if (top2Tier !== null && b.tier === top2Tier) {
      // Top-2 Tier Step-up aggression (ZERO physiological ceiling buff!)
      const rates = getTop2AggressionRates(top1Tier, top2Tier);
      const r = Math.random();
      if (r < rates.leadChance) {
        pack = 'lead_pack';
        role = Math.random() < PACK_CONFIG.pullerChanceSemiPro ? 'puller' : 'drafter';
        // Flag stepped-up challengers when vắng Elite (e.g. Strong Amateur -> Semi-Pro, Amateur -> Strong Amateur)
        if (top1Tier !== 'elite') {
          b.isTop2Challenger = true;
        }
      } else if (r < rates.leadChance + rates.chaseChance) {
        pack = 'chase_pack';
        role = Math.random() < 0.35 ? 'puller' : 'drafter';
      } else {
        pack = 'solo';
        role = 'none';
      }
    } else {
      // Top-3+ tiers: low pack ambition (Newbie stays Solo unless Newbie is top2Tier)
      if (b.tier !== 'newbie') {
        const r = Math.random();
        if (r < DYNAMIC_PACK_AGGRESSION_CONFIG.lowerTierLeadChance) {
          pack = 'lead_pack';
          role = Math.random() < PACK_CONFIG.pullerChanceStrongAmateur ? 'puller' : 'drafter';
        } else if (
          r <
          DYNAMIC_PACK_AGGRESSION_CONFIG.lowerTierLeadChance +
            DYNAMIC_PACK_AGGRESSION_CONFIG.lowerTierChaseChance
        ) {
          pack = 'chase_pack';
          role = 'drafter';
        }
      }
    }

    b.initialPack = pack;
    b.currentPack = pack;
    b.packRole = role;
  }

  // ---------------- STARTING GRID PLACEMENT ----------------
  const playerStartRow: 1 | 2 = Math.random() < 0.5 ? 1 : 2;
  const elites = bots.filter((b) => b.tier === 'elite');
  const nonElites = shuffle(bots.filter((b) => b.tier !== 'elite'));

  // Prioritize Golden Contenders, top1Tier & Lead Pack runners toward front rows
  nonElites.sort((a, b) => {
    const score = (bot: AIRunnerState) =>
      (bot.isGoldenContender ? 6 : 0) +
      (bot.tier === top1Tier ? 4 : 0) +
      (bot.initialPack === 'lead_pack' ? 2 : bot.initialPack === 'chase_pack' ? 1 : 0);
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return Math.random() - 0.5;
  });

  const defaultCols = 6;
  const minRow1Needed = elites.length + (playerStartRow === 1 ? 1 : 0);
  const row1Capacity = Math.max(defaultCols, minRow1Needed);

  const row1NonEliteCount = Math.max(0, row1Capacity - minRow1Needed);
  const row1Bots: AIRunnerState[] = [...elites, ...nonElites.slice(0, row1NonEliteCount)];
  const remainingBots = nonElites.slice(row1NonEliteCount);

  const tierPriority: Record<BotTierId, number> = {
    elite: 5,
    semi_pro: 4,
    strong_amateur: 3,
    amateur: 2,
    newbie: 1,
  };
  remainingBots.sort((a, b) => {
    const packBonusA = a.initialPack === 'lead_pack' ? 4 : a.initialPack === 'chase_pack' ? 2 : 0;
    const packBonusB = b.initialPack === 'lead_pack' ? 4 : b.initialPack === 'chase_pack' ? 2 : 0;
    const scoreA = packBonusA + tierPriority[a.tier] * 0.45 + Math.random() * 1.8;
    const scoreB = packBonusB + tierPriority[b.tier] * 0.45 + Math.random() * 1.8;
    return scoreB - scoreA;
  });

  const getRowXPositions = (count: number): number[] => {
    if (count <= 1) return [0];
    const maxSpan = Math.min(RUNNER_MAX_X - 0.25, 4.4);
    const step = (maxSpan * 2) / (count - 1);
    return Array.from({ length: count }, (_, idx) => -maxSpan + idx * step);
  };

  let playerStartX = 0;
  let playerStartDistanceM = 0;
  const ROW_DEPTH_M = 3.4;

  // Place Row 1
  type SlotEntry = { isPlayer: true } | { isPlayer: false; bot: AIRunnerState };
  const row1Slots: SlotEntry[] = row1Bots.map((bot) => ({ isPlayer: false, bot }));
  if (playerStartRow === 1) {
    row1Slots.push({ isPlayer: true });
  }
  const shuffledRow1 = shuffle(row1Slots);
  const row1Xs = getRowXPositions(shuffledRow1.length);

  shuffledRow1.forEach((slot, idx) => {
    const x = clamp(row1Xs[idx], -RUNNER_MAX_X + 0.25, RUNNER_MAX_X - 0.25);
    if (slot.isPlayer) {
      playerStartX = x;
      playerStartDistanceM = 0;
    } else {
      slot.bot.x = x;
      slot.bot.targetX = x;
      slot.bot.preferredX = x;
      slot.bot.distanceM = -0.15 - Math.random() * 0.35;
    }
  });

  // Place Rows 2+
  const backSlots: SlotEntry[] = remainingBots.map((bot) => ({ isPlayer: false, bot }));
  if (playerStartRow === 2) {
    const insertIdx = Math.floor(Math.random() * Math.min(defaultCols, backSlots.length + 1));
    backSlots.splice(insertIdx, 0, { isPlayer: true });
  }

  let cursor = 0;
  let rowIndex = 1;
  while (cursor < backSlots.length) {
    const slice = backSlots.slice(cursor, cursor + defaultCols);
    const xs = getRowXPositions(slice.length);
    const baseDist = -rowIndex * ROW_DEPTH_M;

    slice.forEach((slot, idx) => {
      const jitterX = (Math.random() - 0.5) * 0.22;
      const x = clamp(xs[idx] + jitterX, -RUNNER_MAX_X + 0.25, RUNNER_MAX_X - 0.25);
      if (slot.isPlayer) {
        playerStartX = x;
        playerStartDistanceM = baseDist;
      } else {
        slot.bot.x = x;
        slot.bot.targetX = x;
        slot.bot.preferredX = x;
        slot.bot.distanceM = baseDist - Math.random() * 0.55;
      }
    });

    cursor += defaultCols;
    rowIndex++;
  }

  return {
    bots,
    playerStartX,
    playerStartDistanceM,
    playerStartRow,
    raceScale,
    top1Tier,
    top2Tier,
    playerVO2max,
    playerSustainablePaceSec,
    leadReferencePaceSec,
    goldenContenderCount,
  };
}
