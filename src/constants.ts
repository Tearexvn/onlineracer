import {
  BALANCE_CONFIG,
  ELITE_SUSTAINABLE_SPEED_MPS,
  MAX_SPRINT_SPEED_MPS,
  MIN_JOG_SPEED_MPS,
  RECOVERY_PACE_SPEED_MPS,
} from './config/balanceConfig';

export const RACE_DISTANCE_M = 5000;

/**
 * Time compression: 5.0x
 * A 20:00 (4:00/km) 5K race takes 4.0 minutes of real-time gameplay.
 * A 16:40 (3:20/km) 5K race takes 3.33 minutes.
 * A 25:00 (5:00/km) 5K race takes 5.0 minutes.
 */
export const TIME_SCALE = 5.0;

/**
 * World Z-units per race meter.
 * Keeps visual running speed realistic (~5.8 world m/s at 4:00/km) while
 * 500m markers pass every ~24s of real gameplay.
 */
export const WORLD_Z_PER_METER = 0.28;

export const TRACK_WIDTH = 10.8; // meters wide (-5.4 to +5.4)
export const RUNNER_MAX_X = 4.65;
export const AID_LANE_MIN_X = 2.0; // Right lane for aid stations

export const AID_STATION_DISTANCES = [1500, 3000, 4200] as const;
export const AID_WARNING_DISTANCE = 200; // meters before station

// 4 separate sub-tables per aid station (~36 race meters apart = ~1.5-2.2s between tables)
export const AID_SUB_TABLE_OFFSETS_M = [-36, 0, 36, 72] as const;
export const AID_SUB_TABLE_START_OFFSET = -17; // capture window starts 17m before table center
export const AID_SUB_TABLE_END_OFFSET = 11; // capture window ends 11m after table center
export const AID_BASE_SWEET_HALF_WIDTH = 0.108; // ~25% narrower than old 0.145 base window
export const AID_COMPOSURE_SHRINK_PER_STACK = 0.25; // ~25% narrower per missed press
export const AID_COMPOSURE_MIN_SCALE = 0.42; // never shrinks below 42% of base width

// Real-world running speeds (m/s) — derived from shared Elite ceiling in BALANCE_CONFIG
// 6:32/km = 2.55 m/s | 4:45/km = 3.51 m/s (recovery) | 3:20/km = 5.00 m/s (Elite sustainable) | 2:57/km = 5.65 m/s (max kick)
export const MIN_SPEED_MPS = MIN_JOG_SPEED_MPS; // ~6:32 /km
export const RECOVERY_SPEED_MPS = RECOVERY_PACE_SPEED_MPS; // ~4:45 /km (stamina recovers below this)
export const THRESHOLD_SPEED_MPS = ELITE_SUSTAINABLE_SPEED_MPS; // ~3:20 /km (shared Elite sustainable threshold)
export const MAX_BASE_SPEED_MPS = MAX_SPRINT_SPEED_MPS; // ~2:57 /km (full sprint when fresh)
export const INITIAL_TARGET_SPEED_MPS = 3.92; // ~4:15 /km comfortable Zone 3 starting cruise

// Collision parameters (in world units & race meters)
export const COLLISION_RADIUS_X = 0.62;
export const COLLISION_RADIUS_M = 2.6; // ~0.73 world Z units
export const COLLISION_SLOW_DURATION = 0.7; // seconds of real time
export const COLLISION_SLOW_FACTOR = 0.84;

// Hydrated buff after successful water grab
export const HYDRATED_DURATION_REAL_S = 18.0; // 18 seconds real time
export const HYDRATED_STAMINA_RESTORE = 30.0; // +30% stamina immediately
export const HYDRATED_FATIGUE_MULTIPLIER = 0.52; // 48% slower fatigue build

// Target field size (1 player + AI + online peers)
export const TARGET_TOTAL_RUNNERS = 15;

// Aerodynamics (Slipstream / Wake) parameters
export const AERO_MIN_SPEED_MPS = 1000 / 300; // 3.333 m/s (Pace faster than 5:00 /km)
export const AERO_MIN_LENGTH_WORLD = 2.5; // meters behind runner at threshold
export const AERO_MAX_LENGTH_WORLD = 7.6; // meters behind runner at max sprint
export const AERO_MIN_DZ_WORLD = 0.62; // starts right behind collision cylinder
export const AERO_DRAFT_END_RATIO = 0.65; // 0..0.65*L inner pocket, 0.65..1.0*L turbulent tail
export const AERO_SHOULDER_X = 0.27; // half-width at shoulders
export const AERO_FLARE_X = 0.52; // outward V-flare by tail end (u = 1)
export const AERO_RIBBON_BAND_HALF = 0.22; // half-width of side-wash band along each V-wing

export const AERO_DRAFT_STAMINA_MULT = 0.82; // -18% stamina drain (within 15–20%)
export const AERO_DRAG_STAMINA_MULT = 1 + 0.11 * BALANCE_CONFIG.turbulencePenaltyMult; // scaled by BALANCE_CONFIG (~1.19x)
export const AERO_STATE_DEBOUNCE_S = 0.3; // 0.30s smoothing/debounce
// Ultra-faint wake visibility (only faintly perceptible when tucked close behind a runner)
export const AERO_MIN_OPACITY = 0.008;
export const AERO_MAX_OPACITY = 0.022;

