import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { programmeRows } from 'src/test-support/offer-programme-rows';

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import {
  BACKUP_PARTNER_ENABLED_ENV,
  BackupPartnerResolver,
  isBackupPartnerEnabled,
  qualifiesForBackup,
} from './backup-partner';
import { memberTagUnavailable } from './member-tag';

/**
 * #6398 Part 7c: the catalogue adapter over these stand-in models. Nest sets
 * the Brand model as a property; this spec builds the adapter itself.
 */
function catalogueOver(
  offers: unknown,
  brands: unknown,
): MongoAffiliateCatalogueAdapter {
  const adapter = new MongoAffiliateCatalogueAdapter(
    offers as never,
    {} as never,
  );
  Object.assign(adapter, { brands });
  return adapter;
}

/**
 * #2880 — the same-tap backup partner: which failures qualify, the flag, and
 * how the backup link is chosen (same brand, same market, another partner).
 */
describe('isBackupPartnerEnabled (#2880)', () => {
  it('is off unless the variable is exactly "1"', () => {
    expect(isBackupPartnerEnabled({})).toBe(false);
    for (const value of ['0', 'true', ' 1 ', 'yes', '']) {
      expect(
        isBackupPartnerEnabled({ [BACKUP_PARTNER_ENABLED_ENV]: value }),
      ).toBe(false);
    }
    expect(isBackupPartnerEnabled({ [BACKUP_PARTNER_ENABLED_ENV]: '1' })).toBe(
      true,
    );
  });
});

describe('qualifiesForBackup (#2880)', () => {
  it.each([
    [
      'partner timeout / 5xx',
      new BadGatewayException({ code: 'PROVIDER_UNAVAILABLE' }),
    ],
    [
      'partner rejected the request',
      new BadGatewayException({ code: 'PROVIDER_REJECTED' }),
    ],
    [
      'AccessTrade upstream error',
      new BadGatewayException({ code: 'ACCESSTRADE_UPSTREAM_ERROR' }),
    ],
    [
      'programme paused at the partner',
      new UnprocessableEntityException({
        code: 'PROVIDER_PROGRAM_UNAVAILABLE',
      }),
    ],
    [
      'partner rate limit',
      new HttpException({ code: 'PROVIDER_RATE_LIMITED' }, 429),
    ],
    [
      'programme paused in our catalogue',
      new BadRequestException({ code: 'OFFER_NOT_ACTIVE' }),
    ],
    [
      'partner switched off in this environment',
      new ServiceUnavailableException({ code: 'AFFILIATE_PROVIDER_DISABLED' }),
    ],
    [
      'partner returned an unusable link',
      new ServiceUnavailableException({ code: 'PROVIDER_INVALID_LINK' }),
    ],
    [
      'partner cannot tag the link with the member (#3111, #3719)',
      memberTagUnavailable(),
    ],
    [
      'raw transport timeout',
      Object.assign(new Error('timeout of 20000ms exceeded'), {
        code: 'ECONNABORTED',
      }),
    ],
    [
      'raw connection refused',
      Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
    ],
  ])('qualifies: %s', (_label, error) => {
    expect(qualifiesForBackup(error)).toBe(true);
  });

  it.each([
    [
      'bad mint identity (our caller)',
      new BadRequestException({ code: 'MINT_IDENTITY_INVALID' }),
    ],
    [
      'offer does not exist',
      new BadRequestException({ code: 'OFFER_NOT_AVAILABLE' }),
    ],
    [
      'manual brand with no partner',
      new BadRequestException({ code: 'OFFER_MANUAL_NO_PROVIDER' }),
    ],
    [
      'product URL host mismatch',
      new BadRequestException(
        'deeplink host does not match the selected merchant',
      ),
    ],
    [
      'unverified product destination',
      new UnprocessableEntityException({
        code: 'AFFILIATE_DESTINATION_UNVERIFIED',
      }),
    ],
    [
      // A primary mint may still be in flight or already minted: never race it.
      'ledger says the mint is still pending',
      new ServiceUnavailableException(
        'Affiliate mint is still pending; retry later',
      ),
    ],
    [
      'ledger reservation conflict',
      new ServiceUnavailableException('Affiliate mint reservation conflict'),
    ],
    [
      // #3118: a flagged programme is not re-routed until #2880 decides it.
      'programme the partner forbids cashback on',
      new UnprocessableEntityException({ code: 'CASHBACK_NOT_ALLOWED' }),
    ],
    ['a bug in our own code', new TypeError('x is undefined')],
    ['nothing', undefined],
  ])('does not qualify: %s', (_label, error) => {
    expect(qualifiesForBackup(error)).toBe(false);
  });
});

