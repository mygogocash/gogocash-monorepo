import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ConflictException,
  ForbiddenException,
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import { ADMIN_V2_TRANSACTION_FLAG_SOURCES } from '@gogocash/contracts';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { systemFlag } from 'src/common/transaction-flag-source';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { TransactionsController } from './transactions.controller';
import { MongoTransactionsAdapter } from './transactions.mongo.adapter';
import { TransactionsService } from './transactions.service';

/**
 * #5305: the Transactions flag route's server fix.
 *
 * 1. Each row says who set its flag (`flag_source`: `admin` or `system`).
 * 2. With `SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED=1`, Remove flag on a flag the
 *    system set is refused (409 `TRANSACTION_SYSTEM_HOLD`), and Platform
 *    activity keeps the refusal. An admin's own flag can still be removed.
 * 3. Every new `transaction.flag` event names the row's market, so a
 *    country admin sees it in Platform activity.
 * 4. A note the flag has since moved past is not sent as the row's note.
 */

type Doc = Record<string, unknown>;
type Filter = Record<string, unknown>;
type Update = Record<string, unknown>;

const SWITCH = 'SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED';
const NOW = new Date('2026-11-04T02:00:00.000Z');
const id = (tail: string) => `665f0c0ffee0000000000${tail}`;
const oid = (tail: string) => new Types.ObjectId(id(tail));
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co', role: 'approver' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

/** The refusal's words and code, as literals: a reworded constant fails here. */
const SYSTEM_HOLD_CODE = 'TRANSACTION_SYSTEM_HOLD';
const CONVERSION_WORDS =
  "The system flagged this conversion, so the flag cannot be removed here. Held conversions reviews and releases the system's holds.";
const WITHDRAWAL_WORDS =
  'The system flagged this withdrawal, so the flag cannot be removed here.';

function conversion(tail: string, fields: Doc = {}): Doc {
  return {
    _id: oid(tail),
    user_id: oid('001'),
    aff_sub1: id('001'),
    offer_name: 'Shopee TH',
    payout: 10,
    currency: 'THB',
    conversion_status: 'approved',
    datetime_conversion: daysAgo(Number.parseInt(tail.slice(1), 16) % 30),
    flagged: false,
    market: 'TH',
    ...fields,
  };
}

function withdrawal(tail: string, fields: Doc = {}): Doc {
  return {
    _id: oid(tail),
    user_id: oid('003'),
    account_name: 'Krit Sombat',
    bank_name: 'Kasikorn Bank',
    amount_total: 500,
    currency: 'THB',
    status: 'pending',
    createdAt: daysAgo(Number.parseInt(tail.slice(1), 16) % 30),
    flagged: false,
    market: 'TH',
    ...fields,
  };
}

/** Held by the system: stamped from #5305 on. */
const SYSTEM_CONVERSION = conversion('c21', {
  flagged: true,
  flag_source: 'system',
  flag_reason: 'missing_merchant_id',
});
/** Held by the system before the stamp existed: only its reason says so. */
const LEGACY_SYSTEM_CONVERSION = conversion('c22', {
  flagged: true,
  flag_reason: 'amount_out_of_range',
});
/** An admin's own flag, with the note it was flagged with. */
const ADMIN_CONVERSION = conversion('c23', {
  flagged: true,
  flag_source: 'admin',
  admin_flag_reason: 'Partner says this order was cancelled',
  admin_flag_reason_flagged: true,
});
/** An admin's flag stored before the stamp: no source and no system reason. */
const LEGACY_ADMIN_CONVERSION = conversion('c24', {
  flagged: true,
  admin_flag_reason: 'Checking with Lazada',
});
/** Not flagged: a released hold keeps its reason and its stamp. */
const RELEASED_CONVERSION = conversion('c25', {
  flagged: false,
  flag_source: 'system',
  flag_reason: 'predates_mint',
});
const VN_ADMIN_CONVERSION = conversion('c26', {
  flagged: true,
  flag_source: 'admin',
  market: 'VN',
});
/** Stored before markets were written. */
const NO_MARKET_ADMIN_CONVERSION = conversion('c27', {
  flagged: true,
  flag_source: 'admin',
  market: undefined,
});
const SYSTEM_WITHDRAWAL = withdrawal('d21', {
  flagged: true,
  flag_source: 'system',
  flag_reason: 'chain_record_failed_after_external_submission',
});
const ADMIN_WITHDRAWAL = withdrawal('d22', {
  flagged: true,
  flag_source: 'admin',
  admin_flag_reason: 'Bank name does not match the account',
  admin_flag_reason_flagged: true,
});

