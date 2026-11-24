import { Module } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { Brand } from 'src/brand/schemas/brand.schema';
import { CountriesService } from 'src/countries/countries.service';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import {
  ALL_BRAND_BANNER_MODEL,
  Banner,
} from 'src/offer/schemas/banner.schema';
import { LandingRailConfig } from 'src/offer/schemas/landing-rail-config.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from 'src/offer/schemas/specific-page-banner.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { localMongoDatabaseUri } from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import {
  commandLog,
  pinObjectIds,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  rejectCalls,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import {
  commandLog as wireTextLog,
  storeFailures,
} from '../member-activity/testing/recorded-effects';
import { AdminRegion } from '../scope/admin-region.schema';
import { rowChanges } from '../search/testing/search-recording-kit';
import { AdminOfferRoutesRecordedModule } from './offer-routes-recording';

/**
 * #6402 Part 24b: the app, seeds and effects the three recorded specs of the
 * root admin merchandising routes share (the three banner models, Top brands
 * and the landing rails). Test-only: no production file imports this.
 *
 * The app is Part 36's `AdminOfferRoutesRecordedModule` (the real
 * `AdminController` and `AdminService`, with the admin scope, roles and audit
 * modules and the country registry), imported as it is. Only the admin guards
 * are replaced, so the real `RolesGuard` runs and the role and permission
 * gates are recorded. The image store is a stand-in (below).
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on the seven collections the routes read or
 * write, twice:
 * - `commands`, in the order sent, each as the shared summary with its
 *   transaction (`brand-grouping/testing/recorded-effects.ts`);
 * - `wire`, each as the whole command as the driver put it on the wire, as
 *   one text (`member-activity/testing/recorded-effects.ts`). The replay
 *   compares parsed JSON with `toStrictEqual`, which ignores key order, so
 *   the summaries alone would not pin the key order of a filter, an update or
 *   an upsert's `$set`, nor the fields the summary drops (`limit`,
 *   `singleBatch`, a `findAndModify`'s `fields` and `sort`, `maxTimeMS`). A
 *   text compares byte for byte, so every recorded command, write and read,
 *   is pinned with its key order. The texts are sorted (that list cannot
 *   show order); `commands` shows the order.
 * Also every row change in the seven collections and in
 * `admin_activity_events`, read through a second connection that does not
 * monitor commands (`search/testing/search-recording-kit.ts`, which writes
 * text outside printable ASCII as `<U+XXXX>`: an audit summary's arrow is
 * U+2192). A row an upsert inserts is shown without its `_id`: the server
 * mints it from the real clock and its own machine bytes. Then every log line,
 * the calls to the image store stand-in, and the store failures a step
 * injected.
 *
 * THE CLOCK. Every Date reads the frozen clock: 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's number in minutes. Seeds are stamped 1 Nov 2026.
 * Nothing compares a date with the real clock, so a replay on any day gives
 * the same bytes (the #6849 review's L1).
 */
export const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
/** The admin audit log; each step keeps the rows it gained. */
const AUDIT_ROWS = 'admin_activity_events';
/** 12:00 on 15 Nov 2026 in Bangkok; a step's clock adds its number in minutes. */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

/**
 * A fixed, synthetic id: `24b` marks Part 24b, then a group number and a
 * counter. Seeds use it so a recording names the same row on every run.
 */
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `24b${group.toString(16).padStart(3, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}

export const offerId = (n: number) => fixedId(1, n);
export const brandId = (n: number) => fixedId(2, n);
export const bannerId = (n: number) => fixedId(3, n);
export const configId = (n: number) => fixedId(4, n);

/** One programme row. Each step reseeds `offers` from such rows. */
export function offerRow(n: number, row: Row = {}): Row {
  return {
    _id: offerId(n),
    offer_id: 2400 + n,
    merchant_id: 2400 + n,
    source: 'involve',
    offer_name: `Synthetic Programme ${n}`,
    countries_iso: ['TH'],
    currency: 'THB',
    status: 'approved',
    disabled: false,
    extra_store: false,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** One brand row, with every field the Top brands read selects. */
export function brandRow(n: number, row: Row = {}): Row {
  return {
    _id: brandId(n),
    brand_name: `Synthetic Brand ${n}`,
    logo: `https://media.example.invalid/brands/${n}/logo.png`,
    logo_circle: `https://media.example.invalid/brands/${n}/circle.png`,
    banner: `https://media.example.invalid/brands/${n}/banner.png`,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** What each step seeds; a list a step gives replaces the spec's own. */
export type MerchandisingWorld = {
  banners?: Row[];
  allBrandBanners?: Row[];
  pageBanners?: Row[];
  topBrands?: Row[];
  rails?: Row[];
  offers?: Row[];
  brands?: Row[];
};

/** Calls to the image store stand-in, one list per step. */
const media = callLog();
type MediaMethod = 'upload' | 'replace' | 'deleteStored';
/** Per step: the calls (1 is the first) of each method that fail. */
const mediaFailing = new Map<MediaMethod, Set<number>>();
const mediaCalls = new Map<MediaMethod, number>();

/** A store that is down, as the image store stand-in answers a failing call. */
function mediaCall(method: MediaMethod, ...args: unknown[]): void {
  const nth = (mediaCalls.get(method) ?? 0) + 1;
  mediaCalls.set(method, nth);
  const fails = mediaFailing.get(method)?.has(nth) === true;
  media.record(method, ...args, fails ? 'fails' : 'ok');
  if (fails) throw new Error('image store down');
}

type UploadFile = {
  fieldname?: string;
  originalname?: string;
  mimetype?: string;
  size?: number;
};

const fileOf = (file: UploadFile) => ({
  field: file.fieldname ?? null,
  name: file.originalname ?? null,
  type: file.mimetype ?? null,
  size: file.size ?? null,
});

/**
 * A stand-in for `MediaModule`: the three calls the banner saves make. Each is
 * recorded with what it was given; `upload` and `replace` answer a stored
 * address under a host that cannot resolve, and `deleteStored` answers
 * nothing. Each is `async`, as the real service's are, so a failing call
 * rejects (a step sets one with `failMedia`) and never throws at the call.
 */
@Module({
  providers: [
    {
      provide: StoredMediaService,
      useValue: {
        upload: async (file: UploadFile, folder: string) => {
          mediaCall('upload', fileOf(file), folder);
          return `https://media.example.invalid/${folder}/${file.originalname ?? 'image'}`;
        },
        replace: async (
          file: UploadFile,
          folder: string,
          existing: unknown,
        ) => {
          mediaCall('replace', fileOf(file), folder, existing ?? null);
          return `https://media.example.invalid/${folder}/${file.originalname ?? 'image'}`;
        },
        deleteStored: async (stored: string) => {
          mediaCall('deleteStored', stored);
        },
      },
    },
  ],
  exports: [StoredMediaService],
})
class MerchandisingMediaStandInModule {}

/**
 * The wire texts with any character outside printable ASCII written as
 * `<U+XXXX>`, as the other effect sources write it, so a recording stays
 * ASCII whatever a command carries.
 */
function asciiTexts(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      const texts = (await source.end()) as string[];
      return texts.map((text) =>
        text.replace(
          /[^\t\n\r -~]/g,
          (ch) =>
            `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
        ),
      );
    },
  };
}

async function replaceRows(
  side: Connection,
  collection: string,
  rows: readonly Row[],
): Promise<void> {
  await side.collection(collection).deleteMany({});
  if (rows.length > 0) {
    await side
      .collection(collection)
      .insertMany(rows.map((row) => ({ ...row })));
  }
}

/** Installs something for one step and answers how to take it away. */
export type Install = () => () => void;

/** Runs a step with each install in place, and takes them away after. */
export const withInstalled =
  (...installs: Install[]) =>
  async (go: () => Promise<void>): Promise<void> => {
    const restores = installs.map((install) => install());
    try {
      await go();
    } finally {
      for (const restore of restores.reverse()) restore();
    }
  };

export type StepOptions = {
  world?: MerchandisingWorld;
  as?: Row;
  around?: (go: () => Promise<void>) => Promise<void>;
};

/**
 * Boots the merchandising routes for one spec file and returns its step
 * runner. Each step reseeds every collection it records, pins the id counter
 * and sets its own clock, so a step never starts from what an earlier one left
 * and a run narrowed to one step replays it. Two steps may not share a number:
 * the number is the step's clock.
 */
export function useMerchandisingApp(
  name: string,
  mongoUri: string,
  caller: Row,
  seeds: () => MerchandisingWorld,
) {
  let side: Connection;
  let booted: () => Connection = () => {
    throw new Error('The recorded app has not booted yet.');
  };
  const failures = storeFailures(() => booted());
  const collectionOf = (model: string) =>
    booted().model(model).collection.collectionName;
  const recorded = () => [
    collectionOf(Banner.name),
    collectionOf(ALL_BRAND_BANNER_MODEL),
    collectionOf(SPECIFIC_PAGE_BANNER_MODEL),
    collectionOf(TopBrandConfig.name),
    collectionOf(LandingRailConfig.name),
    collectionOf(Offer.name),
    collectionOf(Brand.name),
  ];
  const withAudit = () => [...recorded(), AUDIT_ROWS];
  /** The collections whose new rows only an upsert makes. */
  const upserted = () =>
    new Set([
      collectionOf(Banner.name),
      collectionOf(SPECIFIC_PAGE_BANNER_MODEL),
      collectionOf(TopBrandConfig.name),
      collectionOf(LandingRailConfig.name),
    ]);
  const { replay, connection } = useAdminSlice(name, mongoUri, {
    module: AdminOfferRoutesRecordedModule,
    guards: [
      AuthAdminGuard,
      AdminForwarderGuard,
      RateLimitGuard,
      WebMcpBudgetGuard,
    ],
    user: caller,
    standIns: [[MediaModule, MerchandisingMediaStandInModule]],
    bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
    env: {
      JWT_ADMIN_SECRET: 'recorded-secret',
      // The trusted media origin of the brand presentation, and the host the
      // stand-in answers under. Unset: what could change a recording here.
      R2_PUBLIC_BASE_URL: 'https://media.example.invalid',
      R2_TRUSTED_EXTRA_ORIGINS: undefined,
      RAILWAY_ENVIRONMENT_NAME: undefined,
      MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
      INVOLVE_TRACKING_HOSTS: undefined,
      ACCESSTRADE_TRACKING_HOSTS: undefined,
      OPTIMISE_TRACKING_HOSTS: undefined,
      IMPACT_TRACKING_HOSTS: undefined,
    },
    mongo: { monitorCommands: true },
    // The audit rows are read by `rowChanges`, through the second connection.
    newRowsIn: [],
    effects: {
      commands: commandLog(() => connection(), recorded),
      wire: asciiTexts(wireTextLog(() => connection(), recorded)),
      rows: rowChanges(() => side, withAudit, upserted),
      logs: everyLogEffect(),
      media: media.source,
      failures: failures.source,
    },
  });
  booted = connection;

  beforeAll(async () => {
    side = await mongoose
      .createConnection(
        localMongoDatabaseUri(mongoUri, connection().db.databaseName),
        {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        },
      )
      .asPromise();
    // Every unique index exists before the first step (the banner market
    // index, the page banner target and market index, the rail id and
    // market index), whatever a schema's `autoIndex` says.
    await Promise.all(
      Object.values(connection().models).map((model) => model.createIndexes()),
    );
  });

  afterAll(async () => {
    await side?.close();
  });

  async function world(
    more: MerchandisingWorld,
    stepName: string,
  ): Promise<void> {
    const base = seeds();
    const lists: Array<[string, Row[] | undefined, Row[] | undefined]> = [
      [Banner.name, more.banners, base.banners],
      [ALL_BRAND_BANNER_MODEL, more.allBrandBanners, base.allBrandBanners],
      [SPECIFIC_PAGE_BANNER_MODEL, more.pageBanners, base.pageBanners],
      [TopBrandConfig.name, more.topBrands, base.topBrands],
      [LandingRailConfig.name, more.rails, base.rails],
      [Offer.name, more.offers, base.offers],
      [Brand.name, more.brands, base.brands],
    ];
    for (const [model, stepRows, baseRows] of lists) {
      await replaceRows(side, collectionOf(model), stepRows ?? baseRows ?? []);
    }
    mediaFailing.clear();
    mediaCalls.clear();
    pinObjectIds();
    setStepClock(stepName, STEP_BASE);
  }

  async function run(
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ): Promise<void> {
    await world(opts.world ?? {}, stepName);
    await asCaller(caller, opts.as ?? {}, async () => {
      const go = () => replay(stepName, req);
      await (opts.around ? opts.around(go) : go());
    });
  }

  const numbers = new Set<number>();
  const step = (
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ) => {
    const number = Number.parseInt(stepName, 10);
    if (Number.isNaN(number) || numbers.has(number)) {
      throw new Error(
        `Step "${stepName}" needs a number of its own: the number is its clock.`,
      );
    }
    numbers.add(number);
    it(stepName, () => run(stepName, req, opts));
  };

  /** The nth call of `model[method]` fails when it runs (see `storeFailures`). */
  const failOn =
    (
      model: { name: string },
      method: string,
      nth = 1,
      options?: Parameters<typeof failures.failOn>[3],
    ): Install =>
    () =>
      failures.failOn(model, method, nth, options);

  /** The nth call of the image store stand-in's `method` fails. */
  const failMedia =
    (method: MediaMethod, nth = 1): Install =>
    () => {
      const set = mediaFailing.get(method) ?? new Set<number>();
      set.add(nth);
      mediaFailing.set(method, set);
      return () => set.delete(nth);
    };

  /** The nth call of a service method rejects, as a store that is down does. */
  const failService =
    (target: object, method: string, nth = 1): Install =>
    () => {
      const spy = rejectCalls(target, method, [nth]);
      return () => spy.mockRestore();
    };

  /**
   * #6860: a step's `around` for a caller in a region the boot seed does not
   * make. `admin_regions` holds only `sea` (the compiled four markets,
   * Thailand among them), so a region of other markets is stored before the
   * request and removed after it, through the connection that monitors
   * nothing. `admin_regions` is not one of the recorded collections: the scope
   * read leaves no command or row change in a recording.
   */
  const inRegion =
    (slug: string, countryCodes: readonly string[]) =>
    async (go: () => Promise<void>): Promise<void> => {
      const regions = side.collection(collectionOf(AdminRegion.name));
      await regions.insertOne({
        slug,
        label: `Synthetic ${slug}`,
        countryCodes: [...countryCodes],
      });
      try {
        await go();
      } finally {
        await regions.deleteOne({ slug });
      }
    };

  return {
    step,
    run,
    connection,
    side: () => side,
    collectionOf,
    failOn,
    failMedia,
    failService,
    inRegion,
  };
}
