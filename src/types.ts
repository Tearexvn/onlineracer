export type CameraMode = 'FPV' | 'TPV';

export type AppScreenState =
  | 'MAIN_MENU'
  | 'CUSTOMIZE'
  | 'MODE_SELECT'
  | 'RACE_SETUP'
  | 'MATCHMAKING'
  | 'RACING'
  | 'FINISHED';

export type RacePhase = 'menu' | 'briefing' | 'countdown' | 'racing' | 'finished';

export type WeatherTypeId = 'cool_clear' | 'harsh_sun' | 'humid_muggy' | 'light_rain';

export type CompassDirectionId = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

export interface WeatherCondition {
  id: WeatherTypeId;
  label: string;
  tempC: number;
  humidityPct: number;
  cardiacDriftMult: number;
  staminaBaseMult: number;
  dryThroatProbMult: number;
  wetTurnPenaltyMult: number;
  wetAccelCostMult: number;
  skyHex: number;
  fogHex: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
  sunHex: number;
  sunIntensity: number;
}

export interface WindCondition {
  /** Compass direction wind blows FROM (e.g. NE = blows from North-East toward South-West) */
  fromDirectionId: CompassDirectionId;
  fromShortLabel: string;
  fromFullLabel: string;
  fromBearingDeg: number;
  /** Compass bearing wind blows TOWARD (fromBearingDeg + 180) mod 360 */
  blowTowardDeg: number;
  speedKmh: number;
  speedMps: number;
  intensityLabel: string; // 'Gió nhẹ' | 'Gió vừa' | 'Gió mạnh'
}

export interface RelativeWindSample {
  routeHeadingDeg: number;
  headwindMps: number; // >0 headwind, <0 tailwind
  crosswindFromRightMps: number; // >0 blows from runner's right toward left
  /** Lateral shift (world m) of wake shadow per world m behind runner (-left, +right) */
  wakeSkewRatio: number;
  openAirStaminaMult: number;
  openAirSpeedMult: number;
  /** 0..1 effective drafting benefit (drops toward 0 if strong tailwind matches runner speed) */
  draftEffectiveness: number;
}

export type RaceMode = 'bot' | 'online';

export type BotTournamentId = 'amateur_race' | 'pro_race';

export type AmateurRaceScale = 'small' | 'medium' | 'large';

export type BotTierId = 'newbie' | 'amateur' | 'strong_amateur' | 'semi_pro' | 'elite';

export type BotFlawId =
  | 'early_blowup'
  | 'erratic_pacing'
  | 'ego_surge'
  | 'station_panic'
  | 'mental_fade'
  | 'wind_naive';

export type BotSkillId =
  | 'smart_drafting'
  | 'composed_pacing'
  | 'station_discipline'
  | 'negative_split'
  | 'clean_overtake'
  | 'smart_kick';

export type BotPackId = 'lead_pack' | 'chase_pack' | 'solo';

export type BotPackRole = 'puller' | 'drafter' | 'none';

export type EliteEndgameStyle = 'long_drive' | 'kick_specialist';

export type EliteSurgeResponse = 'patient' | 'controller';

export type GearSlotKey = 'headId' | 'topId' | 'bottomId' | 'shoesId';

export interface RunnerGearSelection {
  headId: string;
  topId: string;
  bottomId: string;
  shoesId: string;
}

export interface RunnerProfile {
  name: string;
  bodyTypeId: string;
  gear: RunnerGearSelection;
}

export interface RaceConfig {
  mode: RaceMode;
  tournamentId: BotTournamentId;
  roomId: string;
  distanceKm: number;
  eventId: string;
}

export type AIStrategy = 'even' | 'fast-start' | 'negative-split' | 'pack';

export type AeroZone = 'draft' | 'drag' | 'normal';

export interface AeroEvaluation {
  zone: AeroZone;
  rawZone: AeroZone;
  staminaDrainMultiplier: number;
}

export type SensationTone = 'positive' | 'neutral' | 'negative';

export interface SensationTag {
  id: string;
  label: string;
  tone: SensationTone;
  group: 'body' | 'aero' | 'mental';
}

export interface SensationEffects {
  visibleTags: SensationTag[];
  paceBiasMps: number; // + faster (euphoria/caught), - slower (distracted/heavy/stitch)
  driftVarianceMult: number; // < 1 in_the_zone, > 1 distracted
  staminaDrainMult: number; // > 1 side_stitch under high pace
  fatigueMult: number; // > 1 dry_throat
  extraCardiacDriftBpm: number; // + dry_throat
  headBobMult: number; // subtle FPV head-bob feel
  fovBonusDeg: number; // subtle +1.3° on euphoria
  hasInTheZone: boolean;
  hasDryThroat: boolean;
  hasHeavyLegs: boolean;
  hasSideStitch: boolean;
}

