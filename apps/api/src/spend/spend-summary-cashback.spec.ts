import { SpendService } from './spend.service';
import { createInMemorySpendPorts } from './testing/in-memory-spend-ports';

const USER_ID = '507f1f77bcf86cd799439011';

/*
 * Two numbers the Overview card leads with, and they are NOT the same kind of
 * number.
 *
 * `cashback_minor` is money: the approved cashback GoGoCash already mirrored
 * into the diary as income, marked `source: 'autolog'`.
 *
 * `missed_offer_count` is a COUNT, and deliberately never a baht total.
 * `matchMissedCashback` resolves a merchant to `{ href, offer_name }` — it
 * knows a live offer exists for that shop and nothing whatsoever about what it
 * would have paid. There is no rate in the data, so any baht figure on that
 * half of the card would be invented.
 */
describe('SpendService summary > cashback and missed offers', () => {
  it('counts approved cashback as cashback, and the member own income as income', async () => {
    const { service } = makeService();

    await service.addTx(USER_ID, {
      amount_minor: 38_000,
      type: 'income',
      occurred_on: '2026-09-03',
      category: 'Cashback',
      source: 'autolog',
      external_ref: 'conv-1',
    });
    await service.addTx(USER_ID, {
      amount_minor: 50_000,
      type: 'income',
      occurred_on: '2026-09-04',
      category: 'Salary',
    });
    await service.addTx(USER_ID, {
      amount_minor: 123_456,
      type: 'expense',
      occurred_on: '2026-09-05',
      category: 'Food',
    });

    const summary = await service.summary(USER_ID, '2026-09');

    expect(summary.cashback_minor).toBe(38_000);
    // Cashback is income too — it is a slice of the total, not a second total.
    expect(summary.income_minor).toBe(88_000);
    expect(summary.expense_minor).toBe(123_456);
  });

  it('reports no cashback as zero rather than leaving the field off', async () => {
    const { service } = makeService();
    await service.addTx(USER_ID, {
      amount_minor: 9_900,
      type: 'expense',
      occurred_on: '2026-09-06',
      category: 'Food',
    });

    const summary = await service.summary(USER_ID, '2026-09');

    expect(summary.cashback_minor).toBe(0);
    expect(summary.missed_offer_count).toBe(0);
  });

  it('counts the month rows whose merchant has a live offer', async () => {
    const { service } = makeService({
      offers: [{ offer_name: 'Shopee', merchant_id: 'shopee-th' }],
    });

    await service.addTx(USER_ID, {
      amount_minor: 45_000,
      type: 'expense',
      occurred_on: '2026-09-07',
      category: 'Shopping',
      merchant: 'Shopee',
    });
    await service.addTx(USER_ID, {
      amount_minor: 12_000,
      type: 'expense',
      occurred_on: '2026-09-08',
      category: 'Food',
      merchant: 'Corner noodle stall',
    });

    const summary = await service.summary(USER_ID, '2026-09');

    expect(summary.missed_offer_count).toBe(1);
  });

  it('never states a baht figure for a missed offer', async () => {
    const { service } = makeService({
      offers: [{ offer_name: 'Shopee', merchant_id: 'shopee-th' }],
    });
    await service.addTx(USER_ID, {
      amount_minor: 45_000,
      type: 'expense',
      occurred_on: '2026-09-07',
      category: 'Shopping',
      merchant: 'Shopee',
    });

    const summary = await service.summary(USER_ID, '2026-09');

    /*
     * The offer carries no rate. A total here could only be a guess, and a
     * guess about money on a money screen is worse than the count.
     */
    expect(summary).not.toHaveProperty('missed_cashback_minor');
    expect(summary).not.toHaveProperty('missed_minor');
  });
});

function makeService(
  options: { offers?: Array<Record<string, unknown>> } = {},
): { service: SpendService } {
  const offerNames =
    options.offers?.map((row) => String(row.offer_name ?? '')) ?? [];
  const { spend, offers } = createInMemorySpendPorts(offerNames);
  if (options.offers?.length) {
    const offerPort = offers!;
    offerPort.listActiveOffersForMatch = jest.fn(async () => options.offers!);
  }
  const service = new SpendService(spend, undefined, offers);
  return { service };
}
