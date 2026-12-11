import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

/** Документы не должны врать: ссылки и картинки живые, переменные описаны, заготовок нет, секретов в репозитории нет. */
const BANKER = resolve(__dirname, '..');
const ROOT = resolve(BANKER, '..');
const DOCS = join(ROOT, 'docs');
const FILES = [join(BANKER, 'README.md'), ...readdirSync(DOCS).filter((f) => f.endsWith('.md')).map((f) => join(DOCS, f))];
const read = (p: string) => readFileSync(p, 'utf8');
const rel = (p: string) => p.replace(`${ROOT}/`, '');

describe('документация', () => {
  test('нужные документы на месте', () => {
    for (const f of ['teacher-guide.md', 'deploy.md', 'architecture.md']) expect(existsSync(join(DOCS, f)), `docs/${f}`).toBe(true);
    expect(FILES.length).toBeGreaterThanOrEqual(4);
  });

  test.each(FILES.map((f) => [rel(f), f]))('%s: каждая относительная ссылка и картинка указывает на существующий файл', (_name, file) => {
    const text = read(file);
    const links = [...text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((l) => !/^(https?:|mailto:|#)/.test(l));
    for (const link of links) {
      const target = resolve(dirname(file), decodeURI(link.split('#')[0].split('?')[0]));
      expect(existsSync(target), `${rel(file)} → ${link}`).toBe(true);
    }
  });

  test('в документах нет заготовок «TODO», «TBD», «<заполнить>»', () => {
    for (const f of FILES) {
      expect(read(f), rel(f)).not.toMatch(/\b(?:TODO|TBD|FIXME)\b/i);
      expect(read(f), rel(f)).not.toMatch(/<заполнить>|\bXXX\b/);
    }
  });

  test('каждая переменная из .env.example описана в инструкции по развёртыванию (тестовая — в описании устройства проекта)', () => {
    const vars = [...read(join(BANKER, '.env.example')).matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]);
    expect(vars).toEqual(expect.arrayContaining(['DATABASE_URL', 'SESSION_SECRET', 'ADMIN_PASSWORD', 'TEST_DATABASE_URL']));
    const deploy = read(join(DOCS, 'deploy.md'));
    const arch = read(join(DOCS, 'architecture.md'));
    for (const v of vars) expect(v === 'TEST_DATABASE_URL' ? arch : deploy, v).toContain(v);
  });

  test('структура инструкций: у каждого документа есть обязательные разделы', () => {
    const heads = (f: string) => [...read(join(DOCS, f)).matchAll(/^#{1,3} (.+)$/gm)].map((m) => m[1]);
    const need: Record<string, string[]> = {
      'teacher-guide.md': ['Перед занятием', 'Во время занятия', 'После занятия', 'Демо-игра', 'Если что-то пошло не так'],
      'deploy.md': ['Что понадобится', 'Шаг 1', 'Шаг 2', 'Шаг 3', 'Обновление', 'Типичные ошибки', 'Безопасность'],
      'architecture.md': ['Слои', 'Деньги', 'Как запускать тесты', 'Как добавить'],
    };
    for (const [file, parts] of Object.entries(need)) for (const part of parts) expect(heads(file).some((h) => h.includes(part)), `${file}: «${part}»`).toBe(true);
  });

  test('инструкция по развёртыванию называет все нужные команды и настройки', () => {
    const deploy = read(join(DOCS, 'deploy.md'));
    for (const must of ['npm run db:init', 'npm run check:deploy', 'Root Directory', '`banker`', '6543', 'Transaction pooler', '/api/health', 'openssl rand', 'Environment Variables', 'schema.sql']) expect(deploy, must).toContain(must);
  });

  test('руководство преподавателя ссылается на скриншоты страниц и называет все страницы панели', () => {
    const guide = read(join(DOCS, 'teacher-guide.md'));
    expect([...guide.matchAll(/screenshots\/admin-[^)\s]+\.png/g)].length).toBeGreaterThanOrEqual(4);
    for (const must of ['/admin/login', 'Создать демо-игру', 'Следующий день', 'Перейти к дню', 'Проверить баланс', 'Закрыть раунд', 'Зайти в банк', 'Сменить пароль', 'события', 'Журнал']) expect(guide.toLowerCase(), must).toContain(must.toLowerCase());
  });

  test('в репозитории нет файлов .env (кроме .env.example) и нет настоящих секретов в тексте проекта', () => {
    const tracked = execSync('git ls-files', { cwd: ROOT, encoding: 'utf8', maxBuffer: 50_000_000 }).split('\n').filter(Boolean);
    expect(tracked.filter((f) => /(^|\/)\.env/.test(f) && !f.endsWith('.env.example'))).toEqual([]);
    const textual = tracked.filter((f) => /\.(md|ts|tsx|json|sql|sh|example|css|yml|yaml)$/.test(f) && !f.startsWith('banker/tests/') && !f.includes('package-lock'));
    const placeholder = /^(PASSWORD|ПАРОЛЬ|пароль|пароль-базы|ваш-пароль|<[^>]+>|\[[^\]]+\]|\*+|x{2,}|\$\{?\w+\}?|\{[^}]+\})$/i;
    const found: string[] = [];
    for (const f of textual) {
      const text = read(join(ROOT, f));
      for (const m of text.matchAll(/postgres(?:ql)?:\/\/([^\s:@/]+):([^\s@/]+)@/g)) if (!placeholder.test(m[2])) found.push(`${f}: ${m[0].slice(0, 40)}…`);
      for (const m of text.matchAll(/\b(sbp_[0-9a-f]{20,}|sb_secret_\w{16,}|eyJhbGciOi[\w-]{20,}|vercel_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,})/g)) found.push(`${f}: ключ ${m[1].slice(0, 8)}…`);
    }
    expect(found).toEqual([]);
  });
});
