import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
} from '@nestjs/common/constants';
import type { ClientSession } from 'mongoose';
import { Types } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { BRAND_ROUTES_PORT_PROVIDER } from './brand-routes.mongo.adapter';
import { manualFeeFlagPercent } from '../offer/program-fee-mode';
import {
  type BrandRouteKey,
  type BrandRouteModeRow,
  type BrandRouteSettings,
  BrandRoutesPort,
  type EnabledRouteCountryRow,
  type LiveProgramCountriesRow,
  type StoredBrandRouteRow,
} from './brand-routes.port';
import { BrandModule } from './brand.module';
import { BrandService } from './brand.service';
import { openTransactionSession } from './testing/open-transaction-session';

/**
 * #6464 Part 8: BrandService's route write path goes through
 * `BrandRoutesPort`: the integration check of the route save, the route
 * upserts and the brand's route mode, in `upsertRoute` (legacy and fenced
 * branch), `upsertRouteInSession` and `writeRoutesInSession`. #6464 Part 9:
 * so do the route coverage helpers both call (the legacy-coverage backfill
 * and the offer's country mirror). #6464 Part 10: so do the Attach's brand
 * read, its program reads and writes, and its Involve duplicate read and
 * hold. #6464 Part 11: so do the Attach helpers' reads (the go-live state,
 * the stored member rates, the Impact program a pasted link already has)
 * and the new Impact program. #6464 Part 12: so do the Impact CSV bulk
 * import's brand and program reads, its shop slug check and its commission
 * write. #6464 Part 13: so do the integration save's brand read, its
 * program source and terms reads, and its write. The models here allow no
 * call at all:
 * every model access throws. A read or write inside the integrity mutation
 * must join it through a token for that very session; one on the legacy
 * branch goes out with no token.
 */
const PORT_INDEX = 10;
const BRAND = new Types.ObjectId('646408c0ffee0000000000d1');
const PROGRAM = new Types.ObjectId('646408c0ffee0000000000d2');
const ROUTE = new Types.ObjectId('646408c0ffee0000000000d3');
const ACTOR = { id: '65f0c0ffee1234567890abce', label: 'ops.lead' };

/** A model stand-in that allows only `allowed` and records each call in `log`. */
function partModel(
  name: string,
  allowed: Record<string, (...args: unknown[]) => unknown>,
  log: string[],
): unknown {
  return new Proxy(
    {},
    {
      get(_target, key) {
        const call = allowed[String(key)];
        if (!call) throw new Error(`${name} model touched: ${String(key)}`);
        return (...args: unknown[]) => {
          log.push(`${name}.${String(key)}`);
          return call(...args);
        };
      },
    },
  );
}

const CLAIMED_AT = new Date('2026-12-06T03:00:00.000Z');
/** Part 13: a disabled brand the integration save reads whole. */
const SAVE_BRAND: Record<string, unknown> = {
  _id: BRAND,
  brand_name: 'Saved Brand',
  brand_slug: 'saved-brand',
  disabled: true,
  logo: 'https://media.example/saved-brand.png',
};
/** Part 13: the program's stored terms before a save. */
const SAVE_TERMS: Record<string, unknown> = {
  _id: PROGRAM,
  source: 'manual',
  offer_id: 641320,
  max_cap: 100,
  commission_store: 3,
  currency: 'THB',
};
/** Part 13: the program as the save answers it, before the set is applied. */
const SAVE_PROGRAM: Record<string, unknown> = {
  _id: PROGRAM,
  brand_id: BRAND,
  source: 'manual',
  offer_id: 641320,
  offer_name: 'Saved program',
  status: 'approved',
  disabled: false,
  commission_store: 3,
  max_cap: 100,
  currency: 'THB',
};
const TRACKING_LINK = 'https://invol.co/aff_m?offer_id=640820';
/** Part 10: a live brand in route-priority mode, so no coverage backfill. */
const ATTACH_BRAND: Record<string, unknown> = {
  _id: BRAND,
  brand_name: 'Lazada',
  brand_slug: 'lazada',
  description: 'Shop online',
  categories: [],
  disabled: false,
  route_mode: 'route-priority',
};
/**
 * Part 10: an approved, live Involve program already in the brand, so the
 * Attach needs no go-live answer; it has no provider id, offer name or ISO
 * countries stored.
 */
const ATTACH_CANDIDATE: Record<string, unknown> = {
  _id: PROGRAM,
  source: 'involve',
  offer_id: 640820,
  merchant_id: 640820,
  brand_id: BRAND,
  sync_mode: 'managed',
  partner_availability: 'available',
  status: 'approved',
  disabled: false,
  tracking_link: TRACKING_LINK,
  countries: 'Vietnam',
  cashback_allowed: true,
};

type UpsertRoute = BrandRoutesPort['upsertRoute'];
type SetRoutePriorityMode = BrandRoutesPort['setRoutePriorityMode'];

function routeRow(key: BrandRouteKey, settings: BrandRouteSettings) {
  return {
    _id: ROUTE,
    brand_id: key.brandId,
    integration_id: key.programId,
    country: key.country,
    ...settings,
  } as StoredBrandRouteRow;
}

