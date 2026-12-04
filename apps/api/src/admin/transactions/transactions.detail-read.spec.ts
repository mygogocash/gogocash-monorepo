import 'reflect-metadata';
import {
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { TransactionsController } from './transactions.controller';
import { MongoTransactionsAdapter } from './transactions.mongo.adapter';
import { TransactionsService } from './transactions.service';

/**
 * #5423, a follow-up to #5341 (#5403). Two personal-data gaps on the admin
 * Transactions API.
 *
 * `GET /admin/transactions/:id` answers the stored row as `raw`. A MyCashback
 * buyer's conversion holds the buyer's phone in `aff_sub1` (`tmn.<phone>`); a
 * withdrawal holds its member's payout account (the account name and number,
 * the wallet address of a crypto payout, and the account a payout-detail
 * correction replaced). Opening such a row writes exactly one access-log
 * entry, `transaction.detail_viewed`: the signed-in admin, the record it
 * opened as the entity (#5536: the conversion or withdrawal, by its id), and
 * every person the row names as the subjects, by the rule #5341 names them
 * by (a withdrawal: its member; a buyer's row: the member a claim gave it,
 * the MyCashback account its sub names and the member who linked that
 * account). Never the phone, the sub,
 * the account name, the number, the bank or the address. Any other row
 * writes none. The entry is written after the read and before the answer: a
 * read that fails (not found, outside the admin's countries) writes none, and
 * if the entry cannot be written the read fails and sends nothing.
 *
 * `GET /admin/transactions/export` sends members' transactions as a file, so
 * it answers `Cache-Control: no-store`, as the conversion and Platform
 * activity exports do. Its type, file name and bytes (no byte-order mark) are
 * as before.
 */

type Doc = Record<string, unknown>;

const id = (tail: string) => `665f0c0ffee0000000000${tail}`;
const oid = (tail: string) => new Types.ObjectId(id(tail));

const MEMBER = id('003');
/** The member who linked the MyCashback account the phone sub names. */
const OWNER = id('005');
/** The MyCashback account (`usermycashbacks._id`) whose buyerId is the sub. */
const ACCOUNT = id('a01');

const PHONE = '0812345678';
const SUB = `tmn.${PHONE}`;
const ACCOUNT_NAME = 'Krit Saetang';
const ACCOUNT_NUMBER = '1234567890';
const OLD_ACCOUNT_NUMBER = '9876543210';
const BANK = 'Kasikorn Bank';
const WALLET = `0x${'ab'.repeat(20)}`;
/**
 * The amounts the rows hold. Each has three digits before its point, which
 * no ISO time in a stored entry can hold, so "never in the entry" cannot
 * pass or fail by the clock.
 */
const PAYOUT = 112.5;
const AMOUNT = 312.75;
/** Every value of a person's own data a stored row holds. */
const PERSONAL = [
  PHONE,
  SUB,
  ACCOUNT_NAME,
  ACCOUNT_NUMBER,
  OLD_ACCOUNT_NUMBER,
  BANK,
  WALLET,
];

const ADMIN = { sub: 'admin-1', email: 'ops@gogocash.co', role: 'viewer' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

/** A conversion as Mongo stores it, with the partner's payload as `raw`. */
const conversion = (tail: string, fields: Doc): Doc => ({
  _id: oid(tail),
  offer_name: 'Shopee TH',
  payout: PAYOUT,
  currency: 'THB',
  conversion_status: 'pending',
  datetime_conversion: new Date('2026-11-01T02:00:00.000Z'),
  market: 'TH',
  flagged: false,
  raw: { aff_sub1: fields.aff_sub1, source: 'involve_postback' },
  ...fields,
});

/** A withdrawal as Mongo stores it. */
const withdrawal = (tail: string, fields: Doc): Doc => ({
  _id: oid(tail),
  user_id: new Types.ObjectId(MEMBER),
  method: 'bank',
  amount_total: AMOUNT,
  amount_net: AMOUNT,
  percent_fee: 0,
  currency: 'THB',
  status: 'pending',
  createdAt: new Date('2026-11-02T02:00:00.000Z'),
  market: 'TH',
  flagged: false,
  address: '',
  account_name: '',
  account_number: '',
  bank_name: '',
  ...fields,
});

/** A buyer's row: the phone sub and no member. */
const BUYER_ROW = conversion('c01', { aff_sub1: SUB });
/** A buyer's row a claim gave a member (#3103). */
const CLAIMED_BUYER_ROW = conversion('c02', {
  aff_sub1: SUB,
  user_id: new Types.ObjectId(MEMBER),
});
/** Any case and leading spaces: the list's own reading of the prefix. */
const SPACED_BUYER_ROW = conversion('c03', { aff_sub1: `  TMN.${PHONE}` });
/** A buyer whose sub names no stored MyCashback account. */
const UNKNOWN_BUYER_ROW = conversion('c04', { aff_sub1: 'tmn.0899999999' });
/** A member's own row: its sub is the member id, never a phone. */
const MEMBER_ROW = conversion('c05', {
  aff_sub1: `user_id:${MEMBER}`,
  user_id: new Types.ObjectId(MEMBER),
});
/** A guest click and a row with no sub: no one's own data. */
const GUEST_ROW = conversion('c06', { aff_sub1: 'guest-7f3a9c' });
const NO_SUB_ROW = conversion('c07', { aff_sub1: undefined });
/** A row in a market a Thailand admin does not hold. */
const VN_BUYER_ROW = conversion('c08', { aff_sub1: SUB, market: 'VN' });

const BANK_WITHDRAWAL = withdrawal('d01', {
  account_name: ACCOUNT_NAME,
  account_number: ACCOUNT_NUMBER,
  bank_name: BANK,
});
/** A crypto payout: only a wallet address. */
const WALLET_WITHDRAWAL = withdrawal('d02', {
  method: 'minipay',
  address: WALLET,
  currency: 'USDT',
});
/** Only the account a payout-detail correction replaced. */
const CORRECTED_WITHDRAWAL = withdrawal('d03', {
  status: 'awaiting_payout_details',
  bank_name: BANK,
  payout_correction_previous_account_number: OLD_ACCOUNT_NUMBER,
});
/** No account left: blank fields and a bank name, which names no one. */
const BLANK_WITHDRAWAL = withdrawal('d04', {
  account_name: '   ',
  account_number: '',
  bank_name: BANK,
});
const VN_WITHDRAWAL = withdrawal('d05', {
  account_name: ACCOUNT_NAME,
  account_number: ACCOUNT_NUMBER,
  market: 'VN',
});

const CONVERSIONS = [
  BUYER_ROW,
  CLAIMED_BUYER_ROW,
  SPACED_BUYER_ROW,
  UNKNOWN_BUYER_ROW,
  MEMBER_ROW,
  GUEST_ROW,
  NO_SUB_ROW,
  VN_BUYER_ROW,
];
const WITHDRAWALS = [
  BANK_WITHDRAWAL,
  WALLET_WITHDRAWAL,
  CORRECTED_WITHDRAWAL,
  BLANK_WITHDRAWAL,
  VN_WITHDRAWAL,
];
/** The MyCashback account the phone sub names, and the member who linked it. */
const ACCOUNTS = [{ _id: new Types.ObjectId(ACCOUNT), buyerId: SUB }];
const MEMBERS = [
  {
    _id: new Types.ObjectId(OWNER),
    mycashback_linked_ids: [new Types.ObjectId(ACCOUNT)],
  },
];

const rowId = (row: Doc) => String(row._id);

/** One condition of the filters the service builds, as Mongo reads it. */
function holds(value: unknown, condition: unknown): boolean {
  if (condition instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(condition);
  }
  if (condition === null || typeof condition !== 'object') {
    return value === condition;
  }
  return Object.entries(condition).every(([operator, operand]) => {
    if (operator === '$in') {
      // An array field matches when one of its elements does.
      const values = Array.isArray(value) ? value : [value];
      return (operand as unknown[]).some((option) =>
        values.some((each) => holds(each, option)),
      );
    }
    if (operator === '$exists') {
      return (value !== undefined) === Boolean(operand);
    }
    throw new Error(`The fake model does not read ${operator}`);
  });
}

/** A field by its Mongo path: `a.b`, or `a.0` for an array's first element. */
function valueAtPath(doc: Doc, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Doc)[key]
          : undefined,
      doc,
    );
}

