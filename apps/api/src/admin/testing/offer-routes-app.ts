import { Module } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesService } from 'src/countries/countries.service';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from 'src/policy/policy-integrity-fence.service';
import { PolicyIntegrityState } from 'src/policy/schemas/policy-integrity-state.schema';
import { PolicyMediaAssetRegistry } from 'src/policy/schemas/policy-media-asset-registry.schema';
import { PolicyMediaCleanup } from 'src/policy/schemas/policy-media-cleanup.schema';
import { PolicyMediaWriteCommand } from 'src/policy/schemas/policy-media-write-command.schema';
import { ProgrammeRulesRecord } from 'src/programme-rules/schemas/programme-rules-record.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { localMongoDatabaseUri } from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  commandLog,
  pinObjectIds,
  rowChanges,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminOfferRoutesRecordedModule } from './offer-routes-recording';

/**
 * #6402 Part 36: the app, seeds and effects the two recorded specs of the
 * root admin offer routes share (the review routes and the save routes).
 * Test-only: no production file imports this.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on the collections the routes read or write
 * (`offers`, the Top Brands config, Fee Structure, the Xtra shops and the
 * brand terms history) as the driver sent them, each with its transaction;
 * every row change in `offers`, the Top Brands config and the terms history
 * (read through a second connection that does not monitor commands); the new
 * rows in `admin_activity_events`; every log line; and the calls to the image
 * store stand-in. Only the admin guards are replaced, so the real
 * `RolesGuard` runs and the role and permission gates are recorded.
 */
export const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
/** 12:00 on 15 Nov 2026 in Bangkok; a step's clock adds its number in minutes. */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

/**
 * A fixed, synthetic id: `36` marks Part 36, then a group number and a
 * counter. Seeds use it so a recording names the same row on every run.
 */
export function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `36${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(20, '0')}`,
  );
}

export const offerId = (n: number) => fixedId(1, n);
export const brandId = (n: number) => fixedId(2, n);

