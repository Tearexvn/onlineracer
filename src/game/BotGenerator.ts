import { BOT_TIERS, BOT_TOURNAMENTS } from '../config/catalogs';
import { RUNNER_MAX_X } from '../constants';
import {
  AIRunnerState,
  BotFlawId,
  BotSkillId,
  BotTierId,
  BotTournamentId,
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
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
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
  // Small 10% outlier chance for Newbie to be a smart high-IQ pacer (up to 76)
  if (tier === 'newbie' && Math.random() < 0.1) {
    return Math.round(lerp(58, 76, Math.random()));
  }
  // Slightly center-weighted roll inside tier's IQ range
  const u = (Math.random() + Math.random()) * 0.5;
  return Math.round(lerp(spec.iqMin, spec.iqMax, u));
}

function rollTraitsAndSkills(
  tier: BotTierId,
  iq: number
): {
  flaws: BotFlawId[];
  skills: BotSkillId[];
  blowupPct: number;
  blowupEndM: number;
  erraticAmp: number;
  erraticFreq: number;
  negativeSplitPct: number;
  pacingNoise: number;
  traitSummary: string;
} {
  // Hard privilege rule: Semi-Pro & Elite are 100% immune to all 6 flaws and own all core skills
  if (tier === 'semi_pro' || tier === 'elite') {
    const skills: BotSkillId[] = [
      'smart_drafting',
      'composed_pacing',
      'station_discipline',
      'clean_overtake',
      'smart_kick',
    ];
    const hasNegSplit = tier === 'elite' ? Math.random() < 0.85 : Math.random() < 0.65;
    if (hasNegSplit) skills.push('negative_split');

    const summaryParts =
      tier === 'elite'
        ? [hasNegSplit ? 'Negative Split' : 'Pacing chuẩn xác', 'Núp gió', 'Nước rút sắc']
        : [hasNegSplit ? 'Negative Split' : 'Cái đầu lạnh', 'Núp gió'];

    return {
      flaws: [],
      skills,
      blowupPct: 0,
      blowupEndM: 0,
      erraticAmp: 0,
      erraticFreq: 0,
      negativeSplitPct: hasNegSplit ? lerp(0.025, 0.04, Math.random()) : 0,
      pacingNoise: tier === 'elite' ? lerp(0.006, 0.013, Math.random()) : lerp(0.014, 0.024, Math.random()),
      traitSummary: `IQ ${iq} • ${summaryParts.join(' • ')}`,
    };
  }

  // Non-privileged tiers (newbie, amateur, strong_amateur): probabilities scale directly with IQ
  const iqNorm = clamp(iq / 100, 0.1, 0.95); // higher = smarter
  const lowFactor = 1 - iqNorm; // higher = more prone to mistakes

  const flaws: BotFlawId[] = [];
  const skills: BotSkillId[] = [];

  // Roll negative psychological flaws (probability increases when IQ is low)
  if (Math.random() < lowFactor * 0.78) flaws.push('early_blowup');
  if (Math.random() < lowFactor * 0.72) flaws.push('erratic_pacing');
  if (Math.random() < lowFactor * 0.66) flaws.push('ego_surge');
  if (Math.random() < lowFactor * 0.62) flaws.push('station_panic');
  if (Math.random() < lowFactor * 0.68) flaws.push('mental_fade');
  if (Math.random() < lowFactor * 0.75) flaws.push('wind_naive');

  // Roll positive tactical skills (probability increases when IQ is high)
  if (!flaws.includes('wind_naive') && Math.random() < Math.max(0.05, (iqNorm - 0.35) * 1.15)) {
    skills.push('smart_drafting');
  }
  if (!flaws.includes('early_blowup') && !flaws.includes('ego_surge') && Math.random() < Math.max(0.05, (iqNorm - 0.4) * 1.1)) {
    skills.push('composed_pacing');
  }
  if (!flaws.includes('station_panic') && Math.random() < Math.max(0.05, (iqNorm - 0.38) * 1.1)) {
    skills.push('station_discipline');
  }
  if (!flaws.includes('early_blowup') && Math.random() < Math.max(0.04, (iqNorm - 0.45) * 1.0)) {
    skills.push('negative_split');
  }
  if (!flaws.includes('wind_naive') && Math.random() < Math.max(0.06, (iqNorm - 0.35) * 1.1)) {
    skills.push('clean_overtake');
  }
  if (!flaws.includes('mental_fade') && Math.random() < Math.max(0.06, (iqNorm - 0.38) * 1.1)) {
    skills.push('smart_kick');
  }

  // Magnitudes scale smoothly with IQ
  const blowupPct = flaws.includes('early_blowup')
    ? clamp(lerp(0.08, 0.25, lowFactor) + (Math.random() - 0.5) * 0.03, 0.08, 0.25)
    : 0;
  const blowupEndM = flaws.includes('early_blowup') ? lerp(650, 1450, Math.random()) : 0;

  const erraticAmp = flaws.includes('erratic_pacing')
    ? clamp(lerp(0.04, 0.145, lowFactor), 0.04, 0.15)
    : 0;
  const erraticFreq = lerp(0.045, 0.11, Math.random());

  const negativeSplitPct = skills.includes('negative_split')
    ? lerp(0.02, 0.038, Math.random())
    : 0;

  const pacingNoise = lerp(0.022, 0.045, lowFactor);

  // Build concise human-readable trait summary for Finish Leaderboard inspection
  const tags: string[] = [];
  if (skills.length >= flaws.length && skills.length > 0) {
    tags.push(...skills.slice(0, 2).map((s) => SKILL_LABELS[s]));
  } else if (flaws.length > 0) {
    tags.push(...flaws.slice(0, 2).map((f) => FLAW_LABELS[f]));
  } else {
    tags.push('Chạy tự nhiên');
  }

  return {
    flaws,
    skills,
    blowupPct,
    blowupEndM,
    erraticAmp,
    erraticFreq,
    negativeSplitPct,
    pacingNoise,
    traitSummary: `IQ ${iq} • ${tags.join(' • ')}`,
  };
}

