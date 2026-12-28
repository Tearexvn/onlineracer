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

// Aid station interactive capture window in race meters relative to station center
export const AID_ZONE_START_OFFSET = -45;
export const AID_ZONE_END_OFFSET = 35;

// Real-world running speeds (m/s)
// 6:30/km = 2.56 m/s (easy jog) | 4:30/km = 3.70 m/s (steady) | 3:05/km = 5.40 m/s (all-out sprint)
export const MIN_SPEED_MPS = 2.55; // ~6:32 /km
export const RECOVERY_SPEED_MPS = 3.25; // ~5:07 /km (stamina recovers below this)
export const THRESHOLD_SPEED_MPS = 3.85; // ~4:20 /km (sustainable steady threshold)
export const MAX_BASE_SPEED_MPS = 5.35; // ~3:07 /km (full sprint when fresh)
export const INITIAL_TARGET_SPEED_MPS = 3.75; // ~4:26 /km starting cruise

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
export const AERO_DRAG_STAMINA_MULT = 1.09; // +9% stamina drain (within 8–10%)
export const AERO_STATE_DEBOUNCE_S = 0.3; // 0.30s smoothing/debounce
// Ultra-subtle wake visibility (realistic air shimmer, barely visible unless looking closely)
export const AERO_MIN_OPACITY = 0.02;
export const AERO_MAX_OPACITY = 0.055;

