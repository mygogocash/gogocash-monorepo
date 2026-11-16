import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import { IOS_EQUIVALENT_LOGIN_RULE_MESSAGE } from '@gogocash/contracts';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { DuplicateKeyError } from '../data-access/duplicate-key.error';
import { TRANSACTION_PORT_PROVIDER } from '../data-access/transaction.mongo.adapter';
import { AUTH_PROVIDER_AVAILABILITY_PORT_PROVIDER } from './auth-provider-availability.mongo.adapter';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';
import { AuthProviderAvailabilityEntry } from './schemas/auth-provider-availability.schema';

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.com', role: 'superadmin' };

type StoredRow = {
  platform: string;
  provider: string;
  market: string | null;
  enabled: boolean;
  updated_at?: Date;
  updated_by?: string;
};

type BulkOperation = {
  updateOne: {
    filter: { platform: string; provider: string; market: string | null };
    update: { $set: Record<string, unknown> };
    upsert?: boolean;
  };
};

/**
 * A stand-in for the PRE-MIGRATION `auth_provider_availability` collection
 * that models the two things the atomicity claim actually depends on, instead
 * of asserting them:
 *
 *  1. the legacy UNIQUE index on `(platform, provider)` — one row per pair
 *     regardless of market, which is what rejects the first overlay on a pair
 *     that already carries a base opinion. The rejection is a property of the
 *     data, never of whether a session was passed;
 *  2. transaction staging — a write made inside an OPEN transaction lands on a
 *     working copy and reaches the collection only at commit, while a write
 *     made outside one lands immediately. `bulkWrite` stays ORDERED, so a
 *     failure on operation N leaves 1..N-1 applied to whichever of the two the
 *     write was targeting.
 *
 * `snapshot()` is what a reader outside the transaction sees.
 */
function preMigrationCollection(seed: StoredRow[]) {
  let committed: StoredRow[] = seed.map((row) => ({ ...row }));
  const workingCopies = new Map<object, StoredRow[]>();

  const rowsFor = (session?: object): StoredRow[] =>
    session && workingCopies.has(session)
      ? workingCopies.get(session)!
      : committed;

  const setRows = (session: object | undefined, rows: StoredRow[]): void => {
    if (session && workingCopies.has(session)) workingCopies.set(session, rows);
    else committed = rows;
  };

  const applyOperation = (
    rows: StoredRow[],
    operation: BulkOperation,
  ): StoredRow[] => {
    const { filter, update, upsert } = operation.updateOne;
    const index = rows.findIndex(
      (row) =>
        row.platform === filter.platform &&
        row.provider === filter.provider &&
        (row.market ?? null) === (filter.market ?? null),
    );
    const next: StoredRow = {
      market: null,
      ...(index >= 0 ? rows[index] : {}),
      ...(update.$set as Partial<StoredRow>),
    } as StoredRow;

    const violatesLegacyUniqueIndex = rows.some(
      (row, position) =>
        position !== index &&
        row.platform === next.platform &&
        row.provider === next.provider,
    );
    if (violatesLegacyUniqueIndex) {
      throw Object.assign(
        new Error(
          `E11000 duplicate key error collection: auth_provider_availability index: platform_1_provider_1 dup key: { platform: "${next.platform}", provider: "${next.provider}" }`,
        ),
        { code: 11000 },
      );
    }

    if (index >= 0) {
      return rows.map((row, position) => (position === index ? next : row));
    }
    return upsert ? [...rows, next] : rows;
  };

  return {
    snapshot: (): StoredRow[] => committed.map((row) => ({ ...row })),
    begin(session: object): void {
      workingCopies.set(
        session,
        committed.map((row) => ({ ...row })),
      );
    },
    commit(session: object): void {
      const staged = workingCopies.get(session);
      if (staged) committed = staged;
      workingCopies.delete(session);
    },
    abort(session: object): void {
      workingCopies.delete(session);
    },
    bulkWrite(operations: BulkOperation[], options?: { session?: object }) {
      const session = options?.session;
      for (const operation of operations) {
        setRows(session, applyOperation(rowsFor(session), operation));
      }
      return {};
    },
  };
}

