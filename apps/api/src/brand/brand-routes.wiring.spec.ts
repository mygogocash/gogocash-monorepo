import { ConflictException, NotFoundException } from '@nestjs/common';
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
 * and the offer's country mirror). The models here allow no call at all:
 * every model access throws. A read or write inside the integrity mutation
 * must join it through a token for that very session; one on the legacy
 * branch goes out with no token.
 */
const PORT_INDEX = 18;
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
  service.brandRoutes = {
    isProgramOfBrand,
    upsertRoute,
    setRoutePriorityMode,
    findRouteModeOfBrand,
    listLiveProgramCountries,
    addRouteIfMissing,
    listEnabledRouteCountries,
    mirrorProgramCountries,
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
