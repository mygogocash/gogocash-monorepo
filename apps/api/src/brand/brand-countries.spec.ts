import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import {
  ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE,
  ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE,
} from '@gogocash/contracts';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { MongoBrandCountriesAdapter } from './brand-countries.mongo.adapter';
import { BrandCountriesService } from './brand-countries.service';
import { BrandService } from './brand.service';
import { BrandSchema } from './schemas/brand.schema';

/*
 * #4365 (BE-26): `PUT /brand/:id/countries` replaces a brand's country list.
 * Codes are ISO-2 from the country registry (trimmed, upper case, a repeat
 * dropped, order kept); an empty list means worldwide. Same access as the
 * other brand writes: brands:manage, the brand in the admin's markets, every
 * country added or removed in them, and worldwide only for head office or a
 * region. Each change is one Platform activity event, recorded before the
 * write (in the write's transaction once integrity v2 is on).
 *
 * Expand phase: the field is new and nothing customer-facing reads it yet.
 */

const REGISTRY = ['LA', 'PH', 'SG', 'TH', 'VN'];
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const TH_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const SEA_LEAD: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'PH', 'LA'],
};

// An open transaction, as `mongoTokenFor` reads it (#6464 Part 3).
const INTEGRITY_SESSION = {
  id: 'integrity-v2-session',
  transaction: { isActive: true },
};

function harness(
  stored: Record<string, unknown> | null = {
    brand_name: 'Shopee',
    is_global: false,
    default_country: 'Thailand',
  },
  options: {
    registry?: boolean;
    /** The registry read throws (a database error), not a missing service. */
    registryThrows?: boolean;
    variants?: Array<Record<string, unknown>>;
    /** Integrity v2 on: the write runs in withIntegrityMutation's session. */
    enforced?: boolean;
    /** The activity append fails. */
    appendFails?: boolean;
    /** The brand's stored `countries` at write time, when another save landed in between. */
    changedTo?: unknown[];
  } = {},
) {
  const brandId = new Types.ObjectId();
  const row = stored ? { _id: brandId, ...stored } : null;
  const live =
    row && options.changedTo ? { ...row, countries: options.changedTo } : row;
  const events: Array<{ event: Record<string, unknown>; session: unknown }> =
    [];
  // The update filter against the brand as stored at write time:
  // `{ countries: { $exists: false } }` or `{ countries: <the exact list> }`.
  const filterMatches = (filter: Record<string, unknown>): boolean => {
    if (!live) return false;
    if (!('countries' in filter)) return true;
    const wanted = filter.countries;
    if (wanted && typeof wanted === 'object' && '$exists' in wanted) {
      const exists = (wanted as { $exists: boolean }).$exists;
      return 'countries' in live === exists;
    }
    return (
      'countries' in live &&
      JSON.stringify(live.countries) === JSON.stringify(wanted)
    );
  };
  const brandModel = {
    // The save's read sees the brand as it was opened; a read after a missed
    // write sees it as stored then (`live`).
    findById: jest
      .fn()
      .mockImplementationOnce(() => ({
        lean: jest.fn().mockResolvedValue(row),
      }))
      .mockImplementation(() => ({ lean: jest.fn().mockResolvedValue(live) })),
    findOneAndUpdate: jest.fn(
      (
        filter: Record<string, unknown>,
        update: { $set: Record<string, unknown> },
        _options?: { session?: unknown },
      ) => ({
        lean: jest
          .fn()
          .mockResolvedValue(
            filterMatches(filter) ? { ...live, ...update.$set } : null,
          ),
      }),
    ),
  };
  const offerModel = {
    find: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(options.variants ?? []),
    })),
  };
  const categoryIntegrity = {
    withNormalWrite: jest.fn(
      ({
        legacy,
        enforced,
      }: {
        legacy: () => Promise<unknown>;
        enforced: () => Promise<unknown>;
      }) => (options.enforced ? enforced() : legacy()),
    ),
    // A transaction: a throw rolls back the events written in it.
    withIntegrityMutation: jest.fn(
      async (work: (session: unknown) => Promise<unknown>) => {
        const kept = events.length;
        try {
          return await work(INTEGRITY_SESSION);
        } catch (error) {
          events.splice(kept);
          throw error;
        }
      },
    ),
  };
  const adminActivity = {
    appendRequired: jest.fn(
      async (event: Record<string, unknown>, session?: unknown) => {
        if (options.appendFails) throw new Error('activity store down');
        events.push({ event, session });
      },
    ),
  };
  const countries = {
    listIso2Codes: options.registryThrows
      ? jest.fn().mockRejectedValue(new Error('connection reset'))
      : jest.fn().mockResolvedValue(REGISTRY),
  };
  const service = new BrandCountriesService(
    new MongoBrandCountriesAdapter(brandModel as never, offerModel as never),
    categoryIntegrity as never,
    adminActivity as never,
    options.registry === false ? undefined : (countries as never),
  );
  return {
    service,
    brandModel,
    adminActivity,
    categoryIntegrity,
    events,
    brandId,
  };
}

