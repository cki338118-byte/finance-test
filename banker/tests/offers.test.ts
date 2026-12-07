import { describe, expect, test } from 'vitest';
import { BN, D } from '../src/engine/money';
import { balanceOf } from '../src/engine/ledger';
import { applyOperation, declineOffer } from '../src/engine/operations';
import type { Offer } from '../src/engine/types';
import { makeBank, makeCtx } from './helpers';

const offer = (bankId: string, over: Partial<Offer> = {}): Offer => ({
  id: 'o1', bankId, kind: 'deposit_corp', amount: BN(50), termDays: 30, rate: D('0.17'), expiresDay: 5, status: 'open', ...over,
});

function setup() {
  const ctx = makeCtx();
  const bank = makeBank(ctx, { cash: BN(100) });
  bank.offers.push(offer(bank.id));
  return { ctx, bank };
}

describe('отклонить предложение крупного вкладчика', () => {
  test('открытое предложение становится отклонённым: деньги и календарь не меняются, принять его уже нельзя', () => {
    const { ctx, bank } = setup();
    const cash = balanceOf(bank, 'CASH');
    const flows = bank.flows.length;
    const entries = bank.entries.length;
    expect(declineOffer(bank, ctx, 'o1')).toEqual({ ok: true });
    expect(bank.offers[0].status).toBe('declined');
    expect(bank.pending.offersTouched.has('o1')).toBe(true);
    expect(balanceOf(bank, 'CASH').eq(cash)).toBe(true);
    expect(bank.flows).toHaveLength(flows);
    expect(bank.entries).toHaveLength(entries);
    const accept = applyOperation(bank, ctx, { type: 'accept_offer', offerId: 'o1' });
    expect(accept.ok).toBe(false);
    if (!accept.ok) expect(accept.blockers[0].code).toBe('offer_not_open');
  });

  test('отказы: нет такого предложения, уже принято или отклонено, игра не идёт', () => {
    const { ctx, bank } = setup();
    const missing = declineOffer(bank, ctx, 'nope');
    expect(missing).toMatchObject({ ok: false });
    if (!missing.ok) expect(missing.blockers[0]).toEqual({ code: 'offer_not_found', message: 'Такого предложения нет.' });
    expect(declineOffer(bank, ctx, 'o1').ok).toBe(true);
    const again = declineOffer(bank, ctx, 'o1');
    if (!again.ok) expect(again.blockers[0].code).toBe('offer_not_open');
    expect(again.ok).toBe(false);

    bank.offers.push(offer(bank.id, { id: 'o2', status: 'accepted' }));
    const accepted = declineOffer(bank, ctx, 'o2');
    if (!accepted.ok) expect(accepted.blockers[0].code).toBe('offer_not_open');
    expect(bank.offers.find((o) => o.id === 'o2')!.status).toBe('accepted');

    const paused = setup();
    paused.ctx.status = 'paused';
    const r = declineOffer(paused.bank, paused.ctx, 'o1');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.blockers[0].code).toBe('game_not_running');
      expect(r.blockers[0].message).toContain('Игра на паузе');
    }
    expect(paused.bank.offers[0].status).toBe('open');
  });

  test('предложение с истёкшим сроком, которое ещё числится открытым, тоже можно отклонить', () => {
    const { ctx, bank } = setup();
    ctx.day = 9;
    expect(declineOffer(bank, ctx, 'o1').ok).toBe(true);
  });
});
