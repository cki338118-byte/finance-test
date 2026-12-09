import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BN } from '../../src/engine/money';
import { balanceOf, balanceSheet } from '../../src/engine/ledger';
import { ACCOUNT_KIND } from '../../src/engine/ledger';
import type { AccountCode, BankState } from '../../src/engine/types';
import { addBank, closeDay, commitOp, createGame, startGame, verifyRoundBalance } from '../../src/server/service';
import { loadBank, loadGame, saveBank } from '../../src/server/persistence';
import { closeDayForGame } from '../../src/engine/day';
import { applyOperation } from '../../src/engine/operations';
import { listRatingRows } from '../../src/server/queries';
import { D } from '../../src/engine/money';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

/** Состояние банка без служебного поля pending — для сравнения «из кэша» и «прямо из базы». */
const plain = (b: BankState) => JSON.parse(JSON.stringify({ ...b, pending: undefined }));
const balances = (b: BankState) => Object.fromEntries((Object.keys(ACCOUNT_KIND) as AccountCode[]).map((a) => [a, balanceOf(b, a).toFixed(2)]));

maybe('история проводок в памяти сервера: догрузка новых строк, сверка с базой', () => {
  let sql: Sql;
  let gameId: string;
  let bankId: string;
  let other: string;
  let n = 0;
  const raise = (id = bankId, amount = 5) => commitOp(sql, { bankId: id, idempotencyKey: `jc-${++n}`, input: { type: 'raise', instrument: 'deposit_corp', amount: BN(amount), termDays: 30 } });

  beforeAll(async () => {
    sql = await freshDb();
    ({ gameId } = await createGame(sql, { name: 'Кэш', seed: 3 }));
    bankId = (await addBank(sql, gameId, { name: 'Альфа', passwordHash: 'x' })).bankId;
    other = (await addBank(sql, gameId, { name: 'Бета', passwordHash: 'x' })).bankId;
    await startGame(sql, gameId);
  });
  afterAll(async () => { await closeDb(sql); });

  test('повторная загрузка и загрузка после операций и закрытия дня совпадают с чтением прямо из базы', async () => {
    const first = await loadBank(sql, bankId);
    expect(plain(first)).toEqual(plain(await loadBank(sql, bankId, { fresh: true })));
    await raise();
    await raise(bankId, 7);
    await closeDay(sql, gameId, 1);
    const cached = await loadBank(sql, bankId);
    const fresh = await loadBank(sql, bankId, { fresh: true });
    expect(cached.entries.length).toBeGreaterThan(first.entries.length);
    expect(plain(cached)).toEqual(plain(fresh));
    expect(balances(cached)).toEqual(balances(fresh));
    expect(balanceSheet(cached).diff.isZero()).toBe(true);
  });

  test('изменения в банке одного запроса не попадают в другой: у каждого своя копия списка проводок', async () => {
    const a = await loadBank(sql, bankId);
    const len = a.entries.length;
    a.entries.push(a.entries[0]);
    const b = await loadBank(sql, bankId);
    expect(b.entries.length).toBe(len);
    expect(b.entries).not.toBe(a.entries);
  });

  test('загруженные проводки заморожены: изменить прошлую проводку нельзя', async () => {
    const a = await loadBank(sql, bankId);
    const e = a.entries[0];
    expect(Object.isFrozen(e)).toBe(true);
    expect(Object.isFrozen(e.lines)).toBe(true);
    expect(() => { (e as { memo: string }).memo = 'подмена'; }).toThrow();
    expect(() => { e.lines.push(e.lines[0]); }).toThrow();
  });

  test('«дыра» в нумерации (проводка с меньшим номером появилась позже): число проводок не сходится → история перечитывается целиком', async () => {
    await loadBank(sql, bankId); // кэш заполнен
    // запись в обход обычного порядка: номер меньше последнего известного
    await sql.begin(async (tx) => {
      // номер свободный (меньше всех существующих — номера проводок уникальны) и меньше последнего известного
      const [{ low }] = await tx`select min(seq) - 1 as low from banker.entries`;
      const [e] = await tx`insert into banker.entries (seq, bank_id, day, kind, memo) overriding system value
        values (${low}, ${bankId}, 1, 'capital_injection', 'вне очереди') returning id`;
      await tx`insert into banker.entry_lines (entry_id, line_no, account, amount) values (${e.id}, 1, 'CASH', 1.00), (${e.id}, 2, 'CAPITAL_PAID', -1.00)`;
    });
    const cached = await loadBank(sql, bankId);
    const fresh = await loadBank(sql, bankId, { fresh: true });
    expect(cached.entries.some((e) => e.memo === 'вне очереди')).toBe(true);
    expect(plain(cached)).toEqual(plain(fresh));
    expect(balances(cached)).toEqual(balances(fresh));
  });

  test('«Проверить баланс» читает базу напрямую: испорченная в базе строка проводки видна, даже если история уже в памяти', async () => {
    const before = await verifyRoundBalance(sql, gameId);
    expect(before.ok).toBe(true);
    await loadBank(sql, other); // история «Беты» в памяти
    // порча: сумма переносится между счетами внутри одной проводки (проводка остаётся сбалансированной, база её примет)
    // остаток счёта депозитов предприятий перестаёт совпадать с суммой депозитных сделок
    const [line] = await sql`select l.entry_id, l.line_no from banker.entry_lines l join banker.entries e on e.id = l.entry_id
      where e.bank_id = ${other} and l.account = 'DEPOSITS_CORP' order by e.seq desc limit 1`;
    await sql.begin(async (tx) => {
      await tx`update banker.entry_lines set amount = amount - 1000 where entry_id = ${line.entry_id} and line_no = ${line.line_no}`;
      await tx`insert into banker.entry_lines (entry_id, line_no, account, amount) values (${line.entry_id}, 99, 'CASH', 1000)`;
    });
    const after = await verifyRoundBalance(sql, gameId);
    expect(after.ok).toBe(false);
    expect(after.banks.find((b) => b.bankId === other)!.subledgerDiffs.length + (after.banks.find((b) => b.bankId === other)!.diff.isZero() ? 0 : 1)).toBeGreaterThan(0);
  });

  test('сохранение пачкой: после закрытия дня и операции состояние банков в памяти совпадает с прочитанным из базы', async () => {
    // своя игра: предыдущие тесты нарочно портят строки проводок в базе
    const { gameId } = await createGame(sql, { name: 'Пачка', seed: 4 });
    const ids = [(await addBank(sql, gameId, { name: 'А', passwordHash: 'x' })).bankId, (await addBank(sql, gameId, { name: 'Б', passwordHash: 'x' })).bankId];
    const other = ids[1];
    await startGame(sql, gameId);
    // операция: новые сделка, платежи и проводки
    await sql.begin(async (tx) => {
      const t = tx as unknown as Sql;
      const ctx = await loadGame(t, gameId);
      const bank = await loadBank(t, other, { lock: true });
      const r = applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_retail', amount: BN(3), termDays: 45 });
      expect(r.ok).toBe(true);
      await saveBank(t, bank);
    });
    // закрытие дня: начисления по всем сделкам — сотни изменённых строк
    const inMemory: BankState[] = [];
    await sql.begin(async (tx) => {
      const t = tx as unknown as Sql;
      const ctx = await loadGame(t, gameId);
      const banks = [];
      for (const id of ids) banks.push(await loadBank(t, id, { lock: true }));
      closeDayForGame(banks, ctx);
      expect(banks[0].pending.dealsTouched.size).toBeGreaterThan(10);
      for (const b of banks) await saveBank(t, b);
      inMemory.push(...banks);
    });
    for (const b of inMemory) {
      const fresh = await loadBank(sql, b.id, { fresh: true });
      const sort = (x: { id: string }[]) => [...x].sort((a, c) => a.id.localeCompare(c.id));
      expect(plain({ ...fresh, deals: sort(fresh.deals), flows: sort(fresh.flows), offers: sort(fresh.offers), violations: sort(fresh.violations) } as BankState))
        .toEqual(plain({ ...b, deals: sort(b.deals), flows: sort(b.flows), offers: sort(b.offers), violations: sort(b.violations) } as BankState));
    }
  });

  test('состояние банка из памяти отдаётся копией: правка сделки, платежа или предложения в одном запросе не видна в другом', async () => {
    const a = await loadBank(sql, bankId);
    const b0 = await loadBank(sql, bankId);
    const d = a.deals.find((x) => x.kind === 'loan')!;
    d.principal = BN(0);
    d.meta.poisoned = true;
    a.flows[0].status = 'paid';
    a.deals.pop();
    const b = await loadBank(sql, bankId);
    expect(plain(b)).toEqual(plain(b0));
    expect(b.deals.find((x) => x.id === d.id)!.meta.poisoned).toBeUndefined();
  });

  test('версия 0 (банк сохранён прежней версией сайта) не кэшируется: изменения в базе видны сразу', async () => {
    await loadBank(sql, bankId);
    const [d] = await sql`select id from banker.deals where bank_id = ${bankId} and kind = 'loan' order by id limit 1`;
    await sql`update banker.banks set version = 0 where id = ${bankId}`;
    await loadBank(sql, bankId); // в памяти не должно остаться ничего под версией 0
    await sql`update banker.deals set accrued = accrued + 1 where id = ${d.id}`; // как писала прежняя версия: без смены номера
    const cached = await loadBank(sql, bankId);
    expect(plain(cached)).toEqual(plain(await loadBank(sql, bankId, { fresh: true })));
  });

  test('откатившаяся запись не отравляет память: номер версии из отката больше не встретится', async () => {
    const { gameId } = await createGame(sql, { name: 'Откат', seed: 6 });
    const id = (await addBank(sql, gameId, { name: 'В', passwordHash: 'x' })).bankId;
    await startGame(sql, gameId);
    await loadBank(sql, id);
    await expect(sql.begin(async (tx) => {
      const t = tx as unknown as Sql;
      const ctx = await loadGame(t, gameId);
      const bank = await loadBank(t, id, { lock: true });
      applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_retail', amount: BN(9), termDays: 30 });
      await saveBank(t, bank);
      await loadBank(t, id); // внутри транзакции видна незафиксированная версия
      throw new Error('откат');
    })).rejects.toThrow('откат');
    await commitOp(sql, { bankId: id, idempotencyKey: 'after-rollback', input: { type: 'raise', instrument: 'deposit_corp', amount: BN(2), termDays: 30 } });
    expect(plain(await loadBank(sql, id))).toEqual(plain(await loadBank(sql, id, { fresh: true })));
  });

  test('каждая запись банка меняет номер версии, номера не повторяются', async () => {
    const v = async () => (await sql`select version::text as v from banker.banks where id = ${bankId}`)[0].v as string;
    const v1 = await v();
    await raise();
    const v2 = await v();
    await raise();
    const v3 = await v();
    expect(new Set([v1, v2, v3]).size).toBe(3);
    expect(BigInt(v3) > BigInt(v2) && BigInt(v2) > 0n).toBe(true);
  });

  test('правка в базе мимо сервера (вставка платежа, изменение сделки) видна сразу: триггер меняет номер версии банка', async () => {
    const before = await loadBank(sql, bankId);
    await sql`insert into banker.cash_flows (bank_id, due_day, kind, direction, amount, memo) values (${bankId}, 9, 'principal', 'out', ${'1000.00'}, 'вручную')`;
    const [d] = await sql`select id from banker.deals where bank_id = ${bankId} order by id limit 1`;
    await sql`update banker.deals set accrued = accrued + 7 where id = ${d.id}`;
    const after = await loadBank(sql, bankId);
    expect(after.flows.length).toBe(before.flows.length + 1);
    expect(plain(after)).toEqual(plain(await loadBank(sql, bankId, { fresh: true })));
  });

  test('несколько одновременных загрузок сразу после изменения: одинаковое состояние, у каждой своя копия', async () => {
    await raise(bankId, 3);
    const [a, b, c] = await Promise.all([loadBank(sql, bankId), loadBank(sql, bankId), loadBank(sql, bankId)]);
    const fresh = plain(await loadBank(sql, bankId, { fresh: true }));
    expect(plain(a)).toEqual(fresh);
    a.deals[0].principal = BN(0);
    a.flows.length = 0;
    expect(plain(b)).toEqual(fresh);
    expect(plain(c)).toEqual(fresh);
    expect(b.deals).not.toBe(c.deals);
  });

  test('рейтинг по остаткам из памяти совпадает с прежним подсчётом по всем строкам проводок в базе', async () => {
    const { gameId } = await createGame(sql, { name: 'Рейтинг', seed: 8 });
    const ids = [];
    for (const name of ['Яблоко', 'Альфа', 'Мир']) ids.push((await addBank(sql, gameId, { name, passwordHash: 'x' })).bankId);
    await startGame(sql, gameId);
    const accounts = (Object.keys(ACCOUNT_KIND) as AccountCode[]).filter((a) => ACCOUNT_KIND[a] === 'income' || ACCOUNT_KIND[a] === 'expense');
    const reference = async () => (await sql`
      select b.id, b.name, b.status, coalesce(sum(l.amount), 0)::text as raw
      from banker.banks b
      left join banker.entries e on e.bank_id = b.id
      left join banker.entry_lines l on l.entry_id = e.id and l.account = any(${accounts as string[]})
      where b.game_id = ${gameId}
      group by b.id, b.name, b.status
      order by b.name`).map((x) => ({ bankId: x.id as string, name: x.name as string, netProfit: D(x.raw as string).neg(), status: x.status as string }));
    const same = async () => {
      const got = await listRatingRows(sql, gameId);
      const ref = await reference();
      expect(got.map((r) => [r.bankId, r.name, r.status, r.netProfit.toFixed(2)])).toEqual(ref.map((r) => [r.bankId, r.name, r.status, r.netProfit.toFixed(2)]));
      expect(got.map((r) => r.netProfit.isNegative())).toEqual(ref.map((r) => r.netProfit.isNegative()));
    };
    await same(); // до первых операций
    for (let day = 1; day <= 4; day++) {
      for (const [i, id] of ids.entries()) {
        await commitOp(sql, { bankId: id, idempotencyKey: `rt-${day}-${i}`, input: { type: 'raise', instrument: 'deposit_corp', amount: BN(4 + i), termDays: 30 } });
      }
      await closeDay(sql, gameId, day);
      await same();
    }
  });

  test('сохранение вне транзакции (через общий пул соединений) пишет всё по порядку: новая сделка раньше её платежей', async () => {
    const { gameId } = await createGame(sql, { name: 'Пул', seed: 9 });
    const id = (await addBank(sql, gameId, { name: 'Г', passwordHash: 'x' })).bankId;
    await startGame(sql, gameId);
    for (let i = 0; i < 5; i++) {
      const ctx = await loadGame(sql, gameId);
      const bank = await loadBank(sql, id);
      const r = applyOperation(bank, ctx, { type: 'raise', instrument: 'deposit_retail', amount: BN(2 + i), termDays: 30 + i });
      expect(r.ok).toBe(true);
      expect(bank.pending.dealsNew.length).toBe(1);
      expect(bank.pending.flowsNew.length).toBeGreaterThan(0);
      await saveBank(sql, bank); // не в транзакции
      expect(plain(await loadBank(sql, id))).toEqual(plain(await loadBank(sql, id, { fresh: true })));
    }
  });

  test('банк, которого нет, — та же ошибка, что и раньше', async () => {
    await expect(loadBank(sql, '00000000-0000-4000-8000-000000000999')).rejects.toThrow('Банк не найден');
  });
});
