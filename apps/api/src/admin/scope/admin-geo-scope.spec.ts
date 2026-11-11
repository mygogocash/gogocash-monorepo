import { BadRequestException, ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  HQ_SCOPE,
  SEA_ADMIN_REGION,
  activityGeoMetadata,
  adminRosterScopeFilter,
  ADMIN_GEO_MINTING_HQ_ONLY,
  assertActorCanInvite,
  assertBrandMutable,
  assertBrandReadable,
  assertCanMutateGlobal,
  assertCanMutateThbList,
  assertInScope,
  assertMintingIsHq,
  assertOfferReadable,
  assertOfferWritable,
  brandIsMutable,
  brandIsReadable,
  brandMediaEditRights,
  clampRequestedCountry,
  clampRequestedMarket,
  canMutateGlobalBrand,
  countrySetInClause,
  marketScopeFilter,
  mergeMarketScope,
  mergeMemberMarketScope,
  isEmptyCountryAssignment,
  marketCodesOf,
  defaultCountryLabelForAccess,
  formatAdminScopeLabel,
  offerIsReadable,
  offerIsWritable,
  parseAdminGeoScope,
  requireAdminGeoAccess,
  requireInviteAdminGeoScope,
  resolveAccessFromUser,
  resolveCountrySet,
  THB_LIST_MARKET,
  type AdminGeoAccess,
} from './admin-geo-scope';

const sea = [SEA_ADMIN_REGION];

