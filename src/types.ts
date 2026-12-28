export type CameraMode = 'FPV' | 'TPV';

export type AppScreenState =
  | 'MAIN_MENU'
  | 'CUSTOMIZE'
  | 'MODE_SELECT'
  | 'RACE_SETUP'
  | 'MATCHMAKING'
  | 'RACING'
  | 'FINISHED';

export type RacePhase = 'menu' | 'countdown' | 'racing' | 'finished';

export type RaceMode = 'bot' | 'online';

export type BotTournamentId = 'amateur_race' | 'pro_race';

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

export interface AIRunnerState extends RunnerState {
  isAI: true;
  tier: BotTierId;
  iq: number;
  baseSpeedMps: number;
  fatigueResist: number;
  flaws: BotFlawId[];
  skills: BotSkillId[];
  traitSummary: string;

  // Individualized trait magnitudes rolled from IQ
  blowupPct: number; // +0.08..0.25 if early_blowup
  blowupEndM: number; // 700..1500m
  erraticAmp: number; // 0.04..0.15 if erratic_pacing
  erraticFreq: number;
  negativeSplitPct: number; // 0.02..0.04 if negative_split
  pacingNoise: number; // < 0.015 for elite, higher for lower IQ

  // Shared real physiology per Bot
  stamina: number;
  fatigue: number;
  heartRate: number;
  bonked: boolean;
  hydratedTimer: number;
  handledStations: number;
  missedStations: number;
  aeroZone: AeroZone;

  // Dynamic psychology & tactical decision state
  egoSurgeTimer: number;
  egoSurgeBoost: number;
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
  tier?: BotTierId;
  iq?: number;
  traitSummary?: string;
  timestamp?: number;
}

export interface AidStationPromptState {
  active: boolean;
  stationIndex: number;
  cursorPos: number; // 0 to 1
  sweetStart: number; // 0 to 1
  sweetEnd: number; // 0 to 1
}
