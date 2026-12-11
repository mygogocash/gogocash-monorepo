import type { OfferCatalogueReadPort } from './offer-catalogue-read.port';
import { OfferService } from './offer.service';

/**
 * Product rule, 6 Dec 2026: from the January 2027 GGQ only that month's task
 * brands give extra points. The customer list of extra-point brands must show
 * exactly what pays, so a quest that stores no task brands shows none, and a
 * brand's own extra_point is never read for it.
 *
 * A quest that started earlier keeps the brand list it ran with.
 */
function serviceOver(quest: Record<string, unknown> | null) {
  const findLegacyExtraPointOffers = jest
    .fn()
    .mockResolvedValue([
      { _id: 'central', offer_name: 'Central', extra_point: 150 },
    ]);
  const catalogueRead = {
    findCurrentGgqQuest: jest.fn().mockResolvedValue(quest),
    findLegacyExtraPointOffers,
  };
  const service = Object.create(OfferService.prototype) as OfferService;
  Object.assign(service as unknown as Record<string, unknown>, {
    catalogueRead: catalogueRead as unknown as OfferCatalogueReadPort,
    withAutoBrandCardTags: async (rows: unknown[]) => rows,
    projectLinkedBrandPresentation: async (rows: unknown[]) => rows,
  });
  return { service, findLegacyExtraPointOffers };
}

describe('OfferService.getOfferExtraPoint and the task-brands-only rule', () => {
  it('given the January 2027 quest with no task brands > then no brand is listed and no brand number is read', async () => {
    const { service, findLegacyExtraPointOffers } = serviceOver({
      reward_model: 'legacy_v1',
      start_date: new Date('2026-12-31T17:00:00.000Z'),
      tasks: [],
    });

    await expect(service.getOfferExtraPoint()).resolves.toEqual([]);
    expect(findLegacyExtraPointOffers).not.toHaveBeenCalled();
  });

  it('given the December 2026 quest with no task brands > then brands with their own extra points are still listed', async () => {
    const { service, findLegacyExtraPointOffers } = serviceOver({
      reward_model: 'legacy_v1',
      start_date: new Date('2026-11-30T17:00:00.000Z'),
      tasks: [],
    });

    const rows = (await service.getOfferExtraPoint()) as Array<
      Record<string, unknown>
    >;
    expect(findLegacyExtraPointOffers).toHaveBeenCalledTimes(1);
    expect(rows.map((row) => row.extra_point)).toEqual([150]);
  });

  // Review round 1: between two GGQs, or when no quest is found, there is no
  // quest start to read, so the clock decides. From 1 Jan 2027 Bangkok no
  // brand's own extra_point is listed even then.
  describe('given no current quest', () => {
    afterEach(() => jest.useRealTimers());

    it('given it is January 2027 > then no brand is listed and no brand number is read', async () => {
      jest.useFakeTimers({ now: new Date('2027-01-05T05:00:00.000Z') });
      const { service, findLegacyExtraPointOffers } = serviceOver(null);

      await expect(service.getOfferExtraPoint()).resolves.toEqual([]);
      expect(findLegacyExtraPointOffers).not.toHaveBeenCalled();
    });

    it('given it is still December 2026 > then brands with their own extra points are still listed', async () => {
      jest.useFakeTimers({ now: new Date('2026-12-31T16:59:59.999Z') });
      const { service, findLegacyExtraPointOffers } = serviceOver(null);

      const rows = (await service.getOfferExtraPoint()) as Array<
        Record<string, unknown>
      >;
      expect(findLegacyExtraPointOffers).toHaveBeenCalledTimes(1);
      expect(rows.map((row) => row.extra_point)).toEqual([150]);
    });
  });
});