describe('admin geo scope helpers', () => {
  describe('parseAdminGeoScope', () => {
    it('treats a missing field as HQ so legacy admins keep working', () => {
      expect(parseAdminGeoScope(undefined)).toEqual(HQ_SCOPE);
      expect(parseAdminGeoScope(null)).toEqual(HQ_SCOPE);
      expect(parseAdminGeoScope({ kind: 'unknown' })).toEqual(HQ_SCOPE);
    });

    it('keeps an incomplete country assignment as country with no codes', () => {
      expect(parseAdminGeoScope({ kind: 'country' })).toEqual({
        kind: 'country',
        countryCodes: [],
      });
    });
  });

  describe('requireInviteAdminGeoScope', () => {
    it('rejects an incomplete country invite instead of minting HQ', () => {
      expect(() => requireInviteAdminGeoScope({ kind: 'country' })).toThrow(
        BadRequestException,
      );
    });

    it('accepts a country invite and uppercases ISO-2 codes', () => {
      expect(
        requireInviteAdminGeoScope({
          kind: 'country',
          countryCodes: ['th', 'Vietnam'],
        }),
      ).toEqual({ kind: 'country', countryCodes: ['TH', 'VN'] });
    });

    // #5650: `admin_regions` slugs are stored lower case. A region id typed
    // 'SEA' named no region, so the admin resolved to no countries.
    describe('region ids (#5650)', () => {
      const MEKONG = {
        slug: 'mekong',
        label: 'Mekong',
        countryCodes: ['VN', 'LA'],
      };
      const regions = [SEA_ADMIN_REGION, MEKONG];

      it('lower-cases and trims each id, as the region slugs are stored, and drops a repeat', () => {
        expect(
          requireInviteAdminGeoScope(
            { kind: 'region', regionIds: ['SEA', ' sea ', 'Mekong'] },
            regions,
          ),
        ).toEqual({ kind: 'region', regionIds: ['sea', 'mekong'] });
      });

      it('gives an id typed in upper case the countries of its region', () => {
        const scope = requireInviteAdminGeoScope(
          { kind: 'region', regionIds: ['SEA'] },
          regions,
        );

        expect(resolveCountrySet(scope, regions)).toEqual([
          'TH',
          'VN',
          'PH',
          'LA',
        ]);
      });

      it('refuses a region that does not exist with 400 and names it in lower case', () => {
        expect(() =>
          requireInviteAdminGeoScope(
            { kind: 'region', regionIds: ['sea', 'EU'] },
            regions,
          ),
        ).toThrow(BadRequestException);
        expect(() =>
          requireInviteAdminGeoScope(
            { kind: 'region', regionIds: ['sea', 'EU'] },
            regions,
          ),
        ).toThrow(/Unknown region: eu\./);
      });

      it('does not echo more than a few ids, or long ones, back to the caller', () => {
        const message = (() => {
          try {
            requireInviteAdminGeoScope(
              {
                kind: 'region',
                regionIds: [
                  'x'.repeat(200),
                  ...Array.from({ length: 20 }, (_, index) => `gone${index}`),
                ],
              },
              regions,
            );
          } catch (error) {
            return (error as Error).message;
          }
          return '';
        })();

        expect(message).toContain('x'.repeat(40));
        expect(message).not.toContain('x'.repeat(41));
        expect(message).toContain('gone3');
        expect(message).not.toContain('gone4');
      });

      it('refuses a region scope with no id', () => {
        expect(() =>
          requireInviteAdminGeoScope(
            { kind: 'region', regionIds: [] },
            regions,
          ),
        ).toThrow('A region scope requires at least one region');
      });

      // The caller loads `listRegions()`. One that does not (or an explicit
      // `undefined`, which a required parameter cannot stop here because
      // apps/api compiles without strictNullChecks) must refuse, never pass.
      it.each([[undefined], [[]]])(
        'refuses every region id when the regions were not loaded (%j)',
        (none) => {
          expect(() =>
            requireInviteAdminGeoScope(
              { kind: 'region', regionIds: ['sea'] },
              none as never,
            ),
          ).toThrow(BadRequestException);
        },
      );

      it('needs no regions for head office or a country scope', () => {
        expect(requireInviteAdminGeoScope({ kind: 'hq' })).toEqual({
          kind: 'hq',
        });
        expect(
          requireInviteAdminGeoScope({
            kind: 'country',
            countryCodes: ['th'],
          }),
        ).toEqual({ kind: 'country', countryCodes: ['TH'] });
      });
    });
  });

  describe('resolveCountrySet', () => {
    it('returns all for HQ', () => {
      expect(resolveCountrySet(HQ_SCOPE, sea)).toBe('all');
    });

    it('unions region slugs from admin_regions', () => {
      expect(
        resolveCountrySet({ kind: 'region', regionIds: ['sea'] }, sea),
      ).toEqual(['TH', 'VN', 'PH', 'LA']);
    });

    it('returns the assigned country codes', () => {
      expect(
        resolveCountrySet({ kind: 'country', countryCodes: ['TH'] }, sea),
      ).toEqual(['TH']);
    });

    it('fails closed to an empty set when the region is unknown', () => {
      expect(
        resolveCountrySet({ kind: 'region', regionIds: ['eu'] }, sea),
      ).toEqual([]);
    });
  });

  describe('clampRequestedCountry / market', () => {
    const th = ['TH'] as const;

    it('lets HQ keep an explicit country filter', () => {
      expect(clampRequestedCountry('Vietnam', 'all')).toEqual({
        kind: 'value',
        value: 'Vietnam',
      });
    });

    it('does not let a TH token widen to VN via ?country=', () => {
      expect(clampRequestedCountry('Vietnam', th)).toEqual({ kind: 'empty' });
      expect(clampRequestedCountry('VN', th)).toEqual({ kind: 'empty' });
    });

    it('keeps a TH request inside a TH assignment', () => {
      expect(clampRequestedCountry('Thailand', th)).toEqual({
        kind: 'value',
        value: 'Thailand',
      });
    });

    it('does not let a TH token widen to VN via ?market=', () => {
      expect(clampRequestedMarket('VN', th)).toEqual({ kind: 'empty' });
      expect(clampRequestedMarket('TH', th)).toEqual({
        kind: 'value',
        value: 'TH',
      });
    });

    /**
     * An assignment that resolved to no countries (a region scope whose region
     * record is missing or mis-cased) must read nothing. 'unrestricted' told
     * callers to skip the market clause, so any caller that did not also check
     * `isEmptyCountryAssignment` listed every market.
     */
    it('returns empty, not unrestricted, for an empty assignment', () => {
      expect(clampRequestedMarket(undefined, [])).toEqual({ kind: 'empty' });
      expect(clampRequestedMarket('  ', [])).toEqual({ kind: 'empty' });
      expect(clampRequestedMarket('TH', [])).toEqual({ kind: 'empty' });
      expect(clampRequestedCountry(undefined, [])).toEqual({ kind: 'empty' });
      expect(clampRequestedCountry('Thailand', [])).toEqual({ kind: 'empty' });
    });
  });

  describe('brand and offer predicates', () => {
    const thAccess = resolveAccessFromUser(
      { scope: { kind: 'country', countryCodes: ['TH'] } },
      sea,
    );

    it('lets a country team view a global brand but not mutate it', () => {
      expect(
        brandIsReadable({
          isGlobal: true,
          defaultCountry: 'Singapore',
          variantTokens: ['SG'],
          countrySet: thAccess.countrySet,
        }),
      ).toBe(true);
      expect(
        brandIsMutable({
          isGlobal: true,
          defaultCountry: 'Singapore',
          variantTokens: ['SG'],
          access: thAccess,
        }),
      ).toBe(false);
    });

    it('lets a country team mutate a brand that has a TH variant', () => {
      expect(
        brandIsMutable({
          isGlobal: false,
          defaultCountry: 'Thailand',
          variantTokens: ['TH'],
          access: thAccess,
        }),
      ).toBe(true);
    });

    it('hides a VN-only offer from a TH token', () => {
      expect(offerIsReadable(['VN'], thAccess.countrySet)).toBe(false);
      expect(offerIsWritable(['VN'], thAccess)).toBe(false);
    });

    it('lets a TH team edit a TH-only offer and not a global one', () => {
      expect(offerIsWritable(['TH'], thAccess)).toBe(true);
      expect(offerIsWritable(['INTERNATIONAL'], thAccess)).toBe(false);
    });

    describe('brandMediaEditRights (#2876)', () => {
      const vnAccess = resolveAccessFromUser(
        { scope: { kind: 'country', countryCodes: ['VN'] } },
        sea,
      );
      const agoda = {
        isGlobal: true,
        defaultCountry: 'Thailand',
        variantTokens: ['INTERNATIONAL'],
      };

      it('given a TH country admin on a worldwide brand sold in TH > then the logo is editable but the cover is not', () => {
        expect(brandMediaEditRights({ ...agoda, access: thAccess })).toEqual({
          logo: true,
          cover: false,
        });
      });

      it('given a worldwide brand with only a Singapore link > then a TH country admin can edit neither', () => {
        expect(
          brandMediaEditRights({
            isGlobal: true,
            defaultCountry: 'Singapore',
            variantTokens: ['SG'],
            access: thAccess,
          }),
        ).toEqual({ logo: false, cover: false });
      });

      it('given a worldwide brand that defaults to TH but has only MY links > then a TH country admin gets no logo rights (#3112)', () => {
        // default_country is a routing fallback, not proof the brand is sold
        // in TH: only the links' own countries grant logo rights.
        expect(
          brandMediaEditRights({
            isGlobal: true,
            defaultCountry: 'TH',
            variantTokens: ['MY'],
            access: thAccess,
          }),
        ).toEqual({ logo: false, cover: false });
      });

      it('given a worldwide brand that defaults to TH and has no links > then a TH country admin gets no logo rights (#3112)', () => {
        expect(
          brandMediaEditRights({
            isGlobal: true,
            defaultCountry: 'Thailand',
            variantTokens: [],
            access: thAccess,
          }),
        ).toEqual({ logo: false, cover: false });
      });

      it('given a country brand in their own country > then a country admin keeps logo and cover', () => {
        expect(
          brandMediaEditRights({
            isGlobal: false,
            defaultCountry: 'Thailand',
            variantTokens: ['TH'],
            access: thAccess,
          }),
        ).toEqual({ logo: true, cover: true });
      });

      it('given a country brand in another country > then a country admin can edit neither', () => {
        expect(
          brandMediaEditRights({
            isGlobal: false,
            defaultCountry: 'Thailand',
            variantTokens: ['TH'],
            access: vnAccess,
          }),
        ).toEqual({ logo: false, cover: false });
      });

      it('given HQ > then a worldwide brand is fully editable', () => {
        expect(brandMediaEditRights({ ...agoda, access: HQ_ACCESS })).toEqual({
          logo: true,
          cover: true,
        });
      });
    });

    it('lets HQ mutate global brands', () => {
      expect(canMutateGlobalBrand('hq')).toBe(true);
      expect(canMutateGlobalBrand('region')).toBe(true);
      expect(canMutateGlobalBrand('country')).toBe(false);
    });
  });

  describe('assert helpers', () => {
    it('throws the same out-of-scope message for a widened write', () => {
      expect(() => assertInScope(['VN'], ['TH'])).toThrow(ForbiddenException);
      expect(() => assertInScope(['VN'], ['TH'])).toThrow(
        ADMIN_GEO_OUT_OF_SCOPE,
      );
      expect(() => assertOfferWritable(['VN'], HQ_ACCESS)).not.toThrow();
    });

    it('keeps minting HQ-only, including empty country assignments', () => {
      expect(() => assertMintingIsHq(HQ_ACCESS)).not.toThrow();
      expect(() =>
        assertMintingIsHq({
          scope: { kind: 'region', regionIds: ['sea'] },
          countrySet: ['TH', 'VN'],
        }),
      ).toThrow(ADMIN_GEO_MINTING_HQ_ONLY);
      expect(() =>
        assertMintingIsHq({
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        }),
      ).toThrow(ADMIN_GEO_MINTING_HQ_ONLY);
      expect(() =>
        assertMintingIsHq({
          scope: { kind: 'country', countryCodes: [] },
          countrySet: [],
        }),
      ).toThrow(ForbiddenException);
    });
  });

  describe('requireAdminGeoAccess (#5291)', () => {
    it.each([
      ['head office', HQ_ACCESS],
      [
        'a region lead',
        {
          scope: { kind: 'region', regionIds: ['sea'] },
          countrySet: ['TH', 'VN'],
        },
      ],
      [
        'a country admin',
        {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        },
      ],
      [
        'an assignment with no country',
        { scope: { kind: 'country', countryCodes: [] }, countrySet: [] },
      ],
    ] as const)('admits %s', (_label, access) => {
      expect(() =>
        requireAdminGeoAccess(access as AdminGeoAccess),
      ).not.toThrow();
    });

    // What the resolver really builds for each kind of admin must pass.
    const LAO_REGION = {
      slug: 'indochina',
      label: 'Indochina',
      countryCodes: ['LA', 'VN'],
    };
    it.each([
      ['head office with no stored scope', {}],
      ['head office', { scope: { kind: 'hq' } }],
      ['one country', { scope: { kind: 'country', countryCodes: ['th'] } }],
      [
        'several countries',
        { scope: { kind: 'country', countryCodes: ['TH', 'VN', 'TH'] } },
      ],
      ['an empty assignment', { scope: { kind: 'country', countryCodes: [] } }],
      ['a region lead', { scope: { kind: 'region', regionIds: ['sea'] } }],
      [
        'a lead of two regions',
        { scope: { kind: 'region', regionIds: ['sea', 'indochina'] } },
      ],
      [
        'a region that no longer exists',
        { scope: { kind: 'region', regionIds: ['gone'] } },
      ],
    ] as const)(
      'admits what resolveAccessFromUser builds for %s',
      (_label, user) => {
        const access = resolveAccessFromUser(user, [
          SEA_ADMIN_REGION,
          LAO_REGION,
        ]);
        expect(() => requireAdminGeoAccess(access)).not.toThrow();
      },
    );

    it.each([
      ['no scope', undefined],
      ['null', null],
      ['an empty object', {}],
      ['a scope without its countries', { scope: HQ_SCOPE }],
      ['countries without a scope', { countrySet: 'all' }],
      [
        'a scope kind that does not exist',
        { scope: { kind: 'global' }, countrySet: 'all' },
      ],
      [
        'a country code where the list belongs',
        { scope: HQ_SCOPE, countrySet: 'TH' },
      ],
      // L1 of the #5291 review: the two halves must agree, since the helpers
      // read `countrySet` alone.
      [
        'a country scope that reads every country',
        { scope: { kind: 'country', countryCodes: ['TH'] }, countrySet: 'all' },
      ],
      [
        'a region scope that reads every country',
        { scope: { kind: 'region', regionIds: ['sea'] }, countrySet: 'all' },
      ],
      [
        'head office with a country list',
        { scope: HQ_SCOPE, countrySet: ['TH'] },
      ],
      [
        'a country list holding null',
        { scope: { kind: 'region', regionIds: ['sea'] }, countrySet: [null] },
      ],
      [
        'a country list holding an empty string',
        {
          scope: { kind: 'region', regionIds: ['sea'] },
          countrySet: ['TH', ' '],
        },
      ],
      [
        'a country list holding a number',
        { scope: { kind: 'region', regionIds: ['sea'] }, countrySet: [66] },
      ],
      [
        'a country scope that reads more than it is assigned',
        {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH', 'VN'],
        },
      ],
      [
        'a country scope that reads another country',
        {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['VN'],
        },
      ],
      [
        'a country scope with no countries that reads one',
        { scope: { kind: 'country' }, countrySet: ['TH'] },
      ],
      [
        'a country scope that reads fewer than it is assigned',
        {
          scope: { kind: 'country', countryCodes: ['TH', 'VN'] },
          countrySet: ['TH'],
        },
      ],
    ] as const)(
      'refuses %s with the out-of-scope 403, never as head office',
      (_label, access) => {
        let caught: unknown;
        try {
          requireAdminGeoAccess(access as unknown as AdminGeoAccess);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(ForbiddenException);
        expect((caught as ForbiddenException).message).toBe(
          ADMIN_GEO_OUT_OF_SCOPE,
        );
      },
    );
  });

  describe('countrySetInClause', () => {
    it('does not add a filter for HQ', () => {
      expect(countrySetInClause('all')).toBeNull();
    });

    /*
     * #5645 review, L2: `null` is head office's "no filter". Every caller
     * checks for an empty set before it asks today; one that does not reads
     * no offer, never every offer.
     */
    it('matches no offer for an assignment with no country, never null', () => {
      expect(countrySetInClause([])).toEqual({ _id: { $in: [] } });
    });

    it('includes International/Global so country teams can still view those offers', () => {
      // #2186 — same dual-read `$or` as the public browse clause, so an offer
      // promoted to `is_global: true` does not vanish from a country team's
      // list the moment the wildcard tokens are eventually dropped.
      expect(countrySetInClause(['TH'])).toEqual({
        $or: [
          { is_global: true },
          { countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] } },
        ],
      });
    });
  });

  describe('marketScopeFilter', () => {
    it('does not add a filter for HQ', () => {
      expect(marketScopeFilter('all')).toBeNull();
    });

    it('clamps launch-market documents to the assignment', () => {
      expect(mergeMarketScope({ currency: 'THB' }, ['VN'])).toEqual({
        currency: 'THB',
        market: { $in: ['VN'] },
      });
    });

    /**
     * Rows written before #1890 carry no `market` key at all, and Mongo's `$in`
     * does not match a missing field. By the storage contract
     * (`toMarket(undefined) === DEFAULT_MARKET`) those rows ARE home-market
     * rows, so a home-market-scoped admin must see them — the same fold
     * `marketListFilterMatch` already performs for the market dropdown.
     * Without it the entire pre-#1890 history of users, withdrawals and
     * conversions is invisible to every non-HQ admin.
     */
    it('folds legacy rows with no market into the home-market scope', () => {
      expect(marketScopeFilter(['TH'])).toEqual({
        market: { $in: ['TH', null] },
      });
    });

    it('matches nothing for an empty assignment instead of dropping the filter', () => {
      expect(marketScopeFilter([])).toEqual({ market: { $in: [] } });
      expect(mergeMarketScope({ status: 'pending' }, [])).toEqual({
        status: 'pending',
        market: { $in: [] },
      });
    });

    it('does not fold legacy rows into a scope without the home market', () => {
      expect(marketScopeFilter(['VN'])).toEqual({ market: { $in: ['VN'] } });
      expect(marketScopeFilter(['VN', 'PH'])).toEqual({
        market: { $in: ['VN', 'PH'] },
      });
    });

    /**
     * The market dropdown writes `market` via `marketListFilterMatch`; the
     * admin's assignment must NARROW that choice, not replace it. Spreading the
     * scope over the filter silently dropped the operator's selection — and
     * dropped its null fold with it, which is how a TH selection stopped
     * returning legacy rows even after the fold above was applied.
     */
    it('intersects an existing market clause instead of overwriting it', () => {
      expect(
        mergeMarketScope({ currency: 'THB', market: { $in: ['TH', null] } }, [
          'TH',
          'VN',
        ]),
      ).toEqual({
        currency: 'THB',
        $and: [
          { market: { $in: ['TH', null] } },
          { market: { $in: ['TH', 'VN', null] } },
        ],
      });
    });

    it('leaves a filter without a market clause spread as before', () => {
      expect(mergeMarketScope({ currency: 'THB' }, ['TH'])).toEqual({
        currency: 'THB',
        market: { $in: ['TH', null] },
      });
    });

    it('treats an assigned country scope with no codes as empty, not HQ', () => {
      expect(isEmptyCountryAssignment('all')).toBe(false);
      expect(isEmptyCountryAssignment(['TH'])).toBe(false);
      expect(isEmptyCountryAssignment([])).toBe(true);
      expect(marketCodesOf({ market: 'TH' })).toEqual(['TH']);
      expect(marketCodesOf({ market: '  ' })).toEqual([]);
      expect(marketCodesOf({})).toEqual([]);
    });
  });

  describe('mergeMemberMarketScope', () => {
    it('does not add a filter for HQ', () => {
      expect(mergeMemberMarketScope({ status: 'active' }, 'all')).toEqual({
        status: 'active',
      });
    });

    /**
     * The member hub refuses a row with no market (`marketCodesOf` is
     * empty). A country admin's member list uses the same rule, so the
     * home-market null fold in `marketScopeFilter` does not apply here.
     */
    it('does not fold a missing market into the home market', () => {
      expect(mergeMemberMarketScope({ anonymized_at: null }, ['TH'])).toEqual({
        anonymized_at: null,
        market: { $in: ['TH'] },
      });
      expect(mergeMemberMarketScope({}, ['TH', 'VN'])).toEqual({
        market: { $in: ['TH', 'VN'] },
      });
    });

    it('matches nothing for an empty assignment', () => {
      expect(mergeMemberMarketScope({ status: 'active' }, [])).toEqual({
        status: 'active',
        market: { $in: [] },
      });
    });

    it('leaves a scope without the home market as an exact list', () => {
      expect(mergeMemberMarketScope({}, ['VN'])).toEqual({
        market: { $in: ['VN'] },
      });
    });

    it('narrows a dropdown null fold so a missing market stays out', () => {
      expect(
        mergeMemberMarketScope({ market: { $in: ['TH', null] } }, ['TH']),
      ).toEqual({
        $and: [{ market: { $in: ['TH', null] } }, { market: { $in: ['TH'] } }],
      });
    });
  });

  describe('adminRosterScopeFilter', () => {
    it('does not add a filter for HQ', () => {
      expect(adminRosterScopeFilter('all')).toEqual({ kind: 'unrestricted' });
    });

    it('returns empty for an assigned country scope with no codes', () => {
      expect(adminRosterScopeFilter([])).toEqual({ kind: 'empty' });
    });

    it('lets a TH viewer see HQ, TH country teams, and SEA region leads', () => {
      expect(adminRosterScopeFilter(['TH'])).toEqual({
        kind: 'filter',
        filter: {
          $or: [
            { 'scope.kind': { $exists: false } },
            { 'scope.kind': { $nin: ['region', 'country'] } },
            {
              'scope.kind': 'country',
              'scope.countryCodes': { $in: ['TH'] },
            },
            {
              'scope.kind': 'region',
              'scope.regionIds': { $in: ['sea'] },
            },
          ],
        },
      });
    });

    it('does not invent a region slug when no catalog region overlaps', () => {
      expect(adminRosterScopeFilter(['TH'], [])).toEqual({
        kind: 'filter',
        filter: {
          $or: [
            { 'scope.kind': { $exists: false } },
            { 'scope.kind': { $nin: ['region', 'country'] } },
            {
              'scope.kind': 'country',
              'scope.countryCodes': { $in: ['TH'] },
            },
          ],
        },
      });
    });
  });

  describe('labels', () => {
    it('names HQ, SEA, and a single country', () => {
      expect(formatAdminScopeLabel(HQ_ACCESS)).toBe('All markets');
      expect(
        formatAdminScopeLabel({
          scope: { kind: 'region', regionIds: ['sea'] },
          countrySet: ['TH', 'VN', 'PH', 'LA'],
        }),
      ).toBe('Viewing: Southeast Asia (4 countries)');
      expect(
        formatAdminScopeLabel({
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        }),
      ).toBe('Viewing: Thailand');
    });

    it('defaults a country-team create to their first assigned country', () => {
      expect(
        defaultCountryLabelForAccess({
          scope: { kind: 'country', countryCodes: ['VN'] },
          countrySet: ['VN'],
        }),
      ).toBe('Vietnam');
    });
  });

  describe('assertActorCanInvite', () => {
    const seaAccess = {
      scope: { kind: 'region' as const, regionIds: ['sea'] },
      countrySet: ['TH', 'VN', 'PH', 'LA'] as const,
    };
    const thAccess = {
      scope: { kind: 'country' as const, countryCodes: ['TH'] },
      countrySet: ['TH'] as const,
    };

    it('lets HQ assign any valid scope', () => {
      expect(() =>
        assertActorCanInvite(HQ_ACCESS, { kind: 'hq' }),
      ).not.toThrow();
      expect(() =>
        assertActorCanInvite(HQ_ACCESS, {
          kind: 'country',
          countryCodes: ['VN'],
        }),
      ).not.toThrow();
    });

    it('lets a region lead invite a country user inside the region', () => {
      expect(() =>
        assertActorCanInvite(seaAccess, {
          kind: 'country',
          countryCodes: ['VN'],
        }),
      ).not.toThrow();
    });

    it('rejects a region lead minting HQ or a country outside the region', () => {
      expect(() => assertActorCanInvite(seaAccess, { kind: 'hq' })).toThrow(
        ForbiddenException,
      );
      expect(() =>
        assertActorCanInvite(seaAccess, {
          kind: 'country',
          countryCodes: ['SG'],
        }),
      ).toThrow(ForbiddenException);
    });

    it('rejects a country actor inviting anyone', () => {
      expect(() =>
        assertActorCanInvite(thAccess, {
          kind: 'country',
          countryCodes: ['TH'],
        }),
      ).toThrow(ForbiddenException);
    });
  });

  describe('activityGeoMetadata', () => {
    it('stores a single launch market so country teams can see the event', () => {
      expect(
        activityGeoMetadata(['Thailand'], {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        }),
      ).toEqual({ market: 'TH', scope_kind: 'country' });
    });

    it('omits market on worldwide writes so country lists stay fail-closed', () => {
      expect(activityGeoMetadata(['GLOBAL'], HQ_ACCESS)).toEqual({
        scope_kind: 'hq',
      });
    });
  });

  describe('assertCanMutateGlobal', () => {
    const COUNTRY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const REGION: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['sea'] },
      countrySet: ['TH', 'VN'],
    };

    it('lets head office and a region change a worldwide record', () => {
      expect(() => assertCanMutateGlobal(HQ_ACCESS)).not.toThrow();
      expect(() => assertCanMutateGlobal(REGION)).not.toThrow();
      expect(() =>
        assertCanMutateGlobal(REGION, 'Some other words.'),
      ).not.toThrow();
    });

    it('refuses a country team with the brand words by default', () => {
      expect(() => assertCanMutateGlobal(COUNTRY)).toThrow(
        new ForbiddenException(
          'Country teams cannot change worldwide brand settings.',
        ),
      );
    });

    it('refuses a country team with the words a caller names for its record (#5633)', () => {
      expect(() =>
        assertCanMutateGlobal(
          COUNTRY,
          'Country teams cannot change worldwide subscription plans.',
        ),
      ).toThrow(
        new ForbiddenException(
          'Country teams cannot change worldwide subscription plans.',
        ),
      );
    });
  });

  /*
   * #5645: a region slug deleted or renamed while an admin's scope still
   * names it resolves to no countries. That admin holds no market, so it
   * reads nothing and changes no worldwide record. Head office and a region
   * that resolves to countries are unaffected.
   */
  describe('a region that resolves to no countries (#5645)', () => {
    const RETIRED = { slug: 'retired', label: 'Retired', countryCodes: [] };
    const MEKONG = {
      slug: 'mekong',
      label: 'Mekong',
      countryCodes: ['VN', 'LA'],
    };
    const regions = [SEA_ADMIN_REGION, RETIRED, MEKONG];
    const regionLead = (regionIds: string[]) =>
      resolveAccessFromUser({ scope: { kind: 'region', regionIds } }, regions);
    const emptyRegion = regionLead(['retired']);
    const unknownRegion = regionLead(['gone']);
    const mekong = regionLead(['mekong']);
    const noCountries = [
      ['an empty region', emptyRegion],
      ['an unknown region slug', unknownRegion],
    ] as const;
    /** A worldwide brand reachable only through its worldwide link. */
    const worldwideBrand = {
      isGlobal: true,
      defaultCountry: 'Singapore',
      variantTokens: ['INTERNATIONAL'],
    };
    const outOfScope = new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);

    it('resolves both to no countries, and a normal region to its own', () => {
      expect(emptyRegion).toEqual({
        scope: { kind: 'region', regionIds: ['retired'] },
        countrySet: [],
      });
      expect(unknownRegion).toEqual({
        scope: { kind: 'region', regionIds: ['gone'] },
        countrySet: [],
      });
      expect(mekong.countrySet).toEqual(['VN', 'LA']);
    });

    it.each(noCountries)(
      '%s is refused a worldwide record with the out-of-scope 403, whatever words the caller names',
      (_label, access) => {
        expect(() => assertCanMutateGlobal(access)).toThrow(outOfScope);
        expect(() =>
          assertCanMutateGlobal(
            access,
            'Country teams cannot change worldwide subscription plans.',
          ),
        ).toThrow(outOfScope);
      },
    );

    it.each(noCountries)(
      '%s changes no worldwide brand and no worldwide offer',
      (_label, access) => {
        expect(brandIsMutable({ ...worldwideBrand, access })).toBe(false);
        expect(() => assertBrandMutable({ ...worldwideBrand, access })).toThrow(
          outOfScope,
        );
        expect(brandMediaEditRights({ ...worldwideBrand, access })).toEqual({
          logo: false,
          cover: false,
        });
        // A brand of no country whose only link is worldwide: no market of
        // this admin's sells it either.
        expect(
          brandIsMutable({
            isGlobal: false,
            variantTokens: ['INTERNATIONAL'],
            access,
          }),
        ).toBe(false);
        for (const token of ['INTERNATIONAL', 'GLOBAL']) {
          expect(offerIsWritable([token], access)).toBe(false);
          expect(() => assertOfferWritable([token], access)).toThrow(
            outOfScope,
          );
        }
      },
    );

    it('head office and a region with countries still change worldwide records', () => {
      for (const access of [HQ_ACCESS, mekong]) {
        expect(() => assertCanMutateGlobal(access)).not.toThrow();
        expect(brandIsMutable({ ...worldwideBrand, access })).toBe(true);
        expect(offerIsWritable(['INTERNATIONAL'], access)).toBe(true);
      }
      // The region's own markets still bound it.
      expect(offerIsWritable(['TH'], mekong)).toBe(false);
      expect(offerIsWritable(['VN'], mekong)).toBe(true);
    });

    it.each(noCountries)(
      '%s passes the scope check and every market filter reads no market, not every market',
      (_label, access) => {
        expect(() => requireAdminGeoAccess(access)).not.toThrow();
        expect(isEmptyCountryAssignment(access.countrySet)).toBe(true);
        expect(marketScopeFilter(access.countrySet)).toEqual({
          market: { $in: [] },
        });
        expect(
          mergeMarketScope({ status: 'active' }, access.countrySet),
        ).toEqual({ status: 'active', market: { $in: [] } });
        expect(mergeMarketScope({ market: 'TH' }, access.countrySet)).toEqual({
          $and: [{ market: 'TH' }, { market: { $in: [] } }],
        });
        for (const requested of [undefined, 'TH', 'VN']) {
          expect(clampRequestedMarket(requested, access.countrySet)).toEqual({
            kind: 'empty',
          });
          expect(clampRequestedCountry(requested, access.countrySet)).toEqual({
            kind: 'empty',
          });
        }
        expect(adminRosterScopeFilter(access.countrySet, regions)).toEqual({
          kind: 'empty',
        });
        expect(offerIsReadable(['TH'], access.countrySet)).toBe(false);
      },
    );

    it('a normal region reads its own markets only', () => {
      expect(() => requireAdminGeoAccess(mekong)).not.toThrow();
      expect(marketScopeFilter(mekong.countrySet)).toEqual({
        market: { $in: ['VN', 'LA'] },
      });
      expect(clampRequestedMarket('TH', mekong.countrySet)).toEqual({
        kind: 'empty',
      });
      expect(clampRequestedMarket('VN', mekong.countrySet)).toEqual({
        kind: 'value',
        value: 'VN',
      });
    });

    /*
     * Review of #5645, L1: a worldwide link or a worldwide brand counted as
     * one of every admin's markets, so an assignment with no country still
     * read every worldwide offer and brand. It reads none.
     */
    const emptyCountry = resolveAccessFromUser(
      { scope: { kind: 'country', countryCodes: [] } },
      regions,
    );
    const readsNothing = [
      ...noCountries,
      ['a country scope with no country', emptyCountry],
    ] as const;
    const worldwideBrands = [
      ['a worldwide brand with no link', { isGlobal: true, variantTokens: [] }],
      ['a worldwide brand with a worldwide link', worldwideBrand],
      [
        'a brand of no country with a GLOBAL link',
        { isGlobal: false, variantTokens: ['GLOBAL'] },
      ],
    ] as const;
    /** Each brand above, by its label, read by `countrySet`. */
    const readable = (countrySet: AdminGeoAccess['countrySet']) =>
      Object.fromEntries(
        worldwideBrands.map(([label, brand]) => [
          label,
          brandIsReadable({ ...brand, countrySet }),
        ]),
      );
    const every = (value: boolean) =>
      Object.fromEntries(worldwideBrands.map(([label]) => [label, value]));

    it.each(readsNothing)(
      '%s reads no worldwide offer and no worldwide brand',
      (_label, access) => {
        const { countrySet } = access;
        for (const token of ['INTERNATIONAL', 'GLOBAL']) {
          expect(offerIsReadable([token], countrySet)).toBe(false);
          expect(() => assertOfferReadable([token], countrySet)).toThrow(
            outOfScope,
          );
        }
        expect(readable(countrySet)).toEqual(every(false));
        for (const [, brand] of worldwideBrands) {
          expect(() => assertBrandReadable({ ...brand, countrySet })).toThrow(
            outOfScope,
          );
        }
      },
    );

    it('head office, a region with countries and a country team still read worldwide offers and brands', () => {
      const thTeam = resolveAccessFromUser(
        { scope: { kind: 'country', countryCodes: ['TH'] } },
        regions,
      );
      for (const { countrySet } of [HQ_ACCESS, mekong, thTeam]) {
        for (const token of ['INTERNATIONAL', 'GLOBAL']) {
          expect(offerIsReadable([token], countrySet)).toBe(true);
        }
        expect(readable(countrySet)).toEqual(every(true));
      }
      // Their own markets still bound what else they read.
      expect(offerIsReadable(['VN'], thTeam.countrySet)).toBe(false);
      expect(offerIsReadable(['TH'], mekong.countrySet)).toBe(false);
      expect(offerIsReadable(['VN'], mekong.countrySet)).toBe(true);
    });
  });

  /*
   * #5287 (founder, 6 Nov 2026): the membership tiers and the subscription
   * plans store no market. Each is one THB list, so it is Thailand's: an
   * admin whose markets include Thailand changes it, a country team with TH
   * included. That is the withdraw fee coupons' Thailand check (#4361),
   * without the coupons' country-team refusal.
   */
  describe('assertCanMutateThbList (#5287)', () => {
    const WORDS = 'Only admins whose markets include Thailand can change it.';
    const MEKONG = {
      slug: 'mekong',
      label: 'Mekong',
      countryCodes: ['VN', 'LA'],
    };
    const RETIRED = { slug: 'retired', label: 'Retired', countryCodes: [] };
    const regions = [SEA_ADMIN_REGION, MEKONG, RETIRED];
    const as = (scope: unknown) => resolveAccessFromUser({ scope }, regions);
    const allowed = [
      ['head office', HQ_ACCESS],
      ['a region that includes TH', as({ kind: 'region', regionIds: ['sea'] })],
      ['a Thailand team', as({ kind: 'country', countryCodes: ['TH'] })],
      [
        'a team for Thailand and Vietnam',
        as({ kind: 'country', countryCodes: ['VN', 'TH'] }),
      ],
    ] as const;
    const refused = [
      ['a Vietnam team', as({ kind: 'country', countryCodes: ['VN'] })],
      ['a region without TH', as({ kind: 'region', regionIds: ['mekong'] })],
    ] as const;
    const holdNoMarket = [
      ['an empty region', as({ kind: 'region', regionIds: ['retired'] })],
      ['an unknown region slug', as({ kind: 'region', regionIds: ['gone'] })],
      ['a country team with no country', as({ kind: 'country' })],
    ] as const;

    it('names Thailand as the market of the THB lists', () => {
      expect(THB_LIST_MARKET).toBe('TH');
    });

    it.each(allowed)('lets %s change it', (_who, access) => {
      expect(() => assertCanMutateThbList(access, WORDS)).not.toThrow();
    });

    it.each(refused)(
      'refuses %s with the words the caller names',
      (_who, access) => {
        expect(() => assertCanMutateThbList(access, WORDS)).toThrow(
          new ForbiddenException(WORDS),
        );
      },
    );

    it.each(holdNoMarket)(
      'refuses %s with the out-of-scope 403, as a worldwide write is (#5645)',
      (_who, access) => {
        expect(access.countrySet).toEqual([]);
        expect(() => assertCanMutateThbList(access, WORDS)).toThrow(
          new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
        );
      },
    );

    it("takes exactly the admins the fee coupons' Thailand check takes, a country team included", () => {
      for (const [who, access] of [...allowed, ...refused, ...holdNoMarket]) {
        let coupons = true;
        try {
          assertInScope(['TH'], access.countrySet);
        } catch {
          coupons = false;
        }
        let lists = true;
        try {
          assertCanMutateThbList(access, WORDS);
        } catch {
          lists = false;
        }
        expect({ who, lists }).toEqual({ who, lists: coupons });
      }
      // The coupons also refuse every country team; these lists do not.
      const thTeam = allowed[2][1];
      expect(() => assertCanMutateGlobal(thTeam)).toThrow(ForbiddenException);
      expect(() => assertCanMutateThbList(thTeam, WORDS)).not.toThrow();
    });
  });
});
