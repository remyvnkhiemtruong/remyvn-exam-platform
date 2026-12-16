import { createHash, randomBytes } from 'node:crypto';

/**
 * Generates a short human-readable seed code (e.g. "SEED-4F9A2C").
 */
export function generateReadableSeed(): string {
  return `SEED-${randomBytes(3).toString('hex').toUpperCase()}`;
}

/**
 * Deterministic mulberry32 PRNG seeded from SHA-256(seed).
 * Returns a function yielding floats in [0, 1).
 */
export function createSeededRng(seed: string): () => number {
  const hash = createHash('sha256').update(seed).digest();
  let a = hash.readUInt32BE(0) >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic Fisher-Yates shuffle using the supplied RNG.
 */
export function seededShuffle<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}
