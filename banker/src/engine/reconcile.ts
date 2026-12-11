import type Decimal from 'decimal.js';
import { PRINCIPAL_ACCOUNT, unpaidInterest } from './deals';
import { balanceOf } from './ledger';
import { ZERO } from './money';
import type { AccountCode, BankState, DealKind } from './types';

export interface ReconcileReport {
  ok: boolean;
  diffs: { account: AccountCode; ledger: Decimal; deals: Decimal }[];
}

const LIABILITY_KINDS: DealKind[] = [
  'deposit_retail', 'deposit_corp', 'current_account', 'interbank_borrow', 'bond_issue', 'repo', 'emergency',
];

/** Сверяет остатки сделок (подучёт) с остатками счетов книги проводок. */
export function reconcile(bank: BankState): ReconcileReport {
  const diffs: ReconcileReport['diffs'] = [];
  const check = (account: AccountCode, deals: Decimal) => {
    const ledger = balanceOf(bank, account);
    if (!ledger.eq(deals)) diffs.push({ account, ledger, deals });
  };
  for (const kind of LIABILITY_KINDS) {
    const sum = bank.deals
      .filter((d) => d.kind === kind && d.status === 'active')
      .reduce((s, d) => s.plus(d.principal), ZERO);
    check(PRINCIPAL_ACCOUNT[kind], sum);
  }
  const active = (kind: DealKind) => bank.deals.filter((d) => d.kind === kind && d.status === 'active');
  check('LOANS', active('loan').reduce((s, d) => s.plus(d.principal), ZERO));
  check('INTERBANK_ASSET', active('interbank_lend').reduce((s, d) => s.plus(d.principal), ZERO));
  check('BONDS', active('bond_holding').reduce((s, d) => s.plus(d.carrying), ZERO));
  check('LOAN_LOSS_RESERVE', active('loan').reduce((s, d) => s.minus((d.meta.provision as Decimal | undefined) ?? ZERO), ZERO));
  check('ACCRUED_RECEIVABLE', bank.deals.filter((d) => d.side === 'asset').reduce((s, d) => s.plus(unpaidInterest(d)), ZERO));
  const payable = bank.deals
    .filter((d) => d.side === 'liability')
    .reduce((s, d) => s.plus(d.accrued).minus(d.paid), ZERO);
  check('ACCRUED_PAYABLE', payable);
  return { ok: diffs.length === 0, diffs };
}