const CONVERSIONS: Doc[] = [
  SYSTEM_CONVERSION,
  LEGACY_SYSTEM_CONVERSION,
  ADMIN_CONVERSION,
  LEGACY_ADMIN_CONVERSION,
  RELEASED_CONVERSION,
  VN_ADMIN_CONVERSION,
  NO_MARKET_ADMIN_CONVERSION,
];
const WITHDRAWALS: Doc[] = [SYSTEM_WITHDRAWAL, ADMIN_WITHDRAWAL];

/** `$set` and `$unset`, as Mongo applies them. */
function applyUpdate(doc: Doc, update: Update): void {
  for (const key of Object.keys(update)) {
    if (key !== '$set' && key !== '$unset') {
      throw new Error(`The fake model does not write ${key}`);
    }
  }
  for (const [field, value] of Object.entries((update.$set ?? {}) as Doc)) {
    doc[field] = value;
  }
  for (const field of Object.keys((update.$unset ?? {}) as Doc)) {
    delete doc[field];
  }
}

const dateMs = (value: unknown) =>
  value instanceof Date ? value.getTime() : Number.NEGATIVE_INFINITY;

/**
 * A model over stored rows. Reads and guarded writes answer as Mongoose does;
 * every write is recorded; `beforeWrite` runs inside each write before its
 * filter is read, so a test can change a row between the read and the write.
 */
function storeOver(initial: readonly Doc[]) {
  const docs = initial.map((doc) => ({ ...doc }));
  const writes: { filter: Filter; update: Update }[] = [];
  const hooks: { beforeWrite: (() => void) | null } = { beforeWrite: null };
  const byId = (rowId: unknown) =>
    docs.find((doc) => String(doc._id) === String(rowId));
  const answer = <T>(run: () => Promise<T>) => {
    const query = {
      lean: () => query,
      exec: run,
    };
    return query;
  };
  const write = (
    filter: Filter,
    update: Update,
    options?: Record<string, unknown>,
  ) =>
    answer(async () => {
      hooks.beforeWrite?.();
      hooks.beforeWrite = null;
      writes.push({ filter, update });
      const doc = docs.find((each) => mongoFilterMatches(each, filter));
      if (!doc) return null;
      const before = { ...doc };
      applyUpdate(doc, update);
      return options?.returnDocument === 'after' ? { ...doc } : before;
    });
  const model = {
    findById: jest.fn((rowId: unknown) =>
      answer(async () => {
        const doc = byId(rowId);
        return doc ? { ...doc } : null;
      }),
    ),
    findOneAndUpdate: jest.fn(write),
    findByIdAndUpdate: jest.fn(
      (rowId: unknown, update: Update, options?: Record<string, unknown>) =>
        write({ _id: rowId }, update, options),
    ),
    find: jest.fn((filter: Filter) => {
      let order: [string, number] | null = null;
      let cap = Number.POSITIVE_INFINITY;
      const query = {
        sort: (spec: Record<string, number>) => {
          order = Object.entries(spec)[0];
          return query;
        },
        limit: (n: number) => {
          cap = n;
          return query;
        },
        lean: () => query,
        exec: async () => {
          const kept = docs.filter((doc) => mongoFilterMatches(doc, filter));
          if (order) {
            const [key, direction] = order;
            kept.sort((a, b) => direction * (dateMs(a[key]) - dateMs(b[key])));
          }
          return kept.slice(0, cap).map((doc) => ({ ...doc }));
        },
      };
      return query;
    }),
    countDocuments: jest.fn((filter: Filter) => ({
      exec: async () =>
        docs.filter((doc) => mongoFilterMatches(doc, filter)).length,
    })),
  };
  return { model, docs, writes, hooks, byId };
}