const matches = (doc: Doc, filter: Doc) =>
  Object.entries(filter).every(([path, condition]) =>
    holds(valueAtPath(doc, path), condition),
  );

/**
 * What a test breaks: the access log's store, or the MyCashback accounts.
 * Flags, not queued answers, so a failing test leaves nothing for the next.
 */
const faults = { activityLog: false, accounts: false };
beforeEach(() => {
  faults.activityLog = false;
  faults.accounts = false;
});

/**
 * A model whose `findById(id).lean().exec()`, `find(filter).….exec()` and
 * `countDocuments(filter).exec()` answer as Mongoose does over these
 * documents, for the filters this service sends. `down` makes every read
 * fail.
 */
function modelOver(docs: readonly Doc[], down: () => boolean = () => false) {
  const chain = (answer: () => unknown) => {
    const query = {
      select: () => query,
      sort: () => query,
      limit: () => query,
      lean: () => query,
      exec: async () => {
        if (down()) throw new Error('collection unavailable');
        return answer();
      },
    };
    return query;
  };
  return {
    findById: jest.fn((wanted: unknown) =>
      chain(() => docs.find((doc) => rowId(doc) === String(wanted)) ?? null),
    ),
    find: jest.fn((filter: Doc = {}) =>
      chain(() => docs.filter((doc) => matches(doc, filter))),
    ),
    countDocuments: jest.fn((filter: Doc = {}) => ({
      exec: async () => docs.filter((doc) => matches(doc, filter)).length,
    })),
  };
}

