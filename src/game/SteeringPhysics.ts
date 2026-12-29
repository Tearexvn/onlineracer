import { RUNNER_MAX_X } from '../constants';
import { RunnerState } from '../types';
import { clamp } from '../utils';

/**
 * Shared Lateral Steering Physics used identically by Player and all AI Bots.
 *
 * Calibrated for TRACK_WIDTH = 10.8m (lane width = 2.7m):
 * - MAX_LATERAL_SPEED = 2.45 m/s
 * - LATERAL_ACCEL = 7.2 m/s² (~0.34s ramp up)
 * - LATERAL_DAMPING = 7.5 /s (smooth planted deceleration)
 * => Full 1-lane shift (2.7m) takes ~1.27 seconds (right inside 1.0–1.5s).
 *
 * Forward Speed Tradeoff:
 * - While steering hard, forward speed dips by up to 5.2% (within 4–6%),
 *   while Stamina, Fatigue, and Heart Rate continue to compute from `effortSpeed`
 *   (the pre-turn effort speed).
 */
export const MAX_LATERAL_SPEED = 2.45;
export const LATERAL_ACCEL = 7.2;
export const LATERAL_DAMPING = 7.5;
export const TURN_FORWARD_PENALTY_MAX = 0.052; // 5.2% max forward dip when steering hard
export const BOT_LANE_DEADZONE = 0.18;

export interface SteeringOutcome {
  turnIntensity: number; // 0..1
  forwardSpeedFactor: number; // 0.948..1.0
  leanAngleRad: number; // subtle visual body roll
}

/**
 * Applies weighted lateral acceleration, inertia damping, clamping, and turn speed factor.
 * `desiredInput` is in [-1, 1] (-1 = left, +1 = right, 0 = coast/damp to straight).
 */
export function applyLateralSteering(
  runner: RunnerState,
  desiredInput: number,
  realDt: number,
  wetTurnPenaltyMult = 1.0
): SteeringOutcome {
  const input = clamp(desiredInput, -1, 1);
  // Wet road (light_rain) slightly softens lateral grip and increases turn drag (~1.08–1.12x)
  const effectiveAccel = LATERAL_ACCEL / Math.max(1.0, wetTurnPenaltyMult);

  if (Math.abs(input) > 0.01) {
    // Accelerate smoothly toward desired lateral velocity
    const targetVel = input * MAX_LATERAL_SPEED;
    const diff = targetVel - runner.lateralVelocity;
    const maxStep = effectiveAccel * realDt;
    if (Math.abs(diff) <= maxStep) {
      runner.lateralVelocity = targetVel;
    } else {
      runner.lateralVelocity += Math.sign(diff) * maxStep;
    }
  } else {
    // Smooth exponential damping when releasing steer input
    const decay = Math.exp(-LATERAL_DAMPING * realDt);
    runner.lateralVelocity *= decay;
    if (Math.abs(runner.lateralVelocity) < 0.015) {
      runner.lateralVelocity = 0;
    }
  }

  runner.lateralVelocity = clamp(runner.lateralVelocity, -MAX_LATERAL_SPEED, MAX_LATERAL_SPEED);

  const nextX = runner.x + runner.lateralVelocity * realDt;
  if (nextX <= -RUNNER_MAX_X) {
    runner.x = -RUNNER_MAX_X;
    if (runner.lateralVelocity < 0) runner.lateralVelocity = 0;
  } else if (nextX >= RUNNER_MAX_X) {
    runner.x = RUNNER_MAX_X;
    if (runner.lateralVelocity > 0) runner.lateralVelocity = 0;
  } else {
    runner.x = nextX;
  }

  const turnIntensity = clamp(Math.abs(runner.lateralVelocity) / MAX_LATERAL_SPEED, 0, 1);
  const forwardSpeedFactor = 1 - turnIntensity * TURN_FORWARD_PENALTY_MAX * wetTurnPenaltyMult;
  // Subtle lean into the turn (max ~6° on 3D avatar)
  const leanAngleRad = -(runner.lateralVelocity / MAX_LATERAL_SPEED) * 0.105;

  return {
    turnIntensity,
    forwardSpeedFactor,
    leanAngleRad,
  };
}

/**
 * Converts a Bot's target X position into a smooth desired steering input in [-1, 1]
 * with deadzone to eliminate jitter.
 */
export function computeBotSteerInput(currentX: number, targetX: number): number {
  const dx = targetX - currentX;
  if (Math.abs(dx) <= BOT_LANE_DEADZONE) return 0;
  return clamp(dx / 0.85, -1, 1);
}
