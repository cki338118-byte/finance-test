import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { balanceSheet } from '../../src/engine/ledger';
import { addBot, addTeam, closeDayWithBots, createGameWithTeams, resetTeamPassword, setGameOptions } from '../../src/server/admin';
import { findBankForLogin } from '../../src/server/auth';
import { BOT_STYLES, playBots, type BotStyle } from '../../src/server/bot';
import { loadBank } from '../../src/server/persistence';
import { startGame, setPaused, verifyRoundBalance, StaleDay } from '../../src/server/service';
import { closeDb, freshDb, TEST_DATABASE_URL, type Sql } from './setup';

const maybe = TEST_DATABASE_URL ? describe : describe.skip;

maybe('бот в игре: добавление, ход при закрытии дня', () => {
  let sql: Sql;

  beforeAll(async () => { sql = await freshDb(); });
  afterAll(async () => { await closeDb(sql); });

  /** Игра с одной командой и ботом. Случайные проверки регулятора выключены, чтобы результат повторялся. */
  async function game(style: BotStyle = 'balanced', started = true) {
    const g = await createGameWithTeams(sql, { name: 'С ботом', totalDays: 30, teams: ['Альфа'] });
    await setGameOptions(sql, g.gameId, { autoInspection: false });
    const bot = await addBot(sql, g.gameId, style);
    if (started) await startGame(sql, g.gameId);
    return { ...g, bot };
  }
  const ops = async (bankId: string) => (await sql`select count(*)::int as n from banker.operations where bank_id = ${bankId}`)[0].n as number;
  const day = async (gameId: string) => (await sql`select current_day from banker.games where id = ${gameId}`)[0].current_day as number;

  test('бот — обычный банк игры со стартовым балансом, с названием по стилю; входа в него нет ни с каким паролем', async () => {
    const g = await game('careful', false);
    expect(g.bot.name).toBe(BOT_STYLES.careful.title);
    const [row] = await sql`select is_bot, bot_style, status from banker.banks where id = ${g.bot.bankId}`;
    expect(row).toMatchObject({ is_bot: true, bot_style: 'careful', status: 'active' });
    const bank = await loadBank(sql, g.bot.bankId);
    expect(balanceSheet(bank).assets.gt(0)).toBe(true);
    expect(balanceSheet(bank).diff.isZero()).toBe(true);
    for (const pass of ['', 'x', 'bot$no-login', 'bot', g.teams[0].password, 'scrypt$00$' + '00'.repeat(64)]) {
      expect(await findBankForLogin(sql, g.bot.name, pass), pass).toBeNull();
    }
    expect(await findBankForLogin(sql, g.teams[0].name, g.teams[0].password)).toMatchObject({ bankId: g.teams[0].bankId });
  });

  test('в игре может быть один бот; добавить можно только в черновике; название не должно совпадать с командой; пароль бота не сбрасывается', async () => {
    const g = await game('balanced', false);
    await expect(addBot(sql, g.gameId, 'bold')).rejects.toThrow(/уже есть бот/);
    const other = await createGameWithTeams(sql, { name: 'Занятая', totalDays: 30, teams: [BOT_STYLES.bold.title] });
    await expect(addBot(sql, other.gameId, 'bold')).rejects.toThrow(/уже есть в этой игре/);
    await startGame(sql, g.gameId);
    const late = await createGameWithTeams(sql, { name: 'Поздно', totalDays: 30, teams: ['Бета'] });
    await startGame(sql, late.gameId);
    await expect(addBot(sql, late.gameId, 'careful')).rejects.toThrow(/до начала игры/);
    await expect(addBot(sql, '00000000-0000-4000-8000-000000000000', 'careful')).rejects.toThrow(/не найдена/);
    await expect(addBot(sql, g.gameId, 'unknown' as BotStyle)).rejects.toThrow();
    await expect(resetTeamPassword(sql, g.bot.bankId)).rejects.toThrow(/бот/i);
    await expect(addTeam(sql, g.gameId, 'Поздняя')).rejects.toThrow(); // игра уже идёт
  });

  test.each(['careful', 'balanced', 'bold'] as BotStyle[])('«%s»: 30 дней подряд — день каждый раз закрывается, баланс сходится, бот работает', async (style) => {
    const g = await game(style);
    const before = await ops(g.bot.bankId);
    for (let d = 1; d <= 30; d++) await closeDayWithBots(sql, g.gameId, d);
    expect(await day(g.gameId)).toBe(31);
    expect((await verifyRoundBalance(sql, g.gameId)).ok).toBe(true);
    expect(await ops(g.bot.bankId)).toBeGreaterThan(before + 5);
    const bank = await loadBank(sql, g.bot.bankId);
    const kinds = new Set(bank.entries.map((e) => e.kind));
    expect(kinds.has('open_loan')).toBe(true);
    expect(bank.status, style).toBe('active'); // лицензию бот не теряет
    // человеческая команда играет не хуже, чем без бота: её деньги бот не трогает
    expect((await ops(g.teams[0].bankId))).toBe(0);
  }, 180_000);

  test('бот не бросает вызов дефолтам: «осторожный» и «взвешенный» в плюсе по итогам месяца и без аварийных кредитов', async () => {
    for (const style of ['careful', 'balanced'] as BotStyle[]) {
      const g = await game(style);
      for (let d = 1; d <= 30; d++) await closeDayWithBots(sql, g.gameId, d);
      const bank = await loadBank(sql, g.bot.bankId);
      expect(balanceSheet(bank).profit.gt(0), style).toBe(true);
      expect(bank.entries.some((e) => e.kind === 'open_emergency'), style).toBe(false);
    }
  }, 180_000);

  test('повтор закрытия того же дня и устаревший номер дня не удваивают операции бота', async () => {
    const g = await game();
    await closeDayWithBots(sql, g.gameId, 1);
    const afterDay1 = await ops(g.bot.bankId);
    await expect(closeDayWithBots(sql, g.gameId, 1)).rejects.toBeInstanceOf(StaleDay);
    await expect(closeDayWithBots(sql, g.gameId, 5)).rejects.toBeInstanceOf(StaleDay);
    expect(await ops(g.bot.bankId)).toBe(afterDay1);
    expect(await day(g.gameId)).toBe(2);
  });

  test('ход бота того же дня, запущенный дважды (двойное нажатие, повтор запроса), операции не удваивает', async () => {
    const g = await game();
    await playBots(sql, g.gameId);
    const once = await ops(g.bot.bankId);
    expect(once).toBeGreaterThan(0);
    const deals = (await loadBank(sql, g.bot.bankId)).deals.length;
    await playBots(sql, g.gameId);
    await Promise.all([playBots(sql, g.gameId), playBots(sql, g.gameId)]);
    expect(await ops(g.bot.bankId)).toBe(once);
    expect((await loadBank(sql, g.bot.bankId)).deals.length).toBe(deals);
  });

  test('игра на паузе: бот не действует, день закрывается', async () => {
    const g = await game();
    await closeDayWithBots(sql, g.gameId, 1);
    await setPaused(sql, g.gameId, true);
    const before = await ops(g.bot.bankId);
    await closeDayWithBots(sql, g.gameId, 2);
    expect(await ops(g.bot.bankId)).toBe(before);
    expect(await day(g.gameId)).toBe(3);
  });

  test('сломанный бот (неизвестный стиль в базе) не мешает закрыть день', async () => {
    const g = await game();
    await sql`update banker.banks set bot_style = 'сломано' where id = ${g.bot.bankId}`;
    const quiet = console.error;
    const seen: unknown[][] = [];
    console.error = (...a: unknown[]) => { seen.push(a); };
    try { await closeDayWithBots(sql, g.gameId, 1); } finally { console.error = quiet; }
    expect(await day(g.gameId)).toBe(2);
    expect(seen.length).toBeGreaterThan(0);
  });

  test('одинаковые игры — одинаковые результаты бота: никакой случайности', async () => {
    const run = async () => {
      const g = await game('balanced');
      for (let d = 1; d <= 12; d++) await closeDayWithBots(sql, g.gameId, d);
      const bank = await loadBank(sql, g.bot.bankId);
      const by = new Map<string, number>();
      for (const e of bank.entries) by.set(e.kind, (by.get(e.kind) ?? 0) + 1);
      return JSON.stringify({ profit: balanceSheet(bank).profit.toFixed(2), kinds: [...by.entries()].sort(), deals: bank.deals.length });
    };
    expect(await run()).toBe(await run());
  }, 120_000);
});