/**
 * Generates a realistic tournament field of bots and places both Bots and Player
 * onto the starting grid according to official race start rules:
 * - Row 1 ALWAYS contains 100% of Elite bots + random fill from other tiers.
 * - Player is randomly placed in Row 1 (50%) or Row 2 (50%).
 * - Remaining rows mix the rest of the pack naturally.
 */
export function generateTournamentField(
  tournamentId: BotTournamentId,
  remotePlayerCount = 0
): GeneratedField {
  const spec = BOT_TOURNAMENTS[tournamentId];
  const baseCount =
    spec.minBots === spec.maxBots
      ? spec.minBots
      : spec.minBots + Math.floor(Math.random() * (spec.maxBots - spec.minBots + 1));

  const botCount = Math.max(8, baseCount - remotePlayerCount);
  const shuffledNames = shuffle(BOT_NAME_POOL);
  const bots: AIRunnerState[] = [];

  for (let i = 0; i < botCount; i++) {
    const tier = rollTier(spec.tierWeights);
    const tierSpec = BOT_TIERS[tier];
    const iq = rollIQForTier(tier);
    const baseSpeedMps = lerp(tierSpec.minSpeedMps, tierSpec.maxSpeedMps, Math.random());
    const traits = rollTraitsAndSkills(tier, iq);

    bots.push({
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
      baseSpeedMps,
      fatigueResist: tierSpec.fatigueResist,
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
      bonked: false,
      hydratedTimer: 0,
      handledStations: 0,
      missedStations: 0,
      aeroZone: 'normal',

      egoSurgeTimer: 0,
      egoSurgeBoost: 0,
      mentalFadeActive: false,
      recentPassesCount: 0,
      lastCheckedAheadIds: 0,
      stationBrakeTimer: 0,
      preferredX: 0,
      decisionTimer: Math.random() * 0.16, // Staggered 6–7Hz tick across field
      laneDecisionCooldown: 0.8 + Math.random() * 1.2,
      desiredSpeedMps: baseSpeedMps,
      noiseOffset: Math.random() * 100,
    });
  }

  // ---------------- STARTING GRID PLACEMENT ----------------
  const playerStartRow: 1 | 2 = Math.random() < 0.5 ? 1 : 2;
  const elites = bots.filter((b) => b.tier === 'elite');
  const nonElites = shuffle(bots.filter((b) => b.tier !== 'elite'));

  // Row 1 holds 100% of Elites + Player (if Row 1) + random non-Elite fill up to capacity
  const defaultCols = 6;
  const minRow1Needed = elites.length + (playerStartRow === 1 ? 1 : 0);
  const row1Capacity = Math.max(defaultCols, minRow1Needed);

  const row1NonEliteCount = Math.max(0, row1Capacity - minRow1Needed);
  const row1Bots: AIRunnerState[] = [...elites, ...nonElites.slice(0, row1NonEliteCount)];
  const remainingBots = nonElites.slice(row1NonEliteCount);

  // Slightly bias faster runners toward earlier rows in Amateur Race while preserving authentic mixing
  const tierPriority: Record<BotTierId, number> = {
    elite: 5,
    semi_pro: 4,
    strong_amateur: 3,
    amateur: 2,
    newbie: 1,
  };
  remainingBots.sort((a, b) => {
    const scoreA = tierPriority[a.tier] * 0.45 + Math.random() * 2.5;
    const scoreB = tierPriority[b.tier] * 0.45 + Math.random() * 2.5;
    return scoreB - scoreA;
  });

  // Helper to compute clean non-overlapping lateral X positions for a row of `count` slots
  const getRowXPositions = (count: number): number[] => {
    if (count <= 1) return [0];
    const maxSpan = Math.min(RUNNER_MAX_X - 0.25, 4.4);
    const step = (maxSpan * 2) / (count - 1);
    return Array.from({ length: count }, (_, idx) => -maxSpan + idx * step);
  };

  let playerStartX = 0;
  let playerStartDistanceM = 0;
  const ROW_DEPTH_M = 3.4; // ~0.95 world Z meters between consecutive rows (safe non-colliding gap)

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
  let rowIndex = 1; // 1 => Row 2, 2 => Row 3, etc.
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
  };
}