/** An activity model that keeps what is written and answers the list's reads. */
function activityStore() {
  const rows: Doc[] = [];
  const model = {
    create: jest.fn(async (doc: Doc | Doc[]) => {
      for (const each of Array.isArray(doc) ? doc : [doc]) {
        rows.push({ _id: new Types.ObjectId(), ...each });
      }
    }),
    find: jest.fn((filter: Filter) => {
      let skipped = 0;
      let cap = Number.POSITIVE_INFINITY;
      const query = {
        sort: () => query,
        skip: (n: number) => {
          skipped = n;
          return query;
        },
        limit: (n: number) => {
          cap = n;
          return query;
        },
        lean: () => query,
        exec: async () =>
          rows
            .filter((row) => mongoFilterMatches(row, filter))
            .slice(skipped, skipped + cap),
      };
      return query;
    }),
    countDocuments: jest.fn((filter: Filter) => ({
      exec: async () =>
        rows.filter((row) => mongoFilterMatches(row, filter)).length,
    })),
  };
  return { model, rows };
}

function harness(
  conversionDocs: readonly Doc[] = CONVERSIONS,
  withdrawDocs: readonly Doc[] = WITHDRAWALS,
) {
  const conversions = storeOver(conversionDocs);
  const withdraws = storeOver(withdrawDocs);
  const events: AppendActivityInput[] = [];
  const activity = {
    append: jest.fn(async (input: AppendActivityInput) => {
      events.push(input);
    }),
  };
  const service = new TransactionsService(
    new MongoTransactionsAdapter(
      conversions.model as never,
      withdraws.model as never,
      {} as never,
      {} as never,
    ),
    activity as never,
    new MongoUserReadAdapter({} as never),
  );
  return { service, conversions, withdraws, activity, events };
}

const rowOf = (answer: { data: { _id: string }[] }, rowId: string) =>
  answer.data.find((row) => row._id === rowId) as Doc | undefined;