describe('Brand country list (#4365)', () => {
  // Review round 2, finding M1: the new routes live in their own service, so
  // a later fix does not touch the founder-locked brand.service.ts.
  it('lives outside the founder-locked BrandService', () => {
    for (const name of ['setCountries', 'checkShopSlug']) {
      expect(name in BrandService.prototype).toBe(false);
      expect(name in BrandCountriesService.prototype).toBe(true);
    }
  });

  it('keeps the countries as ISO-2 codes: trimmed, upper case, a repeat dropped, order kept', async () => {
    const { service, brandModel, brandId } = harness();

    await expect(
      service.setCountries(
        String(brandId),
        [' vn', 'TH', 'th', 'PH'],
        HQ_ACCESS,
        ACTOR,
      ),
    ).resolves.toEqual({
      id: String(brandId),
      countries: ['VN', 'TH', 'PH'],
      worldwide: false,
    });
    const [filter, update] = brandModel.findOneAndUpdate.mock.calls[0] as [
      { _id: Types.ObjectId },
      { $set: Record<string, unknown> },
    ];
    expect(String(filter._id)).toBe(String(brandId));
    expect(update.$set).toEqual({ countries: ['VN', 'TH', 'PH'] });
  });

  it('reads an empty list as worldwide', async () => {
    const { service, brandId } = harness();

    await expect(
      service.setCountries(String(brandId), [], HQ_ACCESS, ACTOR),
    ).resolves.toEqual({ id: String(brandId), countries: [], worldwide: true });
  });

  it.each([['ZZ'], ['THA'], ['T'], [''], [7], [null]])(
    'refuses %j with the ISO-2 words and writes nothing',
    async (code) => {
      const { service, brandModel, adminActivity, brandId } = harness();

      const attempt = service.setCountries(
        String(brandId),
        ['TH', code as never],
        HQ_ACCESS,
        ACTOR,
      );

      await expect(attempt).rejects.toThrow(BadRequestException);
      await expect(attempt).rejects.toThrow(
        ADMIN_V2_BRAND_COUNTRIES_BAD_CODE_MESSAGE,
      );
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    },
  );

  it('answers Brand not found for a missing brand and for an id that is not one', async () => {
    const missing = harness(null);
    await expect(
      missing.service.setCountries(
        String(missing.brandId),
        ['TH'],
        HQ_ACCESS,
        ACTOR,
      ),
    ).rejects.toThrow(
      new NotFoundException(ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE),
    );

    const bad = harness();
    await expect(
      bad.service.setCountries('not-a-brand', ['TH'], HQ_ACCESS, ACTOR),
    ).rejects.toThrow(
      new NotFoundException(ADMIN_V2_BRAND_COUNTRIES_NOT_FOUND_MESSAGE),
    );
    expect(missing.adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it('records one Platform activity event with the list before and after', async () => {
    const { service, events, brandId } = harness({
      brand_name: 'Shopee',
      is_global: false,
      default_country: 'Thailand',
      countries: ['TH'],
    });

    await service.setCountries(String(brandId), ['TH', 'VN'], HQ_ACCESS, ACTOR);

    expect(events).toHaveLength(1);
    expect(events[0].event).toMatchObject({
      actor_type: 'admin',
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'brand.countries.updated',
      entity_type: 'brand',
      entity_id: String(brandId),
      summary: 'Set the brand countries to TH, VN (was TH)',
      metadata: expect.objectContaining({
        brand_name: 'Shopee',
        countries_before: ['TH'],
        countries: ['TH', 'VN'],
        worldwide: false,
      }),
    });
  });

  it('writes nothing and records nothing when the list is unchanged', async () => {
    const { service, brandModel, events, brandId } = harness({
      brand_name: 'Shopee',
      countries: ['TH', 'VN'],
    });

    await expect(
      service.setCountries(String(brandId), ['th', 'VN'], HQ_ACCESS, ACTOR),
    ).resolves.toEqual({
      id: String(brandId),
      countries: ['TH', 'VN'],
      worldwide: false,
    });
    expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(events).toHaveLength(0);
  });

  it('needs a signed-in admin, so the change is never unrecorded', async () => {
    const { service, brandModel, brandId } = harness();

    await expect(
      service.setCountries(String(brandId), ['TH'], HQ_ACCESS, {
        id: '',
        label: '',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('fails closed when the country registry cannot be read', async () => {
    const { service, brandModel, brandId } = harness(undefined, {
      registry: false,
    });

    await expect(
      service.setCountries(String(brandId), ['TH'], HQ_ACCESS, ACTOR),
    ).rejects.toThrow(ServiceUnavailableException);
    expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  // Review round 1, finding 3 (mutant R9): a read that throws, not only a
  // missing service, fails closed.
  it('fails closed when the country registry read throws', async () => {
    const { service, brandModel, adminActivity, brandId } = harness(undefined, {
      registryThrows: true,
    });

    const attempt = service.setCountries(
      String(brandId),
      ['TH'],
      HQ_ACCESS,
      ACTOR,
    );

    await expect(attempt).rejects.toThrow(ServiceUnavailableException);
    await expect(attempt).rejects.toThrow(
      'The country list cannot be read right now. Try again.',
    );
    expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  // Review round 1, finding 3 (mutant R4): a change must never land
  // unrecorded.
  it('writes nothing when the activity event cannot be recorded', async () => {
    const { service, brandModel, brandId } = harness(undefined, {
      appendFails: true,
    });

    await expect(
      service.setCountries(String(brandId), ['TH', 'VN'], HQ_ACCESS, ACTOR),
    ).rejects.toThrow('activity store down');
    expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  // Review round 1, finding 3 (mutant R3).
  it('records the event and writes the list in the same integrity v2 session', async () => {
    const { service, brandModel, categoryIntegrity, events, brandId } = harness(
      undefined,
      { enforced: true },
    );

    await service.setCountries(String(brandId), ['TH', 'VN'], HQ_ACCESS, ACTOR);

    expect(categoryIntegrity.withIntegrityMutation).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
    expect(events[0].session).toBe(INTEGRITY_SESSION);
    expect(brandModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const writeOptions = brandModel.findOneAndUpdate.mock.calls[0][2];
    expect(writeOptions?.session).toBe(INTEGRITY_SESSION);
  });

  describe('a save that raced another (review round 1, finding 4)', () => {
    it('writes only while the list is still the one it read', async () => {
      const { service, brandModel, brandId } = harness({
        brand_name: 'Shopee',
        countries: ['TH', 'VN'],
      });

      await service.setCountries(
        String(brandId),
        ['TH', 'VN', 'LA'],
        HQ_ACCESS,
        ACTOR,
      );

      expect(brandModel.findOneAndUpdate.mock.calls[0][0]).toEqual({
        _id: brandId,
        countries: ['TH', 'VN'],
      });
    });

    it('writes a brand with no list yet only while it still has none', async () => {
      const { service, brandModel, brandId } = harness();

      await service.setCountries(String(brandId), ['TH'], HQ_ACCESS, ACTOR);

      expect(brandModel.findOneAndUpdate.mock.calls[0][0]).toEqual({
        _id: brandId,
        countries: { $exists: false },
      });
    });

    it('answers 409 and keeps the other save when the list changed since it was read', async () => {
      const { service, brandId } = harness(
        { brand_name: 'Shopee', countries: ['TH', 'VN'] },
        { changedTo: ['TH', 'VN', 'SG'] },
      );

      const attempt = service.setCountries(
        String(brandId),
        ['TH', 'VN', 'LA'],
        HQ_ACCESS,
        ACTOR,
      );

      await expect(attempt).rejects.toThrow(ConflictException);
      await expect(attempt).rejects.toThrow(
        ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE,
      );
    });

    it('answers 409 when a brand with no list got one since it was read', async () => {
      const { service, brandId } = harness(undefined, { changedTo: ['VN'] });

      await expect(
        service.setCountries(String(brandId), ['TH'], HQ_ACCESS, ACTOR),
      ).rejects.toThrow(ConflictException);
    });

    // Review round 4, finding L2: a double click or a retry sends the same
    // list twice. The second save misses its guarded write, but the list is
    // already the one it sent, so it answers 200 like the first.
    it.each([
      ['before integrity v2', false],
      ['with integrity v2', true],
    ])(
      '%s, answers 200 when the list is already the one sent since it was read',
      async (_path, enforced) => {
        const { service, brandModel, brandId } = harness(
          { brand_name: 'Shopee', countries: ['TH', 'VN'] },
          { changedTo: ['TH', 'VN', 'LA'], enforced },
        );

        await expect(
          service.setCountries(
            String(brandId),
            ['TH', 'VN', 'LA'],
            HQ_ACCESS,
            ACTOR,
          ),
        ).resolves.toEqual({
          id: String(brandId),
          countries: ['TH', 'VN', 'LA'],
          worldwide: false,
        });
        expect(brandModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['a repeated save', ['TH', 'VN', 'LA']],
      ['a lost race', ['TH', 'VN', 'SG']],
    ])(
      'with integrity v2, %s leaves no event: the transaction drops it',
      async (_case, changedTo) => {
        const { service, events, brandId } = harness(
          { brand_name: 'Shopee', countries: ['TH', 'VN'] },
          { changedTo, enforced: true },
        );

        await service
          .setCountries(String(brandId), ['TH', 'VN', 'LA'], HQ_ACCESS, ACTOR)
          .catch(() => undefined);

        expect(events).toHaveLength(0);
      },
    );

    // Before integrity v2 the event is written outside any transaction (so a
    // change never lands unrecorded), and a save that misses cannot take it
    // back. A second event says the change did not land.
    it('before integrity v2, a lost race records that its change did not land, and answers 409', async () => {
      const { service, events, brandId } = harness(
        { brand_name: 'Shopee', countries: ['TH', 'VN'] },
        { changedTo: ['TH', 'VN', 'SG'] },
      );

      await expect(
        service.setCountries(
          String(brandId),
          ['TH', 'VN', 'LA'],
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(ADMIN_V2_BRAND_COUNTRIES_CHANGED_MESSAGE);

      expect(events.map(({ event }) => event.action)).toEqual([
        'brand.countries.updated',
        'brand.countries.update_not_applied',
      ]);
      expect(events[1]).toEqual({
        session: undefined,
        event: {
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'ops@gogocash.co',
          action: 'brand.countries.update_not_applied',
          entity_type: 'brand',
          entity_id: String(brandId),
          summary:
            'Did not set the brand countries to TH, VN, LA: another save changed them first (now TH, VN, SG)',
          metadata: {
            ...(events[0].event.metadata as Record<string, unknown>),
            countries_now: ['TH', 'VN', 'SG'],
          },
        },
      });
    });

    it('before integrity v2, a repeated save records that its change did not land, as the list was already set, and answers 200', async () => {
      const { service, events, brandId } = harness(
        { brand_name: 'Shopee', countries: ['TH', 'VN'] },
        { changedTo: ['TH', 'VN', 'LA'] },
      );

      await service.setCountries(
        String(brandId),
        ['TH', 'VN', 'LA'],
        HQ_ACCESS,
        ACTOR,
      );

      expect(events.map(({ event }) => event.action)).toEqual([
        'brand.countries.updated',
        'brand.countries.update_not_applied',
      ]);
      expect(events[1].event).toMatchObject({
        summary:
          'Did not set the brand countries to TH, VN, LA: an earlier save had already set them',
        metadata: expect.objectContaining({
          countries_before: ['TH', 'VN'],
          countries: ['TH', 'VN', 'LA'],
          countries_now: ['TH', 'VN', 'LA'],
        }),
      });
    });

    it('before integrity v2, a save whose brand was deleted since it was read records that its change did not land, and answers 409', async () => {
      const { service, brandModel, events, brandId } = harness({
        brand_name: 'Shopee',
        countries: ['TH', 'VN'],
      });
      // Gone by the time of the write: the guarded update and the re-read
      // both find nothing.
      brandModel.findOneAndUpdate.mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue(null),
      });
      brandModel.findById.mockImplementation(() => ({
        lean: jest.fn().mockResolvedValue(null),
      }));

      await expect(
        service.setCountries(String(brandId), ['TH'], HQ_ACCESS, ACTOR),
      ).rejects.toThrow(ConflictException);
      expect(events[1]?.event).toMatchObject({
        action: 'brand.countries.update_not_applied',
        summary:
          'Did not set the brand countries to TH: another save changed them first (now not set)',
        metadata: expect.objectContaining({ countries_now: null }),
      });
    });
  });

  describe('the event markets (review round 1, finding 6)', () => {
    it('name every market before and after, so a dropped market sees the change', async () => {
      const { service, events, brandId } = harness({
        brand_name: 'Shopee',
        countries: ['TH', 'VN'],
      });

      await service.setCountries(String(brandId), ['TH'], HQ_ACCESS, ACTOR);

      expect(events[0].event.metadata).toMatchObject({ market: ['TH', 'VN'] });
    });

    it('name the countries a brand with no list reads as, not only the new list', async () => {
      const { service, events, brandId } = harness(
        { brand_name: 'Shopee', is_global: false, default_country: 'Thailand' },
        { variants: [{ countries_iso: ['VN'] }] },
      );

      await service.setCountries(String(brandId), ['TH'], HQ_ACCESS, ACTOR);

      expect(events[0].event.metadata).toMatchObject({
        market: ['TH', 'VN'],
        countries_before: null,
      });
    });
  });

  describe('market scope', () => {
    it('lets a country team set its own country on its brand', async () => {
      const { service, brandId } = harness();

      await expect(
        service.setCountries(String(brandId), ['TH'], TH_TEAM, ACTOR),
      ).resolves.toMatchObject({ countries: ['TH'] });
    });

    it('refuses a country team adding a country outside its markets', async () => {
      const { service, brandModel, brandId } = harness();

      await expect(
        service.setCountries(String(brandId), ['TH', 'VN'], TH_TEAM, ACTOR),
      ).rejects.toThrow(ForbiddenException);
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('refuses a country team removing a country outside its markets', async () => {
      const { service, brandModel, brandId } = harness({
        brand_name: 'Shopee',
        default_country: 'Thailand',
        countries: ['TH', 'VN'],
      });

      await expect(
        service.setCountries(String(brandId), ['TH'], TH_TEAM, ACTOR),
      ).rejects.toThrow(ForbiddenException);
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('reads a brand with no list yet as the backfill would fill it, so a country team cannot drop another market', async () => {
      const { service, brandModel, brandId } = harness(
        { brand_name: 'Shopee', is_global: false, default_country: 'Thailand' },
        { variants: [{ countries_iso: ['TH'] }, { countries_iso: ['VN'] }] },
      );

      await expect(
        service.setCountries(String(brandId), ['TH'], TH_TEAM, ACTOR),
      ).rejects.toThrow(ForbiddenException);
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('lets a country team set a brand with no list yet when only its own market is dropped or kept', async () => {
      const { service, brandId } = harness(
        { brand_name: 'Shopee', is_global: false, default_country: 'Thailand' },
        { variants: [{ countries_iso: ['TH'] }] },
      );

      await expect(
        service.setCountries(String(brandId), ['TH'], TH_TEAM, ACTOR),
      ).resolves.toMatchObject({ countries: ['TH'] });
    });

    it('refuses a country team making a brand worldwide', async () => {
      const { service, brandModel, brandId } = harness();

      await expect(
        service.setCountries(String(brandId), [], TH_TEAM, ACTOR),
      ).rejects.toThrow(
        'Country teams cannot change worldwide brand settings.',
      );
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('refuses a country team narrowing a worldwide brand', async () => {
      const { service, brandModel, brandId } = harness({
        brand_name: 'Agoda',
        is_global: true,
        default_country: 'Thailand',
      });

      await expect(
        service.setCountries(String(brandId), ['TH'], TH_TEAM, ACTOR),
      ).rejects.toThrow(ForbiddenException);
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // Review round 1, finding 3 (mutant R2): the route itself can store []
    // on a brand that is not `is_global`, so a stored [] reads as worldwide.
    it('refuses a country team narrowing a brand whose stored list is worldwide', async () => {
      const { service, brandModel, brandId } = harness({
        brand_name: 'Agoda',
        is_global: false,
        default_country: 'Thailand',
        countries: [],
      });

      await expect(
        service.setCountries(String(brandId), ['TH'], TH_TEAM, ACTOR),
      ).rejects.toThrow(
        'Country teams cannot change worldwide brand settings.',
      );
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // Review round 1, finding 5: a program with an INTERNATIONAL or GLOBAL
    // token, or `is_global`, is sold in every market (#728, #2186), so a
    // brand with no list that has one reads as worldwide.
    it.each([
      [{ countries_iso: ['TH', 'INTERNATIONAL'] }],
      [{ countries_iso: ['GLOBAL'] }],
      [{ countries_iso: ['TH'], is_global: true }],
    ])(
      'refuses a country team narrowing a brand with no list whose program %j is sold everywhere',
      async (program) => {
        const { service, brandModel, brandId } = harness(
          {
            brand_name: 'Agoda',
            is_global: false,
            default_country: 'Thailand',
          },
          { variants: [program] },
        );

        await expect(
          service.setCountries(String(brandId), ['TH'], TH_TEAM, ACTOR),
        ).rejects.toThrow(
          'Country teams cannot change worldwide brand settings.',
        );
        expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    // Review round 1, finding 3 (mutant R5): checking only the changed codes
    // lets a reorder, or a first write of the same list, through.
    it('refuses a country team reordering the list of a brand outside its markets', async () => {
      const { service, brandModel, adminActivity, brandId } = harness(
        {
          brand_name: 'Lazada VN',
          is_global: false,
          default_country: 'VN',
          countries: ['VN', 'LA'],
        },
        { variants: [{ countries_iso: ['VN'] }] },
      );

      await expect(
        service.setCountries(String(brandId), ['LA', 'VN'], TH_TEAM, ACTOR),
      ).rejects.toThrow(ForbiddenException);
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('refuses a country team writing the first list of a brand outside its markets', async () => {
      const { service, brandModel, adminActivity, brandId } = harness(
        { brand_name: 'Lazada VN', is_global: false, default_country: 'VN' },
        { variants: [{ countries_iso: ['VN'] }] },
      );

      await expect(
        service.setCountries(String(brandId), ['VN'], TH_TEAM, ACTOR),
      ).rejects.toThrow(ForbiddenException);
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('lets a region lead make a brand in its region worldwide', async () => {
      const { service, brandId } = harness();

      await expect(
        service.setCountries(String(brandId), [], SEA_LEAD, ACTOR),
      ).resolves.toMatchObject({ worldwide: true });
    });

    it('refuses a brand outside the admin markets before any write', async () => {
      const { service, brandModel, brandId } = harness(
        { brand_name: 'Lazada VN', is_global: false, default_country: 'VN' },
        { variants: [{ countries_iso: ['VN'] }] },
      );

      await expect(
        service.setCountries(String(brandId), ['TH'], TH_TEAM, ACTOR),
      ).rejects.toThrow(ForbiddenException);
      expect(brandModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  it('stores the list on the brand schema, absent until set (expand phase)', () => {
    const path = BrandSchema.path('countries') as unknown as {
      instance: string;
      options: { default?: unknown };
    };
    expect(path).toBeDefined();
    expect(path.instance).toBe('Array');
    expect(path.options.default).toBeUndefined();
  });
});