export type HRZoneNumber = 1 | 2 | 3 | 4 | 5;

export interface HeartRateSnapshot {
  currentHR: number;
  targetHR: number;
  maxHR: number;
  zone: HRZoneNumber;
  zoneColor: string;
  zoneLabel: string;
  isRedlining: boolean;
  staminaPenaltyMult: number;
  fatiguePenaltyMult: number;
  avgRaceHR: number;
  maxRaceHR: number;
}

export interface SplitRecord {
  km: number;
  splitTimeSec: number;
  cumulativeTimeSec: number;
}

export interface RunnerState {
  id: string;
  name: string;
  bibNumber: number;
  isPlayer: boolean;
  isAI: boolean;
  isRemote: boolean;
  color: number;
  distanceM: number;
  x: number;
  targetX: number;
  lateralVelocity: number;
  speedMps: number;
  finished: boolean;
  finishTimeSec: number | null;
  stridePhase: number;
}

// Zero-GC bitmask flags for Bot race incidents (displayed ONLY in Finish Summary details)
export const BOT_INCIDENT_BAD_DAY = 1 << 0;
export const BOT_INCIDENT_BAITED = 1 << 1;
export const BOT_INCIDENT_ZONE5 = 1 << 2;
export const BOT_INCIDENT_MISSED_WATER = 1 << 3;

export function formatBotIncidentSummary(flags: number): string {
  if (flags === 0) return '';
  const parts: string[] = [];
  if (flags & BOT_INCIDENT_BAD_DAY) parts.push('Ngày xui');
  if (flags & BOT_INCIDENT_BAITED) parts.push('Dính bẫy nhịp');
  if (flags & BOT_INCIDENT_ZONE5) parts.push('Quá tải Zone 5');
  if (flags & BOT_INCIDENT_MISSED_WATER) parts.push('Hụt nước');
  return parts.join(' • ');
}

const SHORT_SKILL_LABELS: Record<BotSkillId, string> = {
  negative_split: 'Negative',
  smart_kick: 'Rút đích',
  smart_drafting: 'Núp gió',
  composed_pacing: 'Giữ nhịp',
  station_discipline: 'Trạm nước',
  clean_overtake: 'Vượt gọn',
};

export function formatBotSkillLoadoutSummary(skills: readonly BotSkillId[]): string {
  if (skills.length >= 6) {
    return 'Đủ 6/6 kỹ năng (Negative • Rút đích • Núp gió • Giữ nhịp • Trạm nước • Vượt gọn)';
  }
  if (skills.length === 0) {
    return '0/6 kỹ năng';
  }
  const ordered: BotSkillId[] = [
    'negative_split',
    'smart_kick',
    'smart_drafting',
    'composed_pacing',
    'station_discipline',
    'clean_overtake',
  ];
  const labels: string[] = [];
  for (let i = 0; i < ordered.length; i++) {
    if (skills.includes(ordered[i])) labels.push(SHORT_SKILL_LABELS[ordered[i]]);
  }
  return `${labels.length}/6 kỹ năng (${labels.join(' • ')})`;
}

export function formatBotPackSummary(
  initialPack: BotPackId,
  currentPack: BotPackId,
  droppedFromLeadAtM: number | null
): string {
  const nameOf = (p: BotPackId) =>
    p === 'lead_pack' ? 'Lead Pack' : p === 'chase_pack' ? 'Chase Pack' : 'Solo';

  if (initialPack === 'lead_pack' && currentPack !== 'lead_pack') {
    const kmNote =
      droppedFromLeadAtM !== null ? ` (~${(droppedFromLeadAtM / 1000).toFixed(1)}km)` : '';
    return `Lead Pack → Rớt ${nameOf(currentPack)}${kmNote}`;
  }
  if (initialPack === 'chase_pack' && currentPack === 'solo') {
    return 'Chase Pack → Tách Solo';
  }
  return nameOf(initialPack);
}

export function formatAmateurScaleLabel(scale: AmateurRaceScale): string {
  if (scale === 'large') return 'Quy mô Lớn';
  if (scale === 'medium') return 'Quy mô Trung bình';
  return 'Quy mô Nhỏ';
}

