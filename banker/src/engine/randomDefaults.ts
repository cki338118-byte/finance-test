import { rand01 } from './rng';
import type { Day, GameContext } from './types';

/**
 * Какие заёмщики объявляют дефолт в день `day`, если включён параметр игры «случайные дефолты».
 * Вероятность в день = вероятность за месяц по рейтингу / дней в месяце; результат зависит только от зерна игры,
 * дня и заёмщика, поэтому воспроизводим. Заёмщики из `already` (уже упавшие) пропускаются. Порядок — как в каталоге.
 */
export function pickRandomDefaults(ctx: GameContext, day: Day, already: ReadonlySet<string>): string[] {
  const perDay = (rating: 'A' | 'B' | 'C' | 'D') => ctx.config.pdPerMonth[rating].div(ctx.config.daysInMonth).toNumber(); // float-ok: вероятность, не деньги
  return ctx.borrowers
    .filter((b) => !already.has(b.id) && rand01(ctx.seed, day, `default:${b.id}`) < perDay(b.rating))
    .map((b) => b.id);
}
