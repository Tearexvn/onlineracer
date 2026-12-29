import { WEATHER_CONFIG, WIND_CONFIG } from '../config/balanceConfig';
import { RACE_DISTANCE_M } from '../constants';
import {
  CompassDirectionId,
  RelativeWindSample,
  WeatherCondition,
  WeatherTypeId,
  WindCondition,
} from '../types';
import { clamp, lerp } from '../utils';

export interface RouteSegment {
  startM: number;
  endM: number;
  headingDeg: number; // 0 = North, 90 = East, 180 = South, 270 = West
}

/**
 * Extensible Compass-Oriented Route System.
 *
 * Stores the 5km course as ordered segments with `getRouteHeadingAt(distanceMeters)`
 * so aerodynamics, AI echelon drafting, and the 2D Minimap all read heading dynamically.
 * Currently initialized as a straight 5km line along 1 of 8 compass bearings; ready for
 * multi-turn / looped courses without rewriting downstream systems.
 */
export class RouteSystem {
  public segments: RouteSegment[] = [{ startM: 0, endM: RACE_DISTANCE_M, headingDeg: 0 }];
  public directionId: CompassDirectionId = 'N';
  public directionShortLabel = 'B';
  public directionFullLabel = 'Bắc';
  public primaryHeadingDeg = 0;

  // Cached unit vector (east, north) for fast straight-route minimap projection
  private dirEast = 0;
  private dirNorth = 1;

  public randomizeHeading(forcedDirectionId?: CompassDirectionId): void {
    const dirs = WIND_CONFIG.directions;
    const spec = forcedDirectionId
      ? (dirs.find((d) => d.id === forcedDirectionId) ?? dirs[0])
      : dirs[Math.floor(Math.random() * dirs.length)];

    this.directionId = spec.id;
    this.directionShortLabel = spec.shortLabel;
    this.directionFullLabel = spec.fullLabel;
    this.primaryHeadingDeg = spec.bearingDeg;

    this.segments = [{ startM: 0, endM: RACE_DISTANCE_M, headingDeg: spec.bearingDeg }];

    const rad = (spec.bearingDeg * Math.PI) / 180;
    this.dirEast = Math.sin(rad);
    this.dirNorth = Math.cos(rad);
  }

  /**
   * Returns compass heading (0..360 deg, 0=North, 90=East, 180=South, 270=West) at `distanceMeters`.
   */
  public getRouteHeadingAt(distanceMeters: number): number {
    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i];
      if (distanceMeters <= seg.endM || i === this.segments.length - 1) {
        return seg.headingDeg;
      }
    }
    return this.primaryHeadingDeg;
  }

  /**
   * Projects `distanceMeters` (0..5000) into normalized map space `[-1, 1]` (x = East, y = North)
   * centered on the route midpoint for `MinimapRenderer`. Zero allocations.
   */
  public getNormalizedPointAt(
    distanceMeters: number,
    out: { x: number; y: number }
  ): { x: number; y: number } {
    const frac = clamp(distanceMeters / RACE_DISTANCE_M, 0, 1);
    const centered = (frac - 0.5) * 1.72; // spans -0.86..+0.86 cleanly inside minimap margin
    out.x = centered * this.dirEast;
    out.y = centered * this.dirNorth;
    return out;
  }

  /**
   * Computes zero-GC relative headwind, crosswind, wake skew ratio, open-air stamina/speed
   * modifiers, and drafting effectiveness at `distanceMeters` for a runner at `runnerSpeedMps`.
   */
  public sampleRelativeWindAt(
    distanceMeters: number,
    wind: WindCondition,
    runnerSpeedMps: number,
    out: RelativeWindSample
  ): RelativeWindSample {
    const routeHeadingDeg = this.getRouteHeadingAt(distanceMeters);
    const deltaRad = ((wind.fromBearingDeg - routeHeadingDeg) * Math.PI) / 180;

    // cos(delta) = +1 pure headwind, -1 pure tailwind
    // sin(delta) = +1 wind blows FROM runner's right TOWARD runner's left -> wake skews LEFT (-X)
    const headFactor = Math.cos(deltaRad);
    const crossFromRightFactor = Math.sin(deltaRad);

    const headwindMps = wind.speedMps * headFactor;
    const crosswindFromRightMps = wind.speedMps * crossFromRightFactor;

    const maxWindMps = WIND_CONFIG.maxSpeedKmh / 3.6;
    const speedFrac = clamp(wind.speedMps / maxWindMps, 0, 1);

    // Wake skew ratio: meters lateral shift per world meter behind runner (-X = left, +X = right)
    const wakeSkewRatio = -crossFromRightFactor * speedFrac * WIND_CONFIG.maxWakeSkewPerWorldM;

    // Open-air wind resistance / assistance
    let openAirStaminaMult = 1.0;
    let openAirSpeedMult = 1.0;
    if (headFactor >= 0) {
      openAirStaminaMult = 1 + headFactor * speedFrac * WIND_CONFIG.headwindMaxStaminaPenalty;
      openAirSpeedMult = 1 - headFactor * speedFrac * WIND_CONFIG.headwindMaxSpeedPenalty;
    } else {
      const tailFactor = -headFactor;
      openAirStaminaMult = 1 - tailFactor * speedFrac * WIND_CONFIG.tailwindMaxStaminaBonus;
      openAirSpeedMult = 1 + tailFactor * speedFrac * WIND_CONFIG.tailwindMaxSpeedBonus;
    }

    // Effective relative airspeed hitting the runner's chest (m/s).
    // When tailwind approaches or exceeds running speed, slipstream benefit fades toward 0!
    const apparentHeadAirMps = runnerSpeedMps + headwindMps;
    const draftEffectiveness = clamp((apparentHeadAirMps - 0.6) / 3.2, 0, 1.35);

    out.routeHeadingDeg = routeHeadingDeg;
    out.headwindMps = headwindMps;
    out.crosswindFromRightMps = crosswindFromRightMps;
    out.wakeSkewRatio = wakeSkewRatio;
    out.openAirStaminaMult = openAirStaminaMult;
    out.openAirSpeedMult = openAirSpeedMult;
    out.draftEffectiveness = draftEffectiveness;
    return out;
  }
}