/** The real service and access log over these stored rows, and any more. */
function harness(moreWithdrawals: readonly Doc[] = []) {
  const conversions = modelOver(CONVERSIONS);
  const withdrawals = modelOver([...WITHDRAWALS, ...moreWithdrawals]);
  const accounts = modelOver(ACCOUNTS, () => faults.accounts);
  const members = modelOver(MEMBERS);
  const activityModel = {
    create: jest.fn(async (doc: Doc) => {
      if (faults.activityLog) throw new Error('activity log unavailable');
      return doc;
    }),
  };
  const adminActivity = new AdminActivityService(
    new MongoAdminActivityAdapter(activityModel as never),
  );
  const service = new TransactionsService(
    new MongoTransactionsAdapter(
      conversions as never,
      withdrawals as never,
      accounts as never,
      {} as never,
    ),
    adminActivity,
    new MongoUserReadAdapter(members as never),
  );
  return {
    service,
    adminActivity,
    activityModel,
    conversions,
    withdrawals,
    accounts,
    members,
  };
}

const DETAIL_ACTION = 'transaction.detail_viewed';
const CONVERSION_SUMMARY = 'Viewed a conversion with a MyCashback phone';
const WITHDRAWAL_SUMMARY = 'Viewed a withdrawal with its account details';

/**
 * The entry the access log stores for one opened row. #5536: the row itself
 * is the entity, by its type and id; the people it names are the subjects.
 */
const storedEntryFor = (
  type: 'conversion' | 'withdrawal',
  row: Doc,
  subjectIds: string[],
) => ({
  occurred_at: expect.any(Date),
  actor_type: 'admin',
  actor_id: ADMIN.sub,
  actor_label: ADMIN.email,
  action: DETAIL_ACTION,
  entity_type: type,
  entity_id: rowId(row),
  summary: type === 'conversion' ? CONVERSION_SUMMARY : WITHDRAWAL_SUMMARY,
  // One row was read, by no search; no field of the row is kept.
  metadata: {
    result_count: 1,
    query_kind: 'empty',
    query_len: 0,
    subject_ids: subjectIds,
  },
  access_kind: 'read',
  expire_at: expect.any(Date),
});

