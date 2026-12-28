import { BotTierId, BotTournamentId, GearSlotKey } from '../types';

export interface BotTournamentSpec {
  id: BotTournamentId;
  name: string;
  botCountLabel: string;
  minBots: number;
  maxBots: number;
  description: string;
  tierWeights: Record<BotTierId, number>;
}

export interface BotTierSpec {
  id: BotTierId;
  label: string;
  shortLabel: string;
  paceLabel: string;
  minSpeedMps: number;
  maxSpeedMps: number;
  fatigueResist: number;
  iqMin: number;
  iqMax: number;
  badgeClass: string;
}

export interface GearItemSpec {
  id: string;
  name: string;
  locked: boolean;
  badge?: string;
}

export interface GearCategorySpec {
  slot: GearSlotKey;
  label: string;
  items: GearItemSpec[];
}

export interface BodyTypeSpec {
  id: string;
  name: string;
  locked: boolean;
  badge?: string;
}

export interface DistanceSpec {
  id: string;
  distanceKm: number;
  name: string;
  subtitle: string;
  locked: boolean;
  badge?: string;
}

export interface EventSpec {
  id: string;
  name: string;
  subtitle: string;
  locked: boolean;
  badge?: string;
}

export const BOT_TOURNAMENTS: Record<BotTournamentId, BotTournamentSpec> = {
  amateur_race: {
    id: 'amateur_race',
    name: 'Giải đấu Phong trào',
    botCountLabel: '25–30 Bot',
    minBots: 25,
    maxBots: 30,
    description: 'Đông vui, đa dạng trình độ từ Newbie đến Elite',
    tierWeights: {
      newbie: 0.25,
      amateur: 0.4,
      strong_amateur: 0.23,
      semi_pro: 0.1,
      elite: 0.02,
    },
  },
  pro_race: {
    id: 'pro_race',
    name: 'Giải đấu Chuyên nghiệp',
    botCountLabel: '15 Bot',
    minBots: 15,
    maxBots: 15,
    description: '100% Bán chuyên & Chuyên nghiệp, cạnh tranh khốc liệt',
    tierWeights: {
      newbie: 0,
      amateur: 0,
      strong_amateur: 0,
      semi_pro: 0.6,
      elite: 0.4,
    },
  },
};

// All 5 Bot tiers share uniform base fatigueResist = 1.0 (identical to Player — no hidden stamina buffs!)
export const BOT_TIERS: Record<BotTierId, BotTierSpec> = {
  newbie: {
    id: 'newbie',
    label: 'Newbie',
    shortLabel: 'Newbie',
    paceLabel: '6:30 – 7:30 /km',
    minSpeedMps: 1000 / 450, // 7:30 /km (~2.22 m/s)
    maxSpeedMps: 1000 / 390, // 6:30 /km (~2.56 m/s)
    fatigueResist: 1.0,
    iqMin: 15,
    iqMax: 55,
    badgeClass: 'bg-slate-200 text-slate-700 border-slate-400',
  },
  amateur: {
    id: 'amateur',
    label: 'Phong trào',
    shortLabel: 'Phong trào',
    paceLabel: '5:30 – 6:25 /km',
    minSpeedMps: 1000 / 385, // 6:25 /km (~2.60 m/s)
    maxSpeedMps: 1000 / 330, // 5:30 /km (~3.03 m/s)
    fatigueResist: 1.0,
    iqMin: 30,
    iqMax: 70,
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-400',
  },
  strong_amateur: {
    id: 'strong_amateur',
    label: 'Phong trào mạnh',
    shortLabel: 'PT Mạnh',
    paceLabel: '4:30 – 5:25 /km',
    minSpeedMps: 1000 / 325, // 5:25 /km (~3.08 m/s)
    maxSpeedMps: 1000 / 270, // 4:30 /km (~3.70 m/s)
    fatigueResist: 1.0,
    iqMin: 45,
    iqMax: 85,
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-400',
  },
  semi_pro: {
    id: 'semi_pro',
    label: 'Bán chuyên',
    shortLabel: 'Bán chuyên',
    paceLabel: '3:50 – 4:25 /km',
    minSpeedMps: 1000 / 265, // 4:25 /km (~3.77 m/s)
    maxSpeedMps: 1000 / 230, // 3:50 /km (~4.35 m/s)
    fatigueResist: 1.0,
    iqMin: 75,
    iqMax: 95,
    badgeClass: 'bg-orange-100 text-orange-800 border-orange-400',
  },
  elite: {
    id: 'elite',
    label: 'Elite',
    shortLabel: 'Elite',
    paceLabel: '3:00 – 3:45 /km',
    minSpeedMps: 1000 / 225, // 3:45 /km (~4.44 m/s)
    maxSpeedMps: 1000 / 180, // 3:00 /km (~5.56 m/s)
    fatigueResist: 1.0,
    iqMin: 88,
    iqMax: 100,
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-500',
  },
};

