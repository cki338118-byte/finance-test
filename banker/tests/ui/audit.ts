import { expect } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Page = any;

/**
 * Общие проверки страниц для тестов доступности, языка и адаптивности (страницы игрока и страницы преподавателя).
 * Внутри браузера работают функции `pageAudit` (они сериализуются, поэтому самодостаточны); `auditPage` и `auditKeyboard`
 * вызывают их и сравнивают результат с ожиданиями.
 */
/** Проверки внутри страницы (функции сериализуются и выполняются в браузере, поэтому самодостаточны). */
export const pageAudit = {
  overflow: () => document.documentElement.scrollWidth - document.documentElement.clientWidth,

  unnamed: () => {
    const visible = (el: Element) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    // текст элемента без скрытых от программ чтения частей (значки с aria-hidden имени не дают)
    const textOf = (n: Node): string => (n.nodeType === 3 ? n.textContent ?? '' : n.nodeType === 1 && (n as Element).getAttribute('aria-hidden') !== 'true' ? [...n.childNodes].map(textOf).join('') : '');
    const nameOf = (el: HTMLElement & { labels?: NodeListOf<HTMLLabelElement> }): string => {
      const al = el.getAttribute('aria-label'); if (al && al.trim()) return al.trim();
      const lb = el.getAttribute('aria-labelledby');
      if (lb) { const t = lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim(); if (t) return t; }
      if (el.labels && el.labels.length) { const t = [...el.labels].map((l) => textOf(l)).join(' ').trim(); if (t) return t; }
      if (el.tagName === 'BUTTON' || el.tagName === 'A' || el.getAttribute('role') === 'tab') { const t = textOf(el).trim(); if (t) return t; }
      return el.getAttribute('title') ?? '';
    };
    const bad: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]), select, textarea, [role=tab]')) {
      if (visible(el) && !/\p{L}/u.test(nameOf(el))) bad.push(el.outerHTML.slice(0, 160)); // имя — это слова, а не одна цифра или значок
    }
    return bad;
  },

  structure: () => ({ h1: document.querySelectorAll('h1').length, main: document.querySelectorAll('main').length, lang: document.documentElement.lang }),

  contrast: () => {
    type C = { r: number; g: number; b: number; a: number };
    const parse = (c: string): C | null => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }; };
    const over = (t: C, b: C): C => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
    const lum = (c: C) => { const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const bgOf = (el: Element): C => {
      const chain: Element[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) chain.push(e);
      let bg: C = { r: 255, g: 255, b: 255, a: 1 };
      for (const e of chain.reverse()) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) bg = over(c, bg); }
      return bg;
    };
    const opacityOf = (el: Element) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
    const fails: { text: string; ratio: number; fg: string; bg: string }[] = [];
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      if (el instanceof SVGElement || el.closest('svg, [aria-hidden="true"], :disabled, next-route-announcer')) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0);
      if (!own.length) continue;
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden') continue;
      const fg0 = parse(cs.color); if (!fg0) continue;
      fg0.a *= opacityOf(el);
      const bg = bgOf(el);
      const fg = over(fg0, bg);
      const ratio = (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
      const size = parseFloat(cs.fontSize); const weight = Number(cs.fontWeight);
      const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
      if (ratio < need) fails.push({ text: (own[0].textContent ?? '').trim().slice(0, 50), ratio: Math.round(ratio * 100) / 100, fg: cs.color, bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})` });
    }
    return fails;
  },

  text: () => document.body.innerText,
};

export interface AuditOptions {
  /** Страница, где допустимы английские сокращения без пояснения (справка «Как это считается»). */
  allowAbbr?: boolean;
}

/** Прокрутка вбок, имена у элементов, один h1 и один main, язык, контраст, «undefined/NaN/null», сокращения только в скобках. */
export async function auditPage(page: Page, opts: AuditOptions = {}): Promise<void> {
  expect(await page.evaluate(pageAudit.overflow), 'горизонтальная прокрутка').toBeLessThanOrEqual(0);
  expect(await page.evaluate(pageAudit.unnamed), 'элементы без имени').toEqual([]);
  const structure = await page.evaluate(pageAudit.structure);
  expect(structure).toEqual({ h1: 1, main: 1, lang: 'ru' });
  expect(await page.evaluate(pageAudit.contrast), 'контраст').toEqual([]);

  const text: string = await page.evaluate(pageAudit.text);
  expect(text).not.toMatch(/\b(undefined|NaN|null)\b|\[object Object\]/);
  if (!opts.allowAbbr) {
    for (const m of text.matchAll(/\b(CAR|LCR|NSFR|NIM|ROA|ROE|HQLA)\b/g)) {
      const around = text.slice(Math.max(0, (m.index ?? 0) - 1), (m.index ?? 0) + m[0].length + 1);
      expect(around, `«${m[0]}» без пояснения: …${text.slice(Math.max(0, (m.index ?? 0) - 40), (m.index ?? 0) + 20)}…`).toBe(`(${m[0]})`);
    }
  }
}

/** С клавиатуры: каждый видимый элемент достижим по Tab и у него виден фокус. */
export async function auditKeyboard(page: Page): Promise<void> {
  const interactive = () => page.evaluate(() => {
    const visible = (el: Element) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    document.querySelectorAll('[data-tab-seen]').forEach((e) => e.removeAttribute('data-tab-seen'));
    return [...document.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]):not([type=radio]), select, textarea, summary')]
      .filter((el) => visible(el) && !(el as HTMLButtonElement).disabled && el.tabIndex >= 0).length;
  });
  const expected: number = await interactive();
  expect(expected).toBeGreaterThan(0);
  const weak: string[] = [];
  for (let i = 0; i < expected + 25; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      el.setAttribute('data-tab-seen', '1');
      const cs = getComputedStyle(el);
      const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2) || cs.boxShadow !== 'none';
      return { ring, html: el.outerHTML.slice(0, 120) };
    });
    if (info && !info.ring) weak.push(info.html);
  }
  expect(weak, 'элементы без видимого фокуса').toEqual([]);
  const missed: string[] = await page.evaluate(() => {
    const visible = (el: Element) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    return [...document.querySelectorAll<HTMLElement>('button, a[href], input:not([type=hidden]):not([type=radio]), select, textarea, summary')]
      .filter((el) => visible(el) && !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && !el.hasAttribute('data-tab-seen'))
      .map((el) => el.outerHTML.slice(0, 120));
  });
  expect(missed, 'элементы, до которых не добраться по Tab').toEqual([]);
}
