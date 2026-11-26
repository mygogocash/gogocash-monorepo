import {
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { CountriesService } from 'src/countries/countries.service';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';

import { AdminActivityService } from './activity/admin-activity.service';
import { AdminOfferReviewPort } from './admin-offer-review.port';
import {
  AdminOfferSavePort,
  type PartnerCurrencyAccept,
  type ProgrammeEdit,
} from './admin-offer-save.port';
import { AdminService } from './admin.service';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';

/**
 * #6402 Part 43: the offer save of `AdminService` on `AdminOfferSavePort`, in
 * CI. The service runs on a stub port that logs every call, in order, beside
 * the runs of the policy module, the audit appends and the image cleanup,
 * with every model a bare object (so a call that went past the port would
 * throw). Each case pins main's sequence: which port call carries which id
 * (the 24 lower-case hex characters, or the admin's text for the market
 * check) and which token (the run's inside it, `null` outside), the port's
 * null turned into main's 404, and every failure on its own stopping what
 * came after it. `admin-offer-save.recorded.mongo.spec.ts` pins the same
 * routes on a real replica set, byte for byte, but skips in CI.
 */
const ID = '6443fb000000000000000001';
const UPPER = ID.toUpperCase();
const OID = new Types.ObjectId(ID);
const ADMIN = {
  id: 'synthetic-admin-43',
  label: 'synthetic-admin-43@example.invalid',
};
const THAILAND: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

/** The run's session: an open transaction, so `mongoTokenFor` makes its token. */
const SESSION = { id: 'synthetic-run-session' };
Object.defineProperty(SESSION, 'transaction', {
  value: { isActive: true },
  enumerable: false,
});
const TX: TransactionToken = mongoTokenFor(SESSION as never);

/** A live, capped programme as the schema reads it back. */
function programme(overrides: Record<string, unknown> = {}) {
  return {
    _id: OID,
    offer_id: 7001,
    source: 'involve',
    offer_name: 'Synthetic Programme',
    offer_name_display: 'Synthetic Display',
    lookup_value: 'synthetic-programme',
    status: 'approved',
    disabled: false,
    cashback_allowed: true,
    extra_store: false,
    is_platform: false,
    currency: 'THB',
    countries_iso: ['TH'],
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
    max_cap: 100,
    upsize_max_cap: 20,
    tracking_link: 'https://involve.example.invalid/1',
    logo_desktop: 'https://media.example.invalid/brands/old.png',
    categories: 'Synthetic Category',
    partner_currency_held: { currency: 'VND', kept: 'THB', since: new Date(0) },
    ...overrides,
  };
}

/** A deep copy that keeps ObjectIds and dates as they are. */
function copy<T>(value: T): T {
  if (value instanceof Types.ObjectId || value instanceof Date) return value;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

type Method = keyof AdminOfferSavePort;
const METHODS: Method[] = [
  'programmeForMarkets',
  'programmeSource',
  'programmeCaps',
  'programmeUpsizeCap',
  'programmeToAccept',
  'programmeHistoryFields',
  'programmeShopNowFields',
  'programmeGoLiveFields',
  'programmeMemberRates',
  'programmeToEdit',
  'programmeInRun',
  'programmeCategories',
  'committedProgramme',
  'editProgramme',
  'acceptPartnerCurrency',
  'addOfferTermsVersion',
];

/** An argument as a log reads it: the run's token as `tx`, ids as text. */
function shown(value: unknown): string {
  if (value === TX) return 'tx';
  if (value === null) return 'null';
  if (value === undefined) return 'none';
  if (typeof value === 'string') return value;
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner instanceof Types.ObjectId ? inner.toHexString() : inner,
  );
}

function stubPort() {
  const log: string[] = [];
  const answers: Partial<Record<Method, unknown>> = {
    programmeForMarkets: programme(),
    programmeSource: { _id: OID, source: 'involve' },
    programmeCaps: { _id: OID, currency: 'THB', max_cap: 100 },
    programmeUpsizeCap: { _id: OID, upsize_max_cap: 20, currency: 'THB' },
    programmeToAccept: programme(),
    programmeHistoryFields: programme(),
    programmeShopNowFields: programme(),
    programmeGoLiveFields: programme(),
    programmeMemberRates: programme(),
    programmeToEdit: programme(),
    programmeInRun: programme(),
    programmeCategories: { _id: OID, categories: 'Synthetic Category' },
    committedProgramme: programme({ max_cap: 150 }),
    editProgramme: programme({ max_cap: 150 }),
    acceptPartnerCurrency: programme({
      currency: 'VND',
      cap_currency: 'USD',
      max_cap: 15,
      upsize_max_cap: 9,
      partner_currency_held: undefined,
    }),
    addOfferTermsVersion: undefined,
  };
  const fail: Partial<Record<Method, unknown>> = {};
  const calls: Partial<Record<Method, unknown[][]>> = {};
  const port = Object.fromEntries(
    METHODS.map((method) => [
      method,
      jest.fn(async (...args: unknown[]) => {
        (calls[method] ??= []).push(args);
        const head =
          method === 'editProgramme'
            ? [
                shown(args[0]),
                (args[1] as ProgrammeEdit).unsetPolicyCategory
                  ? 'unset'
                  : 'set',
                shown(args[2]),
              ]
            : method === 'acceptPartnerCurrency' ||
                method === 'addOfferTermsVersion'
              ? [shown(args[1])]
              : args.map(shown);
        log.push([method, ...head].join(' '));
        if (fail[method] !== undefined) throw fail[method];
        return copy(answers[method]);
      }),
    ]),
  ) as unknown as AdminOfferSavePort;
  return { port, log, answers, fail, calls };
}
type Stub = ReturnType<typeof stubPort>;

async function serviceOn(stub: Stub, world: 'legacy' | 'enforced') {
  const say = (line: string) => stub.log.push(line);
  const categoryIntegrity = {
    withNormalWrite: ({
      legacy,
      enforced,
    }: {
      legacy: () => Promise<unknown>;
      enforced: () => Promise<unknown>;
    }) => (world === 'enforced' ? enforced() : legacy()),
    withIntegrityMutationWithTx: async (
      fn: (tx: TransactionToken) => Promise<unknown>,
    ) => {
      say('run');
      return fn(TX);
    },
    withPolicyCategoryAssignmentWithTx: async (
      policyCategoryId: unknown,
      loader: (tx: TransactionToken) => Promise<unknown>,
      writer: (assignment: unknown, tx?: TransactionToken) => Promise<unknown>,
    ) => {
      say(`category run ${shown(policyCategoryId)}`);
      const raw = await loader(TX);
      return writer(
        policyCategoryId === ''
          ? { unset_policy_category_id: true, categories_normalized: raw }
          : {
              policy_category_id: policyCategoryId,
              categories_normalized: raw,
            },
        TX,
      );
    },
    policyCategoryAssignment: async (
      policyCategoryId: unknown,
      raw: unknown,
      tx: TransactionToken,
    ) => {
      say(`assignment ${shown(policyCategoryId)} ${shown(raw)} ${shown(tx)}`);
      return {
        policy_category_id: policyCategoryId,
        categories_normalized: raw,
      };
    },
    assertPolicyCategoryAssignmentReady: async () => undefined,
  };
  let committedOwner: (() => Promise<unknown>) | undefined;
  const policyMediaWrite = {
    executeWithTx: async (input: {
      commit: (assets: unknown, tx?: TransactionToken) => Promise<unknown>;
      readCommittedOwner: () => Promise<unknown>;
    }) => {
      say('media run');
      committedOwner = input.readCommittedOwner;
      return input.commit(
        { logo: { url: 'https://media.example.invalid/brands/new.png' } },
        mediaToken.current,
      );
    },
  };
  const mediaToken: { current: TransactionToken | undefined } = { current: TX };
  const policyMediaRegistry = {
    touchAttach: async (url: string, tx: TransactionToken) =>
      say(`touch ${url} ${shown(tx)}`),
  };
  const policyMediaCleanup = {
    journalLegacyReplacements: async (
      _input: unknown,
      tx: TransactionToken,
    ) => {
      say(`journal ${shown(tx)}`);
      return [];
    },
    processRequest: async () => {
      say('cleanup');
      return { deleted: 0, pending: 0 };
    },
  };
  const adminActivity = {
    append: async (entry: { action: string }) => say(`audit ${entry.action}`),
    appendRequired: async (entry: { action: string }, session: unknown) =>
      say(
        `audit in the run ${entry.action} ${session === SESSION ? 'session' : '?'}`,
      ),
  };
  const offerReview = {
    feeStructure: async () => {
      say('fee');
      return { system: 30 };
    },
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      AdminService,
      { provide: AdminOfferSavePort, useValue: stub.port },
      { provide: AdminOfferReviewPort, useValue: offerReview },
      { provide: CategoryIntegrityService, useValue: categoryIntegrity },
      { provide: PolicyMediaWriteService, useValue: policyMediaWrite },
      {
        provide: PolicyMediaAssetRegistryService,
        useValue: policyMediaRegistry,
      },
      { provide: PolicyMediaCleanupService, useValue: policyMediaCleanup },
      { provide: AdminActivityService, useValue: adminActivity },
      {
        provide: ProgrammeRulesService,
        useValue: { assertGoLiveAllowed: async () => say('rules') },
      },
      { provide: CountriesService, useValue: {} },
    ],
  })
    // Every other dependency, every model included, is a bare object: a
    // moved call that went to a model instead of the port would throw.
    .useMocker(() => ({}))
    .compile();
  return {
    service: moduleRef.get(AdminService),
    committedOwner: () => committedOwner,
    mediaToken,
  };
}