/** The rows that hold a person's own data, and the entry each one writes. */
const PERSONAL_ROWS: [string, Doc, ReturnType<typeof storedEntryFor>][] = [
  [
    "a buyer's conversion (the phone sub, no member)",
    BUYER_ROW,
    // The MyCashback account the sub names, then the member who linked it.
    storedEntryFor('conversion', BUYER_ROW, [ACCOUNT, OWNER]),
  ],
  [
    "a buyer's conversion a claim gave a member",
    CLAIMED_BUYER_ROW,
    // The member stays a subject: the record is the entity.
    storedEntryFor('conversion', CLAIMED_BUYER_ROW, [MEMBER, ACCOUNT, OWNER]),
  ],
  [
    'a bank withdrawal (an account name and number)',
    BANK_WITHDRAWAL,
    storedEntryFor('withdrawal', BANK_WITHDRAWAL, [MEMBER]),
  ],
  [
    'a crypto withdrawal (a wallet address)',
    WALLET_WITHDRAWAL,
    storedEntryFor('withdrawal', WALLET_WITHDRAWAL, [MEMBER]),
  ],
  [
    'a withdrawal holding only the account a correction replaced',
    CORRECTED_WITHDRAWAL,
    storedEntryFor('withdrawal', CORRECTED_WITHDRAWAL, [MEMBER]),
  ],
];

/** The rows that hold no one's own data. */
const OTHER_ROWS: [string, Doc][] = [
  ["a member's own conversion (its sub is the member id)", MEMBER_ROW],
  ['a guest click', GUEST_ROW],
  ['a conversion with no sub', NO_SUB_ROW],
  ['a withdrawal with no account left, only a bank name', BLANK_WITHDRAWAL],
];

