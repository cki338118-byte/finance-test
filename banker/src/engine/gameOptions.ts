/** Параметры игры, которыми управляет преподаватель (включить/выключить). */
export interface GameOptions {
  /** Случайные дефолты заёмщиков при закрытии дня (по умолчанию выключены: дефолты запускает только преподаватель). */
  randomDefaults: boolean;
  /** Автоматическая внеплановая проверка регулятора при закрытии дня. */
  autoInspection: boolean;
  /** Показывать ли рейтинг игрокам. */
  showRating: boolean;
  /** Страхование вкладов населения: массовое снятие не касается вкладов населения (по умолчанию выключено). */
  depositInsurance: boolean;
}

const KEYS = ['randomDefaults', 'autoInspection', 'showRating', 'depositInsurance'] as const;

export function defaultOptions(): GameOptions {
  return { randomDefaults: false, autoInspection: true, showRating: true, depositInsurance: false };
}

/** Накладывает изменения: берутся только известные ключи со значениями true/false, всё остальное игнорируется. */
export function mergeOptions(base: GameOptions, patch: unknown): GameOptions {
  const out: GameOptions = { ...base };
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) return out;
  for (const k of KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
    const v = (patch as Record<string, unknown>)[k];
    if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}