function serviceWith(options: {
  programOfBrand?: boolean;
  routeAnswer?: (
    key: BrandRouteKey,
    settings: BrandRouteSettings,
  ) => StoredBrandRouteRow | null;
  /** Part 9: the brand's stored route mode (default: route-priority, so no backfill). */
  routeMode?: BrandRouteModeRow | null;
  /** Part 9: the brand's live programs. */
  livePrograms?: LiveProgramCountriesRow[];
  /** Part 9: the enabled routes of the program. */
  enabledRoutes?: EnabledRouteCountryRow[];
  /** Part 10: the live brand the Attach reads (default: ATTACH_BRAND). */
  liveBrand?: Record<string, unknown> | null;
  /** Part 10: the candidate the Attach reads (default: ATTACH_CANDIDATE). */
  candidate?: Record<string, unknown> | null;
  /** Part 10: whether the duplicate hold succeeds (default: true). */
  holds?: boolean;
  /** Part 10: whether the claim matches (default: true). */
  claims?: boolean;
  /** Part 10: the rows split from their duplicate (default: none). */
  split?: string[];
  /** Part 10: whether the put-back matches (default: true). */
  putBack?: boolean;
  /** Part 11: the go-live state the port reads (default: a pending, off program). */
  goLive?: Record<string, unknown> | null;
  /** Part 11: the stored member rates the port reads (default: a 4% program). */
  memberRates?: Record<string, unknown> | null;
  /** Part 11: the Impact program the pasted link already has (default: none). */
  impactExisting?: Record<string, unknown> | null;
  /** Part 12: the live brands the CSV names (default: none). */
  bulkBrands?: Record<string, unknown>[];
  /** Part 12: their Impact programs (default: none). */
  bulkPrograms?: Record<string, unknown>[];
  /** Part 12: the brand's default country row (default: none stored). */
  defaultCountry?: Record<string, unknown> | null;
  /** Part 12: whether another brand holds the proposed slug (default: false). */
  slugHeld?: boolean;
  /** Part 12: what each commission write answers, in turn (default: a stored row). */
  rateAnswers?: Array<Record<string, unknown> | null>;
  /** Part 13: the brand the integration save reads (default: SAVE_BRAND). */
  wholeBrand?: Record<string, unknown> | null;
  /** Part 13: the program's source row (default: a manual program). */
  programSource?: Record<string, unknown> | null;
  /** Part 13: the program's terms before the save (default: SAVE_TERMS). */
  programTerms?: Record<string, unknown> | null;
  /** Part 13: whether the save matches the program (default: true). */
  saves?: boolean;
}) {
  const log: string[] = [];
  const session = openTransactionSession({
    id: 'integrity-session',
  }) as unknown as ClientSession;
  const tokens: Array<{ call: string; tx: TransactionToken | null }> = [];
  const isProgramOfBrand = jest.fn(async () => {
    log.push('port.isProgramOfBrand');
    return options.programOfBrand ?? true;
  });
  const upsertRoute = jest.fn<ReturnType<UpsertRoute>, Parameters<UpsertRoute>>(
    async (key, settings, tx) => {
      log.push(`port.upsertRoute ${key.country}`);
      tokens.push({ call: 'upsertRoute', tx });
      return options.routeAnswer
        ? options.routeAnswer(key, settings)
        : routeRow(key, settings);
    },
  );
  const setRoutePriorityMode = jest.fn<
    ReturnType<SetRoutePriorityMode>,
    Parameters<SetRoutePriorityMode>
  >(async (_brandId, tx) => {
    log.push('port.setRoutePriorityMode');
    tokens.push({ call: 'setRoutePriorityMode', tx });
  });
  // Part 9: the route coverage calls, with their tokens kept apart from the
  // Part 8 writes' tokens above.
  const coverageTokens: Array<{ call: string; tx: TransactionToken | null }> =
    [];
  const findRouteModeOfBrand = jest.fn(
    async (_brandId: unknown, tx: TransactionToken | null) => {
      log.push('port.findRouteModeOfBrand');
      coverageTokens.push({ call: 'findRouteModeOfBrand', tx });
      return options.routeMode === undefined
        ? { _id: BRAND, route_mode: 'route-priority' as const }
        : options.routeMode;
    },
  );
  const listLiveProgramCountries = jest.fn(
    async (_brandId: unknown, tx: TransactionToken | null) => {
      log.push('port.listLiveProgramCountries');
      coverageTokens.push({ call: 'listLiveProgramCountries', tx });
      return options.livePrograms ?? [];
    },
  );
  const addRouteIfMissing = jest.fn(
    async (
      key: BrandRouteKey,
      _settings: BrandRouteSettings,
      tx: TransactionToken | null,
    ) => {
      log.push(`port.addRouteIfMissing ${key.country}`);
      coverageTokens.push({ call: 'addRouteIfMissing', tx });
    },
  );
  const listEnabledRouteCountries = jest.fn(
    async (
      _brandId: unknown,
      _programId: unknown,
      tx: TransactionToken | null,
    ) => {
      log.push('port.listEnabledRouteCountries');
      coverageTokens.push({ call: 'listEnabledRouteCountries', tx });
      return options.enabledRoutes ?? [{ _id: ROUTE, country: 'Thailand' }];
    },
  );
  const mirrorProgramCountries = jest.fn(
    async (
      _brandId: unknown,
      _programId: unknown,
      _mirror: unknown,
      tx: TransactionToken | null,
    ) => {
      log.push('port.mirrorProgramCountries');
      coverageTokens.push({ call: 'mirrorProgramCountries', tx });
    },
  );
  // Part 10: the Attach's calls, with their tokens kept apart as well.
  const attachTokens: Array<{ call: string; tx: TransactionToken | null }> = [];
  const findLiveBrand = jest.fn(
    async (_brandId: unknown, tx: TransactionToken | null) => {
      log.push('port.findLiveBrand');
      attachTokens.push({ call: 'findLiveBrand', tx });
      return options.liveBrand === undefined ? ATTACH_BRAND : options.liveBrand;
    },
  );
  const createProgram = jest.fn(
    async (program: Record<string, unknown>, tx: TransactionToken | null) => {
      log.push('port.createProgram');
      attachTokens.push({ call: 'createProgram', tx });
      return { ...program, createdAt: CLAIMED_AT, updatedAt: CLAIMED_AT };
    },
  );
  const findProgramOfSource = jest.fn(
    async (
      _programId: unknown,
      _source: unknown,
      tx: TransactionToken | null,
    ) => {
      log.push('port.findProgramOfSource');
      attachTokens.push({ call: 'findProgramOfSource', tx });
      return options.candidate === undefined
        ? ATTACH_CANDIDATE
        : options.candidate;
    },
  );
  const holdInvolveDuplicates = jest.fn(
    async (_rows: unknown, _brandId: unknown, tx: TransactionToken | null) => {
      log.push('port.holdInvolveDuplicates');
      attachTokens.push({ call: 'holdInvolveDuplicates', tx });
      return options.holds ?? true;
    },
  );
  const claimProgram = jest.fn(
    async (
      _claim: unknown,
      set: Record<string, unknown>,
      tx: TransactionToken | null,
    ) => {
      log.push('port.claimProgram');
      attachTokens.push({ call: 'claimProgram', tx });
      if (options.claims === false) return null;
      return {
        ...(options.candidate ?? ATTACH_CANDIDATE),
        ...set,
        updatedAt: CLAIMED_AT,
      };
    },
  );
  const programsSplitFromInvolveDuplicate = jest.fn(
    async (_rows: unknown, _brandId: unknown) => {
      log.push('port.programsSplitFromInvolveDuplicate');
      return new Set(options.split ?? []);
    },
  );
  const restoreClaimedProgram = jest.fn(
    async (
      _programId: unknown,
      _brandId: unknown,
      _claimedUpdatedAt: unknown,
      _restore: unknown,
    ) => {
      log.push('port.restoreClaimedProgram');
      return options.putBack ?? true;
    },
  );
  // Part 11: the Attach helpers' calls, with their tokens kept apart.
  const helperTokens: Array<{ call: string; tx: TransactionToken | null }> = [];
  const findProgramGoLiveState = jest.fn(
    async (_brandId: unknown, _programId: unknown) => {
      log.push('port.findProgramGoLiveState');
      return options.goLive === undefined
        ? {
            _id: PROGRAM,
            status: 'pending_review',
            disabled: true,
            cashback_allowed: true,
          }
        : options.goLive;
    },
  );
  const findProgramMemberRates = jest.fn(async (_ref: unknown) => {
    log.push('port.findProgramMemberRates');
    return options.memberRates === undefined
      ? { _id: PROGRAM, source: 'impact', commission_store: 4 }
      : options.memberRates;
  });
  const findImpactProgramForLink = jest.fn(
    async (_brandId: unknown, _link: unknown, tx: TransactionToken | null) => {
      log.push('port.findImpactProgramForLink');
      helperTokens.push({ call: 'findImpactProgramForLink', tx });
      return options.impactExisting ?? null;
    },
  );
  createProgram.mockImplementation(
    async (program: Record<string, unknown>, tx: TransactionToken | null) => {
      log.push('port.createProgram');
      attachTokens.push({ call: 'createProgram', tx });
      helperTokens.push({ call: 'createProgram', tx });
      return { ...program, createdAt: CLAIMED_AT, updatedAt: CLAIMED_AT };
    },
  );
  // Part 12: the bulk import's calls.
  const listLiveBrandsNamed = jest.fn(async (_names: readonly string[]) => {
    log.push('port.listLiveBrandsNamed');
    return options.bulkBrands ?? [];
  });
  const listImpactProgramsOfBrands = jest.fn(
    async (_brandIds: readonly Types.ObjectId[]) => {
      log.push('port.listImpactProgramsOfBrands');
      return options.bulkPrograms ?? [];
    },
  );
  const findBrandDefaultCountry = jest.fn(async (_brandId: unknown) => {
    log.push('port.findBrandDefaultCountry');
    return options.defaultCountry === undefined
      ? { _id: BRAND }
      : options.defaultCountry;
  });
  const isShopSlugHeldByAnother = jest.fn(
    async (_slug: string, _brandId: unknown) => {
      log.push('port.isShopSlugHeldByAnother');
      return options.slugHeld ?? false;
    },
  );
  const rateAnswers = [...(options.rateAnswers ?? [])];
  const setImpactProgramRates = jest.fn(
    async (_ref: unknown, _set: Record<string, unknown>) => {
      log.push('port.setImpactProgramRates');
      return rateAnswers.length > 0
        ? rateAnswers.shift()!
        : {
            _id: PROGRAM,
            brand_id: BRAND,
            source: 'impact',
            offer_id: 640930,
            commission_store: 3,
          };
    },
  );
  // Part 13: the integration save's calls.
  const findWholeBrand = jest.fn(async (_brandId: unknown) => {
    log.push('port.findWholeBrand');
    return options.wholeBrand === undefined ? SAVE_BRAND : options.wholeBrand;
  });
  const findProgramSource = jest.fn(
    async (_brandId: unknown, _programId: unknown) => {
      log.push('port.findProgramSource');
      return options.programSource === undefined
        ? { _id: PROGRAM, source: 'manual' }
        : options.programSource;
    },
  );
  const findProgramTerms = jest.fn(
    async (_brandId: unknown, _programId: unknown) => {
      log.push('port.findProgramTerms');
      return options.programTerms === undefined
        ? SAVE_TERMS
        : options.programTerms;
    },
  );
  const setProgramOfBrand = jest.fn(
    async (
      _brandId: unknown,
      _programId: unknown,
      set: Record<string, unknown>,
    ) => {
      log.push('port.setProgramOfBrand');
      if (options.saves === false) return null;
      return { ...SAVE_PROGRAM, ...set, updatedAt: CLAIMED_AT };
    },
  );
  const deps = {
    categoryIntegrity: {
      withNormalWrite: jest.fn(
        (branches: {
          legacy: () => Promise<unknown>;
          enforced: () => Promise<unknown>;
        }) => branches.enforced(),
      ),
      withIntegrityMutation: jest.fn(
        (writer: (session: unknown) => Promise<unknown>) => writer(session),
      ),
    },
    adminActivity: {
      append: jest.fn(async () => {
        log.push('activity.append');
      }),
      appendRequired: jest.fn(async () => {
        log.push('activity.appendRequired');
      }),
    },
  };
  const service = Object.create(BrandService.prototype) as Record<
    string,
    unknown
  >;
  // No model call is left on the route path (#6464 Part 9).
  service.brandModel = partModel('Brand', {}, log);
  service.brandRouteModel = partModel('BrandRoute', {}, log);
  service.offerModel = partModel('Offer', {}, log);
  service.categoryIntegrity = deps.categoryIntegrity;
  service.adminActivity = deps.adminActivity;
  // Part 12: Fee Structure's fee stays on its own port and model (Part 14).
  service.brandRead = {
    findFeeStructureSystem: jest.fn(async () => ({ system: 20 })),
  };
  service.feeRateModel = {
    findOne: () => ({ lean: async () => ({ system: 20 }) }),
  };
  service.brandOps = {
    readManualFeeFlagPercent: jest.fn(() =>
      manualFeeFlagPercent(service.feeRateModel as never),
    ),
    hasBrandTermsHistory: () => false,
  };
  service.brandRoutes = {
    isProgramOfBrand,
    upsertRoute,
    setRoutePriorityMode,
    findRouteModeOfBrand,
    listLiveProgramCountries,
    addRouteIfMissing,
    listEnabledRouteCountries,
    mirrorProgramCountries,
    findLiveBrand,
    createProgram,
    findProgramOfSource,
    holdInvolveDuplicates,
    claimProgram,
    programsSplitFromInvolveDuplicate,
    restoreClaimedProgram,
    findProgramGoLiveState,
    findProgramMemberRates,
    findImpactProgramForLink,
    listLiveBrandsNamed,
    listImpactProgramsOfBrands,
    findBrandDefaultCountry,
    isShopSlugHeldByAnother,
    setImpactProgramRates,
    findWholeBrand,
    findProgramSource,
    findProgramTerms,
    setProgramOfBrand,
  };
  return {
    service: service as unknown as BrandService,
    session,
    deps,
    log,
    tokens,
    coverageTokens,
    isProgramOfBrand,
    upsertRoute,
    setRoutePriorityMode,
    findRouteModeOfBrand,
    listLiveProgramCountries,
    addRouteIfMissing,
    listEnabledRouteCountries,
    mirrorProgramCountries,
    attachTokens,
    findLiveBrand,
    createProgram,
    findProgramOfSource,
    holdInvolveDuplicates,
    claimProgram,
    programsSplitFromInvolveDuplicate,
    restoreClaimedProgram,
    helperTokens,
    findProgramGoLiveState,
    findProgramMemberRates,
    findImpactProgramForLink,
    listLiveBrandsNamed,
    listImpactProgramsOfBrands,
    findBrandDefaultCountry,
    isShopSlugHeldByAnother,
    setImpactProgramRates,
    findWholeBrand,
    findProgramSource,
    findProgramTerms,
    setProgramOfBrand,
  };
}