describe('GET /admin/transactions/:id and /export at the HTTP boundary (#5423)', () => {
  const DETAIL = (row: Doc) => `/admin/transactions/${rowId(row)}`;
  const EXPORT = '/admin/transactions/export';
  let app: INestApplication;
  let world: ReturnType<typeof harness>;
  let access: AdminGeoAccess = HQ_ACCESS;
  const scope = { resolveFromRequest: jest.fn(async () => access) };

  beforeAll(async () => {
    world = harness();
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = { ...ADMIN };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [TransactionsController],
      providers: [
        Reflector,
        { provide: TransactionsService, useValue: world.service },
        { provide: AdminScopeService, useValue: scope },
        { provide: AdminActivityService, useValue: world.adminActivity },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    access = HQ_ACCESS;
  });

  const storedEntries = () =>
    world.activityModel.create.mock.calls.map(([doc]) => doc);

  describe('opening one transaction', () => {
    it.each(PERSONAL_ROWS)(
      '%s answers the row as before and writes exactly one entry naming the record and its people, never their data',
      async (_label, row, entry) => {
        const res = await request(app.getHttpServer())
          .get(DETAIL(row))
          .expect(200);
        // The answer is unchanged: the list's row and the stored row as `raw`.
        expect(res.body._id).toBe(rowId(row));
        expect(res.body.raw._id).toBe(rowId(row));
        // #5536: the row's id is in the entry as its entity, and only there.
        expect(storedEntries()).toEqual([entry]);
        const written = JSON.stringify(storedEntries());
        for (const shown of [
          ...PERSONAL,
          'Shopee TH',
          String(PAYOUT),
          String(AMOUNT),
        ]) {
          expect(written).not.toContain(shown);
        }
      },
    );

    it.each(OTHER_ROWS)(
      '%s answers the row and writes no entry',
      async (_label, row) => {
        const res = await request(app.getHttpServer())
          .get(DETAIL(row))
          .expect(200);
        expect(res.body._id).toBe(rowId(row));
        expect(world.activityModel.create).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["a buyer's conversion", BUYER_ROW],
      ['a bank withdrawal', BANK_WITHDRAWAL],
    ])(
      'fails closed for %s: if the entry cannot be written, the read fails and sends none of the row',
      async (_label, row) => {
        faults.activityLog = true;
        const res = await request(app.getHttpServer())
          .get(DETAIL(row))
          .expect(500);
        for (const shown of [...PERSONAL, rowId(row)]) {
          expect(res.text).not.toContain(shown);
        }
      },
    );

    it("fails closed when the people of a buyer's sub cannot be read", async () => {
      faults.accounts = true;
      const res = await request(app.getHttpServer())
        .get(DETAIL(BUYER_ROW))
        .expect(500);
      expect(res.text).not.toContain(PHONE);
      expect(world.activityModel.create).not.toHaveBeenCalled();
    });

    it.each([
      ["a buyer's conversion", VN_BUYER_ROW],
      ['a bank withdrawal', VN_WITHDRAWAL],
    ])(
      "keeps the admin's countries: %s outside them is refused and writes no entry",
      async (_label, row) => {
        access = TH_ACCESS;
        const res = await request(app.getHttpServer())
          .get(DETAIL(row))
          .expect(403);
        for (const shown of [...PERSONAL, rowId(row)]) {
          expect(res.text).not.toContain(shown);
        }
        // Refused before anyone is looked up or logged.
        expect(world.accounts.find).not.toHaveBeenCalled();
        expect(world.activityModel.create).not.toHaveBeenCalled();
      },
    );

    it('a Thailand admin opening a Thailand row still writes its entry', async () => {
      access = TH_ACCESS;
      await request(app.getHttpServer())
        .get(DETAIL(BANK_WITHDRAWAL))
        .expect(200);
      expect(storedEntries()).toEqual([
        storedEntryFor('withdrawal', BANK_WITHDRAWAL, [MEMBER]),
      ]);
    });

    it.each([
      ['an id no row has', id('fff')],
      ['an id that is not an id', 'not-an-id'],
    ])('%s is not found and writes no entry', async (_label, wanted) => {
      await request(app.getHttpServer())
        .get(`/admin/transactions/${wanted}`)
        .expect(404);
      expect(world.activityModel.create).not.toHaveBeenCalled();
    });
  });

  describe('the export', () => {
    it('answers Cache-Control: no-store, with the type, file name and bytes it sent before', async () => {
      const expected = await world.service.exportCsv({}, HQ_ACCESS);
      const res = await request(app.getHttpServer())
        .get(EXPORT)
        .buffer(true)
        .parse((response, done) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename=transactions.csv',
      );
      const bytes = res.body as Buffer;
      // No byte-order mark: the file starts with its header.
      expect([...bytes.subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
      expect(bytes.toString('utf8')).toBe(expected.csv);
      expect(bytes.toString('utf8').startsWith('_id,type,user_id,')).toBe(true);
    });

    it('a filtered export answers Cache-Control: no-store too', async () => {
      const res = await request(app.getHttpServer())
        .get(EXPORT)
        .query({ type: 'withdrawal', flagged: 'true' })
        .expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    });
  });
});

describe("Opening one transaction: the controller's order and identity (#5423)", () => {
  /** The controller over a stub service that answers this row. */
  function controllerWith(row: Doc, personal: { subjectIds: string[] } | null) {
    const record = { _id: rowId(row), type: 'withdrawal', raw: row };
    const service = {
      findOne: jest.fn(async (_id: string, _access: unknown) => record),
      personalDataOfRecord: jest.fn(async (_record: unknown) => personal),
    };
    const adminActivity = { appendRead: jest.fn(async () => undefined) };
    const adminScope = { resolveFromRequest: jest.fn(async () => TH_ACCESS) };
    const controller = new TransactionsController(
      service as never,
      adminActivity as never,
      adminScope as never,
    );
    return { controller, service, adminActivity, adminScope, record };
  }

  const PEOPLE = { subjectIds: [MEMBER] };

  it("reads the row in the admin's scope, asks who it names, then writes the entry, then answers", async () => {
    const { controller, service, adminActivity, record } = controllerWith(
      BANK_WITHDRAWAL,
      PEOPLE,
    );
    const answer = await controller.findOne(rowId(BANK_WITHDRAWAL), {
      user: ADMIN,
    } as never);
    expect(answer).toBe(record);
    expect(service.findOne).toHaveBeenCalledWith(
      rowId(BANK_WITHDRAWAL),
      TH_ACCESS,
    );
    expect(service.personalDataOfRecord).toHaveBeenCalledWith(record);
    expect(adminActivity.appendRead).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRead).toHaveBeenCalledWith({
      actor_id: ADMIN.sub,
      actor_label: ADMIN.email,
      action: DETAIL_ACTION,
      // #5536: the record it opened; the member stays a subject.
      entity_type: 'withdrawal',
      entity_id: rowId(BANK_WITHDRAWAL),
      summary: WITHDRAWAL_SUMMARY,
      metadata: {
        result_count: 1,
        query_kind: 'empty',
        query_len: 0,
        subject_ids: [MEMBER],
      },
    });
    expect(service.findOne.mock.invocationCallOrder[0]).toBeLessThan(
      service.personalDataOfRecord.mock.invocationCallOrder[0],
    );
    expect(
      service.personalDataOfRecord.mock.invocationCallOrder[0],
    ).toBeLessThan(adminActivity.appendRead.mock.invocationCallOrder[0]);
  });

  it('names the record by the id it is stored under, in whatever case the path sent it (#5536)', async () => {
    const { controller, service, adminActivity } = controllerWith(
      BANK_WITHDRAWAL,
      PEOPLE,
    );
    const asked = rowId(BANK_WITHDRAWAL).toUpperCase();
    await controller.findOne(asked, { user: ADMIN } as never);
    // The path's id is the one read; the entry names the record as stored.
    expect(service.findOne).toHaveBeenCalledWith(asked, TH_ACCESS);
    expect(adminActivity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'withdrawal',
        entity_id: rowId(BANK_WITHDRAWAL),
      }),
    );
  });

  it('a read that fails asks no one and writes no entry', async () => {
    const { controller, service, adminActivity } = controllerWith(
      BANK_WITHDRAWAL,
      PEOPLE,
    );
    const refused = new Error('This record is outside your assigned markets.');
    service.findOne.mockRejectedValueOnce(refused);
    await expect(
      controller.findOne(rowId(BANK_WITHDRAWAL), { user: ADMIN } as never),
    ).rejects.toBe(refused);
    expect(service.personalDataOfRecord).not.toHaveBeenCalled();
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('if who the row names cannot be read, the read fails and writes no entry', async () => {
    const { controller, service, adminActivity } = controllerWith(
      BANK_WITHDRAWAL,
      PEOPLE,
    );
    const down = new Error('usermycashbacks unavailable');
    service.personalDataOfRecord.mockRejectedValueOnce(down);
    await expect(
      controller.findOne(rowId(BANK_WITHDRAWAL), { user: ADMIN } as never),
    ).rejects.toBe(down);
    expect(adminActivity.appendRead).not.toHaveBeenCalled();
  });

  it('if the entry cannot be written, the read fails', async () => {
    const { controller, adminActivity } = controllerWith(
      BANK_WITHDRAWAL,
      PEOPLE,
    );
    const down = new Error('activity log unavailable');
    adminActivity.appendRead.mockRejectedValueOnce(down);
    await expect(
      controller.findOne(rowId(BANK_WITHDRAWAL), { user: ADMIN } as never),
    ).rejects.toBe(down);
  });

  it('a session with no admin identity cannot open a row that holds personal data, and still opens one that holds none', async () => {
    const anonymous = { user: { email: 'ops@gogocash.co' } };
    const personal = controllerWith(BANK_WITHDRAWAL, PEOPLE);
    await expect(
      personal.controller.findOne(rowId(BANK_WITHDRAWAL), anonymous as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(personal.adminActivity.appendRead).not.toHaveBeenCalled();
    const plain = controllerWith(BLANK_WITHDRAWAL, null);
    await expect(
      plain.controller.findOne(rowId(BLANK_WITHDRAWAL), anonymous as never),
    ).resolves.toBe(plain.record);
    expect(plain.adminActivity.appendRead).not.toHaveBeenCalled();
  });
});

describe('Who an opened transaction names, over stored rows (#5423)', () => {
  const open = async (row: Doc, world = harness()) => {
    const controller = new TransactionsController(
      world.service,
      world.adminActivity,
      { resolveFromRequest: async () => HQ_ACCESS } as never,
    );
    const answer = await controller.findOne(rowId(row), {
      user: ADMIN,
    } as never);
    return {
      answer,
      world,
      entries: world.activityModel.create.mock.calls.map(([doc]) => doc),
    };
  };

  it("reads the prefix as the list does, in any case and after spaces, and names the account's people", async () => {
    const { entries } = await open(SPACED_BUYER_ROW);
    expect(entries).toEqual([
      storedEntryFor('conversion', SPACED_BUYER_ROW, [ACCOUNT, OWNER]),
    ]);
  });

  it('a phone sub that names no stored account still writes the entry: the record it opened, naming no one (#5536)', async () => {
    const { entries } = await open(UNKNOWN_BUYER_ROW);
    expect(entries).toEqual([
      storedEntryFor('conversion', UNKNOWN_BUYER_ROW, []),
    ]);
    expect(JSON.stringify(entries)).not.toContain('0899999999');
  });

  it('a withdrawal with account details and no member still writes the entry: the record it opened, naming no one (#5536)', async () => {
    const row = withdrawal('d08', {
      user_id: undefined,
      account_name: ACCOUNT_NAME,
    });
    const { entries } = await open(row, harness([row]));
    expect(entries).toEqual([storedEntryFor('withdrawal', row, [])]);
    expect(JSON.stringify(entries)).not.toContain(ACCOUNT_NAME);
  });

  it('the access log keeps the record as the entity, and still drops a key it does not allow (#5536)', async () => {
    const world = harness();
    await world.adminActivity.appendRead({
      actor_id: ADMIN.sub,
      actor_label: ADMIN.email,
      action: DETAIL_ACTION,
      entity_type: 'conversion',
      entity_id: rowId(BUYER_ROW),
      summary: CONVERSION_SUMMARY,
      metadata: {
        result_count: 1,
        query_kind: 'empty',
        query_len: 0,
        subject_ids: [ACCOUNT, OWNER],
        // Not on the read log's allowlist: never stored.
        aff_sub1: SUB,
        phone: PHONE,
        record_id: rowId(BUYER_ROW),
      },
    });
    const stored = world.activityModel.create.mock.calls.map(([doc]) => doc);
    expect(stored).toEqual([
      storedEntryFor('conversion', BUYER_ROW, [ACCOUNT, OWNER]),
    ]);
    expect(JSON.stringify(stored)).not.toContain(PHONE);
  });

  it("looks the buyer up by the sub alone, as #5341 does, and a withdrawal's member by the row", async () => {
    const buyer = await open(BUYER_ROW);
    expect(buyer.world.accounts.find).toHaveBeenCalledTimes(1);
    expect(buyer.world.accounts.find.mock.calls[0][0]).toEqual({
      buyerId: { $in: [SUB] },
    });
    const bank = await open(BANK_WITHDRAWAL);
    expect(bank.world.accounts.find).not.toHaveBeenCalled();
    expect(bank.world.members.find).not.toHaveBeenCalled();
  });

  it("a row with no one's own data looks no one up", async () => {
    const { world, entries } = await open(MEMBER_ROW);
    expect(entries).toEqual([]);
    expect(world.accounts.find).not.toHaveBeenCalled();
    expect(world.members.find).not.toHaveBeenCalled();
  });

  it.each([
    ['an account name', { account_name: ACCOUNT_NAME }],
    ['an account number', { account_number: ACCOUNT_NUMBER }],
    ['a wallet address', { address: WALLET }],
    [
      'the account name a correction replaced',
      { payout_correction_previous_account_name: ACCOUNT_NAME },
    ],
    [
      'the account number a correction replaced',
      { payout_correction_previous_account_number: OLD_ACCOUNT_NUMBER },
    ],
  ])(
    'a withdrawal that keeps only %s writes the entry, naming the record and its member and never the value',
    async (_label, fields) => {
      const row = withdrawal('d09', fields);
      const { entries } = await open(row, harness([row]));
      expect(entries).toEqual([storedEntryFor('withdrawal', row, [MEMBER])]);
      const written = JSON.stringify(entries);
      for (const shown of Object.values(fields)) {
        expect(written).not.toContain(shown);
      }
    },
  );
});
