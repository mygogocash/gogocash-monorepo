import { MongoAdminOfferReviewAdapter } from './admin-offer-review.mongo.adapter';
import { AdminService } from './admin.service';
import { HQ_ACCESS } from './scope/admin-geo-scope';

describe('AdminService.patchOfferCountryMembership', () => {
  const findById = jest.fn();
  const findByIdAndUpdate = jest.fn();
  const assertRegistered = jest.fn();

  function offerDoc(countries_iso: string[]) {
    return { _id: '507f1f77bcf86cd799439011', countries_iso, countries: '' };
  }

  /**
   * Hand-built rather than Nest-injected, so every collaborator the method
   * touches has to be attached here explicitly. #6402 Part 42: the offer
   * review port is the real adapter over the same model stand-ins.
   */
  function makeService() {
    const service = Object.create(AdminService.prototype) as AdminService;
    Object.assign(service as unknown as Record<string, unknown>, {
      offerReview: new MongoAdminOfferReviewAdapter(
        { findById, findByIdAndUpdate } as never,
        {} as never,
      ),
      countries: { assertRegistered },
    });
    return service;
  }

  beforeEach(() => {
    findById.mockReset();
    findByIdAndUpdate.mockReset();
    assertRegistered.mockReset();
    assertRegistered.mockImplementation(async (iso2: string) =>
      iso2.trim().toUpperCase(),
    );
  });

  it('adds ID without rewriting other markets', async () => {
    findById.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: async () => offerDoc(['TH', 'VN']),
        }),
      }),
    });
    findByIdAndUpdate.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: async () => offerDoc(['TH', 'VN', 'ID']),
        }),
      }),
    });
    const service = makeService();
    await expect(
      service.patchOfferCountryMembership(
        '507f1f77bcf86cd799439011',
        { market: 'ID', op: 'add' },
        HQ_ACCESS,
      ),
    ).resolves.toEqual({ countries_iso: ['TH', 'VN', 'ID'] });
    expect(findByIdAndUpdate).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      { $addToSet: { countries_iso: 'ID' } },
      { returnDocument: 'after' },
    );
  });

  it('adds MM without cloning tracking or rewriting other markets', async () => {
    findById.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: async () => offerDoc(['TH']),
        }),
      }),
    });
    findByIdAndUpdate.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: async () => offerDoc(['TH', 'MM']),
        }),
      }),
    });
    const service = makeService();
    await expect(
      service.patchOfferCountryMembership(
        '507f1f77bcf86cd799439011',
        { market: 'MM', op: 'add' },
        HQ_ACCESS,
      ),
    ).resolves.toEqual({ countries_iso: ['TH', 'MM'] });
    expect(findByIdAndUpdate).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      { $addToSet: { countries_iso: 'MM' } },
      { returnDocument: 'after' },
    );
  });
});