describe('AuthProviderAvailabilityService', () => {
  let service: AuthProviderAvailabilityService;
  let entryModel: {
    find: jest.Mock;
    bulkWrite: jest.Mock;
    db: { startSession: jest.Mock };
    collection: { indexes: jest.Mock };
  };
  let session: { withTransaction: jest.Mock; endSession: jest.Mock };
  let activity: { append: jest.Mock };

  const storedEntries = (rows: unknown[]) => {
    entryModel.find.mockReturnValue({
      lean: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(rows) }),
    });
  };

  beforeEach(async () => {
    session = {
      withTransaction: jest.fn(async (work: () => Promise<void>) => work()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    entryModel = {
      find: jest.fn(),
      bulkWrite: jest.fn().mockResolvedValue({}),
      db: { startSession: jest.fn().mockResolvedValue(session) },
      collection: {
        indexes: jest
          .fn()
          .mockResolvedValue([{ name: '_id_', key: { _id: 1 } }]),
      },
    };
    storedEntries([]);
    activity = { append: jest.fn().mockResolvedValue(undefined) };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        AuthProviderAvailabilityService,
        AUTH_PROVIDER_AVAILABILITY_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        {
          provide: getModelToken(AuthProviderAvailabilityEntry.name),
          useValue: entryModel,
        },
        {
          provide: getConnectionToken(),
          useValue: { startSession: entryModel.db.startSession },
        },
        { provide: AdminActivityService, useValue: activity },
      ],
    }).compile();

    service = moduleRef.get(AuthProviderAvailabilityService);
  });

  /**
   * The load-bearing test for this module.
   *
   * App Review rejected submission 64251591-0394-46a3-a9d5-10d3111b83bd on
   * 2026-08-13 under Guideline 4.8 for exactly this state. Now that the matrix
   * is admin-editable, an admin must be physically unable to save it again: for
   * a LIVE listing Apple can pull the app rather than merely reject an update.
   */
  it('applyPatch > given iOS would offer Google with Apple off > then refuses and names the rule', async () => {
    await expect(
      service.applyPatch({ ios: { google: true } }, ACTOR),
    ).rejects.toThrow(IOS_EQUIVALENT_LOGIN_RULE_MESSAGE);
  });

  it('getMatrix > given a market > then overlays that market on the base (M2)', async () => {
    storedEntries([
      { platform: 'web', provider: 'line', enabled: true },
      { platform: 'web', provider: 'google', enabled: true },
      { platform: 'web', provider: 'line', market: 'VN', enabled: false },
    ]);

    // VN resolution: LINE off (overlay wins), Google inherited from base.
    await expect(service.getMatrix('VN')).resolves.toEqual({
      web: { line: false, google: true },
    });
    // Base callers (old clients, TH) never see the overlay.
    await expect(service.getMatrix()).resolves.toEqual({
      web: { line: true, google: true },
    });
    // A market with no overlay resolves to the base unchanged.
    await expect(service.getMatrix('PH')).resolves.toEqual({
      web: { line: true, google: true },
    });
  });

  it('applyPatch > given a market edit whose RESOLVED iOS state is illegal > then refuses (4.8 per market)', async () => {
    // Base is legal (Apple + Google). The VN overlay turns Apple off — the
    // resolved VN screen would offer Google without the equivalent option:
    // the exact rejected configuration, reached through an overlay.
    storedEntries([
      { platform: 'ios', provider: 'apple', enabled: true },
      { platform: 'ios', provider: 'google', enabled: true },
    ]);
    await expect(
      service.applyPatch({ ios: { apple: false } }, ACTOR, 'VN'),
    ).rejects.toThrow(ConflictException);
  });

  it('applyPatch > given a base edit that breaks one market resolution > then refuses and names the market', async () => {
    // VN overlay enables Google; base has only Apple on. Turning base Apple
    // off is legal for the base alone (nothing enabled) but makes VN resolve
    // to Google-without-Apple.
    storedEntries([
      { platform: 'ios', provider: 'apple', enabled: true },
      { platform: 'ios', provider: 'google', market: 'VN', enabled: true },
    ]);
    await expect(
      service.applyPatch({ ios: { apple: false } }, ACTOR),
    ).rejects.toThrow(/market VN/);
  });

  it('applyPatch > given a market edit > then upserts rows keyed to that market', async () => {
    storedEntries([]);
    await service.applyPatch({ web: { line: false } }, ACTOR, 'vn');
    // Session-bound since #1909: the cells commit together or not at all.
    expect(entryModel.bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: { platform: 'web', provider: 'line', market: 'VN' },
            update: {
              $set: expect.objectContaining({
                platform: 'web',
                provider: 'line',
                market: 'VN',
                enabled: false,
              }),
            },
            upsert: true,
          },
        },
      ],
      { session },
    );
  });

  // --- #1909: a scoped-looking write must never widen to every market. ---

  /**
   * `normalizeMarketCode` spells "not a market code" and "no market at all" the
   * same way — undefined — so the write used to fall through to the BASE branch
   * on a typo and edit the matrix for EVERY market while the operator believed
   * they had scoped it to one. The blast radius is every launch market's
   * sign-in screen, from a URL a human typed.
   */
  it.each(['VNM', 'vietnam', 'V', '  ', ''])(
    'applyPatch > given market=%p is not a two-letter ISO code > then refuses and writes nothing',
    async (market) => {
      await expect(
        service.applyPatch({ web: { line: false } }, ACTOR, market),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(entryModel.bulkWrite).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    },
  );

  /** A refusal the operator cannot act on just becomes a retry of the typo. */
  it('applyPatch > given a malformed market > then names the expected form', async () => {
    await expect(
      service.applyPatch({ web: { line: false } }, ACTOR, 'VNM'),
    ).rejects.toThrow(/two-letter ISO/i);
  });

  /** Would fail if the guard were tightened into "market writes are refused". */
  it('applyPatch > given market=VN > then still writes the VN overlay', async () => {
    await service.applyPatch({ web: { line: false } }, ACTOR, 'VN');

    expect(entryModel.bulkWrite).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          updateOne: expect.objectContaining({
            filter: { platform: 'web', provider: 'line', market: 'VN' },
          }),
        }),
      ],
      { session },
    );
  });

  /** An ABSENT param is not a malformed one: it means "edit the base matrix". */
  it('applyPatch > given no market param at all > then edits the base matrix', async () => {
    await service.applyPatch({ web: { line: false } }, ACTOR);

    expect(entryModel.bulkWrite).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          updateOne: expect.objectContaining({
            filter: { platform: 'web', provider: 'line', market: null },
          }),
        }),
      ],
      { session },
    );
  });

  /**
   * Reads keep the lenient default deliberately. The GET is UNAUTHENTICATED and
   * answers the sign-in screen before any session exists; erroring on an
   * unrecognised market would break login for a client that guessed wrong,
   * where falling back to the base matrix simply shows the global buttons.
   */
  it('getMatrix > given a malformed market > then still answers with the base matrix', async () => {
    storedEntries([{ platform: 'web', provider: 'line', enabled: true }]);

    await expect(service.getMatrix('VNM')).resolves.toEqual({
      web: { line: true },
    });
  });

  /**
   * `bulkWrite` is ORDERED, so a collision on the second cell used to leave the
   * first one committed: the operator saw an error AND a half-applied matrix.
   * The pre-migration index makes that collision routine — the legacy
   * (platform, provider) unique index rejects the first market row on any pair
   * that already carries a base opinion, and the migration
   * `migrate:auth-provider-market-index` has not necessarily run.
   *
   * Seeded so the FIRST cell succeeds and the SECOND collides: base carries an
   * opinion on web/google but none on web/line, so the VN line overlay inserts
   * cleanly and the VN google overlay trips the legacy unique index. A run
   * that half-applies is therefore observable — it leaves the VN line row
   * behind — and the assertion is on the collection, not on the arguments
   * `bulkWrite` was called with.
   */
  function collidingVnPatch() {
    const seed = [
      { platform: 'web', provider: 'google', market: null, enabled: true },
    ];
    storedEntries(seed);
    const store = preMigrationCollection(seed);
    entryModel.bulkWrite.mockImplementation(
      async (operations: BulkOperation[], options?: { session?: object }) =>
        store.bulkWrite(operations, options),
    );
    return { seed, store };
  }

  it('applyPatch > given a multi-cell market patch collides pre-migration > then no cell persists', async () => {
    const { seed, store } = collidingVnPatch();
    session.withTransaction.mockImplementation(
      async (work: () => Promise<unknown>) => {
        store.begin(session);
        try {
          const result = await work();
          store.commit(session);
          return result;
        } catch (error) {
          store.abort(session);
          throw error;
        }
      },
    );

    await expect(
      service.applyPatch({ web: { line: false, google: false } }, ACTOR, 'VN'),
    ).rejects.toBeInstanceOf(DuplicateKeyError);

    // Byte-identical to the seed: the VN line row that DID apply inside the
    // transaction never reached the collection.
    expect(store.snapshot()).toEqual(seed);
    expect(activity.append).not.toHaveBeenCalled();
  });

  /**
   * The control for the test above, and the reason it is not circular: the
   * only thing that changes is that `withTransaction` stops opening one — the
   * session object is still created and still handed to `bulkWrite`, exactly
   * the shape a stub that "passes a session" produces. The half-applied matrix
   * comes straight back, so a clean collection above is the rollback's doing
   * and not the model refusing to persist anything.
   */
  it('applyPatch > given the same collision with no transaction actually open > then the first cell leaks', async () => {
    const { seed, store } = collidingVnPatch();
    session.withTransaction.mockImplementation(
      async (work: () => Promise<unknown>) => work(),
    );

    await expect(
      service.applyPatch({ web: { line: false, google: false } }, ACTOR, 'VN'),
    ).rejects.toBeInstanceOf(DuplicateKeyError);

    expect(store.snapshot()).toEqual([
      ...seed,
      expect.objectContaining({
        platform: 'web',
        provider: 'line',
        market: 'VN',
        enabled: false,
        updated_by: ACTOR.id,
      }),
    ]);
  });

  // --- #1909: the pre-migration failure must be readable before a save. ---

  /**
   * Until `migrate:auth-provider-market-index` runs, the first market overlay
   * on an existing pair dies with an opaque E11000 on a save the operator had
   * no reason to expect would fail. Boot says so instead.
   */
  it('reportMarketIndexReadiness > given the legacy unique index survives > then warns and names the migration', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    entryModel.collection.indexes.mockResolvedValue([
      { name: '_id_', key: { _id: 1 } },
      { name: 'platform_1_provider_1', key: { platform: 1, provider: 1 } },
    ]);

    await service.reportMarketIndexReadiness();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('migrate:auth-provider-market-index'),
    );
    warn.mockRestore();
  });

  it('reportMarketIndexReadiness > given the migration has run > then warns about nothing', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    entryModel.collection.indexes.mockResolvedValue([
      { name: '_id_', key: { _id: 1 } },
      {
        name: 'uniq_platform_provider_market',
        key: { platform: 1, provider: 1, market: 1 },
      },
    ]);

    await service.reportMarketIndexReadiness();

    expect(warn).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  /**
   * This collection also backs the UNAUTHENTICATED sign-in read, so a boot
   * check that can throw would take the login screen down over a defect that
   * only affects market overlay writes.
   */
  it('reportMarketIndexReadiness > given indexes() rejects > then it never throws', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    entryModel.collection.indexes.mockRejectedValue(new Error('no perms'));

    await expect(service.reportMarketIndexReadiness()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'auth_provider_availability_market_index_check_skipped',
      ),
    );
    jest.restoreAllMocks();
  });

  it('applyPatch > given iOS would offer Google with Apple off > then refuses with 409', async () => {
    // 409 is the contract the admin UI branches on to render the rule text
    // instead of a generic "error" toast. A 400 would read as "malformed body".
    await expect(
      service.applyPatch({ ios: { google: true } }, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  /**
   * The patch is a DELTA, so the rule has to be evaluated against the state the
   * save would produce — not against the delta alone.
   *
   * Turning Apple off is innocent in isolation: on its own it enables nothing.
   * Against a matrix where Google is already live on iOS it is precisely the
   * rejected configuration, arrived at from the other direction.
   */
  it('applyPatch > given Apple switched off while Google is already live on iOS > then refuses', async () => {
    storedEntries([
      { platform: 'ios', provider: 'apple', enabled: true },
      { platform: 'ios', provider: 'google', enabled: true },
    ]);

    await expect(
      service.applyPatch({ ios: { apple: false } }, ACTOR),
    ).rejects.toThrow(IOS_EQUIVALENT_LOGIN_RULE_MESSAGE);
  });

  /**
   * One upsert per cell the admin actually touched. Rewriting the whole matrix
   * would let a stale browser tab silently revert a provider another admin
   * changed a minute ago, and would stamp `updated_by` on rows this admin never
   * looked at.
   */
  it('applyPatch > given a legal change > then upserts only the cells in the patch', async () => {
    storedEntries([{ platform: 'ios', provider: 'apple', enabled: true }]);

    await service.applyPatch({ ios: { google: true } }, ACTOR);

    expect(entryModel.bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            // market: null matches base rows whose field predates markets (M2).
            filter: { platform: 'ios', provider: 'google', market: null },
            update: {
              $set: expect.objectContaining({
                enabled: true,
                updated_by: ACTOR.id,
              }),
            },
            upsert: true,
          },
        },
      ],
      { session },
    );
  });

  /**
   * A provider vanishing from the sign-in screen looks identical to an outage.
   * The activity row is what turns "login is broken" into "an admin turned this
   * off at 09:15", so it records the cell, both values, and who.
   */
  it('applyPatch > given a legal change > then records who changed which cell, from what to what', async () => {
    storedEntries([
      { platform: 'web', provider: 'google', enabled: true },
      { platform: 'ios', provider: 'apple', enabled: true },
    ]);

    await service.applyPatch({ web: { google: false } }, ACTOR);

    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        actor_id: ACTOR.id,
        actor_label: ACTOR.label,
        action: 'auth_provider_availability.updated',
        entity_type: 'auth_provider_availability',
        entity_id: 'web.google',
        metadata: expect.objectContaining({ from: true, to: false }),
      }),
    );
  });

  // --- Guards. Each names a production change that would break it. ---

  /**
   * Would fail if the rail were applied to every platform instead of iOS.
   * Guideline 4.8 is an App Store rule with no Play or web equivalent, so
   * enforcing it everywhere would cost signups to satisfy a rule that does not
   * exist there.
   */
  it('applyPatch > given Android offers Google with Apple off > then allows it', async () => {
    await expect(
      service.applyPatch({ android: { google: true } }, ACTOR),
    ).resolves.toBeDefined();
  });

  /** Would fail if the rail treated "any provider enabled" as the violation. */
  it('applyPatch > given iOS offers Apple alone > then allows it', async () => {
    await expect(
      service.applyPatch({ ios: { apple: true } }, ACTOR),
    ).resolves.toBeDefined();
  });

  /** Would fail if validation were moved after the write. */
  it('applyPatch > given the rail refuses > then persists nothing and records nothing', async () => {
    await expect(
      service.applyPatch({ ios: { google: true } }, ACTOR),
    ).rejects.toThrow();

    expect(entryModel.bulkWrite).not.toHaveBeenCalled();
    expect(activity.append).not.toHaveBeenCalled();
  });

  it('getMatrix > given recorded rows > then returns them grouped by platform', async () => {
    storedEntries([
      { platform: 'ios', provider: 'apple', enabled: true },
      { platform: 'ios', provider: 'google', enabled: false },
      { platform: 'web', provider: 'line', enabled: true },
    ]);

    await expect(service.getMatrix()).resolves.toEqual({
      ios: { apple: true, google: false },
      web: { line: true },
    });
  });

  /**
   * Day-one behaviour, and the reason the rollout is safe: an empty collection
   * records no opinion, so every consumer falls back to its compiled default
   * and nothing about today's sign-in screen changes.
   */
  it('getMatrix > given an empty collection > then returns an empty matrix', async () => {
    await expect(service.getMatrix()).resolves.toEqual({});
  });

  it('getMatrix > given the read fails > then the error reaches the caller', async () => {
    entryModel.find.mockReturnValue({
      lean: () => ({
        exec: async () => {
          throw new Error('mongo down');
        },
      }),
    });

    await expect(service.getMatrix()).rejects.toThrow('mongo down');
  });
});
