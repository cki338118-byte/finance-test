/**
 * Детерминированный генератор: результат зависит только от зерна игры, дня и ключа (например, id банка),
 * поэтому случайные дефолты и проверки воспроизводимы.
 */
function hash32(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Число в диапазоне [0, 1). */
export function rand01(seed: number, day: number, key: string): number {
  let a = hash32(`${seed}:${day}:${key}`) + 0x6d2b79f5;
  a = Math.imul(a ^ (a >>> 15), a | 1);
  a ^= a + Math.imul(a ^ (a >>> 7), a | 61);
  return ((a ^ (a >>> 14)) >>> 0) / 4294967296; // float-ok: вероятность, не деньги
}