/** One programme row; every step reseeds `offers` from such rows. */
export function offerRow(n: number, row: Row = {}): Row {
  return {
    _id: offerId(n),
    offer_id: 7000 + n,
    merchant_id: 7000 + n,
    source: 'involve',
    offer_name: `Synthetic Programme ${n}`,
    countries_iso: ['TH'],
    currency: 'THB',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** The durable marker the integrity switch reads. */
const STATE_ROW: Row = {
  _id: fixedId(9, 1),
  key: CATEGORY_INTEGRITY_STATE_KEY,
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
  status: 'ready',
  write_epoch: 0,
  applied_at: SEEDED_AT,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

/** No row: the legacy world. `ready`: the enforced world. Else: not ready. */
export type SwitchState = 'none' | 'ready' | 'applying';

export type OfferWorld = {
  offers?: Row[];
  topBrands?: Row[];
  fee?: Row[];
  shops?: Row[];
  terms?: Row[];
  rules?: Row[];
  /** Policy categories a custom category assignment resolves a name against. */
  categories?: Row[];
};

/** The three save switches the offer routes read from the environment. */
const SWITCHES = [
  'PROGRAM_MANUAL_FEE_ENABLED',
  'MEMBER_RATE_CEILING_REFUSE_ENABLED',
  'PROGRAM_CAP_CURRENCY_GUARD_ENABLED',
] as const;
export type Switches = Partial<Record<(typeof SWITCHES)[number], string>>;

/** Calls to the image store stand-in, one list per step. */
const media = callLog();

/**
 * A stand-in for `MediaModule`. A legacy save that sends an image hands it to
 * `replace`: the stand-in records the file's field, name, type and size, the
 * folder and the image it replaces, and answers a stored address under a host
 * that cannot resolve. The integrity path's durable upload goes through
 * `prepareCommandOwned` and `putCommandOwned`: the stand-in plans the stored
 * object from what it is given (the owner key, the attempt token, the bytes'
 * sha256), records both calls and stores nothing. Deletes are recorded.
 */
@Module({
  providers: [
    {
      provide: StoredMediaService,
      useValue: {
        replace: async (
          file: {
            fieldname?: string;
            originalname?: string;
            mimetype?: string;
            size?: number;
          },
          folder: string,
          existing: unknown,
        ) => {
          media.record('replace', {
            field: file.fieldname ?? null,
            name: file.originalname ?? null,
            type: file.mimetype ?? null,
            size: file.size ?? null,
            folder,
            replaces: existing ?? null,
          });
          return `https://media.example.invalid/${folder}/${file.originalname ?? 'image'}`;
        },
        prepareCommandOwned: async (
          file: {
            originalname?: string;
            mimetype?: string;
            buffer?: Buffer;
            size?: number;
          },
          folder: string,
          ownerKey: string,
          ownerAttemptToken: string,
          keyPath?: string,
        ) => {
          const bytes = file.buffer ?? Buffer.alloc(0);
          const objectKey = `${folder}/${keyPath ?? 'object'}/${ownerAttemptToken}`;
          media.record('prepareCommandOwned', {
            name: file.originalname ?? null,
            folder,
            owner_key: ownerKey,
            key_path: keyPath ?? null,
          });
          return {
            asset: {
              provider: 'r2',
              ownership: 'command-owned',
              owner_key: ownerKey,
              owner_attempt_token: ownerAttemptToken,
              url: `https://media.example.invalid/${objectKey}`,
              bucket: 'synthetic-bucket',
              object_key: objectKey,
              // A plainly synthetic digest: the stand-in stores no bytes.
              sha256: '36'.repeat(32),
              original_name: file.originalname ?? 'image',
              content_type: file.mimetype ?? 'image/png',
              uploaded_at: new Date(),
              size_bytes: bytes.length,
            },
            file,
            access: 'public',
          };
        },
        putCommandOwned: async (prepared: {
          asset: { object_key: string };
        }) => {
          media.record('putCommandOwned', prepared.asset.object_key);
          return prepared.asset;
        },
        deleteCommandOwnedStrict: async (asset: { object_key?: string }) => {
          media.record('deleteCommandOwnedStrict', asset?.object_key ?? null);
        },
        deleteStored: async (stored: string) => {
          media.record('deleteStored', stored);
        },
      },
    },
  ],
  exports: [StoredMediaService],
})
class OfferMediaStandInModule {}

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

/**
 * After the `nth` `method` read of `model` (1 is the first) has answered,
 * `write` runs once: the seam between what a route read and what it writes.
 * The read keeps its query (`.select()`, `.lean()`, `.exec()` chain as
 * before); only its `exec` waits for the competitor. The competitor's
 * commands and row changes belong to the step, as they would in production.
 */
export function afterRead(
  model: object,
  method: string,
  write: () => Promise<unknown>,
  nth = 1,
): jest.SpyInstance {
  const record = model as Record<string, (...args: unknown[]) => unknown>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    const query = original.apply(this, args) as {
      exec: () => Promise<unknown>;
    };
    calls += 1;
    if (calls !== nth) return query;
    const exec = query.exec.bind(query);
    query.exec = async () => {
      const result = await exec();
      await write();
      return result;
    };
    return query;
  });
}

export type StepOptions = {
  more?: OfferWorld;
  as?: Row;
  state?: SwitchState;
  switches?: Switches;
  around?: (go: () => Promise<void>) => Promise<void>;
};

/**
 * Boots the offer routes for one spec file and returns its step runner. Each
 * step reseeds every collection it records, pins the id counter, sets its own
 * clock and switches, and undoes the switches after, so a step never starts
 * from what an earlier one left and a run narrowed to one step replays it.
 */
export function useOfferRoutesApp(
  name: string,
  mongoUri: string,
  caller: Row,
  seeds: () => Required<Pick<OfferWorld, 'offers'>> & OfferWorld,
) {
  let side: Connection;
  // Every `randomUUID()` the code under record draws (the image paths' request
  // key and attempt tokens) is a counter, restarted per step.
  let uuids = 0;
  let uuidSpy: jest.SpyInstance | undefined;
  const collectionOf = (model: string) =>
    connection().model(model).collection.collectionName;
  const recorded = () => [
    collectionOf(Offer.name),
    collectionOf(TopBrandConfig.name),
    collectionOf(FeeRate.name),
    collectionOf(InvolveShop.name),
    collectionOf(BrandTermsVersion.name),
  ];
  const changed = () => [
    collectionOf(Offer.name),
    collectionOf(TopBrandConfig.name),
    collectionOf(BrandTermsVersion.name),
  ];
  const { replay, connection } = useAdminSlice(name, mongoUri, {
    module: AdminOfferRoutesRecordedModule,
    guards: [
      AuthAdminGuard,
      AdminForwarderGuard,
      RateLimitGuard,
      WebMcpBudgetGuard,
    ],
    user: caller,
    standIns: [[MediaModule, OfferMediaStandInModule]],
    bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
    env: {
      JWT_ADMIN_SECRET: 'recorded-secret',
      R2_PUBLIC_BASE_URL: 'https://media.example.invalid',
      // An AccessTrade redirect host that cannot resolve (#3808 steps).
      ACCESSTRADE_TRACKING_HOSTS: 'atrack.example.invalid',
      ...Object.fromEntries(SWITCHES.map((key) => [key, undefined])),
    },
    mongo: { monitorCommands: true },
    effects: {
      commands: commandLog(() => connection(), recorded),
      rows: rowChanges(() => side, changed),
      logs: everyLogEffect(),
      media: media.source,
    },
  });

  beforeAll(async () => {
    // The module object itself (a namespace import is a copy): the code under
    // record reads `randomUUID` from it at each call.
    uuidSpy = jest
      .spyOn(
        jest.requireActual<typeof import('node:crypto')>('node:crypto'),
        'randomUUID',
      )
      .mockImplementation(() => {
        uuids += 1;
        return `00000000-0000-4000-8000-${uuids.toString().padStart(12, '0')}`;
      });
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
    // The integrity schemas ship with `autoIndex: false`: without their
    // indexes an enforced write answers 503.
    await Promise.all(
      Object.values(connection().models).map((model) => model.createIndexes()),
    );
  });

  afterAll(async () => {
    uuidSpy?.mockRestore();
    await side?.close();
  });

  async function world(
    more: OfferWorld,
    stepName: string,
    state: SwitchState,
  ): Promise<void> {
    const base = seeds();
    const byId = (rows: Row[] = [], extra: Row[] = []) => {
      const ids = new Set(extra.map((row) => String(row._id)));
      return [...rows.filter((row) => !ids.has(String(row._id))), ...extra];
    };
    await replaceRows(
      side,
      collectionOf(Offer.name),
      byId(base.offers, more.offers),
    );
    await replaceRows(
      side,
      collectionOf(TopBrandConfig.name),
      more.topBrands ?? base.topBrands ?? [],
    );
    await replaceRows(
      side,
      collectionOf(FeeRate.name),
      more.fee ?? base.fee ?? [],
    );
    await replaceRows(
      side,
      collectionOf(InvolveShop.name),
      byId(base.shops, more.shops),
    );
    await replaceRows(
      side,
      collectionOf(BrandTermsVersion.name),
      byId(base.terms, more.terms),
    );
    await replaceRows(
      side,
      collectionOf(ProgrammeRulesRecord.name),
      byId(base.rules, more.rules),
    );
    // Not recorded (the policy module's), but reseeded like the rest.
    await replaceRows(
      side,
      collectionOf(Category.name),
      more.categories ?? base.categories ?? [],
    );
    // The policy module's image journal, cleanup queue and registry: not
    // recorded (#6462 moves them), but emptied, so a request key a step draws
    // never meets an earlier step's command.
    for (const model of [
      PolicyMediaWriteCommand.name,
      PolicyMediaCleanup.name,
      PolicyMediaAssetRegistry.name,
    ]) {
      await replaceRows(side, collectionOf(model), []);
    }
    await replaceRows(
      side,
      collectionOf(PolicyIntegrityState.name),
      state === 'none'
        ? []
        : [state === 'ready' ? STATE_ROW : { ...STATE_ROW, status: state }],
    );
    pinObjectIds();
    setStepClock(stepName, STEP_BASE);
    uuids = 0;
  }

  async function run(
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ): Promise<void> {
    await world(opts.more ?? {}, stepName, opts.state ?? 'none');
    const saved = new Map(SWITCHES.map((key) => [key, process.env[key]]));
    for (const key of SWITCHES) {
      const value = opts.switches?.[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      await asCaller(caller, opts.as ?? {}, async () => {
        const go = () => replay(stepName, req);
        await (opts.around ? opts.around(go) : go());
      });
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  const step = (
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ) => it(stepName, () => run(stepName, req, opts));

  return { step, run, connection, side: () => side, collectionOf };
}
