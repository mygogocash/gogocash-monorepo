import { BadRequestException } from '@nestjs/common';
import { readMissingOrderClaimFields } from './missing-order-claim-fields';

/**
 * #5497 — the claim's fields as the apps send them. `now` is passed in, so
 * these run the same under TZ=UTC, Asia/Bangkok and America/Los_Angeles.
 */
describe('readMissingOrderClaimFields', () => {
  // 30 Oct 2026 09:24 in Bangkok: a production refusal in the #5497 logs.
  const now = new Date('2026-10-30T02:24:00.000Z');
  const valid = {
    orderId: 'ORD-1',
    amount: '1250',
    purchaseDate: '28-10-2026',
  };

  function refusal(input: Record<string, unknown>, at: Date = now): string {
    try {
      readMissingOrderClaimFields(input, at);
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      return (error as BadRequestException).message;
    }
    throw new Error('expected a refusal');
  }

  describe('purchase date', () => {
    it.each([
      ['28-10-2026', '2026-10-28T00:00:00.000Z'],
      ['01-10-2026', '2026-10-01T00:00:00.000Z'],
      ['05-10-2026', '2026-10-05T00:00:00.000Z'],
      ['1/10/2026', '2026-10-01T00:00:00.000Z'],
      ['01.10.2026', '2026-10-01T00:00:00.000Z'],
      ['2026-10-01', '2026-10-01T00:00:00.000Z'],
      [' 28-10-2026 ', '2026-10-28T00:00:00.000Z'],
      ['2026-10-28T03:15:00.000Z', '2026-10-28T03:15:00.000Z'],
    ])('given %p > then it is stored as %p', (purchaseDate, stored) => {
      expect(
        readMissingOrderClaimFields({ ...valid, purchaseDate }, now)
          .purchaseDate,
      ).toEqual(new Date(stored));
    });

    it.each([
      '31-02-2026',
      '29-02-2026',
      '00-10-2026',
      '10/30/2026',
      '01-10/2026',
      '30.10.26',
      '2026-13-01',
      '2026-10-28T99:00:00Z',
      'yesterday',
      '',
    ])(
      'given %p > then the refusal names the purchase date',
      (purchaseDate) => {
        expect(refusal({ ...valid, purchaseDate })).toBe(
          'Purchase date must be a real date, such as 30-10-2026 (day-month-year).',
        );
      },
    );

    it('given no purchase date at all > then the refusal names the purchase date', () => {
      expect(refusal({ orderId: 'ORD-1', amount: '1250' })).toBe(
        'Purchase date must be a real date, such as 30-10-2026 (day-month-year).',
      );
    });

    it('given day 85 in Bangkok, the earliest day the picker offers > then it is accepted', () => {
      expect(
        readMissingOrderClaimFields(
          { ...valid, purchaseDate: '06-08-2026' },
          now,
        ).purchaseDate,
      ).toEqual(new Date('2026-08-06T00:00:00.000Z'));
    });

    it('given day 86 in Bangkok > then it is refused as too old', () => {
      expect(refusal({ ...valid, purchaseDate: '05-08-2026' })).toBe(
        'Purchase date must be within the last 85 days.',
      );
    });

    it('given day 85 counted at 23:59 Bangkok > then it is still accepted, and day 86 still refused', () => {
      const lateEvening = new Date('2026-10-30T16:59:00.000Z');
      expect(
        readMissingOrderClaimFields(
          { ...valid, purchaseDate: '06-08-2026' },
          lateEvening,
        ).purchaseDate,
      ).toEqual(new Date('2026-08-06T00:00:00.000Z'));
      expect(
        refusal({ ...valid, purchaseDate: '05-08-2026' }, lateEvening),
      ).toBe('Purchase date must be within the last 85 days.');
    });

    it('given the first minute of a new Bangkok day > then the window moves with it', () => {
      const midnight = new Date('2026-10-30T17:00:00.000Z');
      expect(refusal({ ...valid, purchaseDate: '06-08-2026' }, midnight)).toBe(
        'Purchase date must be within the last 85 days.',
      );
      expect(
        readMissingOrderClaimFields(
          { ...valid, purchaseDate: '31-10-2026' },
          midnight,
        ).purchaseDate,
      ).toEqual(new Date('2026-10-31T00:00:00.000Z'));
    });

    it('given today in Bangkok before 07:00 (still yesterday in UTC) > then it is not in the future', () => {
      const earlyMorning = new Date('2026-11-04T18:00:00.000Z');
      expect(
        readMissingOrderClaimFields(
          { ...valid, purchaseDate: '05-11-2026' },
          earlyMorning,
        ).purchaseDate,
      ).toEqual(new Date('2026-11-05T00:00:00.000Z'));
    });

    it('given a day that has started in UTC+14 but not in Bangkok > then it is accepted', () => {
      // 30 Oct 10:00Z is 31 Oct 00:00 at UTC+14.
      const at = new Date('2026-10-30T10:00:00.000Z');
      expect(
        readMissingOrderClaimFields(
          { ...valid, purchaseDate: '31-10-2026' },
          at,
        ).purchaseDate,
      ).toEqual(new Date('2026-10-31T00:00:00.000Z'));
    });

    it('given a day that has not started anywhere > then it is refused as in the future', () => {
      // 30 Oct 09:59Z is 30 Oct 23:59 at UTC+14.
      const at = new Date('2026-10-30T09:59:00.000Z');
      expect(refusal({ ...valid, purchaseDate: '31-10-2026' }, at)).toBe(
        'Purchase date cannot be in the future.',
      );
    });

    it('given a date with a time > then it keeps the hour-based window it always had', () => {
      expect(
        refusal({ ...valid, purchaseDate: '2026-10-30T02:25:00.000Z' }),
      ).toBe('Purchase date cannot be in the future.');
      expect(
        refusal({
          ...valid,
          purchaseDate: new Date(
            now.getTime() - (85 * 24 + 1) * 60 * 60 * 1000,
          ).toISOString(),
        }),
      ).toBe('Purchase date must be within the last 85 days.');
      expect(
        readMissingOrderClaimFields(
          {
            ...valid,
            purchaseDate: new Date(
              now.getTime() - 84 * 24 * 60 * 60 * 1000,
            ).toISOString(),
          },
          now,
        ).purchaseDate,
      ).toEqual(new Date(now.getTime() - 84 * 24 * 60 * 60 * 1000));
    });
  });

  describe('amount', () => {
    it.each([
      ['1250', 1250],
      ['1250.50', 1250.5],
      ['1,250', 1250],
      ['12,500', 12500],
      ['1,250,000', 1250000],
      ['1.250.000', 1250000],
      ['1,250.50', 1250.5],
      ['1.250,50', 1250.5],
      ['12,50', 12.5],
      ['1.250', 1250],
      ['150.000.000', 150000000],
      ['1234.567', 1234.567],
      ['.5', 0.5],
      ['500.', 500],
      ['฿1,250', 1250],
      ['฿ 1,250.00', 1250],
      ['1250 บาท', 1250],
      ['THB 1 250', 1250],
      ['1\u00a0250', 1250],
      ['150.000 ₫', 150000],
      ['+399', 399],
    ])('given %p > then it is stored as %p', (amount, stored) => {
      expect(
        readMissingOrderClaimFields({ ...valid, amount }, now).amount,
      ).toBe(stored);
    });

    it.each([
      'abc',
      '',
      '.',
      '1,2,3',
      '1,25.0',
      '1.2,5',
      '1,250.50.3',
      '12.5.2026',
      '1e3',
      '0x10',
      'Infinity',
      '12-50',
      '500-',
      '--5',
    ])('given %p > then the refusal names the amount', (amount) => {
      expect(refusal({ ...valid, amount })).toBe(
        'Amount must be a number, such as 1250 or 1,250.50.',
      );
    });

    it.each(['0', '0.00', '-5', '฿-500'])(
      'given %p > then the refusal says it must be more than 0',
      (amount) => {
        expect(refusal({ ...valid, amount })).toBe(
          'Amount must be more than 0.',
        );
      },
    );

    it('given a number instead of text > then the refusal names the amount', () => {
      expect(refusal({ ...valid, amount: 1250 })).toBe(
        'Amount must be a number, such as 1250 or 1,250.50.',
      );
    });
  });

  describe('order ID', () => {
    it('given padding around it > then it is trimmed', () => {
      expect(
        readMissingOrderClaimFields(
          { ...valid, orderId: '  260224GR68U4U3 ' },
          now,
        ).orderId,
      ).toBe('260224GR68U4U3');
    });

    it.each(['', '   ', undefined])(
      'given %p > then the refusal names the order ID',
      (orderId) => {
        expect(refusal({ ...valid, orderId })).toBe('Order ID is required.');
      },
    );
  });

  it('given every field wrong > then the refusal names all three, in form order', () => {
    expect(
      refusal({ orderId: ' ', amount: 'abc', purchaseDate: '30-10-26' }),
    ).toBe(
      'Order ID is required. Amount must be a number, such as 1250 or 1,250.50. Purchase date must be a real date, such as 30-10-2026 (day-month-year).',
    );
  });
});
