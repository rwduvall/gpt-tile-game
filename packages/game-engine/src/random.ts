export type RandomSource = () => number;
export type ShuffleFunction<T> = (
  items: readonly T[],
  random: RandomSource,
) => T[];

/** Fisher–Yates shuffle driven only by the injected random source. */
export function fisherYatesShuffle<T>(
  items: readonly T[],
  random: RandomSource,
): T[] {
  const shuffled = [...items];

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const sample = random();
    if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
      throw new RangeError(
        'Random source must return a finite value in [0, 1).',
      );
    }
    const swapIndex = Math.floor(sample * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [
      shuffled[swapIndex],
      shuffled[index],
    ];
  }

  return shuffled;
}

export function chooseIndex(length: number, random: RandomSource): number {
  if (!Number.isInteger(length) || length < 1) {
    throw new RangeError('Length must be a positive integer.');
  }

  const sample = random();
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
    throw new RangeError('Random source must return a finite value in [0, 1).');
  }

  return Math.floor(sample * length);
}
