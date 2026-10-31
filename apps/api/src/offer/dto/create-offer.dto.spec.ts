import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CUSTOMER_LIST_MAX_LIMIT,
  GetMissingOrderDto,
  GetMyOfferDto,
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
