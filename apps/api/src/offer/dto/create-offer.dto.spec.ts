import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CUSTOMER_LIST_MAX_LIMIT,
  GetMissingOrderDto,
  GetMyOfferDto,
  SaveMissingOrderDto,
} from './create-offer.dto';

/*
 * Both customer list bodies used to accept any number as `limit`, so one
 * request with `limit: 1000000` (or `0`, which Mongo reads as "no limit")
 * returned a member's whole history in one response. The customer app only
 * ever sends 10 (my-offers, claim history) or 20 (support picker).
 * My-offers keeps its tighter cap of 50 (GetMyOfferDto, #3631); the claim
 * list caps at CUSTOMER_LIST_MAX_LIMIT.
 */
describe('customer list DTO limit caps', () => {
  const cases = [
    ['GetMyOfferDto', GetMyOfferDto, 50],
    ['GetMissingOrderDto', GetMissingOrderDto, CUSTOMER_LIST_MAX_LIMIT],
  ] as const;

  it('customer list cap > is 100', () => {
    expect(CUSTOMER_LIST_MAX_LIMIT).toBe(100);
  });

  describe.each(cases)('%s', (_name, Dto, max) => {
    const errorsFor = (limit: unknown) =>
      validate(plainToInstance(Dto, { page: 1, limit }));

    it.each([1, 10, 20, max])(
      'given limit %p > then it is accepted',
      async (limit) => {
        await expect(errorsFor(limit)).resolves.toHaveLength(0);
      },
    );

    it.each([0, -5, max + 1, 1_000_000])(
      'given limit %p > then only limit is rejected',
      async (limit) => {
        const errors = await errorsFor(limit);
        expect(errors.map((e) => e.property)).toEqual(['limit']);
      },
    );
  });
});

/*
 * #5497 review H1 — the claim's text fields are capped before the service
 * reads them. The route is multipart, and multer accepts a text field of up
 * to 1 MiB, so without a cap one request could hand the amount reader a
 * megabyte to scan. The caps are the reader's own, so the two cannot drift.
 */
describe('SaveMissingOrderDto text caps', () => {
  const claim = {
    offer_id: '507f1f77bcf86cd799439011',
    orderId: 'ORD-1',
    purchaseDate: '30-10-2026',
    note: '',
    amount: '1,250.50',
  };
  const errorsFor = (overrides: Record<string, string>) =>
    validate(plainToInstance(SaveMissingOrderDto, { ...claim, ...overrides }));

  it("given the app's claim > then it is accepted", async () => {
    await expect(errorsFor({})).resolves.toHaveLength(0);
  });

  it.each([
    ['orderId', 100, 'Order ID must be 100 characters or fewer.'],
    [
      'amount',
      32,
      'Amount must be a number in baht, such as 1250 or 1,250.50.',
    ],
    [
      'purchaseDate',
      40,
      'Purchase date must be a real date, such as 30-10-2026 (day-month-year).',
    ],
    // #5497 review round 2 L3: the note was the one claim text field uncapped.
    ['note', 1000, 'Note must be 1000 characters or fewer.'],
  ])(
    "given %s at its cap of %p characters > then it passes, and one more is refused with the field's own words",
    async (field, cap, message) => {
      await expect(errorsFor({ [field]: '1'.repeat(cap) })).resolves.toEqual(
        [],
      );
      const errors = await errorsFor({ [field]: '1'.repeat(cap + 1) });
      expect(errors.map((e) => e.property)).toEqual([field]);
      expect(Object.values(errors[0].constraints ?? {})).toEqual([message]);
    },
  );

  it('given a 1 MiB note > then only the note is refused', async () => {
    const errors = await errorsFor({ note: 'a'.repeat(1024 * 1024) });
    expect(errors.map((e) => e.property)).toEqual(['note']);
  });

  it('given a 1 MiB amount > then only the amount is refused', async () => {
    const errors = await errorsFor({
      amount: `1${'a'.repeat(1024 * 1024)}1`,
    });
    expect(errors.map((e) => e.property)).toEqual(['amount']);
  });
});