const ROUTE_DTO = {
  integration_id: PROGRAM.toHexString(),
  country: ' Thailand ',
  priority: 3,
};

describe('BrandService writes routes through BrandRoutesPort (#6464 Part 8)', () => {
  let priorIndexesReady: string | undefined;

  beforeEach(() => {
    priorIndexesReady = process.env.BRAND_AFFILIATE_INDEXES_READY;
    process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';
  });

  afterEach(() => {
    if (priorIndexesReady === undefined) {
      delete process.env.BRAND_AFFILIATE_INDEXES_READY;
    } else {
      process.env.BRAND_AFFILIATE_INDEXES_READY = priorIndexesReady;
    }
  });

  it('provides the MongoDB routes port in BrandModule', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, BrandModule),
    ).toContain(BRAND_ROUTES_PORT_PROVIDER);
  });

  it('takes the port as a required constructor argument', () => {
    const params = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      BrandService,
    ) as unknown[];
    expect(params[PORT_INDEX]).toBe(BrandRoutesPort);
    const optional =
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, BrandService) as
        number[] | undefined) ?? [];
    expect(optional).not.toContain(PORT_INDEX);
  });

  it('saves a route on the legacy branch through the port, outside any run: the integration check, the trimmed key, the route mode, then the activity row', async () => {
    const h = serviceWith({});
    h.deps.categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
      legacy(),
    );

    const answer = await h.service.upsertRoute(
      BRAND.toHexString(),
      ROUTE_DTO as never,
      ACTOR,
    );

    expect(h.isProgramOfBrand).toHaveBeenCalledWith(BRAND, PROGRAM);
    expect(h.upsertRoute).toHaveBeenCalledTimes(1);
    expect(h.upsertRoute).toHaveBeenCalledWith(
      { brandId: BRAND, programId: PROGRAM, country: 'Thailand' },
      { priority: 3, enabled: true },
      null,
    );
    expect(h.setRoutePriorityMode).toHaveBeenCalledWith(BRAND, null);
    expect(answer).toStrictEqual(
      routeRow(
        { brandId: BRAND, programId: PROGRAM, country: 'Thailand' },
        { priority: 3, enabled: true },
      ),
    );
    expect(h.log).toEqual([
      'port.isProgramOfBrand',
      'port.findRouteModeOfBrand',
      'port.upsertRoute Thailand',
      'port.listEnabledRouteCountries',
      'port.mirrorProgramCountries',
      'port.setRoutePriorityMode',
      'activity.append',
    ]);
    expect(
      h.deps.categoryIntegrity.withIntegrityMutation,
    ).not.toHaveBeenCalled();
  });

  it("saves a route on the fenced branch through the port, in the integrity mutation's own transaction", async () => {
    const h = serviceWith({});

    await h.service.upsertRoute(
      BRAND.toHexString(),
      { ...ROUTE_DTO, enabled: false } as never,
      ACTOR,
    );

    expect(h.upsertRoute).toHaveBeenCalledWith(
      { brandId: BRAND, programId: PROGRAM, country: 'Thailand' },
      { priority: 3, enabled: false },
      expect.anything(),
    );
    expect(h.tokens.map((each) => each.call)).toEqual([
      'upsertRoute',
      'setRoutePriorityMode',
    ]);
    for (const { tx } of h.tokens) {
      expect(tx).not.toBeNull();
      expect(mongoSessionOf(tx!)).toBe(h.session);
    }
    expect(h.deps.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'brand.route.upserted',
        entity_id: String(ROUTE),
      }),
      h.session,
    );
    expect(h.log[h.log.length - 1]).toBe('activity.appendRequired');
  });

  it('answers 404, and writes nothing, when the port says the integration is not one of the brand', async () => {
    const h = serviceWith({ programOfBrand: false });

    await expect(
      h.service.upsertRoute(BRAND.toHexString(), ROUTE_DTO as never, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(h.upsertRoute).not.toHaveBeenCalled();
    expect(h.setRoutePriorityMode).not.toHaveBeenCalled();
    expect(h.deps.categoryIntegrity.withNormalWrite).not.toHaveBeenCalled();
  });

  it('answers 409, and sets no route mode, when the port answers no route', async () => {
    const h = serviceWith({ routeAnswer: () => null });

    await expect(
      h.service.upsertRoute(BRAND.toHexString(), ROUTE_DTO as never, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(h.setRoutePriorityMode).not.toHaveBeenCalled();
    expect(h.deps.adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it("writes an attach's routes through the port, one upsert a country, in the caller's run, then the route mode", async () => {
    const h = serviceWith({});
    const writeRoutesInSession = (
      h.service as unknown as {
        writeRoutesInSession: (...args: unknown[]) => Promise<void>;
      }
    ).writeRoutesInSession.bind(h.service);

    await writeRoutesInSession(
      BRAND,
      PROGRAM,
      ['Thailand', 'Vietnam'],
      7,
      false,
      h.session,
      'route-priority',
    );

    expect(h.upsertRoute.mock.calls.map((call) => [call[0], call[1]])).toEqual([
      [
        { brandId: BRAND, programId: PROGRAM, country: 'Thailand' },
        { priority: 7, enabled: false },
      ],
      [
        { brandId: BRAND, programId: PROGRAM, country: 'Vietnam' },
        { priority: 7, enabled: false },
      ],
    ]);
    expect(h.setRoutePriorityMode).toHaveBeenCalledWith(
      BRAND,
      expect.anything(),
    );
    expect(h.tokens).toHaveLength(3);
    for (const { tx } of h.tokens) {
      expect(mongoSessionOf(tx!)).toBe(h.session);
    }
    expect(h.log).toEqual([
      'port.upsertRoute Thailand',
      'port.upsertRoute Vietnam',
      'port.listEnabledRouteCountries',
      'port.mirrorProgramCountries',
      'port.setRoutePriorityMode',
    ]);
  });

  it("writes an attach's routes outside any run when the caller has no session", async () => {
    const h = serviceWith({});
    const writeRoutesInSession = (
      h.service as unknown as {
        writeRoutesInSession: (...args: unknown[]) => Promise<void>;
      }
    ).writeRoutesInSession.bind(h.service);

    await writeRoutesInSession(
      BRAND,
      PROGRAM,
      ['Thailand'],
      1,
      true,
      undefined,
      'route-priority',
    );

    expect(h.tokens).toEqual([
      { call: 'upsertRoute', tx: null },
      { call: 'setRoutePriorityMode', tx: null },
    ]);
  });
});

describe('BrandService runs the route coverage helpers through BrandRoutesPort (#6464 Part 9)', () => {
  let priorIndexesReady: string | undefined;

  beforeEach(() => {
    priorIndexesReady = process.env.BRAND_AFFILIATE_INDEXES_READY;
    process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';
  });

  afterEach(() => {
    if (priorIndexesReady === undefined) {
      delete process.env.BRAND_AFFILIATE_INDEXES_READY;
    } else {
      process.env.BRAND_AFFILIATE_INDEXES_READY = priorIndexesReady;
    }
  });

  const OTHER_PROGRAM = new Types.ObjectId('646408c0ffee0000000000d4');
  const BARE_PROGRAM = new Types.ObjectId('646408c0ffee0000000000d5');

  it("backfills a legacy brand's live program countries before a fenced route save, each read and write in the integrity mutation's own run", async () => {
    const h = serviceWith({
      routeMode: { _id: BRAND, route_mode: 'legacy' },
      livePrograms: [
        { _id: PROGRAM, countries: 'Thailand, Vietnam, Thailand' },
        { _id: OTHER_PROGRAM, countries: 'Malaysia' },
        { _id: BARE_PROGRAM },
      ],
    });

    await h.service.upsertRoute(BRAND.toHexString(), ROUTE_DTO as never, ACTOR);

    expect(h.findRouteModeOfBrand).toHaveBeenCalledWith(
      BRAND,
      expect.anything(),
    );
    expect(h.listLiveProgramCountries).toHaveBeenCalledWith(
      BRAND,
      expect.anything(),
    );
    expect(
      h.addRouteIfMissing.mock.calls.map((call) => [call[0], call[1]]),
    ).toEqual([
      [
        { brandId: BRAND, programId: PROGRAM, country: 'Thailand' },
        { priority: 1000, enabled: true },
      ],
      [
        { brandId: BRAND, programId: PROGRAM, country: 'Vietnam' },
        { priority: 1000, enabled: true },
      ],
      [
        { brandId: BRAND, programId: OTHER_PROGRAM, country: 'Malaysia' },
        { priority: 1000, enabled: true },
      ],
    ]);
    expect(h.log).toEqual([
      'port.isProgramOfBrand',
      'port.findRouteModeOfBrand',
      'port.listLiveProgramCountries',
      'port.addRouteIfMissing Thailand',
      'port.addRouteIfMissing Vietnam',
      'port.addRouteIfMissing Malaysia',
      'port.upsertRoute Thailand',
      'port.listEnabledRouteCountries',
      'port.mirrorProgramCountries',
      'port.setRoutePriorityMode',
      'activity.appendRequired',
    ]);
    expect(h.coverageTokens.map((each) => each.call)).toEqual([
      'findRouteModeOfBrand',
      'listLiveProgramCountries',
      'addRouteIfMissing',
      'addRouteIfMissing',
      'addRouteIfMissing',
      'listEnabledRouteCountries',
      'mirrorProgramCountries',
    ]);
    for (const { tx } of h.coverageTokens) {
      expect(tx).not.toBeNull();
      expect(mongoSessionOf(tx!)).toBe(h.session);
    }
  });

  it('reads and writes the coverage with no token on the legacy branch', async () => {
    const h = serviceWith({
      routeMode: { _id: BRAND, route_mode: 'legacy' },
      livePrograms: [{ _id: PROGRAM, countries: 'Thailand' }],
    });
    h.deps.categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
      legacy(),
    );

    await h.service.upsertRoute(BRAND.toHexString(), ROUTE_DTO as never, ACTOR);

    expect(h.coverageTokens).toEqual([
      { call: 'findRouteModeOfBrand', tx: null },
      { call: 'listLiveProgramCountries', tx: null },
      { call: 'addRouteIfMissing', tx: null },
      { call: 'listEnabledRouteCountries', tx: null },
      { call: 'mirrorProgramCountries', tx: null },
    ]);
  });

  it('answers 404, and writes no route, when the brand is gone before its backfill', async () => {
    const h = serviceWith({ routeMode: null });

    await expect(
      h.service.upsertRoute(BRAND.toHexString(), ROUTE_DTO as never, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(h.listLiveProgramCountries).not.toHaveBeenCalled();
    expect(h.addRouteIfMissing).not.toHaveBeenCalled();
    expect(h.upsertRoute).not.toHaveBeenCalled();
    expect(h.mirrorProgramCountries).not.toHaveBeenCalled();
    expect(h.setRoutePriorityMode).not.toHaveBeenCalled();
  });

  it('skips the backfill for a brand already in route-priority mode', async () => {
    const h = serviceWith({});

    await h.service.upsertRoute(BRAND.toHexString(), ROUTE_DTO as never, ACTOR);

    expect(h.findRouteModeOfBrand).toHaveBeenCalledTimes(1);
    expect(h.listLiveProgramCountries).not.toHaveBeenCalled();
    expect(h.addRouteIfMissing).not.toHaveBeenCalled();
  });

  it("an attach that knows the brand's mode does not read it, and backfills a legacy brand", async () => {
    const h = serviceWith({
      livePrograms: [{ _id: PROGRAM, countries: 'Laos' }],
    });
    const writeRoutesInSession = (
      h.service as unknown as {
        writeRoutesInSession: (...args: unknown[]) => Promise<void>;
      }
    ).writeRoutesInSession.bind(h.service);

    await writeRoutesInSession(
      BRAND,
      PROGRAM,
      ['Thailand'],
      1,
      true,
      h.session,
      'legacy',
    );

    expect(h.findRouteModeOfBrand).not.toHaveBeenCalled();
    expect(h.addRouteIfMissing).toHaveBeenCalledWith(
      { brandId: BRAND, programId: PROGRAM, country: 'Laos' },
      { priority: 1000, enabled: true },
      expect.anything(),
    );
  });

  it("mirrors the enabled routes' countries onto the program: trimmed, blanks dropped, first-seen order, with their ISO-2 tokens", async () => {
    const h = serviceWith({
      enabledRoutes: [
        { _id: ROUTE, country: ' Thailand ' },
        { _id: OTHER_PROGRAM, country: 'Malaysia' },
        { _id: BARE_PROGRAM, country: '   ' },
        { _id: PROGRAM, country: 'Thailand' },
        { _id: BRAND },
      ],
    });

    await h.service.upsertRoute(BRAND.toHexString(), ROUTE_DTO as never, ACTOR);

    expect(h.listEnabledRouteCountries).toHaveBeenCalledWith(
      BRAND,
      PROGRAM,
      expect.anything(),
    );
    expect(h.mirrorProgramCountries).toHaveBeenCalledWith(
      BRAND,
      PROGRAM,
      { countries: 'Thailand, Malaysia', countries_iso: ['TH', 'MY'] },
      expect.anything(),
    );
  });

  it('mirrors no country as an empty string and an empty list when no route is enabled', async () => {
    const h = serviceWith({ enabledRoutes: [] });

    await h.service.upsertRoute(BRAND.toHexString(), ROUTE_DTO as never, ACTOR);

    expect(h.mirrorProgramCountries).toHaveBeenCalledWith(
      BRAND,
      PROGRAM,
      { countries: '', countries_iso: [] },
      expect.anything(),
    );
  });
});

describe('BrandService runs the Attach through BrandRoutesPort (#6464 Part 10)', () => {
  let priorIndexesReady: string | undefined;

  beforeEach(() => {
    priorIndexesReady = process.env.BRAND_AFFILIATE_INDEXES_READY;
    process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';
  });

  afterEach(() => {
    if (priorIndexesReady === undefined) {
      delete process.env.BRAND_AFFILIATE_INDEXES_READY;
    } else {
      process.env.BRAND_AFFILIATE_INDEXES_READY = priorIndexesReady;
    }
  });

  const MANAGED_DTO = {
    source: 'involve',
    sync_mode: 'managed',
    integration_id: PROGRAM.toHexString(),
    countries: ['Thailand'],
  };

  it("attaches a managed program on the fenced branch: every read and write in the integrity mutation's own run, no second duplicate read", async () => {
    const h = serviceWith({});

    const answer = await h.service.attachIntegration(
      BRAND.toHexString(),
      MANAGED_DTO as never,
      ACTOR,
    );

    expect(h.findLiveBrand).toHaveBeenCalledWith(BRAND, expect.anything());
    expect(h.findProgramOfSource).toHaveBeenCalledWith(
      PROGRAM,
      'involve',
      expect.anything(),
    );
    expect(h.holdInvolveDuplicates).toHaveBeenCalledWith(
      [ATTACH_CANDIDATE],
      BRAND,
      expect.anything(),
    );
    expect(h.claimProgram).toHaveBeenCalledWith(
      {
        programId: PROGRAM,
        source: 'involve',
        brandId: BRAND,
        onlyWithoutCashbackAnswer: false,
      },
      expect.objectContaining({
        brand_id: BRAND,
        sync_mode: 'managed',
        provider_external_id: '640820',
        offer_name: 'Lazada',
        tracking_link: TRACKING_LINK,
        status: 'approved',
        disabled: false,
        countries: 'Thailand',
        countries_iso: ['TH'],
      }),
      expect.anything(),
    );
    expect(h.attachTokens.map((each) => each.call)).toEqual([
      'findLiveBrand',
      'findProgramOfSource',
      'holdInvolveDuplicates',
      'claimProgram',
    ]);
    for (const { tx } of h.attachTokens) {
      expect(tx).not.toBeNull();
      expect(mongoSessionOf(tx!)).toBe(h.session);
    }
    expect(h.log).toEqual([
      'port.findLiveBrand',
      'port.findProgramOfSource',
      'port.holdInvolveDuplicates',
      'port.claimProgram',
      'port.upsertRoute Thailand',
      'port.listEnabledRouteCountries',
      'port.mirrorProgramCountries',
      'port.setRoutePriorityMode',
      'activity.appendRequired',
    ]);
    expect(h.programsSplitFromInvolveDuplicate).not.toHaveBeenCalled();
    expect(h.restoreClaimedProgram).not.toHaveBeenCalled();
    expect(answer).toMatchObject({
      _id: PROGRAM,
      brand_id: BRAND,
      status: 'approved',
    });
  });

  it('attaches a managed program on the legacy branch with no token, then reads the duplicate again outside any run', async () => {
    const h = serviceWith({});
    h.deps.categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
      legacy(),
    );

    await h.service.attachIntegration(
      BRAND.toHexString(),
      MANAGED_DTO as never,
      ACTOR,
    );

    expect(h.attachTokens).toEqual([
      { call: 'findLiveBrand', tx: null },
      { call: 'findProgramOfSource', tx: null },
      { call: 'holdInvolveDuplicates', tx: null },
      { call: 'claimProgram', tx: null },
    ]);
    expect(h.programsSplitFromInvolveDuplicate).toHaveBeenCalledWith(
      [ATTACH_CANDIDATE],
      BRAND,
    );
    expect(h.restoreClaimedProgram).not.toHaveBeenCalled();
    expect(h.log.slice(0, 5)).toEqual([
      'port.findLiveBrand',
      'port.findProgramOfSource',
      'port.holdInvolveDuplicates',
      'port.claimProgram',
      'port.programsSplitFromInvolveDuplicate',
    ]);
    expect(h.log[h.log.length - 1]).toBe('activity.append');
  });

  it('puts the program back as it was read, only as the claim left it, and answers 409 with no route, when its duplicate went to another brand meanwhile', async () => {
    const h = serviceWith({ split: [PROGRAM.toHexString()] });
    h.deps.categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
      legacy(),
    );

    await expect(
      h.service.attachIntegration(
        BRAND.toHexString(),
        MANAGED_DTO as never,
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(h.restoreClaimedProgram).toHaveBeenCalledWith(
      PROGRAM,
      BRAND,
      CLAIMED_AT,
      {
        set: {
          brand_id: BRAND,
          sync_mode: 'managed',
          tracking_link: TRACKING_LINK,
          status: 'approved',
          disabled: false,
          countries: 'Vietnam',
        },
        unset: [
          'provider_external_id',
          'offer_name',
          'offer_name_display',
          'description',
          'categories',
          'lookup_value',
          'preview_url',
          'directory_page',
          'is_global',
          'default_country',
          'countries_iso',
        ],
      },
    );
    expect(h.upsertRoute).not.toHaveBeenCalled();
    expect(h.deps.adminActivity.append).not.toHaveBeenCalled();
  });

  it('still answers 409 when the put-back finds the program changed meanwhile', async () => {
    const h = serviceWith({ split: [PROGRAM.toHexString()], putBack: false });
    h.deps.categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
      legacy(),
    );

    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await expect(
      h.service.attachIntegration(
        BRAND.toHexString(),
        MANAGED_DTO as never,
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(h.restoreClaimedProgram).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('put-back matched nothing'),
    );
    warn.mockRestore();
    expect(h.upsertRoute).not.toHaveBeenCalled();
  });

  it("creates a manual program through the port in the integrity mutation's run, then writes its routes", async () => {
    const h = serviceWith({});

    await h.service.attachIntegration(
      BRAND.toHexString(),
      {
        source: 'manual',
        sync_mode: 'manual',
        tracking_link: 'https://shop.example.com/lazada',
        countries: ['Thailand'],
      } as never,
      ACTOR,
    );

    expect(h.createProgram).toHaveBeenCalledTimes(1);
    const [program, tx] = h.createProgram.mock.calls[0];
    expect(program).toMatchObject({
      offer_name: 'Lazada - manual',
      offer_name_display: 'Lazada',
      source: 'manual',
      sync_mode: 'manual',
      status: 'pending_review',
      disabled: true,
      brand_id: BRAND,
      tracking_link: 'https://shop.example.com/lazada',
      countries: 'Thailand',
      countries_iso: ['TH'],
    });
    expect(program._id).toBeInstanceOf(Types.ObjectId);
    expect(mongoSessionOf(tx!)).toBe(h.session);
    expect(h.upsertRoute.mock.calls[0][0]).toEqual({
      brandId: BRAND,
      programId: program._id,
      country: 'Thailand',
    });
    expect(h.findProgramOfSource).not.toHaveBeenCalled();
    expect(h.claimProgram).not.toHaveBeenCalled();
  });

  it('answers 404, and writes nothing, when the port finds no live brand', async () => {
    const h = serviceWith({ liveBrand: null });

    await expect(
      h.service.attachIntegration(
        BRAND.toHexString(),
        MANAGED_DTO as never,
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(h.findProgramOfSource).not.toHaveBeenCalled();
    expect(h.createProgram).not.toHaveBeenCalled();
    expect(h.claimProgram).not.toHaveBeenCalled();
  });

  it('answers 404, and writes nothing, when the port finds no program of that source', async () => {
    const h = serviceWith({ candidate: null });

    await expect(
      h.service.attachIntegration(
        BRAND.toHexString(),
        MANAGED_DTO as never,
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(h.holdInvolveDuplicates).not.toHaveBeenCalled();
    expect(h.claimProgram).not.toHaveBeenCalled();
  });

  it('answers 409, and claims nothing, when the duplicate cannot be held', async () => {
    const h = serviceWith({ holds: false });

    await expect(
      h.service.attachIntegration(
        BRAND.toHexString(),
        MANAGED_DTO as never,
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(h.claimProgram).not.toHaveBeenCalled();
    expect(h.upsertRoute).not.toHaveBeenCalled();
  });

  it('answers 409, and writes no route, when the claim matches nothing', async () => {
    const h = serviceWith({ claims: false });

    await expect(
      h.service.attachIntegration(
        BRAND.toHexString(),
        MANAGED_DTO as never,
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(h.upsertRoute).not.toHaveBeenCalled();
    expect(h.deps.adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it('claims only a candidate with no stored answer when the Attach saves a cashback answer', async () => {
    const h = serviceWith({
      candidate: { ...ATTACH_CANDIDATE, cashback_allowed: null },
    });

    await h.service.attachIntegration(
      BRAND.toHexString(),
      { ...MANAGED_DTO, cashback_allowed: true } as never,
      ACTOR,
    );

    expect(h.claimProgram).toHaveBeenCalledWith(
      expect.objectContaining({ onlyWithoutCashbackAnswer: true }),
      expect.objectContaining({ cashback_allowed: true }),
      expect.anything(),
    );
  });
});

describe('BrandService runs the Attach helpers through BrandRoutesPort (#6464 Part 11)', () => {
  let priorIndexesReady: string | undefined;

  beforeEach(() => {
    priorIndexesReady = process.env.BRAND_AFFILIATE_INDEXES_READY;
    process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';
  });

  afterEach(() => {
    if (priorIndexesReady === undefined) {
      delete process.env.BRAND_AFFILIATE_INDEXES_READY;
    } else {
      process.env.BRAND_AFFILIATE_INDEXES_READY = priorIndexesReady;
    }
  });

  const IMPACT_LINK = 'https://shop.example/c/6999675/1/640930';
  const IMPACT_DTO = {
    source: 'impact',
    sync_mode: 'manual',
    tracking_link: IMPACT_LINK,
    countries: ['Thailand'],
  };
  type Helpers = {
    assertIntegrationGoLiveAnswered: (
      brandId: Types.ObjectId,
      integrationId: Types.ObjectId,
      dto: Record<string, unknown>,
    ) => Promise<void>;
    checkMemberRateCeiling: (
      input: Record<string, unknown>,
    ) => Promise<boolean>;
  };
  const helpersOf = (service: BrandService) => service as unknown as Helpers;

  it("attaches a pasted Impact link on the fenced branch: the existing-program read and the new program in the integrity mutation's run, then its routes", async () => {
    const h = serviceWith({});

    const answer = await h.service.attachIntegration(
      BRAND.toHexString(),
      IMPACT_DTO as never,
      ACTOR,
    );

    expect(h.findImpactProgramForLink).toHaveBeenCalledWith(
      BRAND,
      { trackingLink: IMPACT_LINK, campaignId: 640930 },
      expect.anything(),
    );
    expect(h.createProgram).toHaveBeenCalledTimes(1);
    const [program] = h.createProgram.mock.calls[0];
    expect(program).toMatchObject({
      offer_id: 640930,
      merchant_id: 640930,
      provider_external_id: '640930',
      offer_name: 'Lazada',
      source: 'impact',
      sync_mode: 'manual',
      affiliate_network_id: 'impact',
      status: 'pending_review',
      disabled: true,
      brand_id: BRAND,
      tracking_link: IMPACT_LINK,
      countries: 'Thailand',
      countries_iso: ['TH'],
    });
    expect(program._id).toBeInstanceOf(Types.ObjectId);
    expect(h.helperTokens.map((each) => each.call)).toEqual([
      'findImpactProgramForLink',
      'createProgram',
    ]);
    for (const { tx } of h.helperTokens) {
      expect(tx).not.toBeNull();
      expect(mongoSessionOf(tx!)).toBe(h.session);
    }
    expect(h.log).toEqual([
      'port.findLiveBrand',
      'port.findImpactProgramForLink',
      'port.createProgram',
      'port.upsertRoute Thailand',
      'port.listEnabledRouteCountries',
      'port.mirrorProgramCountries',
      'port.setRoutePriorityMode',
      'activity.appendRequired',
    ]);
    expect(h.upsertRoute.mock.calls[0][0]).toEqual({
      brandId: BRAND,
      programId: program._id,
      country: 'Thailand',
    });
    expect(answer).toMatchObject({ _id: program._id, source: 'impact' });
  });

  it('answers the Impact program the link already has, and creates nothing and writes no route', async () => {
    const existing = {
      _id: PROGRAM,
      source: 'impact',
      sync_mode: 'manual',
      offer_id: 640930,
      brand_id: BRAND,
      tracking_link: IMPACT_LINK,
    };
    const h = serviceWith({ impactExisting: existing });

    const answer = await h.service.attachIntegration(
      BRAND.toHexString(),
      IMPACT_DTO as never,
      ACTOR,
    );

    expect(h.createProgram).not.toHaveBeenCalled();
    expect(h.upsertRoute).not.toHaveBeenCalled();
    expect(answer).toMatchObject({ _id: PROGRAM, offer_id: 640930 });
    expect(h.deps.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
  });

  it('reads and creates the Impact program with no token on the legacy branch', async () => {
    const h = serviceWith({});
    h.deps.categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
      legacy(),
    );

    await h.service.attachIntegration(
      BRAND.toHexString(),
      IMPACT_DTO as never,
      ACTOR,
    );

    expect(h.helperTokens).toEqual([
      { call: 'findImpactProgramForLink', tx: null },
      { call: 'createProgram', tx: null },
    ]);
    expect(h.log[h.log.length - 1]).toBe('activity.append');
  });

  it('refuses a link that is not an Impact click URL before any program read or write', async () => {
    const h = serviceWith({});

    await expect(
      h.service.attachIntegration(
        BRAND.toHexString(),
        {
          ...IMPACT_DTO,
          tracking_link: 'https://shop.example/no-click',
        } as never,
        ACTOR,
      ),
    ).rejects.toThrow('Tracking link is not a trusted Impact click URL');

    expect(h.findImpactProgramForLink).not.toHaveBeenCalled();
    expect(h.createProgram).not.toHaveBeenCalled();
  });

  it('reads the go-live state through the port, by the brand and the program', async () => {
    const h = serviceWith({});

    await helpersOf(h.service).assertIntegrationGoLiveAnswered(BRAND, PROGRAM, {
      approved: true,
    });

    expect(h.findProgramGoLiveState).toHaveBeenCalledWith(BRAND, PROGRAM);
    expect(h.log).toEqual(['port.findProgramGoLiveState']);
  });

  it('answers 404 when the port finds no go-live state', async () => {
    const h = serviceWith({ goLive: null });

    await expect(
      helpersOf(h.service).assertIntegrationGoLiveAnswered(BRAND, PROGRAM, {
        approved: true,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses an approval when the go-live state the port read has no cashback answer', async () => {
    const h = serviceWith({
      goLive: {
        _id: PROGRAM,
        status: 'pending_review',
        disabled: true,
        cashback_allowed: null,
      },
    });

    await expect(
      helpersOf(h.service).assertIntegrationGoLiveAnswered(BRAND, PROGRAM, {
        approved: true,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reads the stored member rates through the port with the program the caller names, the bulk import with its impact source', async () => {
    const h = serviceWith({});

    const wouldRefuse = await helpersOf(h.service).checkMemberRateCeiling({
      program: { programId: PROGRAM, brandId: BRAND, source: 'impact' },
      patch: { commission_store: 3 },
      feePercent: 20,
      mode: 'dry-run',
      offerId: PROGRAM.toHexString(),
      path: 'bulk-commit',
    });

    expect(h.findProgramMemberRates).toHaveBeenCalledWith({
      programId: PROGRAM,
      brandId: BRAND,
      source: 'impact',
    });
    expect(wouldRefuse).toBe(false);
  });

  it('answers false, refusing nothing, when the port finds no program for the member-rate check', async () => {
    const h = serviceWith({ memberRates: null });

    await expect(
      helpersOf(h.service).checkMemberRateCeiling({
        program: { programId: PROGRAM, brandId: BRAND },
        patch: { commission_store: 99 },
        feePercent: 20,
        mode: 'refuse',
        offerId: PROGRAM.toHexString(),
        path: 'integration-patch',
      }),
    ).resolves.toBe(false);
    expect(h.findProgramMemberRates).toHaveBeenCalledWith({
      programId: PROGRAM,
      brandId: BRAND,
    });
  });
});

describe('BrandService runs the Impact CSV bulk import through BrandRoutesPort (#6464 Part 12)', () => {
  const BULK_LINK = 'https://shop.example/c/6999675/1/640930';
  const BULK_BRAND = {
    _id: BRAND,
    brand_name: 'Lazada',
    default_country: 'Vietnam',
    shop_slug: 'lazada-old',
  };
  const BULK_PROGRAM = {
    _id: PROGRAM,
    brand_id: BRAND,
    tracking_link: BULK_LINK,
    offer_id: 640930,
    fee_mode: 'auto',
  };
  const RATE_ROW = {
    brand_name: ' Lazada ',
    campaign_id: 640930,
    tracking_link: BULK_LINK,
    commission_type: 'percent',
    default_rate: 4,
  };
  let priorIndexesReady: string | undefined;
  let priorManualFee: string | undefined;

  beforeEach(() => {
    priorIndexesReady = process.env.BRAND_AFFILIATE_INDEXES_READY;
    priorManualFee = process.env.PROGRAM_MANUAL_FEE_ENABLED;
    process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';
    process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
  });

  afterEach(() => {
    for (const [name, prior] of [
      ['BRAND_AFFILIATE_INDEXES_READY', priorIndexesReady],
      ['PROGRAM_MANUAL_FEE_ENABLED', priorManualFee],
    ] as const) {
      if (prior === undefined) delete process.env[name];
      else process.env[name] = prior;
    }
  });

  it('the preview reads the named brands, their Impact programs and the slug holder through the port', async () => {
    const h = serviceWith({
      bulkBrands: [BULK_BRAND],
      bulkPrograms: [BULK_PROGRAM],
      slugHeld: true,
    });

    const preview = await h.service.previewBulkImpactAttach({
      rows: [
        { brand_name: ' Lazada ', slug: 'Lazada-New' },
        { brand_name: 'Nobody', slug: 'nobody' },
      ],
    } as never);

    expect(h.listLiveBrandsNamed).toHaveBeenCalledWith(['Lazada', 'Nobody']);
    expect(h.listImpactProgramsOfBrands).toHaveBeenCalledWith([BRAND]);
    expect(h.isShopSlugHeldByAnother).toHaveBeenCalledWith('lazada-new', BRAND);
    expect(h.log).toEqual([
      'port.listLiveBrandsNamed',
      'port.listImpactProgramsOfBrands',
      'port.isShopSlugHeldByAnother',
    ]);
    expect(preview.slug_conflict.map((row) => row.reason)).toEqual([
      'shop_slug_already_used',
    ]);
    expect(preview.unmatched.map((row) => row.brand_name)).toEqual(['Nobody']);
  });

  it('the preview reads no programs when no brand matches', async () => {
    const h = serviceWith({});

    const preview = await h.service.previewBulkImpactAttach({
      rows: [{ brand_name: 'Nobody', slug: 'nobody' }],
    } as never);

    expect(h.listLiveBrandsNamed).toHaveBeenCalledWith(['Nobody']);
    expect(h.listImpactProgramsOfBrands).not.toHaveBeenCalled();
    expect(preview.unmatched).toHaveLength(1);
  });

  it("the commit attaches a new link with the brand's default country read through the port", async () => {
    const h = serviceWith({
      bulkBrands: [BULK_BRAND],
      defaultCountry: { _id: BRAND, default_country: ' Vietnam ' },
    });

    const result = await h.service.commitBulkImpactAttach(
      {
        rows: [
          {
            brand_name: 'Lazada',
            campaign_id: 640930,
            tracking_link: BULK_LINK,
          },
        ],
      } as never,
      ACTOR,
    );

    expect(h.findBrandDefaultCountry).toHaveBeenCalledWith(BRAND);
    expect(h.log.slice(0, 4)).toEqual([
      'port.listLiveBrandsNamed',
      'port.listImpactProgramsOfBrands',
      'port.findBrandDefaultCountry',
      'port.findLiveBrand',
    ]);
    expect(h.upsertRoute.mock.calls.map(([key]) => key.country)).toEqual([
      'Vietnam',
    ]);
    expect(result.errors).toEqual([]);
    expect(result.attached).toHaveLength(1);
  });

  it('the commit writes the rates pinned to a not-Manual program, then the partner rate alone on a Manual one', async () => {
    const h = serviceWith({
      bulkBrands: [BULK_BRAND],
      bulkPrograms: [BULK_PROGRAM],
      rateAnswers: [null],
    });

    const result = await h.service.commitBulkImpactAttach(
      { rows: [RATE_ROW] } as never,
      ACTOR,
    );

    expect(h.setImpactProgramRates.mock.calls).toEqual([
      [
        { programId: PROGRAM, brandId: BRAND, feeMode: 'not-manual' },
        { commissions: [{ Commission: '4%' }], commission_store: 3.2 },
      ],
      [
        { programId: PROGRAM, brandId: BRAND, feeMode: 'manual' },
        { commissions: [{ Commission: '4%' }] },
      ],
    ]);
    expect(result.errors).toEqual([]);
    expect(result.commission_updated).toEqual([
      expect.objectContaining({
        integration_id: String(PROGRAM),
        member_rate_kept: true,
      }),
    ]);
  });

  it('the commit writes once with no fee mode while the switch is off', async () => {
    delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
    const h = serviceWith({
      bulkBrands: [BULK_BRAND],
      bulkPrograms: [BULK_PROGRAM],
    });

    await h.service.commitBulkImpactAttach(
      { rows: [RATE_ROW] } as never,
      ACTOR,
    );

    expect(h.setImpactProgramRates.mock.calls).toEqual([
      [
        { programId: PROGRAM, brandId: BRAND },
        { commissions: [{ Commission: '4%' }], commission_store: 3.2 },
      ],
    ]);
  });

  it("puts the row in errors with the 404's message when neither write matches", async () => {
    const h = serviceWith({
      bulkBrands: [BULK_BRAND],
      bulkPrograms: [BULK_PROGRAM],
      rateAnswers: [null, null],
    });

    const result = await h.service.commitBulkImpactAttach(
      { rows: [RATE_ROW] } as never,
      ACTOR,
    );

    expect(h.setImpactProgramRates).toHaveBeenCalledTimes(2);
    expect(result.commission_updated).toEqual([]);
    expect(result.errors).toEqual([
      expect.objectContaining({
        row_index: 0,
        reason: 'Impact integration not found for commission update.',
      }),
    ]);
  });
});

describe('BrandService runs the integration save through BrandRoutesPort (#6464 Part 13)', () => {
  it('reads the brand and the stored terms, then saves the patch on that program of that brand, in that order, with no model touched', async () => {
    const h = serviceWith({});

    const answer = await h.service.updateIntegration(
      String(BRAND),
      String(PROGRAM),
      { commission_store: 4, max_cap: 150 } as never,
      ACTOR,
    );

    expect(h.log).toEqual([
      'port.findWholeBrand',
      'port.findProgramTerms',
      'port.setProgramOfBrand',
      'activity.append',
    ]);
    expect(h.findWholeBrand.mock.calls).toEqual([[BRAND]]);
    expect(h.findProgramTerms.mock.calls).toEqual([[BRAND, PROGRAM]]);
    expect(h.setProgramOfBrand.mock.calls).toEqual([
      [BRAND, PROGRAM, { commission_store: 4, max_cap: 150 }],
    ]);
    expect(answer).toMatchObject({
      _id: PROGRAM,
      commission_store: 4,
      max_cap: 150,
      updatedAt: CLAIMED_AT,
    });
  });

  it('reads no stored terms when no cap is sent and no terms history is registered', async () => {
    const h = serviceWith({});

    await h.service.updateIntegration(
      String(BRAND),
      String(PROGRAM),
      { commission_store: 4 } as never,
      ACTOR,
    );

    expect(h.findProgramTerms).not.toHaveBeenCalled();
    expect(h.setProgramOfBrand.mock.calls).toEqual([
      [BRAND, PROGRAM, { commission_store: 4 }],
    ]);
  });

  it("reads the program's source for an AccessTrade link only, and refuses one on a manual program before any write", async () => {
    const h = serviceWith({});

    await expect(
      h.service.updateIntegration(
        String(BRAND),
        String(PROGRAM),
        { tracking_link: 'https://atth.me/x' } as never,
        ACTOR,
      ),
    ).rejects.toMatchObject({
      status: 422,
      response: expect.objectContaining({
        code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
      }),
    });
    expect(h.findProgramSource.mock.calls).toEqual([[BRAND, PROGRAM]]);
    expect(h.setProgramOfBrand).not.toHaveBeenCalled();
    expect(h.log).not.toContain('activity.append');

    const other = serviceWith({});
    await other.service.updateIntegration(
      String(BRAND),
      String(PROGRAM),
      { tracking_link: 'https://shop.example/tracked' } as never,
      ACTOR,
    );
    expect(other.findProgramSource).not.toHaveBeenCalled();
    expect(other.setProgramOfBrand).toHaveBeenCalledTimes(1);
  });

  it("answers 404 'Brand not found.' when the port finds no brand, and reads or writes no program", async () => {
    const h = serviceWith({ wholeBrand: null });

    await expect(
      h.service.updateIntegration(
        String(BRAND),
        String(PROGRAM),
        { max_cap: 150 } as never,
        ACTOR,
      ),
    ).rejects.toThrow(new NotFoundException('Brand not found.'));
    expect(h.log).toEqual(['port.findWholeBrand']);
  });

  it("answers 404 'Affiliate integration not found.' when the save matches no program of the brand, and appends no activity", async () => {
    const h = serviceWith({ saves: false });

    await expect(
      h.service.updateIntegration(
        String(BRAND),
        String(PROGRAM),
        { max_cap: 150 } as never,
        ACTOR,
      ),
    ).rejects.toThrow(
      new NotFoundException('Affiliate integration not found.'),
    );
    expect(h.log).toEqual([
      'port.findWholeBrand',
      'port.findProgramTerms',
      'port.setProgramOfBrand',
    ]);
  });
});