let savedSwitch: string | undefined;
beforeEach(() => {
  savedSwitch = process.env[SWITCH];
  delete process.env[SWITCH];
});
afterEach(() => {
  if (savedSwitch === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = savedSwitch;
});

describe('The Transactions row says who set its flag (#5305)', () => {
  it('a flag the system stamped reads system; an admin stamp reads admin', async () => {
    const answer = await harness().service.findAll({}, HQ_ACCESS, NOW);
    expect(rowOf(answer, id('c21'))?.flag_source).toBe('system');
    expect(rowOf(answer, id('c23'))?.flag_source).toBe('admin');
    expect(rowOf(answer, id('d21'))?.flag_source).toBe('system');
    expect(rowOf(answer, id('d22'))?.flag_source).toBe('admin');
  });

  it('a flag stored before the stamp is read from the system reason: a reason means system, none means admin', async () => {
    const answer = await harness().service.findAll({}, HQ_ACCESS, NOW);
    expect(rowOf(answer, id('c22'))?.flag_source).toBe('system');
    expect(rowOf(answer, id('c24'))?.flag_source).toBe('admin');
  });

  it('a row that is not flagged has no flag_source key, even with a stamp a release left', async () => {
    const answer = await harness().service.findAll({}, HQ_ACCESS, NOW);
    const released = rowOf(answer, id('c25'));
    expect(released?.flagged).toBe(false);
    expect(released).not.toHaveProperty('flag_source');
  });

  it("only adds the source: a system-held row is today's row plus flag_source", async () => {
    const answer = await harness().service.findAll({}, HQ_ACCESS, NOW);
    expect(rowOf(answer, id('c21'))).toEqual({
      _id: id('c21'),
      type: 'conversion',
      user_id: id('001'),
      amount: 10,
      currency: 'THB',
      status: 'approved',
      date: (SYSTEM_CONVERSION.datetime_conversion as Date).toISOString(),
      offer_name: 'Shopee TH',
      flagged: true,
      flag_source: 'system',
    });
    // The machine reason is never on the row.
    expect(JSON.stringify(answer)).not.toContain('missing_merchant_id');
  });

  it('the opened record says it too, beside the stored record', async () => {
    const opened = await harness().service.findOne(id('d21'), HQ_ACCESS);
    expect(opened.flag_source).toBe('system');
    expect(opened.flagged).toBe(true);
  });

  it("answers the contract's fields only, and a source from the contract's list", async () => {
    const contract = readFileSync(
      path.resolve(
        __dirname,
        '../../../../../packages/contracts/src/admin-v2-money-home.ts',
      ),
      'utf8',
    );
    const blocks = [
      ...contract.matchAll(
        /export interface AdminV2TransactionRow \{([\s\S]*?)\n\}/g,
      ),
    ];
    expect(blocks).toHaveLength(1);
    const fields = [...blocks[0][1].matchAll(/^ {2}([a-z_]+)\??:/gm)].map(
      (match) => match[1],
    );
    expect(fields).toContain('flag_source');
    // Literals, not the contract's list: a renamed word must fail here.
    expect([...ADMIN_V2_TRANSACTION_FLAG_SOURCES]).toEqual(['admin', 'system']);
    const answer = await harness().service.findAll({}, HQ_ACCESS, NOW);
    expect(answer.data.length).toBeGreaterThan(0);
    for (const row of answer.data as unknown as Doc[]) {
      for (const key of Object.keys(row)) {
        expect(fields).toContain(key);
      }
      if (row.flagged === true) {
        expect(ADMIN_V2_TRANSACTION_FLAG_SOURCES).toContain(row.flag_source);
      }
    }
  });

  it("answers the admin mock's sources for the mock's flagged rows, stored as Mongo holds them", async () => {
    // apps/admin/src/lib/mockAdminV2MoneyHome.ts: c02 is held by the system
    // (missing_merchant_id) with an admin's note, d02 is an admin's flag, and
    // c05 is held by the system with no note.
    const { service } = harness(
      [
        conversion('c02', {
          flagged: true,
          flag_reason: 'missing_merchant_id',
          admin_flag_reason: 'Partner says this order was cancelled',
        }),
        conversion('c05', {
          flagged: true,
          flag_reason: 'missing_merchant_id',
          market: undefined,
        }),
      ],
      [
        withdrawal('d02', {
          flagged: true,
          admin_flag_reason: 'Bank name does not match the account',
        }),
      ],
    );
    const answer = await service.findAll({}, HQ_ACCESS, NOW);
    expect(
      Object.fromEntries(
        (answer.data as unknown as Doc[]).map((row) => [
          row._id,
          row.flag_source,
        ]),
      ),
    ).toEqual({
      [id('c02')]: 'system',
      [id('c05')]: 'system',
      [id('d02')]: 'admin',
    });
  });
});

describe('A note the flag has moved past is not sent as current (#5305 item 4)', () => {
  it('after a Remove flag, the system flags the row again: its removal note is not sent, and is kept', async () => {
    const { service, conversions } = harness();
    await service.flagTransaction(
      id('c23'),
      'conversion',
      false,
      'Checked with Shopee: genuine',
      ACTOR,
    );
    // The system holds it again, as every system flag writes (systemFlag).
    const stored = conversions.byId(oid('c23'))!;
    Object.assign(stored, systemFlag('missing_merchant_id'));

    const row = rowOf(await service.findAll({}, HQ_ACCESS, NOW), id('c23'));
    expect(row).toMatchObject({ flagged: true, flag_source: 'system' });
    expect(row).not.toHaveProperty('admin_flag_reason');
    // Kept on the stored record; Platform activity keeps it too.
    expect(stored.admin_flag_reason).toBe('Checked with Shopee: genuine');
    const opened = await service.findOne(id('c23'), HQ_ACCESS);
    expect(opened).not.toHaveProperty('admin_flag_reason');
    expect((opened.raw as unknown as Doc).admin_flag_reason).toBe(
      'Checked with Shopee: genuine',
    );
  });

  it('after a Flag, the system lifts the flag: the note is not sent as why the flag was removed', async () => {
    const { service, conversions } = harness();
    await service.flagTransaction(
      id('c21'),
      'conversion',
      true,
      'Asked the partner',
      ACTOR,
    );
    // A release writes only `flagged: false`.
    conversions.byId(oid('c21'))!.flagged = false;
    const row = rowOf(await service.findAll({}, HQ_ACCESS, NOW), id('c21'));
    expect(row?.flagged).toBe(false);
    expect(row).not.toHaveProperty('admin_flag_reason');
  });

  it('sends a note that still describes the flag: a Flag note on a flagged row, a Remove flag note on one that is not', async () => {
    const { service } = harness();
    await service.flagTransaction(
      id('d22'),
      'withdrawal',
      false,
      'Account confirmed',
      ACTOR,
    );
    const answer = await service.findAll({}, HQ_ACCESS, NOW);
    expect(rowOf(answer, id('d22'))).toMatchObject({
      flagged: false,
      admin_flag_reason: 'Account confirmed',
    });
    expect(rowOf(answer, id('c23'))).toMatchObject({
      flagged: true,
      admin_flag_reason: 'Partner says this order was cancelled',
    });
  });

  it("an admin's note on a system hold stays the note when the system sets the hold again", async () => {
    const { service, conversions } = harness();
    await service.flagTransaction(
      id('c21'),
      'conversion',
      true,
      'Asked the partner',
      ACTOR,
    );
    Object.assign(
      conversions.byId(oid('c21'))!,
      systemFlag('missing_merchant_id'),
    );
    const row = rowOf(await service.findAll({}, HQ_ACCESS, NOW), id('c21'));
    expect(row).toMatchObject({
      flag_source: 'system',
      admin_flag_reason: 'Asked the partner',
    });
  });

  it('a note stored before #5305 is sent as before, unless the system flagged the row since', async () => {
    const { service } = harness([
      LEGACY_ADMIN_CONVERSION,
      conversion('c28', {
        flagged: true,
        flag_source: 'system',
        flag_reason: 'missing_merchant_id',
        admin_flag_reason: 'Removed: genuine order',
      }),
    ]);
    const answer = await service.findAll({}, HQ_ACCESS, NOW);
    expect(rowOf(answer, id('c24'))?.admin_flag_reason).toBe(
      'Checking with Lazada',
    );
    expect(rowOf(answer, id('c28'))).not.toHaveProperty('admin_flag_reason');
  });
});

describe('Remove flag on a flag the system set (#5305, SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED)', () => {
  it('switched off (unset): removes a system flag as before, and records whose flag it removed', async () => {
    const { service, conversions, events } = harness();
    const row = await service.flagTransaction(
      id('c21'),
      'conversion',
      false,
      'Reviewed by ops',
      ACTOR,
      TH_ACCESS,
    );
    expect(row.flagged).toBe(false);
    expect(row).not.toHaveProperty('flag_source');
    const stored = conversions.byId(oid('c21'))!;
    expect(stored).toMatchObject({
      flagged: false,
      admin_flag_reason: 'Reviewed by ops',
      admin_flag_reason_flagged: false,
      // The machine reason stays for the record (#1714).
      flag_reason: 'missing_merchant_id',
    });
    expect(stored).not.toHaveProperty('flag_source');
    expect(events).toEqual([
      expect.objectContaining({
        action: 'transaction.flag',
        entity_type: 'conversion',
        entity_id: id('c21'),
        metadata: {
          flagged: false,
          admin_flag_reason: 'Reviewed by ops',
          flag_source: 'system',
          market: 'TH',
          scope_kind: 'country',
        },
      }),
    ]);
  });

  it.each([
    ['the text true', 'true'],
    ['a padded 1', ' 1 '],
    ['0', '0'],
    ['blank', ''],
  ])(
    'only the literal 1 switches it on: %s leaves it off',
    async (_label, value) => {
      process.env[SWITCH] = value;
      const { service, conversions } = harness();
      await service.flagTransaction(
        id('c21'),
        'conversion',
        false,
        'ok',
        ACTOR,
      );
      expect(conversions.byId(oid('c21'))?.flagged).toBe(false);
    },
  );

  describe('switched on (1)', () => {
    beforeEach(() => {
      process.env[SWITCH] = '1';
    });

    it('refuses a system-flagged conversion with 409 TRANSACTION_SYSTEM_HOLD, writes nothing to the row, and records the refusal', async () => {
      const { service, conversions, events } = harness();
      const before = { ...conversions.byId(oid('c21')) };
      const refusal = service.flagTransaction(
        id('c21'),
        'conversion',
        false,
        'Looks fine to me',
        ACTOR,
        TH_ACCESS,
      );
      await expect(refusal).rejects.toBeInstanceOf(ConflictException);
      await expect(refusal).rejects.toMatchObject({
        response: { code: SYSTEM_HOLD_CODE, message: CONVERSION_WORDS },
      });
      expect(conversions.writes).toEqual([]);
      expect(conversions.byId(oid('c21'))).toEqual(before);
      expect(events).toEqual([
        {
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'ops@gogocash.co',
          action: 'transaction.flag_refused',
          entity_type: 'conversion',
          entity_id: id('c21'),
          summary: "Refused to remove the system's flag on a conversion",
          metadata: {
            flagged: false,
            admin_flag_reason: 'Looks fine to me',
            flag_source: 'system',
            flag_reason: 'missing_merchant_id',
            refusal: SYSTEM_HOLD_CODE,
            market: 'TH',
            scope_kind: 'country',
          },
        },
      ]);
    });

    it('refuses a system-flagged withdrawal in the withdrawal words', async () => {
      const { service, withdraws, events } = harness();
      await expect(
        service.flagTransaction(id('d21'), 'withdrawal', false, 'ok', ACTOR),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: SYSTEM_HOLD_CODE, message: WITHDRAWAL_WORDS },
      });
      expect(withdraws.writes).toEqual([]);
      expect(withdraws.byId(oid('d21'))?.flagged).toBe(true);
      expect(events.map((event) => event.action)).toEqual([
        'transaction.flag_refused',
      ]);
    });

    it('refuses a flag stored before the stamp when it keeps a system reason', async () => {
      const { service, conversions } = harness();
      await expect(
        service.flagTransaction(id('c22'), 'conversion', false, 'ok', ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(conversions.byId(oid('c22'))?.flagged).toBe(true);
    });

    it.each([
      ['conversion', 'c23'],
      ['withdrawal', 'd22'],
    ] as const)(
      "removes an admin's own %s flag and writes Platform activity",
      async (type, tail) => {
        const { service, conversions, withdraws, events } = harness();
        const row = await service.flagTransaction(
          id(tail),
          type,
          false,
          'Resolved with the member',
          ACTOR,
          TH_ACCESS,
        );
        expect(row.flagged).toBe(false);
        const store = type === 'conversion' ? conversions : withdraws;
        expect(store.byId(oid(tail))).toMatchObject({
          flagged: false,
          admin_flag_reason: 'Resolved with the member',
          admin_flag_reason_flagged: false,
        });
        expect(store.byId(oid(tail))).not.toHaveProperty('flag_source');
        expect(events).toEqual([
          expect.objectContaining({
            action: 'transaction.flag',
            entity_type: type,
            entity_id: id(tail),
            metadata: {
              flagged: false,
              admin_flag_reason: 'Resolved with the member',
              flag_source: 'admin',
              market: 'TH',
              scope_kind: 'country',
            },
          }),
        ]);
      },
    );

    it("removes an admin's flag stored before the stamp", async () => {
      const { service, conversions } = harness();
      await service.flagTransaction(
        id('c24'),
        'conversion',
        false,
        'ok',
        ACTOR,
      );
      expect(conversions.byId(oid('c24'))?.flagged).toBe(false);
    });

    it('guards the write: a system flag that lands between the read and the write is refused and kept', async () => {
      const { service, conversions, events } = harness();
      conversions.hooks.beforeWrite = () => {
        Object.assign(
          conversions.byId(oid('c23'))!,
          systemFlag('unconfirmed_first_approval'),
        );
      };
      await expect(
        service.flagTransaction(id('c23'), 'conversion', false, 'ok', ACTOR),
      ).rejects.toMatchObject({ response: { code: SYSTEM_HOLD_CODE } });
      expect(conversions.byId(oid('c23'))).toMatchObject({
        flagged: true,
        flag_source: 'system',
        flag_reason: 'unconfirmed_first_approval',
        admin_flag_reason: 'Partner says this order was cancelled',
      });
      expect(events.map((event) => event.action)).toEqual([
        'transaction.flag_refused',
      ]);
      expect(events[0].metadata).toMatchObject({
        flag_reason: 'unconfirmed_first_approval',
      });
    });

    it('a row deleted between the read and the write is 404, not a refusal', async () => {
      const { service, conversions, events } = harness();
      conversions.hooks.beforeWrite = () => {
        conversions.docs.splice(
          conversions.docs.findIndex((doc) => String(doc._id) === id('c23')),
          1,
        );
      };
      await expect(
        service.flagTransaction(id('c23'), 'conversion', false, 'ok', ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(events).toEqual([]);
    });

    it("still takes a Flag on a system flag: the note is added, and the flag stays the system's", async () => {
      const { service, conversions } = harness();
      const row = await service.flagTransaction(
        id('c21'),
        'conversion',
        true,
        'Asked the partner',
        ACTOR,
      );
      expect(row).toMatchObject({ flagged: true, flag_source: 'system' });
      expect(conversions.byId(oid('c21'))).toMatchObject({
        flag_source: 'system',
        admin_flag_reason: 'Asked the partner',
        admin_flag_reason_flagged: true,
      });
    });

    it('fails when the refusal cannot be recorded, and the row is unchanged', async () => {
      const { service, conversions, activity } = harness();
      activity.append.mockRejectedValueOnce(new Error('mongo down'));
      await expect(
        service.flagTransaction(id('c21'), 'conversion', false, 'ok', ACTOR),
      ).rejects.toThrow('mongo down');
      expect(conversions.byId(oid('c21'))?.flagged).toBe(true);
    });

    it("keeps the admin's market check first: a row outside the admin's markets is 403 and nothing is recorded", async () => {
      const { service, events } = harness();
      await expect(
        service.flagTransaction(
          id('c21'),
          'conversion',
          false,
          'ok',
          ACTOR,
          VN_ACCESS,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(events).toEqual([]);
    });
  });
});

describe('Flag keeps the flag source (#5305)', () => {
  it("a Flag on a row that is not flagged is the admin's flag", async () => {
    const { service, conversions, events } = harness();
    const row = await service.flagTransaction(
      id('c25'),
      'conversion',
      true,
      'Suspicious velocity',
      ACTOR,
    );
    expect(row).toMatchObject({ flagged: true, flag_source: 'admin' });
    expect(conversions.byId(oid('c25'))).toMatchObject({
      flagged: true,
      flag_source: 'admin',
      admin_flag_reason: 'Suspicious velocity',
      admin_flag_reason_flagged: true,
      // A released hold's reason stays for the record (#1714).
      flag_reason: 'predates_mint',
    });
    expect(events[0].metadata).toMatchObject({
      flagged: true,
      flag_source: 'admin',
    });
  });

  it('a Flag on a flag stored before the stamp writes no stamp, so it reads as before', async () => {
    const { service, conversions } = harness();
    await service.flagTransaction(id('c22'), 'conversion', true, 'n', ACTOR);
    expect(conversions.byId(oid('c22'))).not.toHaveProperty('flag_source');
    const row = rowOf(await service.findAll({}, HQ_ACCESS, NOW), id('c22'));
    expect(row?.flag_source).toBe('system');
  });

  it('a system flag that lands between the read and the write is never relabelled as an admin flag', async () => {
    const { service, conversions } = harness();
    conversions.hooks.beforeWrite = () => {
      Object.assign(
        conversions.byId(oid('c25'))!,
        systemFlag('unmatched_attribution'),
      );
    };
    const row = await service.flagTransaction(
      id('c25'),
      'conversion',
      true,
      'n',
      ACTOR,
    );
    expect(row.flag_source).toBe('system');
    expect(conversions.byId(oid('c25'))?.flag_source).toBe('system');
  });

  it('never writes the machine flag_reason, in any form (#1714)', async () => {
    const { service, conversions } = harness();
    await service.flagTransaction(id('c25'), 'conversion', true, 'n', ACTOR);
    await service.flagTransaction(id('c23'), 'conversion', false, 'n', ACTOR);
    expect(conversions.writes.length).toBeGreaterThan(0);
    for (const write of conversions.writes) {
      expect(JSON.stringify(write.update)).not.toContain('"flag_reason"');
    }
  });
});

describe('Every new transaction.flag event names the row market (#5305)', () => {
  it('a Thai row: market TH, and the scope the admin acted in', async () => {
    const { service, events } = harness();
    await service.flagTransaction(
      id('c23'),
      'conversion',
      true,
      'n',
      ACTOR,
      HQ_ACCESS,
    );
    expect(events[0].metadata).toMatchObject({
      market: 'TH',
      scope_kind: 'hq',
    });
  });

  it('a Vietnamese row flagged by head office: market VN', async () => {
    const { service, events } = harness();
    await service.flagTransaction(id('c26'), 'conversion', false, 'n', ACTOR);
    expect(events[0].metadata).toMatchObject({ market: 'VN' });
  });

  it('a row stored with no market: no market, so only head office sees the event', async () => {
    const { service, events } = harness();
    await service.flagTransaction(id('c27'), 'conversion', false, 'n', ACTOR);
    expect(events[0].metadata).not.toHaveProperty('market');
  });

  it('a TH-only admin sees the transaction.flag event for a TH row in GET /admin/activity, and not a VN row', async () => {
    const store = activityStore();
    const activity = new AdminActivityService(
      new MongoAdminActivityAdapter(store.model as never),
    );
    const conversions = storeOver(CONVERSIONS);
    const service = new TransactionsService(
      new MongoTransactionsAdapter(
        conversions.model as never,
        storeOver(WITHDRAWALS).model as never,
        {} as never,
        {} as never,
      ),
      activity,
      new MongoUserReadAdapter({} as never),
    );
    await service.flagTransaction(
      id('c23'),
      'conversion',
      false,
      'TH note',
      ACTOR,
      TH_ACCESS,
    );
    await service.flagTransaction(
      id('c26'),
      'conversion',
      false,
      'VN note',
      ACTOR,
      HQ_ACCESS,
    );

    const thai = await activity.list({ action: 'transaction.flag' }, TH_ACCESS);
    expect(thai.data.map((event) => event.entity_id)).toEqual([id('c23')]);
    const hq = await activity.list({ action: 'transaction.flag' }, HQ_ACCESS);
    expect(hq.data.map((event) => event.entity_id).sort()).toEqual([
      id('c23'),
      id('c26'),
    ]);
  });

  it('a TH-only admin also sees a refusal on a TH row', async () => {
    process.env[SWITCH] = '1';
    const store = activityStore();
    const activity = new AdminActivityService(
      new MongoAdminActivityAdapter(store.model as never),
    );
    const service = new TransactionsService(
      new MongoTransactionsAdapter(
        storeOver(CONVERSIONS).model as never,
        storeOver(WITHDRAWALS).model as never,
        {} as never,
        {} as never,
      ),
      activity,
      new MongoUserReadAdapter({} as never),
    );
    await expect(
      service.flagTransaction(
        id('c21'),
        'conversion',
        false,
        'n',
        ACTOR,
        TH_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    const thai = await activity.list(
      { action: 'transaction.flag_refused' },
      TH_ACCESS,
    );
    expect(thai.data.map((event) => event.entity_id)).toEqual([id('c21')]);
  });
});

describe('PUT /admin/transactions/:id/flag over HTTP (#5305)', () => {
  let app: INestApplication;
  // The real service over fresh stores for each test, behind the controller.
  let current = harness();
  const scope = {
    resolveFromRequest: jest.fn(async () => TH_ACCESS),
  };

  beforeAll(async () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'admin-1',
          email: 'ops@gogocash.co',
          role: 'approver',
        };
        return true;
      },
    };
    const proxy = new Proxy(
      {},
      {
        get: (_target, key: string) => {
          const service = current.service as unknown as Record<string, unknown>;
          const member = service[key];
          return typeof member === 'function'
            ? (member as (...args: unknown[]) => unknown).bind(service)
            : member;
        },
      },
    );
    const moduleRef = await Test.createTestingModule({
      controllers: [TransactionsController],
      providers: [
        Reflector,
        { provide: TransactionsService, useValue: proxy },
        { provide: AdminScopeService, useValue: scope },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    current = harness();
  });

  it('switched on: a system flag answers 409 with the code passed through the filter', async () => {
    process.env[SWITCH] = '1';
    const res = await request(app.getHttpServer())
      .put(`/admin/transactions/${id('c21')}/flag`)
      .send({ type: 'conversion', flagged: false, reason: 'ok' })
      .expect(409);
    expect(res.body).toEqual({
      statusCode: 409,
      message: CONVERSION_WORDS,
      code: SYSTEM_HOLD_CODE,
      timestamp: expect.any(String),
      path: `/admin/transactions/${id('c21')}/flag`,
    });
    expect(current.conversions.byId(oid('c21'))?.flagged).toBe(true);
  });

  it("switched on: an admin's flag is removed, and the row says it is no longer flagged", async () => {
    process.env[SWITCH] = '1';
    const res = await request(app.getHttpServer())
      .put(`/admin/transactions/${id('c23')}/flag`)
      .send({ type: 'conversion', flagged: false, reason: 'ok' })
      .expect(200);
    expect(res.body).toMatchObject({ _id: id('c23'), flagged: false });
    expect(res.body).not.toHaveProperty('flag_source');
  });
});