describe('BackupPartnerResolver (#2880)', () => {
  const brandId = new Types.ObjectId();
  const primaryId = new Types.ObjectId();

  type Row = Record<string, unknown>;

  const lazadaInvolve: Row = {
    _id: primaryId,
    brand_id: brandId,
    source: 'involve',
    offer_id: 4648,
    merchant_id: 11,
    countries_iso: ['TH'],
    tracking_link: 'https://invol.co/lazada',
  };
  const lazadaAccesstrade: Row = {
    _id: new Types.ObjectId(),
    brand_id: brandId,
    source: 'accesstrade',
    offer_id: 520,
    merchant_id: 22,
    countries_iso: ['TH'],
    offer_name: 'Lazada TH (AccessTrade)',
  };

  function build(opts: {
    primary?: Row | null;
    candidates?: Row[];
    brand?: Row | null;
    enabled?: Record<string, boolean>;
    /** #2880: the offer rows the "Partner allows cashback" check reads. */
    programme?: Row[];
  }) {
    const primary = opts.primary === undefined ? lazadaInvolve : opts.primary;
    const candidates = opts.candidates ?? [lazadaAccesstrade];
    const offerFind = jest.fn(() => ({
      select: () => ({
        limit: () => ({
          maxTimeMS: () => ({ lean: () => Promise.resolve(candidates) }),
        }),
      }),
    }));
    const offerFindOne = jest.fn(() => ({
      select: () => ({
        maxTimeMS: () => ({ lean: () => Promise.resolve(primary) }),
      }),
    }));
    const brandFindById = jest.fn(() => ({
      select: () => ({
        maxTimeMS: () => ({
          lean: () =>
            Promise.resolve(opts.brand === undefined ? {} : opts.brand),
        }),
      }),
    }));
    const flagRead = programmeRows(opts.programme ?? []);
    const offerExists = jest.fn((filter: Row) => ({
      maxTimeMS: jest.fn(() => flagRead(filter)),
    }));
    const enabled = opts.enabled ?? {};
    const providers = {
      providerFor: (source: string) =>
        enabled[source] === false
          ? undefined
          : { source, isEnabled: () => true },
    };
    const resolver = new BackupPartnerResolver(
      catalogueOver(
        { findOne: offerFindOne, find: offerFind, exists: offerExists },
        { findById: brandFindById },
      ),
      providers as never,
    );
    return { resolver, offerFind, offerFindOne, offerExists };
  }

  const primaryRequest = {
    source: 'involve' as const,
    offer_id: 4648,
    merchant_id: 11,
    deeplink: '',
  };

  it('picks the live link of the same brand and country on another partner', async () => {
    const { resolver, offerFind } = build({});
    await expect(resolver.findBackup(primaryRequest, 500)).resolves.toEqual({
      source: 'accesstrade',
      offer_id: 520,
      merchant_id: 22,
      deeplink: '',
    });
    const filter = (offerFind.mock.calls[0] as unknown[])[0] as Row;
    expect(filter).toMatchObject({
      brand_id: brandId,
      _id: { $ne: primaryId },
      disabled: { $ne: true },
      partner_availability: { $ne: 'unavailable' },
    });
  });

  it('has no backup when the link belongs to no brand', async () => {
    const { resolver, offerFind } = build({
      primary: { ...lazadaInvolve, brand_id: undefined },
    });
    await expect(resolver.findBackup(primaryRequest, 500)).resolves.toBeNull();
    expect(offerFind).not.toHaveBeenCalled();
  });

  it('has no backup when the primary link is unknown', async () => {
    const { resolver } = build({ primary: null });
    await expect(resolver.findBackup(primaryRequest, 500)).resolves.toBeNull();
  });

  it('never uses another programme of the SAME partner (e.g. Shopee KOL 5030 for 5031, #2874)', async () => {
    const { resolver } = build({
      candidates: [
        {
          ...lazadaAccesstrade,
          source: undefined, // legacy rows without a source are Involve
          offer_id: 5030,
        },
        { ...lazadaAccesstrade, source: 'involve', offer_id: 5031 },
      ],
    });
    await expect(resolver.findBackup(primaryRequest, 500)).resolves.toBeNull();
  });

  it('requires the backup to serve every country of the primary link', async () => {
    const { resolver } = build({
      primary: { ...lazadaInvolve, countries_iso: ['TH', 'MY'] },
      candidates: [{ ...lazadaAccesstrade, countries_iso: ['MY'] }],
    });
    await expect(resolver.findBackup(primaryRequest, 500)).resolves.toBeNull();
  });

  it('accepts a worldwide backup link', async () => {
    const { resolver } = build({
      candidates: [
        { ...lazadaAccesstrade, countries_iso: [], is_global: true },
      ],
    });
    await expect(
      resolver.findBackup(primaryRequest, 500),
    ).resolves.toMatchObject({
      offer_id: 520,
    });
  });

  it('has no backup for a worldwide primary link (the market is unknown)', async () => {
    const { resolver } = build({
      primary: { ...lazadaInvolve, countries_iso: [], is_global: true },
    });
    await expect(resolver.findBackup(primaryRequest, 500)).resolves.toBeNull();
  });

  it('skips a partner that is switched off in this environment', async () => {
    const { resolver } = build({ enabled: { accesstrade: false } });
    await expect(resolver.findBackup(primaryRequest, 500)).resolves.toBeNull();
  });

  it('skips a candidate with no usable mint ids', async () => {
    const { resolver } = build({
      candidates: [{ ...lazadaAccesstrade, merchant_id: 0 }],
    });
    await expect(resolver.findBackup(primaryRequest, 500)).resolves.toBeNull();
  });

  it("prefers the brand's main link for that country when the primary is not it", async () => {
    const optimise: Row = {
      ...lazadaAccesstrade,
      _id: new Types.ObjectId(),
      source: 'optimise',
      offer_id: 777,
      merchant_id: 33,
      offer_name: 'AAA first by name',
    };
    const { resolver } = build({
      candidates: [optimise, lazadaAccesstrade],
      brand: {
        main_links: [
          {
            country: 'TH',
            offer_id: lazadaAccesstrade._id,
            set_at: new Date(),
          },
        ],
      },
    });
    await expect(
      resolver.findBackup(primaryRequest, 500),
    ).resolves.toMatchObject({
      source: 'accesstrade',
      offer_id: 520,
    });
  });

  it('otherwise takes the next link by name, deterministically', async () => {
    const optimise: Row = {
      ...lazadaAccesstrade,
      _id: new Types.ObjectId(),
      source: 'optimise',
      offer_id: 777,
      merchant_id: 33,
      offer_name: 'AAA first by name',
    };
    const { resolver } = build({ candidates: [lazadaAccesstrade, optimise] });
    await expect(
      resolver.findBackup(primaryRequest, 500),
    ).resolves.toMatchObject({
      source: 'optimise',
      offer_id: 777,
    });
  });

  it('keeps a product URL for the backup, but mints a general link when the primary was a general or coupon mint', async () => {
    const { resolver } = build({});
    await expect(
      resolver.findBackup(
        { ...primaryRequest, deeplink: 'https://www.lazada.co.th/products/x' },
        500,
      ),
    ).resolves.toMatchObject({
      deeplink: 'https://www.lazada.co.th/products/x',
    });
    await expect(
      resolver.findBackup(
        { ...primaryRequest, deeplink: 'https://invol.co/lazada' },
        500,
      ),
    ).resolves.toMatchObject({ deeplink: '' });
  });

  it('answers "no backup" instead of throwing when the lookup fails', async () => {
    const { resolver, offerFindOne } = build({});
    offerFindOne.mockImplementationOnce(() => {
      throw new Error('mongo down');
    });
    await expect(resolver.findBackup(primaryRequest, 500)).resolves.toBeNull();
  });

  describe('a programme the partner forbids cashback on (#2880, decided 27 Oct)', () => {
    it('refuses a backup when the primary programme records "Partner allows cashback: No"', async () => {
      const { resolver, offerFind, offerExists } = build({
        programme: [
          { source: 'involve', offer_id: 4648, cashback_allowed: false },
        ],
      });
      await expect(
        resolver.findBackup(primaryRequest, 500),
      ).resolves.toBeNull();
      expect(offerExists).toHaveBeenCalledWith({
        source: { $in: ['involve', null] },
        cashback_allowed: false,
        $or: [{ offer_id: 4648 }, { provider_offer_id: 4648 }],
      });
      expect(offerExists.mock.results[0].value.maxTimeMS).toHaveBeenCalledWith(
        500,
      );
      expect(offerFind).not.toHaveBeenCalled();
    });

    it('one "No" is enough: a flagged legacy row beside the unflagged primary refuses it', async () => {
      const { resolver } = build({
        programme: [
          { source: 'involve', offer_id: 4648, cashback_allowed: true },
          { offer_id: 4648, cashback_allowed: false },
        ],
      });
      await expect(
        resolver.findBackup(primaryRequest, 500),
      ).resolves.toBeNull();
    });

    it('a relinked row that wraps the programme and records "No" refuses it', async () => {
      const { resolver } = build({
        programme: [
          {
            source: 'involve',
            offer_id: 9001,
            provider_offer_id: 4648,
            cashback_allowed: false,
          },
        ],
      });
      await expect(
        resolver.findBackup(primaryRequest, 500),
      ).resolves.toBeNull();
    });

    it("a No on another network's row with the same offer id does not count", async () => {
      const { resolver } = build({
        programme: [
          { source: 'accesstrade', offer_id: 4648, cashback_allowed: false },
        ],
      });
      await expect(
        resolver.findBackup(primaryRequest, 500),
      ).resolves.toMatchObject({ source: 'accesstrade', offer_id: 520 });
    });

    it('an unanswered or Yes answer keeps the backup (only No refuses)', async () => {
      for (const answer of [null, true, undefined]) {
        const { resolver } = build({
          programme: [
            { source: 'involve', offer_id: 4648, cashback_allowed: answer },
          ],
        });
        await expect(
          resolver.findBackup(primaryRequest, 500),
        ).resolves.toMatchObject({ offer_id: 520 });
      }
    });

    it('applies to every network: a flagged AccessTrade primary gets no Involve backup', async () => {
      const accesstradeRequest = {
        source: 'accesstrade' as const,
        offer_id: 520,
        merchant_id: 22,
        deeplink: '',
      };
      const primary = { ...lazadaAccesstrade, _id: primaryId };
      const involveCandidate = { ...lazadaInvolve, _id: new Types.ObjectId() };

      const control = build({ primary, candidates: [involveCandidate] });
      await expect(
        control.resolver.findBackup(accesstradeRequest, 500),
      ).resolves.toMatchObject({ source: 'involve', offer_id: 4648 });

      const flagged = build({
        primary,
        candidates: [involveCandidate],
        programme: [
          { source: 'accesstrade', offer_id: 520, cashback_allowed: false },
        ],
      });
      await expect(
        flagged.resolver.findBackup(accesstradeRequest, 500),
      ).resolves.toBeNull();
      expect(flagged.offerExists).toHaveBeenCalledWith({
        source: { $in: ['accesstrade'] },
        cashback_allowed: false,
        $or: [{ offer_id: 520 }, { provider_offer_id: 520 }],
      });
    });

    it('a relinked primary whose own row is unflagged but whose wrapped programme records "No" gets no backup (#3118)', async () => {
      const { resolver, offerFind, offerExists } = build({
        primary: {
          ...lazadaInvolve,
          offer_id: 9001,
          provider_offer_id: 4648,
          provider_merchant_id: 11,
        },
        programme: [
          { source: 'involve', offer_id: 4648, cashback_allowed: false },
        ],
      });
      await expect(
        resolver.findBackup({ ...primaryRequest, offer_id: 9001 }, 500),
      ).resolves.toBeNull();
      expect(offerExists).toHaveBeenCalledWith({
        source: { $in: ['involve', null] },
        cashback_allowed: false,
        $or: [
          { offer_id: 9001 },
          { provider_offer_id: 9001 },
          { offer_id: 4648 },
          { provider_offer_id: 4648 },
        ],
      });
      expect(offerFind).not.toHaveBeenCalled();
    });

    it('a relinked primary whose wrapped programme says Yes, null or nothing keeps its backup (#3118)', async () => {
      for (const answer of [true, null, undefined]) {
        const { resolver } = build({
          primary: {
            ...lazadaInvolve,
            offer_id: 9001,
            provider_offer_id: 4648,
            provider_merchant_id: 11,
          },
          programme: [
            { source: 'involve', offer_id: 4648, cashback_allowed: answer },
          ],
        });
        await expect(
          resolver.findBackup({ ...primaryRequest, offer_id: 9001 }, 500),
        ).resolves.toMatchObject({ source: 'accesstrade', offer_id: 520 });
      }
    });

    it('a primary that wraps its own programme reads the one-id flag filter (#3118)', async () => {
      const { resolver, offerExists } = build({
        primary: { ...lazadaInvolve, provider_offer_id: 4648 },
      });
      await expect(
        resolver.findBackup(primaryRequest, 500),
      ).resolves.toMatchObject({ offer_id: 520 });
      expect(offerExists).toHaveBeenCalledWith({
        source: { $in: ['involve', null] },
        cashback_allowed: false,
        $or: [{ offer_id: 4648 }, { provider_offer_id: 4648 }],
      });
    });

    it('a relinked primary that stores its wrapped programme id as text gets no backup when that programme records "No" (#4414)', async () => {
      // A row written outside Mongoose can hold provider_offer_id as text, and
      // .lean() returns it as stored.
      const { resolver, offerFind, offerExists } = build({
        primary: {
          ...lazadaInvolve,
          offer_id: 9001,
          provider_offer_id: '4648',
          provider_merchant_id: 11,
        },
        programme: [
          { source: 'involve', offer_id: 4648, cashback_allowed: false },
        ],
      });
      await expect(
        resolver.findBackup({ ...primaryRequest, offer_id: 9001 }, 500),
      ).resolves.toBeNull();
      expect(offerExists).toHaveBeenCalledWith({
        source: { $in: ['involve', null] },
        cashback_allowed: false,
        $or: [
          { offer_id: 9001 },
          { provider_offer_id: 9001 },
          { offer_id: 4648 },
          { provider_offer_id: 4648 },
        ],
      });
      expect(offerFind).not.toHaveBeenCalled();
    });

    it('answers "no backup" when the cashback-flag read fails (fail closed)', async () => {
      const { resolver, offerExists, offerFind } = build({});
      offerExists.mockImplementationOnce(() => {
        throw new Error('mongo down');
      });
      await expect(
        resolver.findBackup(primaryRequest, 500),
      ).resolves.toBeNull();
      expect(offerFind).not.toHaveBeenCalled();
    });
  });
});