export function rollWeatherCondition(forcedId?: WeatherTypeId): WeatherCondition {
  const presets = WEATHER_CONFIG.presets;
  const order: WeatherTypeId[] = ['cool_clear', 'harsh_sun', 'humid_muggy', 'light_rain'];
  let chosen = presets.cool_clear;

  if (forcedId && presets[forcedId]) {
    chosen = presets[forcedId];
  } else {
    const r = Math.random();
    let acc = 0;
    for (let i = 0; i < order.length; i++) {
      const p = presets[order[i]];
      acc += p.weight;
      if (r <= acc) {
        chosen = p;
        break;
      }
    }
  }

  const tempC = Math.round(lerp(chosen.tempMinC, chosen.tempMaxC, Math.random()));
  const humidityPct = Math.round(lerp(chosen.humidityMinPct, chosen.humidityMaxPct, Math.random()));

  return {
    id: chosen.id,
    label: chosen.label,
    tempC,
    humidityPct,
    cardiacDriftMult: chosen.cardiacDriftMult,
    staminaBaseMult: chosen.staminaBaseMult,
    dryThroatProbMult: chosen.dryThroatProbMult,
    wetTurnPenaltyMult: chosen.wetTurnPenaltyMult,
    wetAccelCostMult: chosen.wetAccelCostMult,
    skyHex: chosen.skyHex,
    fogHex: chosen.fogHex,
    hemiSkyHex: chosen.hemiSkyHex,
    hemiGroundHex: chosen.hemiGroundHex,
    hemiIntensity: chosen.hemiIntensity,
    sunHex: chosen.sunHex,
    sunIntensity: chosen.sunIntensity,
  };
}

export function rollWindCondition(
  forcedDirId?: CompassDirectionId,
  forcedSpeedKmh?: number
): WindCondition {
  const dirs = WIND_CONFIG.directions;
  const spec = forcedDirId
    ? (dirs.find((d) => d.id === forcedDirId) ?? dirs[0])
    : dirs[Math.floor(Math.random() * dirs.length)];

  const speedKmh =
    forcedSpeedKmh !== undefined
      ? clamp(Math.round(forcedSpeedKmh), WIND_CONFIG.minSpeedKmh, WIND_CONFIG.maxSpeedKmh)
      : Math.round(lerp(WIND_CONFIG.minSpeedKmh, WIND_CONFIG.maxSpeedKmh, Math.random()));

  const intensityLabel = speedKmh <= 10 ? 'Gió nhẹ' : speedKmh <= 17 ? 'Gió vừa' : 'Gió mạnh';

  return {
    fromDirectionId: spec.id,
    fromShortLabel: spec.shortLabel,
    fromFullLabel: spec.fullLabel,
    fromBearingDeg: spec.bearingDeg,
    blowTowardDeg: (spec.bearingDeg + 180) % 360,
    speedKmh,
    speedMps: speedKmh / 3.6,
    intensityLabel,
  };
}

/**
 * Generates a concise 1-line practical race briefing tip combining Weather & Relative Wind.
 */
export function buildBriefingTacticalHint(
  weather: WeatherCondition,
  wind: WindCondition,
  route: RouteSystem
): string {
  const sample: RelativeWindSample = {
    routeHeadingDeg: 0,
    headwindMps: 0,
    crosswindFromRightMps: 0,
    wakeSkewRatio: 0,
    openAirStaminaMult: 1,
    openAirSpeedMult: 1,
    draftEffectiveness: 1,
  };
  route.sampleRelativeWindAt(0, wind, 4.6, sample);

  const weatherHint =
    weather.id === 'harsh_sun'
      ? 'Nắng gắt — đừng bỏ lỡ trạm nước.'
      : weather.id === 'humid_muggy'
        ? 'Oi bức ẩm cao — nhịp tim dễ trôi ở nửa sau.'
        : weather.id === 'light_rain'
          ? 'Mưa nhẹ dịu nhiệt — mặt đường hơi trơn khi đổi làn.'
          : 'Thời tiết mát mẻ — điều kiện lý tưởng để giữ nhịp.';

  if (wind.speedKmh >= 12) {
    const absCross = Math.abs(sample.crosswindFromRightMps);
    const skewSide = sample.wakeSkewRatio < -0.05 ? 'lệch trái' : sample.wakeSkewRatio > 0.05 ? 'lệch phải' : '';
    if (sample.headwindMps >= 2.2) {
      return skewSide
        ? `Gió ngược xéo (${wind.speedKmh} km/h) — ưu tiên núp gió ${skewSide}. ${weatherHint}`
        : `Gió ngược mạnh (${wind.speedKmh} km/h) — ưu tiên núp gió sau tốp. ${weatherHint}`;
    }
    if (sample.headwindMps <= -2.2) {
      return `Gió xuôi thuận lợi (${wind.speedKmh} km/h) — ít lực cản, dễ giữ nhịp đều. ${weatherHint}`;
    }
    if (absCross >= 2.2 && skewSide) {
      return `Gió tạt ngang (${wind.speedKmh} km/h) — vùng núp gió ${skewSide} sau đối thủ. ${weatherHint}`;
    }
  }

  return weatherHint;
}
