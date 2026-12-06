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
  type BrandRouteSettings,
  BrandRoutesPort,
  type StoredBrandRouteRow,
} from './brand-routes.port';
import { BrandModule } from './brand.module';
import { BrandService } from './brand.service';
import { openTransactionSession } from './testing/open-transaction-session';

/**
 * #6464 Part 8: BrandService's route write path goes through
 * `BrandRoutesPort`: the integration check of the route save, the route
 * upserts and the brand's route mode, in `upsertRoute` (legacy and fenced
 * branch), `upsertRouteInSession` and `writeRoutesInSession`. The models
 * here allow only the calls #6464 Part 9 still makes (the legacy-coverage
 * read of the brand's route mode, the enabled-route read and the offer's
 * country mirror); every other model access throws. A write inside the
 * integrity mutation must join it through a token for that very session; a
 * write on the legacy branch goes out with no token.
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

/** A chainable read: `.select()`, `.session()` and `.lean()`, as Part 9's reads chain. */
function chainRead(value: unknown) {
  const query = {
    select: () => query,
    session: () => query,
    lean: async () => value,
  };
  return query;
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
  // Part 9's calls only: the brand is already in route-priority mode, so
  // the legacy-coverage backfill reads it and writes nothing.
  service.brandModel = partModel(
    'Brand',
    { findById: () => chainRead({ route_mode: 'route-priority' }) },
    log,
  );
  service.brandRouteModel = partModel(
    'BrandRoute',
    { find: () => chainRead([{ country: 'Thailand' }]) },
    log,
  );
  service.offerModel = partModel(
    'Offer',
    { findOneAndUpdate: async () => null },
    log,
  );
  service.categoryIntegrity = deps.categoryIntegrity;
  service.adminActivity = deps.adminActivity;
  service.brandRoutes = {
    isProgramOfBrand,
    upsertRoute,
    setRoutePriorityMode,
  };
  return {
    service: service as unknown as BrandService,
    session,
    deps,
    log,
    tokens,
    isProgramOfBrand,
    upsertRoute,
    setRoutePriorityMode,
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
      'Brand.findById',
      'port.upsertRoute Thailand',
      'BrandRoute.find',
      'Offer.findOneAndUpdate',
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
      'BrandRoute.find',
      'Offer.findOneAndUpdate',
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
