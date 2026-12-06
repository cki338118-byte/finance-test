import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { BN, D } from '../../src/engine/money';
import { defaultConfig } from '../../src/engine/config';
import { maxBorrowerRate } from '../../src/engine/assets';
import { balanceOf, balanceSheet } from '../../src/engine/ledger';
import { createInitialBank, defaultBorrowers } from '../../src/engine/seed';
import { addBank, commitOp, createGame, previewOp } from '../../src/server/service';
import { loadBank, loadGame } from '../../src/server/persistence';
import type { OperationInput } from '../../src/engine/types';
import { expectBalanced, makeCtx } from '../helpers';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('операции в базе данных', () => {
  let sql: Sql;
  let gameId: string;
  let banks: string[];

  beforeAll(async () => { sql = await freshDb(); });
  afterAll(async () => { await closeDb(sql); });

  beforeEach(async () => {
    ({ gameId } = await createGame(sql, { name: 'Тест', seed: 5 }));
    banks = [
      (await addBank(sql, gameId, { name: 'Альфа', passwordHash: 'x' })).bankId,
      (await addBank(sql, gameId, { name: 'Бета', passwordHash: 'x' })).bankId,
    ];
    await sql`update banker.games set status = 'running' where id = ${gameId}`;
  });

  const raise = (amount = 20): OperationInput => ({ type: 'raise', instrument: 'deposit_corp', amount: BN(amount), termDays: 30 });
  const count = async (table: string, bankId: string) =>
    (await sql.unsafe(`select count(*)::int as n from banker.${table} where bank_id = '${bankId}'`))[0].n as number;

  test('стартовый банк сохраняется и загружается без потерь: те же балансы, сделки и платежи', async () => {
    const ref = makeCtx({ config: defaultConfig(), borrowers: defaultBorrowers() });
    const expected = createInitialBank(ref, { id: 'ref', name: 'Альфа', variant: 0 });
    const loaded = await loadBank(sql, banks[0]);
    expectBalanced(loaded);
    expect(balanceSheet(loaded).assets.toFixed(2)).toBe(balanceSheet(expected).assets.toFixed(2));
    expect(balanceOf(loaded, 'CASH').toFixed(2)).toBe(balanceOf(expected, 'CASH').toFixed(2));
    expect(loaded.deals).toHaveLength(expected.deals.length);
    expect(loaded.flows).toHaveLength(expected.flows.length);
    expect(loaded.entries).toHaveLength(expected.entries.length);
    expect(loaded.pending.entries).toHaveLength(0);
    const ctx = await loadGame(sql, gameId);
    expect(ctx.borrowers).toHaveLength(20);
    expect(ctx.config.interestDay).toBe(25);
    expect(ctx.status).toBe('running');
  });

  test('второй банк получает другой вариант стартового календаря', async () => {
    const [a, b] = await Promise.all(banks.map((id) => loadBank(sql, id)));
    expect(a.flows.map((f) => f.dueDay).join()).not.toBe(b.flows.map((f) => f.dueDay).join());
  });

  test('commitOp пишет проводки, сделку, платежи и запись операции; баланс сходится', async () => {
    const before = await loadBank(sql, banks[0]);
    const r = await commitOp(sql, { bankId: banks[0], idempotencyKey: randomUUID(), input: raise(20) });
    expect(r.status).toBe('applied');
    const after = await loadBank(sql, banks[0]);
    expect(balanceOf(after, 'CASH').minus(balanceOf(before, 'CASH')).eq(BN(20))).toBe(true);
    expect(after.deals).toHaveLength(before.deals.length + 1);
    expect(after.flows.length).toBeGreaterThan(before.flows.length);
    expectBalanced(after);
    expect(await count('operations', banks[0])).toBe(1);
    const [{ s }] = await sql`select coalesce(sum(l.amount), 0)::text as s from banker.entry_lines l join banker.entries e on e.id = l.entry_id where e.bank_id = ${banks[0]}`;
    expect(s).toBe('0.00');
  });

  test('идемпотентность: повтор с тем же ключом — «replayed», в базе одна сделка', async () => {
    const key = randomUUID();
    const a = await commitOp(sql, { bankId: banks[0], idempotencyKey: key, input: raise(20) });
    const dealsAfterFirst = await count('deals', banks[0]);
    const b = await commitOp(sql, { bankId: banks[0], idempotencyKey: key, input: raise(20) });
    expect(a.status).toBe('applied');
    expect(b.status).toBe('replayed');
    expect(await count('deals', banks[0])).toBe(dealsAfterFirst);
    expect(await count('operations', banks[0])).toBe(1);
  });

  test('одинаковые ключи у разных банков не конфликтуют', async () => {
    const key = randomUUID();
    expect((await commitOp(sql, { bankId: banks[0], idempotencyKey: key, input: raise(10) })).status).toBe('applied');
    expect((await commitOp(sql, { bankId: banks[1], idempotencyKey: key, input: raise(10) })).status).toBe('applied');
  });

  test('Review 4: условия изменились после просмотра → terms_changed, в базе ничего не добавилось', async () => {
    const p = await previewOp(sql, banks[0], raise(20));
    expect(p.ok).toBe(true);
    await sql`update banker.games set market = jsonb_set(market, '{baseShift}', '"0.01"') where id = ${gameId}`;
    const dealsBefore = await count('deals', banks[0]);
    const r = await commitOp(sql, { bankId: banks[0], idempotencyKey: randomUUID(), input: raise(20), expectedHash: p.termsHash });
    expect(r).toMatchObject({ status: 'rejected', blockers: [{ code: 'terms_changed' }] });
    expect(await count('deals', banks[0])).toBe(dealsBefore);
    expect(await count('operations', banks[0])).toBe(0);
  });

  test('отклонённая операция не оставляет следов и не занимает ключ', async () => {
    const key = randomUUID();
    const bad = await commitOp(sql, { bankId: banks[0], idempotencyKey: key, input: raise(0) });
    expect(bad).toMatchObject({ status: 'rejected', blockers: [{ code: 'bad_amount' }] });
    expect(await count('operations', banks[0])).toBe(0);
    const ok = await commitOp(sql, { bankId: banks[0], idempotencyKey: key, input: raise(20) });
    expect(ok.status).toBe('applied');
  });

  test('игра не идёт — операции отклоняются', async () => {
    await sql`update banker.games set status = 'paused' where id = ${gameId}`;
    const r = await commitOp(sql, { bankId: banks[0], idempotencyKey: randomUUID(), input: raise(20) });
    expect(r).toMatchObject({ status: 'rejected', blockers: [{ code: 'game_not_running' }] });
  });

  test('предпросмотр ничего не пишет в базу', async () => {
    const before = await count('entries', banks[0]);
    const p = await previewOp(sql, banks[0], raise(20));
    expect(p.ok).toBe(true);
    expect(await count('entries', banks[0])).toBe(before);
  });

  test('два параллельных кредита на сумму, которой хватает только на один: проведён ровно один, деньги не уходят в минус', async () => {
    const ctx = await loadGame(sql, gameId);
    const loan = (borrowerId: string): OperationInput => {
      const br = ctx.borrowers.find((b) => b.id === borrowerId)!;
      return { type: 'loan', loanType: br.loanTypes[0], borrowerId, amount: BN(100), rate: maxBorrowerRate(br, ctx).minus(D('0.01')), termDays: 30, collateral: br.collaterals[0], paymentMode: 'at_maturity' };
    };
    const cash = balanceOf(await loadBank(sql, banks[0]), 'CASH');
    expect(cash.gte(BN(100)) && cash.lt(BN(200))).toBe(true);
    const results = await Promise.all([
      commitOp(sql, { bankId: banks[0], idempotencyKey: randomUUID(), input: loan('b01') }),
      commitOp(sql, { bankId: banks[0], idempotencyKey: randomUUID(), input: loan('b02') }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['applied', 'rejected']);
    const rejected = results.find((r) => r.status === 'rejected') as { blockers: { code: string }[] };
    expect(rejected.blockers[0].code).toBe('no_cash');
    const after = await loadBank(sql, banks[0]);
    expect(balanceOf(after, 'CASH').gte(0)).toBe(true);
    expectBalanced(after);
  });

  test('параллельные повторы одной и той же операции с одним ключом дают одну сделку', async () => {
    const key = randomUUID();
    const dealsBefore = await count('deals', banks[0]);
    const results = await Promise.all(Array.from({ length: 4 }, () => commitOp(sql, { bankId: banks[0], idempotencyKey: key, input: raise(15) })));
    expect(results.filter((r) => r.status === 'applied')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'replayed')).toHaveLength(3);
    expect(await count('deals', banks[0])).toBe(dealsBefore + 1);
  });

  test('операции разных банков идут параллельно и не мешают друг другу', async () => {
    const results = await Promise.all(banks.map((bankId) => commitOp(sql, { bankId, idempotencyKey: randomUUID(), input: raise(10) })));
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied']);
  });
});
