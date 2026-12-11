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
  offerNotFound: () => 'Такого предложения нет.',
  offerNotOpen: () => 'Это предложение уже принято или отклонено.',
  offerExpired: () => 'Срок предложения истёк.',
  ownOrder: () => 'Свою заявку принять нельзя.',
  orderClosed: () => 'Эта заявка уже закрыта.',
  amountTooBig: (left: Decimal) => `В заявке осталось только ${formatSum(left)}.`,
  badLot: (min: Decimal) => `Минимальная сумма сделки — ${formatSum(min)} (кроме последнего остатка заявки).`,
  counterpartyRevoked: () => 'У банка, который разместил заявку, отозвана лицензия.',
  lenderNoCash: (need: Decimal, have: Decimal) => `У банка, который даёт деньги в долг, не хватает денег: нужно ${formatSum(need)}, есть ${formatSum(have)}.`,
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

  badRate: () => 'Ставка должна быть больше 0% и меньше 100% годовых.',
  badLoanType: () => 'Такого вида кредита нет.',
  unknownBorrower: () => 'Такого заёмщика нет.',
  loanTypeNotAllowed: () => 'Этому заёмщику такой вид кредита не выдаётся.',
  collateralNotAllowed: () => 'Такое обеспечение для этого кредита и заёмщика недоступно.',
  rateTooHigh: (max: Decimal) => `Заёмщик не согласен платить больше ${formatPercent(max)} годовых — это рыночная ставка для него.`,
  borrowerDemand: (left: Decimal) => `Заёмщик хочет занять ещё не больше ${formatSum(left)} (остальное уже взяли банки).`,
  needCash: (need: Decimal, have: Decimal) => `Не хватает денег: нужно ${formatSum(need)}, на счёте ${formatSum(have)}.`,
  noBonds: (free: Decimal) => `Столько свободных облигаций нет: свободно на ${formatSum(free)} номинала.`,

  loan: (income: Decimal, net: Decimal, maturity: number, funding: { rate: Decimal; net: Decimal } | null, dim: number) =>
    `Этот кредит принесёт банку примерно ${formatSum(income)} процентного дохода. С учётом риска ожидаемая прибыль составляет ${formatSum(net)}. `
    + `Возврат — ${dayLabel(maturity, dim)}.`
    + (funding ? ` А с учётом стоимости ваших денег (≈ ${formatPercent(funding.rate)} годовых) итог — ${formatSum(funding.net)}.` : ''),
  loanLossBigger: (loss: Decimal, income: Decimal) =>
    `Ожидаемые потери (${formatSum(loss)}) больше доходов по кредиту (${formatSum(income)}): в среднем он убыточен для банка.`,
  loanNoMargin: (rate: Decimal) =>
    `Кредит приносит прибыль только до вычета стоимости ваших денег (≈ ${formatPercent(rate)} годовых): с учётом неё банк почти ничего не заработает.`,
  loanWeakRating: (rating: string) => `У заёмщика слабый рейтинг ${rating}: вероятность невозврата высока.`,
  loanNoCollateral: (lgd: Decimal) => `Кредит без залога: при дефолте банк потеряет до ${formatPercent(lgd, 0)} суммы.`,
  loanGood: (net: Decimal) => `Кредит выглядит выгодно: ожидаемая прибыль ${formatSum(net)}.`,
  bondBuy: (face: Decimal, price: Decimal, maturity: number, gain: Decimal, dim: number) =>
    `Вы купите государственные облигации номиналом ${formatSum(face)} за ${formatSum(price)}. `
    + `${dayLabel(maturity, dim)} государство вернёт ${formatSum(face)} — доход составит ${formatSum(gain)}.`,
  bondSell: (face: Decimal, proceeds: Decimal) =>
    `Вы продадите облигации номиналом ${formatSum(face)} и получите ${formatSum(proceeds)}. Продажа раньше срока обходится дешевле, чем кассовый разрыв, но вы откажетесь от дохода по этим облигациям.`,

  normForbiddenFor: (label: string, bankName: string) =>
    `Сделка нарушила бы запрещённый норматив «${label}» у банка «${bankName}».`,
  normWarning: (label: string, direction: 'min' | 'max', value: Decimal | null, fine: Decimal) =>
    `Внимание! После операции норматив «${label}» будет нарушен`
    + (value ? ` (${direction === 'min' ? 'снизится' : 'вырастет'} до ${formatPercent(value, 0)})` : '')
    + `. Возможный штраф — ${formatSum(fine)} за каждый день нарушения. Также существует риск внеплановой проверки.`,
  gapWarning: (text: string) => `Внимание! После операции возникнет кассовый разрыв. ${text}`,
};
