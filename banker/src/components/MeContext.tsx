'use client';

import { createContext, useContext } from 'react';
import type { MeResponse } from '@/lib/api-types';

/** Данные о банке и игре из шапки: страницы берут их отсюда и не запрашивают заново. */
export const MeContext = createContext<MeResponse | null>(null);

export function useMe(): MeResponse | null {
  return useContext(MeContext);
}
