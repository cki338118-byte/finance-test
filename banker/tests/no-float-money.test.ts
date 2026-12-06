import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('деньги не считаются числами с плавающей точкой', () => {
  test('в движке нет parseFloat / Number( / Math.round( без пометки // float-ok', () => {
    const offenders: string[] = [];
    for (const file of walk(join(__dirname, '..', 'src', 'engine'))) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/parseFloat\(|\bNumber\(|Math\.round\(/.test(line) && !line.includes('float-ok')) {
            offenders.push(`${file}:${i + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });
});
