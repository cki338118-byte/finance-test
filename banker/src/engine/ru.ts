import { dayLabel, formatPercent, formatSum, plural } from '../lib/format';
import type Decimal from 'decimal.js';

/** Все русские тексты для игрока, которые порождает движок. */
const days = (n: number) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;

export const msg = {
  gameNotRunning: (status: string) =>
    status === 'draft' ? 'Игра ещё не началась.'
      : status === 'paused' ? 'Игра на паузе — операции временно недоступны.'
        : 'Игра завершена.',
  bankRevoked: () => 'Лицензия банка отозвана — операции недоступны.',
  badAmount: () => 'Укажите сумму больше нуля, не более двух знаков после запятой.',
  badTerm: (min: number, max: number) => `Срок должен быть целым числом дней от ${min} до ${max}.`,
  dailyLimit: (left: Decimal) => `Сегодня можно привлечь ещё не больше ${formatSum(left)}.`,
  noCollateral: (need: Decimal, have: Decimal) =>
    `Для РЕПО не хватает облигаций: нужен залог на ${formatSum(need)}, свободных облигаций на ${formatSum(have)}.`,
  capitalLimit: (left: Decimal) => `Акционеры могут внести ещё не больше ${formatSum(left)}.`,
  notExtendable: () => 'Этот депозит нельзя продлить: он уже закрыт, продлён раньше или это не депозит.',
  unsupported: () => 'Такая операция недоступна.',
  termsChanged: () => 'Условия изменились с момента просмотра. Посмотрите операцию ещё раз.',
  noCash: () => 'После этой операции денег на счёте было бы меньше нуля.',
  normForbidden: (label: string) => `Операция нарушила бы норматив «${label}», а администратор запретил его нарушать.`,

  raiseTerm: (amount: Decimal, term: number, rate: Decimal, interest: Decimal, maturity: number, interestDays: number[], dim: number) =>
    `Вы привлечёте ${formatSum(amount)} на ${days(term)} под ${formatPercent(rate)} годовых. `
    + `Проценты составят ${formatSum(interest)}. Возврат основной суммы — ${dayLabel(maturity, dim)}.`
    + (interestDays.length ? ` Выплата процентов — ${interestDays.map((d) => dayLabel(d, dim)).join(', ')}.` : ''),
  raiseCurrent: (amount: Decimal, rate: Decimal, interest: Decimal) =>
    `Вы привлечёте ${formatSum(amount)} на текущие счета (без срока) под ${formatPercent(rate)} годовых. `
    + `Проценты за месяц составят ${formatSum(interest)}. Клиенты могут забрать деньги в любой момент — держите запас.`,
  repo: (amount: Decimal, term: number, rate: Decimal, interest: Decimal, maturity: number, collateral: Decimal, dim: number) =>
    `Вы получите ${formatSum(amount)} на ${days(term)} под ${formatPercent(rate)} годовых под залог облигаций. `
    + `Проценты составят ${formatSum(interest)}. Деньги и проценты нужно вернуть ${dayLabel(maturity, dim)}; `
    + `облигации на ${formatSum(collateral)} будут заложены и не пойдут на продажу.`,
  capital: (amount: Decimal) =>
    `Акционеры внесут ${formatSum(amount)} в капитал банка. Проценты платить не нужно, но эти деньги не считаются прибылью.`,
  extend: (amount: Decimal, extra: number, newMaturity: number, rate: Decimal, interest: Decimal, dim: number) =>
    `Вы продлите ${formatSum(amount)} из депозита ещё на ${days(extra)} — до ${dayLabel(newMaturity, dim)}. `
    + `На период продления ставка ${formatPercent(rate)} годовых, дополнительные проценты составят ${formatSum(interest)}. Новых денег не поступит.`,

  normWarning: (label: string, direction: 'min' | 'max', value: Decimal | null, fine: Decimal) =>
    `Внимание! После операции норматив «${label}» будет нарушен`
    + (value ? ` (${direction === 'min' ? 'снизится' : 'вырастет'} до ${formatPercent(value, 0)})` : '')
    + `. Возможный штраф — ${formatSum(fine)} за каждый день нарушения. Также существует риск внеплановой проверки.`,
  gapWarning: (text: string) => `Внимание! После операции возникнет кассовый разрыв. ${text}`,
};
