import {
  TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS,
  TAPS_VS_CONVERSIONS_WEEKLY_ENABLED_ENV,
  conversionProgramme,
  conversionsPerTapPercent,
  isTapsVsConversionsWeeklyEnabled,
  mergeTapConversionRows,
} from './taps-vs-conversions-weekly';

const networkName = (source: string) => `net:${source}`;

interface Side {
  source: string;
  offer_id: number;
  shop: string;
  count: number;
}

const side = (
  source: string,
  offerId: number,
  shop: string,
  count: number,
): Side => ({ source, offer_id: offerId, shop, count });

const merge = (taps: Side[], conversions: Side[] = [], maxRows?: number) =>
  mergeTapConversionRows({ taps, conversions, networkName, maxRows });

describe('taps vs conversions weekly (#3096): pure module', () => {
  const OLD_SWITCH = process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED;
  afterEach(() => {
    if (OLD_SWITCH === undefined) {
      delete process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED;
    } else {
      process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED = OLD_SWITCH;
    }
  });

  describe('the switch', () => {
    it('is on only for the literal 1', () => {
      expect(isTapsVsConversionsWeeklyEnabled('1')).toBe(true);
    });

    it.each([undefined, '', '0', 'true', 'TRUE', ' 1 ', '1 ', 'yes'])(
      'stays off for %p',
      (raw) => {
        expect(isTapsVsConversionsWeeklyEnabled(raw)).toBe(false);
      },
    );

    it('reads the variable when no value is passed', () => {
      process.env.TAPS_VS_CONVERSIONS_WEEKLY_ENABLED = '1';
      expect(isTapsVsConversionsWeeklyEnabled()).toBe(true);
    });

    it('names its variable', () => {
      expect(TAPS_VS_CONVERSIONS_WEEKLY_ENABLED_ENV).toBe(
        'TAPS_VS_CONVERSIONS_WEEKLY_ENABLED',
      );
    });
  });

  describe('conversions per tap', () => {
    it.each([
      [10, 8, '80%'],
      [1932, 1202, '62%'],
      [10, 0, '0%'],
      [3, 5, '167%'],
      [10, NaN, '0%'],
      [10, -2, '0%'],
    ])('%d taps and %d conversions read %s', (taps, conversions, expected) => {
      expect(conversionsPerTapPercent(taps, conversions)).toBe(expected);
    });

    it.each([
      [0, 5],
      [-1, 5],
      [NaN, 5],
    ])('%d taps reads "No taps"', (taps, conversions) => {
      expect(conversionsPerTapPercent(taps, conversions)).toBe('No taps');
    });
  });

  describe('the programme a conversion belongs to', () => {
    it('keys an ordinary row by its source and offer id', () => {
      expect(
        conversionProgramme({ source: 'involve', offer_id: 5031 }),
      ).toEqual({ source: 'involve', offer_id: 5031 });
    });

    it.each([undefined, null, '  '])(
      'defaults a %p source to involve, the schema default',
      (source) => {
        expect(conversionProgramme({ source, offer_id: 5031 })).toEqual({
          source: 'involve',
          offer_id: 5031,
        });
      },
    );

    it('keeps another partner source', () => {
      expect(conversionProgramme({ source: 'optimise', offer_id: 77 })).toEqual(
        { source: 'optimise', offer_id: 77 },
      );
    });

    it('keys a manual programme conversion by its catalogue id', () => {
      expect(
        conversionProgramme({
          source: 'involve',
          offer_id: 5031,
          catalog_offer_source: 'manual',
          catalog_offer_id: 900001,
        }),
      ).toEqual({ source: 'manual', offer_id: 900001 });
    });

    it.each([null, 0, -5, 1.5, '900001'])(
      'keeps the partner identity when the manual catalogue id is %p',
      (catalogOfferId) => {
        expect(
          conversionProgramme({
            source: 'involve',
            offer_id: 5031,
            catalog_offer_source: 'manual',
            catalog_offer_id: catalogOfferId,
          }),
        ).toEqual({ source: 'involve', offer_id: 5031 });
      },
    );

    it('keeps the partner identity for a catalogue stamp that is not manual', () => {
      expect(
        conversionProgramme({
          source: 'involve',
          offer_id: 5031,
          catalog_offer_source: 'involve',
          catalog_offer_id: 900001,
        }),
      ).toEqual({ source: 'involve', offer_id: 5031 });
    });

    it.each([0, -1, 1.5, '5031', null, undefined, NaN])(
      'has no programme for offer id %p',
      (offerId) => {
        expect(
          conversionProgramme({ source: 'involve', offer_id: offerId }),
        ).toBeNull();
      },
    );
  });

  describe('merging the two sides', () => {
    it('joins the taps and the conversions of one programme', () => {
      expect(
        merge(
          [side('involve', 5031, 'Shopee TH - CPS', 100)],
          [side('involve', 5031, 'Shopee TH - CPS', 62)],
        ),
      ).toEqual({
        rows: [
          {
            source: 'involve',
            network: 'net:involve',
            offer_id: 5031,
            shop: 'Shopee TH - CPS',
            taps: 100,
            conversions: 62,
            conversions_per_tap: '62%',
          },
        ],
        shops: 1,
        totalTaps: 100,
        totalConversions: 62,
        trimmed: 0,
      });
    });

    it('keeps a shop with conversions and no recorded tap', () => {
      expect(merge([], [side('involve', 7, 'Quiet shop', 12)]).rows).toEqual([
        expect.objectContaining({
          shop: 'Quiet shop',
          taps: 0,
          conversions: 12,
          conversions_per_tap: 'No taps',
        }),
      ]);
    });

    it('keeps a shop with taps and no conversion at 0%', () => {
      expect(merge([side('involve', 7, 'Tap only', 9)], []).rows).toEqual([
        expect.objectContaining({
          shop: 'Tap only',
          taps: 9,
          conversions: 0,
          conversions_per_tap: '0%',
        }),
      ]);
    });

    it('keeps the same offer id under two partners as two rows', () => {
      const result = merge([
        side('involve', 7, 'Involve shop', 3),
        side('optimise', 7, 'Optimise shop', 4),
      ]);
      expect(
        result.rows.map((row) => `${row.source}:${row.offer_id}`).sort(),
      ).toEqual(['involve:7', 'optimise:7']);
      expect(result.shops).toBe(2);
    });

    it('names a shop from a row that has a name, else reads Offer <id>', () => {
      expect(
        merge([side('involve', 9, '', 5)], [side('involve', 9, 'Named', 2)])
          .rows,
      ).toEqual([expect.objectContaining({ shop: 'Named' })]);
      expect(merge([side('involve', 9, '', 5)]).rows).toEqual([
        expect.objectContaining({ shop: 'Offer 9' }),
      ]);
    });

    it('drops rows with no positive offer id and rows with a zero count', () => {
      expect(
        merge([
          side('involve', 0, 'No id', 5),
          side('involve', 2.5, 'Fraction', 5),
          side('involve', 8, 'Zero count', 0),
        ]),
      ).toEqual({
        rows: [],
        shops: 0,
        totalTaps: 0,
        totalConversions: 0,
        trimmed: 0,
      });
    });

    it('lists the busiest shop first: by the larger count, then taps, then name', () => {
      const result = merge(
        [
          side('involve', 1, 'Alpha', 5),
          side('involve', 2, 'Bravo', 30),
          side('involve', 3, 'Charlie', 30),
          side('involve', 4, 'Delta', 20),
          side('involve', 5, 'Echo', 25),
        ],
        [
          side('involve', 1, 'Alpha', 40),
          side('involve', 2, 'Bravo', 10),
          side('involve', 3, 'Charlie', 30),
          side('involve', 4, 'Delta', 25),
          side('involve', 5, 'Echo', 25),
        ],
      );
      expect(result.rows.map((row) => row.shop)).toEqual([
        'Alpha',
        'Bravo',
        'Charlie',
        'Echo',
        'Delta',
      ]);
    });

    it('trims the table to the limit but still counts every shop', () => {
      const result = merge(
        [
          side('involve', 1, 'Shop 1', 10),
          side('involve', 2, 'Shop 2', 9),
          side('involve', 3, 'Shop 3', 8),
        ],
        [],
        2,
      );
      expect(result.rows.map((row) => row.shop)).toEqual(['Shop 1', 'Shop 2']);
      expect(result.shops).toBe(3);
      expect(result.totalTaps).toBe(27);
      expect(result.trimmed).toBe(1);
    });

    it('caps the table at 60 shops, the number the catalog copy states', () => {
      expect(TAPS_VS_CONVERSIONS_MAX_TABLE_ROWS).toBe(60);
    });
  });
});
