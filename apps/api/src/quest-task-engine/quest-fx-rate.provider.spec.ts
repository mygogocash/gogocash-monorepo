import { Logger } from '@nestjs/common';
import { fallbackFxRateBand } from 'src/fx/fallback-fx-sanity';
import {
  completedFxReferenceDate,
  DefaultQuestFxRateProvider,
} from './quest-fx-rate.provider';

describe('DefaultQuestFxRateProvider', () => {
  afterEach(() => jest.restoreAllMocks());

  it('derives a stable completed reference date from the immutable transition', () => {
    expect(completedFxReferenceDate(new Date('2026-07-17T23:59:59.000Z'))).toBe(
      '2026-07-16',
    );
    expect(completedFxReferenceDate(new Date('2026-07-17T00:00:00.000Z'))).toBe(
      '2026-07-16',
    );
  });

  it('requests a provider-pinned historical quote rather than a retry-time latest rate', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        date: '2026-07-16',
        base: 'USD',
        quote: 'THB',
        rate: 35.25,
      }),
    } as never);
    const provider = new DefaultQuestFxRateProvider();
    const at = new Date('2026-07-17T05:00:00.000Z');

    await expect(provider.quoteToThb('usd', at)).resolves.toEqual({
      rate: 35.25,
      as_of: new Date('2026-07-16T00:00:00.000Z'),
      source: 'frankfurter:v2:ECB',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.frankfurter.dev/v2/rate/USD/THB?date=2026-07-16&providers=ECB',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('rejects an upstream quote newer than the requested completed date', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        date: '2026-07-17',
        rate: 35.25,
      }),
    } as never);
    const provider = new DefaultQuestFxRateProvider();

    await expect(
      provider.quoteToThb('USD', new Date('2026-07-17T05:00:00.000Z')),
    ).resolves.toBeNull();
  });

  /**
   * #5862 (#5869 review R8): the ECB quote is held to the same per-currency
   * band as the exchangerate-api.com fallback (`fallback-fx-sanity.ts`). A
   * quote outside it is treated as no quote, like any other unavailable answer.
   */
  describe('plausibility band (#5869 review R8)', () => {
    const AT = new Date('2026-07-17T05:00:00.000Z');

    function ecbAnswers(rate: unknown) {
      return jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: jest.fn().mockResolvedValue({ date: '2026-07-16', rate }),
      } as never);
    }

    beforeEach(() => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });

    it('given a USD quote that is a unit slip (THB per USD read as USD per THB) > then no quote', async () => {
      ecbAnswers(0.0285);

      await expect(
        new DefaultQuestFxRateProvider().quoteToThb('USD', AT),
      ).resolves.toBeNull();
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringMatching(/USD.*THB.*0\.0285/),
      );
    });

    it('given an IDR quote 1,000 times too high > then no quote', async () => {
      ecbAnswers(2);

      await expect(
        new DefaultQuestFxRateProvider().quoteToThb('idr', AT),
      ).resolves.toBeNull();
    });

    it('given a plausible MYR quote > then the quote is returned unchanged', async () => {
      ecbAnswers(7.4);

      await expect(
        new DefaultQuestFxRateProvider().quoteToThb('MYR', AT),
      ).resolves.toEqual({
        rate: 7.4,
        as_of: new Date('2026-07-16T00:00:00.000Z'),
        source: 'frankfurter:v2:ECB',
      });
      expect(Logger.prototype.warn).not.toHaveBeenCalled();
    });

    it('keeps a quote on either edge of the band and refuses one just past it', async () => {
      const band = fallbackFxRateBand('USD', 'THB');
      expect(band).not.toBeNull();
      const provider = new DefaultQuestFxRateProvider();
      const quote = async (rate: number) => {
        ecbAnswers(rate);
        return (await provider.quoteToThb('USD', AT))?.rate ?? null;
      };

      await expect(quote(band!.min)).resolves.toBe(band!.min);
      await expect(quote(band!.max)).resolves.toBe(band!.max);
      await expect(quote(band!.min * 0.999)).resolves.toBeNull();
      await expect(quote(band!.max * 1.001)).resolves.toBeNull();
    });

    it('given a currency with no band (EUR) > then the quote is not checked, as in the fallback', async () => {
      ecbAnswers(38);

      await expect(
        new DefaultQuestFxRateProvider().quoteToThb('EUR', AT),
      ).resolves.toEqual(expect.objectContaining({ rate: 38 }));
    });
  });
});
