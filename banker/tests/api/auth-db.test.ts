import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { findBankForLogin, hashPassword } from '../../src/server/auth';
import { addBank, advanceToDay, closeRound, createGame, startGame } from '../../src/server/service';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from '../db/setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('вход команды по названию и паролю', () => {
  let sql: Sql;
  beforeAll(async () => { sql = await freshDb(); });
  afterAll(async () => { await closeDb(sql); });

  const mk = async (name: string, password: string, gameName = 'Игра') => {
    const { gameId } = await createGame(sql, { name: gameName });
    const { bankId } = await addBank(sql, gameId, { name, passwordHash: hashPassword(password) });
    return { gameId, bankId };
  };

  test('находит банк по названию и паролю; регистр и пробелы по краям не важны', async () => {
    const { gameId, bankId } = await mk('Альфа', 'пароль-1');
    expect(await findBankForLogin(sql, 'Альфа', 'пароль-1')).toEqual({ bankId, gameId, name: 'Альфа', epoch: 0 });
    expect(await findBankForLogin(sql, '  альфа ', 'пароль-1')).toMatchObject({ bankId });
    expect(await findBankForLogin(sql, 'АЛЬФА', 'пароль-1')).toMatchObject({ bankId });
  });

  test('неверный пароль и несуществующая команда — одинаково null', async () => {
    await mk('Бета', 'верный');
    expect(await findBankForLogin(sql, 'Бета', 'неверный')).toBeNull();
    expect(await findBankForLogin(sql, 'Бета', '')).toBeNull();
    expect(await findBankForLogin(sql, 'Нет такой', 'верный')).toBeNull();
    expect(await findBankForLogin(sql, '', '')).toBeNull();
  });

  test('банки завершённых игр не входят; при двух играх с одним названием берётся более свежая', async () => {
    const old = await mk('Гамма', 'один', 'Старая игра');
    await startGame(sql, old.gameId);
    await advanceToDay(sql, old.gameId, 31);
    await closeRound(sql, old.gameId);
    expect(await findBankForLogin(sql, 'Гамма', 'один')).toBeNull();
    await new Promise((r) => setTimeout(r, 15));
    const a = await mk('Дельта', 'пароль', 'Игра A');
    await new Promise((r) => setTimeout(r, 15));
    const b = await mk('Дельта', 'пароль', 'Игра B');
    expect(a.bankId).not.toBe(b.bankId);
    expect((await findBankForLogin(sql, 'Дельта', 'пароль'))!.bankId).toBe(b.bankId);
  }, 60_000);

  test('SQL-инъекция в названии не ломает запрос', async () => {
    expect(await findBankForLogin(sql, `' OR '1'='1`, 'x')).toBeNull();
    expect(await findBankForLogin(sql, 'Альфа"; drop table banker.banks; --', 'x')).toBeNull();
    const [{ n }] = await sql`select count(*)::int as n from banker.banks`;
    expect(n).toBeGreaterThan(0);
  });
});
