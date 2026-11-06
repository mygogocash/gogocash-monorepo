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
      ['2026-10-28T03:15Z', '2026-10-28T03:15:00.000Z'],
      ['2026-10-28T10:15:00+07:00', '2026-10-28T03:15:00.000Z'],
      ['2026-10-28T10:15:00+0700', '2026-10-28T03:15:00.000Z'],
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
      // #5497 review round 2 L1: a date with a time never rolls a day over.
      '2026-09-31T10:00Z',
      '2026-02-30T00:00Z',
      '2026-02-29T12:00:00+07:00',
      '2026-04-31T23:59:59.999Z',
      // #5497 review L3: a time with no zone would be read in the server's zone.
      '2026-10-28T03:15',
      '2026-10-28T03:15:00.000',
      '2026-10-28Tanything',
      // #5497 review H1: no more than 40 characters are read.
      `${' '.repeat(31)}28-10-2026`,
      `2026-10-28T03:15:00.000Z${'0'.repeat(1024 * 1024)}`,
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

    it('given a date with a time exactly 85 days ago > then it is still inside the window (#5497 review L2)', () => {
      const edge = new Date(now.getTime() - 85 * 24 * 60 * 60 * 1000);
      expect(
        readMissingOrderClaimFields(
          { ...valid, purchaseDate: edge.toISOString() },
          now,
        ).purchaseDate,
      ).toEqual(edge);
      expect(
        refusal({
          ...valid,
          purchaseDate: new Date(edge.getTime() - 1000).toISOString(),
        }),
      ).toBe('Purchase date must be within the last 85 days.');
    });
  });

  describe('amount', () => {
    const notANumber =
      'Amount must be a number in baht, such as 1250 or 1,250.50.';
    const minusSign = String.fromCharCode(0x2212);
    const enDash = String.fromCharCode(0x2013);

    it.each([
      ['1250', 1250],
      ['1250.50', 1250.5],
      ['1250.5', 1250.5],
      ['1,250', 1250],
      ['12,500', 12500],
      ['1,250,000', 1250000],
      ['1,250.50', 1250.5],
      ['.5', 0.5],
      ['0.50', 0.5],
      ['500.', 500],
      ['1,250.', 1250],
      ['00012', 12],
      [' 399.00 ', 399],
      // #5497 review L2: the largest amount stored exactly as typed.
      ['9,999,999,999,999.99', 9999999999999.99],
      ['+399', 399],
    ])('given %p > then it is stored as %p', (amount, stored) => {
      expect(
        readMissingOrderClaimFields({ ...valid, amount }, now).amount,
      ).toBe(stored);
    });

    it.each([
      // #5497 review round 2 M1: the app's "Check before sending" sheet and
      // its receipt read the amount as Number(typed without ","), so "." is
      // only ever the decimal point and "," only ever groups thousands.
      // Anything the app would show as another figure (or as 0.00) is
      // refused, never saved as a different number.
      '1.250',
      '12.500',
      '99.999',
      '150.000',
      '1.250.000',
      '150.000.000',
      '12,50',
      '0,50',
      '1250,50',
      '1.250,50',
      '1 250',
      '1 250 000',
      '1 250,50',
      '1\u00a0250',
      '฿1,250',
      '฿ 1,250.00',
      '1250฿',
      '1250 บาท',
      '1250 บ.',
      'thb 1250',
      '1,250 THB',
      '1250 baht',
      'THB 1 250',
      '+ 5',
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
      '-฿-5',
      // #5497 review M1: another currency is never saved as baht.
      '150.000 ₫',
      '₫150.000',
      'VND 150000',
      '150,000 VND',
      '$25',
      'USD 25',
      '25 USD',
      '€25',
      'RM 25.50',
      'Rp 150.000',
      // #5497 review M2: at most 2 decimals, and a group never follows a lone 0.
      '1234.567',
      '1250.999',
      '฿1,250.505',
      '1,250.505',
      '1.250,505',
      '8.675309',
      '0.500',
      '0,500',
      '00.500',
      '.500',
      // #5497 review L1: an order ID, brackets or a percentage is not an amount.
      'ORD12345',
      '#260224',
      '(50)',
      '50%',
      'qty 2',
      'Order no. 1234',
      // #5497 review L2: each thousands group has exactly three digits.
      '1,2500,000',
      '1250,000,000',
      // Spaces group thousands too, so they split three-digit groups only.
      '12 50',
      '1250 000',
      '1 250.505',
    ])('given %p > then the refusal names the amount', (amount) => {
      expect(refusal({ ...valid, amount })).toBe(notANumber);
    });

    it.each([
      '0',
      '0.00',
      '-5',
      '-1,250.50',
      // #5497 review L1: a minus typed as U+2212 or as an en dash.
      `${minusSign}5`,
      `${enDash}5`,
      `${minusSign}1,250`,
    ])('given %p > then the refusal says it must be more than 0', (amount) => {
      expect(refusal({ ...valid, amount })).toBe('Amount must be more than 0.');
    });

    it.each(['10000000000000', '10,000,000,000,000.00'])(
      'given %p, past what a stored number keeps exactly > then the refusal says it is too large',
      (amount) => {
        expect(refusal({ ...valid, amount })).toBe(
          'Amount is too large for one order.',
        );
      },
    );

    it('given a number instead of text > then the refusal names the amount', () => {
      expect(refusal({ ...valid, amount: 1250 })).toBe(notANumber);
    });

    it('given an amount longer than 32 characters > then it is refused before it is read', () => {
      expect(refusal({ ...valid, amount: `1${'0'.repeat(32)}` })).toBe(
        notANumber,
      );
      expect(refusal({ ...valid, amount: `1${'0'.repeat(400)}` })).toBe(
        notANumber,
      );
      // 32 characters exactly is still read.
      expect(
        readMissingOrderClaimFields(
          { ...valid, amount: `${'0'.repeat(28)}1250` },
          now,
        ).amount,
      ).toBe(1250);
    });

    it('given a crafted 1 MiB amount > then the refusal comes at once (#5497 review H1)', () => {
      const crafted = `1${'a'.repeat(1024 * 1024)}1`;
      const started = performance.now();
      expect(refusal({ ...valid, amount: crafted })).toBe(notANumber);
      // The unanchored edge regex took about 5 s at 100 KB, minutes at 1 MiB.
      expect(performance.now() - started).toBeLessThan(500);
    });

    /**
     * #5497 review round 2 M1. The phone's "Check before sending" sheet
     * (MissingFillGuide.tsx) and the "Claim sent" receipt (MissingSentGuide.tsx)
     * show the typed amount as `Number(amount.replace(/,/g, "")) || 0`, and
     * builds already on phones keep that reading until they update. So every
     * amount this reader saves must be the figure those screens showed the
     * member. This walks every short string over the characters members type
     * or paste, plus grouped and decimal shapes, and checks each saved amount
     * against that reading.
     */
    describe('agreement with what the app showed the member', () => {
      const appShows = (typed: string): number =>
        Number(typed.replace(/,/g, '')) || 0;

      function savedAmount(typed: string): number | null {
        try {
          return readMissingOrderClaimFields({ ...valid, amount: typed }, now)
            .amount;
        } catch {
          return null;
        }
      }

      function* everyString(alphabet: string[], maxLength: number) {
        let layer = [''];
        for (let length = 1; length <= maxLength; length += 1) {
          layer = layer.flatMap((prefix) => alphabet.map((c) => prefix + c));
          yield* layer;
        }
      }

      function* shapedAmounts() {
        const wholes = ['0', '1', '12', '125', '1250', '12500', '1250000'];
        const groupers = ['', ',', '.', ' ', '\u00a0'];
        const decimals = [
          '',
          '.',
          '.5',
          '.50',
          '.505',
          ',',
          ',5',
          ',50',
          ',505',
        ];
        const marks = ['', '฿', '฿ ', 'THB ', '$', '+', '-'];
        const suffixes = ['', ' บาท', ' THB', '฿', ' ₫', ' '];
        for (const whole of wholes) {
          for (const grouper of groupers) {
            const grouped = grouper
              ? whole.replace(/\B(?=(\d{3})+$)/g, grouper)
              : whole;
            for (const decimal of decimals) {
              for (const mark of marks) {
                for (const suffix of suffixes) {
                  yield `${mark}${grouped}${decimal}${suffix}`;
                }
              }
            }
          }
        }
      }

      it('given any short text a member could type or paste > then a saved amount is the figure the app showed', () => {
        const alphabet = ['0', '1', '5', ',', '.', ' ', '-', '+', '฿', 'e'];
        const disagreements: string[] = [];
        let saved = 0;
        for (const typed of everyString(alphabet, 5)) {
          const amount = savedAmount(typed);
          if (amount === null) continue;
          saved += 1;
          if (amount !== appShows(typed)) disagreements.push(typed);
        }
        expect(disagreements).toEqual([]);
        // The walk reaches saved amounts, so the check above is not vacuous.
        expect(saved).toBeGreaterThan(1000);
      });

      it('given grouped, decimal and marked amounts > then a saved amount is the figure the app showed', () => {
        const disagreements: string[] = [];
        let saved = 0;
        for (const typed of shapedAmounts()) {
          const amount = savedAmount(typed);
          if (amount === null) continue;
          saved += 1;
          if (amount !== appShows(typed)) disagreements.push(typed);
        }
        expect(disagreements).toEqual([]);
        expect(saved).toBeGreaterThan(50);
      });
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

    it('given an order ID longer than 100 characters > then the refusal says how long it may be (#5497 review H1)', () => {
      expect(
        readMissingOrderClaimFields({ ...valid, orderId: 'A'.repeat(100) }, now)
          .orderId,
      ).toBe('A'.repeat(100));
      expect(refusal({ ...valid, orderId: 'A'.repeat(101) })).toBe(
        'Order ID must be 100 characters or fewer.',
      );
      expect(refusal({ ...valid, orderId: 'A'.repeat(1024 * 1024) })).toBe(
        'Order ID must be 100 characters or fewer.',
      );
    });
  });

  /**
   * #5497 review round 2 L3: the note was the one claim text field with no
   * cap. Multer accepts a 1 MiB text field, so each claim could store 1 MiB
   * of note for the admin to load.
   */
  describe('note', () => {
    it('given padding around it > then it is trimmed', () => {
      expect(
        readMissingOrderClaimFields(
          { ...valid, note: '  missing cashback ' },
          now,
        ).note,
      ).toBe('missing cashback');
    });

    it.each([undefined, ''])(
      'given no note (%p) > then the claim keeps an empty note',
      (note) => {
        expect(readMissingOrderClaimFields({ ...valid, note }, now).note).toBe(
          '',
        );
      },
    );

    it('given a note longer than 1000 characters > then the refusal says how long it may be', () => {
      expect(
        readMissingOrderClaimFields({ ...valid, note: 'ก'.repeat(1000) }, now)
          .note,
      ).toBe('ก'.repeat(1000));
      expect(refusal({ ...valid, note: 'ก'.repeat(1001) })).toBe(
        'Note must be 1000 characters or fewer.',
      );
      expect(refusal({ ...valid, note: 'a'.repeat(1024 * 1024) })).toBe(
        'Note must be 1000 characters or fewer.',
      );
    });
  });

  it('given every field wrong > then the refusal names all three, in form order', () => {
    expect(
      refusal({ orderId: ' ', amount: 'abc', purchaseDate: '30-10-26' }),
    ).toBe(
      'Order ID is required. Amount must be a number in baht, such as 1250 or 1,250.50. Purchase date must be a real date, such as 30-10-2026 (day-month-year).',
    );
  });
});