export const GEAR_CATEGORIES: GearCategorySpec[] = [
  {
    slot: 'headId',
    label: 'Phụ kiện / Đầu',
    items: [
      { id: 'head_basic', name: 'Không / Cơ bản', locked: false },
      { id: 'head_cap', name: 'Mũ chạy siêu nhẹ', locked: true, badge: 'Sắp mở' },
      { id: 'head_glasses', name: 'Kính thể thao khí động', locked: true, badge: 'Sắp mở' },
    ],
  },
  {
    slot: 'topId',
    label: 'Áo chạy',
    items: [
      { id: 'top_basic', name: 'Áo Singlet cơ bản', locked: false },
      { id: 'top_pro', name: 'Áo Singlet thoáng khí', locked: true, badge: 'Sắp mở' },
      { id: 'top_aero', name: 'Áo thi đấu Elite', locked: true, badge: 'Sắp mở' },
    ],
  },
  {
    slot: 'bottomId',
    label: 'Quần chạy',
    items: [
      { id: 'bottom_basic', name: 'Quần Short cơ bản', locked: false },
      { id: 'bottom_split', name: 'Quần Split Short 2"', locked: true, badge: 'Sắp mở' },
      { id: 'bottom_tight', name: 'Quần Half-Tight bó cơ', locked: true, badge: 'Sắp mở' },
    ],
  },
  {
    slot: 'shoesId',
    label: 'Giày chạy',
    items: [
      { id: 'shoes_basic', name: 'Giày chạy cơ bản', locked: false },
      { id: 'shoes_tempo', name: 'Giày Tempo đệm êm', locked: true, badge: 'Sắp mở' },
      { id: 'shoes_carbon', name: 'Giày đua Carbon Plate', locked: true, badge: 'Sắp mở' },
    ],
  },
];

export const BODY_TYPES: BodyTypeSpec[] = [
  { id: 'standard', name: 'Tiêu chuẩn', locked: false },
  { id: 'lean', name: 'Thanh mảnh', locked: true, badge: 'Sắp mở' },
  { id: 'athletic', name: 'Cân đối', locked: true, badge: 'Sắp mở' },
  { id: 'muscular', name: 'Đô con', locked: true, badge: 'Sắp mở' },
];

export const DISTANCES: DistanceSpec[] = [
  {
    id: 'dist_5k',
    distanceKm: 5,
    name: '5km',
    subtitle: 'Road Race chuẩn tốc độ',
    locked: false,
  },
  {
    id: 'dist_10k',
    distanceKm: 10,
    name: '10km',
    subtitle: 'Sức bền tốc độ',
    locked: true,
    badge: 'Sắp mở',
  },
  {
    id: 'dist_21k',
    distanceKm: 21,
    name: '21km',
    subtitle: 'Half Marathon',
    locked: true,
    badge: 'Sắp mở',
  },
  {
    id: 'dist_42k',
    distanceKm: 42,
    name: '42km',
    subtitle: 'Full Marathon',
    locked: true,
    badge: 'Sắp mở',
  },
];

export const EVENTS: EventSpec[] = [
  {
    id: 'free_run',
    name: 'Tự do',
    subtitle: 'Đường chạy tiêu chuẩn không giới hạn',
    locked: false,
  },
  {
    id: 'city_street',
    name: 'Giải Đường Phố',
    subtitle: 'Cung đường trung tâm đông khán giả',
    locked: true,
    badge: 'Sắp mở',
  },
  {
    id: 'night_run',
    name: 'Giải Đêm',
    subtitle: 'Đường đua buổi tối & ánh đèn đường',
    locked: true,
    badge: 'Sắp mở',
  },
  {
    id: 'summer_cup',
    name: 'Giải Mùa Hè',
    subtitle: 'Nhiệt độ cao — chiến thuật tiếp nước khắt khe',
    locked: true,
    badge: 'Sắp mở',
  },
];

export const DEFAULT_RUNNER_PROFILE = {
  name: 'Runner VN',
  bodyTypeId: 'standard',
  gear: {
    headId: 'head_basic',
    topId: 'top_basic',
    bottomId: 'bottom_basic',
    shoesId: 'shoes_basic',
  },
};

export const DEFAULT_RACE_CONFIG = {
  mode: 'bot' as const,
  tournamentId: 'amateur_race' as const,
  roomId: 'race-5k-open',
  distanceKm: 5,
  eventId: 'free_run',
};