export function formatElitePersonalitySummary(
  endgameStyle?: EliteEndgameStyle,
  surgeResponse?: EliteSurgeResponse,
  kickLaunchM?: number
): string {
  if (!endgameStyle) return '';
  const endgameLabel =
    endgameStyle === 'long_drive'
      ? 'Đánh dài 4km'
      : `Rút trễ ${((kickLaunchM ?? 4400) / 1000).toFixed(1)}km`;
  if (!surgeResponse) return endgameLabel;
  const responseLabel = surgeResponse === 'patient' ? 'Điềm tĩnh' : 'Kiểm soát';
  return `${endgameLabel} • ${responseLabel}`;
}

export interface AIRunnerState extends RunnerState {
  isAI: true;
  tier: BotTierId;
  iq: number;
  vo2max: number; // Individual bell-curve VO2max (1 decimal place)
  sustainablePaceSec: number; // Derived directly from vo2max via vo2maxToSustainablePaceSec()
  baseSpeedMps: number;
  eliteCruiseSpeedMps: number; // Smart cruise ceiling derived from individual VO2max
  hadBadDay: boolean;
  fatigueResist: number;
  flaws: BotFlawId[];
  skills: BotSkillId[];
  traitSummary: string;

  // Individualized trait magnitudes rolled from IQ
  blowupPct: number; // +0.06..0.25 if early_blowup
  blowupEndM: number; // 700..1500m
  erraticAmp: number; // 0.04..0.15 if erratic_pacing
  erraticFreq: number;
  negativeSplitPct: number; // 0.02..0.04 if negative_split
  pacingNoise: number; // < 0.015 for elite, higher for lower IQ

  // Shared absolute Elite physiology per Bot (100% identical engine to Player)
  stamina: number;
  fatigue: number;
  heartRate: number;
  driftBpm: number;
  zone5DurationSec: number;
  bonked: boolean;
  hydratedTimer: number;
  prevEffortSpeedMps: number;
  collisionSlowTimer: number;
  currentStationIdx: number;
  currentSubTableIdx: number;
  stationCompleted: boolean;
  composureStacks: number;
  missedStations: number;
  aeroZone: AeroZone;

  // Elite / top1Tier 2-phase tactical personality & special role flags
  endgameStyle?: EliteEndgameStyle;
  surgeResponse?: EliteSurgeResponse;
  eliteKickLaunchM?: number; // 4300..4500m for kick_specialist, 4000m for long_drive
  isTop2Challenger: boolean; // True when top2Tier stepped up aggressively into Lead Pack
  isSmallRaceContender: boolean; // True for 1–2 boosted Strong Amateur leaders when top1Tier === 'strong_amateur'
  isGoldenContender: boolean; // True for the 1–2 top Golden Bots matched within <=3s/5km of Player

  // Dynamic pack tactics state (updated at ~6.6 Hz by PackCoordinator)
  initialPack: BotPackId;
  currentPack: BotPackId;
  packRole: BotPackRole;
  droppedFromLeadAtM: number | null;
  packSlotIndex: number; // Assigned slot inside pack formation (0 = front puller)
  firstHalfSplitTimeSec: number | null; // Optional diagnostic split at 2.5km

  // Dynamic psychology, two-way baiting & tactical decision state
  egoSurgeTimer: number;
  egoSurgeBoost: number;
  baitCooldown: number;
  baitedTimer: number;
  baitedTargetSpeedMps: number;
  incidentFlags: number;
  mentalFadeActive: boolean;
  recentPassesCount: number;
  lastCheckedAheadIds: number;
  stationBrakeTimer: number;
  preferredX: number;
  decisionTimer: number;
  laneDecisionCooldown: number;
  desiredSpeedMps: number;
  noiseOffset: number;
}

export interface RemotePlayerData {
  id: string;
  name: string;
  color: number;
  distanceM: number;
  x: number;
  speedMps: number;
  finished: boolean;
  finishTimeSec: number | null;
  updatedAt: number;
}

export interface LeaderboardEntry {
  name: string;
  finishTimeSec: number;
  avgPaceSecPerKm: number;
  isPlayer?: boolean;
  isAI?: boolean;
  isRemote?: boolean;
  tier?: BotTierId;
  iq?: number;
  vo2max?: number;
  isGoldenContender?: boolean;
  traitSummary?: string;
  packSummary?: string;
  personalitySummary?: string;
  specialRoleTag?: string;
  skillSummary?: string;
  incidentSummary?: string;
  timestamp?: number;
}

export type SubTableStatus = 'pending' | 'grabbed' | 'missed_press' | 'skipped';

export interface AidStationPromptState {
  active: boolean;
  stationIndex: number;
  subTableIndex: number; // 0..3
  subTableCount: number; // 4
  subTableStatus: SubTableStatus;
  composurePenaltyStacks: number; // 0..3
  cursorPos: number; // 0 to 1
  sweetStart: number; // 0 to 1
  sweetEnd: number; // 0 to 1
}
