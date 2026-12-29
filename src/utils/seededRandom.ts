/**
 * Deterministic Mulberry32 PRNG for synchronized Quick Match races.
 * Ensures all clients in a room generate identical Weather, Wind, Route heading,
 * 3 Aid Stations, Bot roster, VO2max distribution, and Golden Contenders from `matchSeed`
 * without transmitting Bot data over Firebase.
 */
export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Executes a synchronous initialization function with `Math.random` temporarily bound
 * to a deterministic Mulberry32 stream, always restoring original `Math.random`.
 * Never called inside per-frame `update()` loops; zero impact on single-player offline mode.
 */
export function withSeededMathRandom<T>(seed: number, fn: () => T): T {
  const originalRandom = Math.random;
  Math.random = createSeededRng(seed);
  try {
    return fn();
  } finally {
    Math.random = originalRandom;
  }
}

export function generateMatchSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff) + 1;
}