const failure = () => new Error('synthetic store failure');
const LOGO = {
  fieldname: 'logo_desktop',
  originalname: 'logo.png',
  mimetype: 'image/png',
  buffer: Buffer.from('synthetic'),
  size: 9,
} as Express.Multer.File;
const SWITCHES = [
  'PROGRAM_CAP_CURRENCY_GUARD_ENABLED',
  'MEMBER_RATE_CEILING_REFUSE_ENABLED',
  'PROGRAM_MANUAL_FEE_ENABLED',
  'ACCESSTRADE_TRACKING_HOSTS',
] as const;

describe('AdminService offer save on AdminOfferSavePort (#6402 Part 43)', () => {
  const saved = new Map<string, string | undefined>();
  beforeEach(() => {
    for (const key of SWITCHES) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  });
  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    jest.restoreAllMocks();
  });

  // ==========================================================================
  // The brand page's save, legacy world (no run)
  // ==========================================================================
  describe('updateOffer, legacy world', () => {
    it("reads the history's before, then the programme, writes it with no token, then the terms version with none, then the history row; every id lower-case hex", async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'legacy');
      await expect(
        service.updateOffer(UPPER, { max_cap: 150 }, HQ_ACCESS, ADMIN),
      ).resolves.toStrictEqual(programme({ max_cap: 150 }));
      expect(stub.log).toStrictEqual([
        `programmeHistoryFields ${ID} none`,
        `programmeToEdit ${ID}`,
        `editProgramme ${ID} set null`,
        'addOfferTermsVersion null',
        'audit offer.updated',
      ]);
      const edit = stub.calls.editProgramme![0][1] as ProgrammeEdit;
      expect(edit.set.max_cap).toBe(150);
      expect(edit.set.offer_name_display).toBe('Synthetic Display');
      expect(edit.unsetPolicyCategory).toBeUndefined();
      expect(stub.calls.addOfferTermsVersion![0][0]).toMatchObject({
        scope: 'offer',
        offer_ref: OID,
        before: { max_cap: 100 },
        after: { max_cap: 150 },
        actor_id: ADMIN.id,
      });
    });

    it('without an admin, reads no history before and writes no history row', async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'legacy');
      await service.updateOffer(ID, { max_cap: 150 }, HQ_ACCESS);
      expect(stub.log).toStrictEqual([
        `programmeToEdit ${ID}`,
        `editProgramme ${ID} set null`,
        'addOfferTermsVersion null',
      ]);
    });

    it('answers 404 and writes nothing when the programme to edit is gone', async () => {
      const stub = stubPort();
      stub.answers.programmeToEdit = null;
      const { service } = await serviceOn(stub, 'legacy');
      await expect(
        service.updateOffer(ID, { max_cap: 150 }, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(stub.log).toStrictEqual([`programmeToEdit ${ID}`]);
    });

    it('logs a terms version the store refuses outside a run, and the save stands', async () => {
      const stub = stubPort();
      stub.fail.addOfferTermsVersion = Object.assign(new Error('refused'), {
        name: 'MongoServerError',
      });
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const { service } = await serviceOn(stub, 'legacy');
      await expect(
        service.updateOffer(ID, { max_cap: 150 }, HQ_ACCESS, ADMIN),
      ).resolves.toStrictEqual(programme({ max_cap: 150 }));
      expect(error).toHaveBeenCalledWith(
        `brand_terms_version_not_recorded offer=${ID} reason=MongoServerError`,
      );
      expect(stub.log[stub.log.length - 1]).toBe('audit offer.updated');
    });

    it.each([
      ['programmeHistoryFields', 0],
      ['programmeToEdit', 1],
      ['editProgramme', 2],
    ] as const)(
      'a failed %s rejects the save as the 500 it was, and nothing after it runs',
      async (method, at) => {
        const stub = stubPort();
        stub.fail[method] = failure();
        const { service } = await serviceOn(stub, 'legacy');
        await expect(
          service.updateOffer(ID, { max_cap: 150 }, HQ_ACCESS, ADMIN),
        ).rejects.toStrictEqual(
          new InternalServerErrorException(
            'Brand update failed: synthetic store failure',
          ),
        );
        expect(stub.log).toHaveLength(at + 1);
      },
    );
  });

  // ==========================================================================
  // The checks before the write
  // ==========================================================================
  describe("updateOffer's checks", () => {
    it("reads a country admin's programme by the id as the admin sent it, and refuses one outside its markets before anything else", async () => {
      const stub = stubPort();
      stub.answers.programmeForMarkets = programme({ countries_iso: ['VN'] });
      const { service } = await serviceOn(stub, 'legacy');
      await expect(
        service.updateOffer(UPPER, { max_cap: 150 }, THAILAND, ADMIN),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(stub.log).toStrictEqual([`programmeForMarkets ${UPPER}`]);
    });

    it("answers a country admin's missing programme 404 before anything else", async () => {
      const stub = stubPort();
      stub.answers.programmeForMarkets = null;
      const { service } = await serviceOn(stub, 'legacy');
      const error = await service
        .updateOffer(ID, { max_cap: 150 }, THAILAND, ADMIN)
        .catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(404);
      expect(stub.log).toStrictEqual([`programmeForMarkets ${ID}`]);
    });

    it.each([
      ['another partner refuses it', 'involve', true],
      ['an AccessTrade programme takes it', 'accesstrade', false],
    ])(
      'reads the source for an AccessTrade link: %s',
      async (_case, source, refused) => {
        process.env.ACCESSTRADE_TRACKING_HOSTS = 'atrack.example.invalid';
        const stub = stubPort();
        stub.answers.programmeSource = { _id: OID, source };
        const { service } = await serviceOn(stub, 'legacy');
        const answer = service.updateOffer(
          ID,
          { tracking_link: 'https://atrack.example.invalid/one' },
          HQ_ACCESS,
        );
        if (refused) {
          await expect(answer).rejects.toBeDefined();
          expect(stub.log).toStrictEqual([`programmeSource ${ID}`]);
        } else {
          await answer;
          expect(stub.log[0]).toBe(`programmeSource ${ID}`);
          expect(stub.log).toContain(`editProgramme ${ID} set null`);
        }
      },
    );

    it("reads the caps' currency only while the guard is on, and refuses a new cap in another currency before the write", async () => {
      process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
      const stub = stubPort();
      stub.answers.programmeCaps = {
        _id: OID,
        currency: 'USD',
        cap_currency: 'THB',
        max_cap: 100,
      };
      const { service } = await serviceOn(stub, 'legacy');
      await expect(
        service.updateOffer(ID, { max_cap: 150 }, HQ_ACCESS),
      ).rejects.toBeDefined();
      expect(stub.log).toStrictEqual([`programmeCaps ${ID}`]);
    });

    it("reads the caps' currency, while the guard is on, for an upsize cap sent alone", async () => {
      process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'legacy');
      await service.updateOffer(
        ID,
        { upsize_max_cap: 10, upsize_max_cap_currency: 'THB' },
        HQ_ACCESS,
      );
      expect(stub.log.slice(0, 3)).toStrictEqual([
        `programmeUpsizeCap ${ID}`,
        `programmeCaps ${ID}`,
        `programmeToEdit ${ID}`,
      ]);
    });

    it("reads no caps' currency, with the guard on, for a save that sends neither cap", async () => {
      process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'legacy');
      await service.updateOffer(ID, { offer_name_display: 'X' }, HQ_ACCESS);
      expect(stub.log[0]).toBe(`programmeToEdit ${ID}`);
      expect(stub.log.some((line) => line.startsWith('programmeCaps'))).toBe(
        false,
      );
    });

    it('reads no fee and no member rates, with the refusal on, for a save that sends no member rate', async () => {
      process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = '1';
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'legacy');
      await service.updateOffer(
        ID,
        { offer_name_display: 'X' },
        HQ_ACCESS,
        ADMIN,
      );
      expect(stub.log).not.toContain('fee');
      expect(
        stub.log.some((line) => line.startsWith('programmeMemberRates')),
      ).toBe(false);
      expect(stub.log[1]).toBe(`programmeToEdit ${ID}`);
    });

    it('reads the upsize cap for a sent currency, and takes a missing programme to the write', async () => {
      const stub = stubPort();
      stub.answers.programmeUpsizeCap = null;
      const { service } = await serviceOn(stub, 'legacy');
      await service.updateOffer(
        ID,
        { upsize_max_cap: 10, upsize_max_cap_currency: 'THB' },
        HQ_ACCESS,
      );
      expect(stub.log[0]).toBe(`programmeUpsizeCap ${ID}`);
      expect(stub.log).toContain(`editProgramme ${ID} set null`);
    });

    it('reads the go-live fields for a sent cashback answer, and answers 404 for a missing programme before the write', async () => {
      const stub = stubPort();
      stub.answers.programmeGoLiveFields = null;
      const { service } = await serviceOn(stub, 'legacy');
      await expect(
        service.updateOffer(ID, { cashback_allowed: false }, HQ_ACCESS, ADMIN),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(stub.log).toStrictEqual([`programmeGoLiveFields ${ID}`]);
    });

    it('reads the member rates for the ceiling, after the fee, and refuses a raise above it before the write', async () => {
      process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = '1';
      const stub = stubPort();
      stub.answers.programmeMemberRates = programme({ commission_store: 1 });
      const { service } = await serviceOn(stub, 'legacy');
      await expect(
        service.updateOffer(ID, { commission_store: 4.99 }, HQ_ACCESS, ADMIN),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(stub.log).toStrictEqual(['fee', `programmeMemberRates ${ID}`]);
    });

    it('takes a programme the ceiling cannot read to the write', async () => {
      process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = '1';
      const stub = stubPort();
      stub.answers.programmeMemberRates = null;
      const { service } = await serviceOn(stub, 'legacy');
      await service.updateOffer(ID, { commission_store: 4.99 }, HQ_ACCESS);
      expect(stub.log.slice(0, 3)).toStrictEqual([
        'fee',
        `programmeMemberRates ${ID}`,
        `programmeToEdit ${ID}`,
      ]);
    });

    it('reads the Shop now fields for a sent page, and answers 404 for a missing programme before the write', async () => {
      const stub = stubPort();
      stub.answers.programmeShopNowFields = null;
      const { service } = await serviceOn(stub, 'legacy');
      await expect(
        service.updateOffer(ID, { shop_now_url: '' }, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(stub.log).toStrictEqual([`programmeShopNowFields ${ID}`]);
    });
  });

  // ==========================================================================
  // An id that cannot be one: the service refuses it before any port call
  // ==========================================================================
  describe('an id that cannot be a programme id', () => {
    const BAD = 'not-an-id';
    const refusedBeforeAnyRead = async (
      stub: Stub,
      answer: Promise<unknown>,
      log: string[] = [],
    ) => {
      const error = await answer.catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(400);
      expect((error as HttpException).message).toBe(
        'The id you provided is not valid.',
      );
      expect(stub.log).toStrictEqual(log);
    };

    it.each([
      ['legacy', undefined],
      ['legacy', ADMIN],
      ['enforced', undefined],
      ['enforced', ADMIN],
    ] as const)(
      'the %s save (admin %s) answers 400 before any port call',
      async (world, actor) => {
        const stub = stubPort();
        const { service } = await serviceOn(stub, world);
        await refusedBeforeAnyRead(
          stub,
          service.updateOffer(
            BAD,
            { offer_name_display: 'X' },
            HQ_ACCESS,
            actor,
          ),
        );
      },
    );

    it.each([
      [
        'the AccessTrade link check',
        { tracking_link: 'https://atrack.example.invalid/one' },
        { ACCESSTRADE_TRACKING_HOSTS: 'atrack.example.invalid' },
      ],
      [
        "the caps' currency check",
        { max_cap: 150 },
        { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' },
      ],
      [
        'the upsize cap currency check',
        { upsize_max_cap: 10, upsize_max_cap_currency: 'THB' },
        {},
      ],
      ['the cashback answer check', { cashback_allowed: false }, {}],
      ['the Shop now page check', { shop_now_url: '' }, {}],
    ] as const)(
      '%s answers 400 before any port call',
      async (_check, body, env) => {
        for (const [key, value] of Object.entries(env)) {
          process.env[key] = value;
        }
        const stub = stubPort();
        const { service } = await serviceOn(stub, 'enforced');
        await refusedBeforeAnyRead(
          stub,
          service.updateOffer(BAD, body, HQ_ACCESS, ADMIN),
        );
      },
    );

    it("the member-rate ceiling check answers 400 after the fee, before the programme's rates", async () => {
      process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = '1';
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'enforced');
      await refusedBeforeAnyRead(
        stub,
        service.updateOffer(BAD, { commission_store: 4.99 }, HQ_ACCESS, ADMIN),
        ['fee'],
      );
    });

    it('the partner currency accept answers 400 before any port call', async () => {
      process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'enforced');
      await refusedBeforeAnyRead(
        stub,
        service.acceptOfferPartnerCurrency(
          BAD,
          { currency: 'vnd', max_cap: 15, upsize_max_cap: 9 },
          HQ_ACCESS,
          ADMIN,
        ),
      );
    });
  });

  // ==========================================================================
  // The brand page's save, enforced world (one run)
  // ==========================================================================
  describe('updateOffer, enforced world', () => {
    it("the plain branch: the programme read outside, then in one run the history's before, the write, the terms version and the history row, each with the run's token", async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'enforced');
      await expect(
        service.updateOffer(ID, { max_cap: 150 }, HQ_ACCESS, ADMIN),
      ).resolves.toStrictEqual(programme({ max_cap: 150 }));
      expect(stub.log).toStrictEqual([
        `programmeToEdit ${ID}`,
        'run',
        `programmeHistoryFields ${ID} tx`,
        `editProgramme ${ID} set tx`,
        'addOfferTermsVersion tx',
        'audit in the run offer.updated session',
      ]);
    });

    it('the category branch: the raw category read in the run, and an assignment that clears the category removes it', async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'enforced');
      await service.updateOffer(
        ID,
        { policy_category_id: '', max_cap: 150 },
        HQ_ACCESS,
        ADMIN,
      );
      expect(stub.log).toStrictEqual([
        `programmeToEdit ${ID}`,
        'category run ',
        `programmeCategories ${ID} tx`,
        `programmeHistoryFields ${ID} tx`,
        `editProgramme ${ID} unset tx`,
        'addOfferTermsVersion tx',
        'audit in the run offer.updated session',
      ]);
      const edit = stub.calls.editProgramme![0][1] as ProgrammeEdit;
      expect(edit.set.categories_normalized).toBe('Synthetic Category');
      expect('unset_policy_category_id' in edit.set).toBe(false);
    });

    it('the category branch answers 404 for a programme gone from the run', async () => {
      const stub = stubPort();
      stub.answers.programmeCategories = null;
      const { service } = await serviceOn(stub, 'enforced');
      await expect(
        service.updateOffer(ID, { policy_category_id: 'custom' }, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(stub.log[stub.log.length - 1]).toBe(
        `programmeCategories ${ID} tx`,
      );
    });

    it("the image branch: the category, the programme read in the run, the touch, the history's before, the write, the journal, the terms version and the history row, then the cleanup; the committed owner read from the primary", async () => {
      const stub = stubPort();
      const { service, committedOwner } = await serviceOn(stub, 'enforced');
      await service.updateOffer(
        ID,
        { logo_desktop: LOGO, policy_category_id: 'custom', max_cap: 150 },
        HQ_ACCESS,
        ADMIN,
      );
      expect(stub.log).toStrictEqual([
        `programmeToEdit ${ID}`,
        'media run',
        `programmeCategories ${ID} tx`,
        'assignment custom Synthetic Category tx',
        `programmeInRun ${ID} tx`,
        'touch https://media.example.invalid/brands/new.png tx',
        `programmeHistoryFields ${ID} tx`,
        `editProgramme ${ID} set tx`,
        'journal tx',
        'addOfferTermsVersion tx',
        'audit in the run offer.updated session',
        'cleanup',
      ]);
      await expect(committedOwner()!()).resolves.toStrictEqual(
        programme({ max_cap: 150 }),
      );
      expect(stub.log[stub.log.length - 1]).toBe(`committedProgramme ${ID}`);
    });

    it('the image branch refuses, before any read in the run, a commit handed no token', async () => {
      const stub = stubPort();
      const { service, mediaToken } = await serviceOn(stub, 'enforced');
      mediaToken.current = undefined;
      await expect(
        service.updateOffer(ID, { logo_desktop: LOGO }, HQ_ACCESS),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(stub.log).toStrictEqual([`programmeToEdit ${ID}`, 'media run']);
    });

    it('the image branch answers 404 for a programme gone from the run', async () => {
      const stub = stubPort();
      stub.answers.programmeInRun = null;
      const { service } = await serviceOn(stub, 'enforced');
      await expect(
        service.updateOffer(ID, { logo_desktop: LOGO }, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(stub.log[stub.log.length - 1]).toBe(`programmeInRun ${ID} tx`);
    });

    it.each([
      ['programmeHistoryFields', 2],
      ['editProgramme', 3],
      ['addOfferTermsVersion', 4],
    ] as const)(
      'a failed %s in the run rejects the save as the 500 it was, and nothing after it runs',
      async (method, at) => {
        const stub = stubPort();
        stub.fail[method] = failure();
        const { service } = await serviceOn(stub, 'enforced');
        await expect(
          service.updateOffer(ID, { max_cap: 150 }, HQ_ACCESS, ADMIN),
        ).rejects.toStrictEqual(
          new InternalServerErrorException(
            'Brand update failed: synthetic store failure',
          ),
        );
        expect(stub.log).toHaveLength(at + 1);
      },
    );

    it("answers a duplicate key that ended the run as the 500 that names the port's error", async () => {
      const stub = stubPort();
      stub.fail.editProgramme = new DuplicateKeyError(undefined, {
        cause: Object.assign(new Error('E11000 duplicate key error'), {
          code: 11000,
        }),
      });
      const { service } = await serviceOn(stub, 'enforced');
      await expect(
        service.updateOffer(ID, { max_cap: 150 }, HQ_ACCESS, ADMIN),
      ).rejects.toStrictEqual(
        new InternalServerErrorException(
          'Brand update failed: A unique key refused the write, so the transaction is over.',
        ),
      );
      expect(stub.log[stub.log.length - 1]).toBe(`editProgramme ${ID} set tx`);
    });
  });

  // ==========================================================================
  // The one-step accept of a partner currency
  // ==========================================================================
  describe('acceptOfferPartnerCurrency', () => {
    const BODY = { currency: 'vnd', max_cap: 15, upsize_max_cap: 9 };

    beforeEach(() => {
      process.env.PROGRAM_CAP_CURRENCY_GUARD_ENABLED = '1';
    });

    it.each([
      [
        'legacy',
        [
          `programmeToAccept ${ID}`,
          'acceptPartnerCurrency null',
          'addOfferTermsVersion null',
          'audit offer.partner_currency.accepted',
        ],
      ],
      [
        'enforced',
        [
          `programmeToAccept ${ID}`,
          'run',
          'acceptPartnerCurrency tx',
          'addOfferTermsVersion tx',
          'audit in the run offer.partner_currency.accepted session',
        ],
      ],
    ] as const)(
      'in the %s world: reads the programme, then writes the accept, its terms version and its entry',
      async (world, log) => {
        const stub = stubPort();
        const { service } = await serviceOn(stub, world);
        await expect(
          service.acceptOfferPartnerCurrency(UPPER, BODY, HQ_ACCESS, ADMIN),
        ).resolves.toMatchObject({ currency: 'VND', max_cap: 15 });
        expect(stub.log).toStrictEqual(log);
        const accept = stub.calls
          .acceptPartnerCurrency![0][0] as PartnerCurrencyAccept;
        expect(accept).toStrictEqual({
          programId: ID,
          storedCurrency: 'THB',
          storedCaps: { max_cap: 100, upsize_max_cap: 20 },
          held: expect.objectContaining({ currency: 'VND', kept: 'THB' }),
          write: expect.objectContaining({ currency: 'VND', max_cap: 15 }),
        });
      },
    );

    it('answers 404 for a missing programme before anything else', async () => {
      const stub = stubPort();
      stub.answers.programmeToAccept = null;
      const { service } = await serviceOn(stub, 'enforced');
      await expect(
        service.acceptOfferPartnerCurrency(ID, BODY, HQ_ACCESS, ADMIN),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(stub.log).toStrictEqual([`programmeToAccept ${ID}`]);
    });

    it.each([
      ['programmeToAccept', 0, failure()],
      ['acceptPartnerCurrency', 2, failure()],
      [
        'acceptPartnerCurrency',
        2,
        new ConflictException({ code: 'PARTNER_CURRENCY_NOT_HELD' }),
      ],
      ['addOfferTermsVersion', 3, failure()],
    ] as const)(
      'a failed %s rejects the accept with its own error, and nothing after it runs',
      async (method, at, error) => {
        const stub = stubPort();
        stub.fail[method] = error;
        const { service } = await serviceOn(stub, 'enforced');
        await expect(
          service.acceptOfferPartnerCurrency(ID, BODY, HQ_ACCESS, ADMIN),
        ).rejects.toBe(error);
        expect(stub.log).toHaveLength(at + 1);
      },
    );

    it("hands the in-run activity row the run's own session", async () => {
      const stub = stubPort();
      const { service } = await serviceOn(stub, 'enforced');
      await service.acceptOfferPartnerCurrency(ID, BODY, HQ_ACCESS, ADMIN);
      expect(mongoSessionOf(TX)).toBe(SESSION);
      expect(stub.log[stub.log.length - 1]).toBe(
        'audit in the run offer.partner_currency.accepted session',
      );
    });
  });
});
