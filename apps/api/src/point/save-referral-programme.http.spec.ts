import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoReferralProgrammeAdapter } from './referral-programme.mongo.adapter';
import { ReferralProgrammeService } from './referral-programme.service';
import { isInsideBonusPeriod } from './referral-bonus-launch';
import { TasksService } from './tasksService';

/**
 * #5239: the admin Referral programme save, over HTTP through the real global
 * pipe and filter, into the real ReferralProgrammeService over an in-memory
 * settings record. The special bonus period's four fields were refused by the
 * pipe ("should not exist"), and a rules form opened before a pause could
 * release it.
 *
 * The record refuses an update that names one path in both $set and $unset,
 * as Mongo does (code 40). A fake that applied both in turn would agree with
 * a write that fails in production.
 *
 * Every write of the record goes through `updateOne` here, the payouts hold's
 * `findOneAndUpdate` included (#3960 F1), so one hook can hold any save's
 * write; it answers the record as it was just before that write.
 */

type Doc = Record<string, unknown>;
type Update = { $set?: Doc; $unset?: Doc };

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = () => done();
  });
  return { promise, resolve };
}

function programmeStore(initial: Doc | null) {
  const state: { doc: Doc | null } = { doc: initial ? { ...initial } : null };
  const updateOne = jest.fn(
    async (_filter: Doc, update: Update, _options?: Doc) => {
      const conflict = Object.keys(update.$set ?? {}).find(
        (field) => field in (update.$unset ?? {}),
      );
      if (conflict) {
        throw Object.assign(
          new Error(
            `Updating the path '${conflict}' would create a conflict at '${conflict}'`,
          ),
          { code: 40 },
        );
      }
      // #5263: a write that names a version matches only that version.
      const wanted = _filter.updatedAt;
      const stored = state.doc?.updatedAt;
      if (
        wanted instanceof Date &&
        !(stored instanceof Date && stored.getTime() === wanted.getTime())
      ) {
        return { acknowledged: true, matchedCount: 0, before: null };
      }
      const before = state.doc ? { ...state.doc } : null;
      const next: Doc = { ...(state.doc ?? {}), ...(update.$set ?? {}) };
      for (const field of Object.keys(update.$unset ?? {})) delete next[field];
      // Mongoose timestamps: a write moves updatedAt, on a record that has one.
      if (stored instanceof Date)
        next.updatedAt = new Date(stored.getTime() + 1000);
      state.doc = next;
      return { acknowledged: true, matchedCount: before ? 1 : 0, before };
    },
  );
  /** `returnDocument: 'before'`: the record as the write found it. */
  const findOneAndUpdate = jest.fn(
    (filter: Doc, update: Update, options?: Doc) => ({
      lean: async () =>
        ((await updateOne(filter, update, options)) as { before: Doc | null })
          .before,
    }),
  );
  const model = {
    findOne: jest.fn(() => ({
      lean: async () => (state.doc ? { ...state.doc } : null),
    })),
    updateOne,
    findOneAndUpdate,
    db: {
      startSession: async () => ({
        withTransaction: async (work: () => Promise<unknown>) => {
          await work();
        },
        endSession: async () => undefined,
      }),
    },
  };
  return { model, state, updateOne, findOneAndUpdate };
}

const feeRateModel = {
  findOne: jest.fn(() => ({
    select: () => ({ lean: async () => ({ referral_bonus_percent: 10 }) }),
    lean: async () => ({ referral_bonus_percent: 10 }),
  })),
};

type Arranged = {
  service: ReferralProgrammeService;
  store: ReturnType<typeof programmeStore>;
  audit: { appendRequired: jest.Mock };
};
let current: Arranged;

function arrange(stored: Doc | null = null): Arranged {
  const store = programmeStore(stored);
  const audit = {
    appendRequired: jest.fn(
      async (_event: Record<string, unknown>, _session?: unknown) => undefined,
    ),
  };
  current = {
    service: new ReferralProgrammeService(
      new MongoReferralProgrammeAdapter(
        feeRateModel as never,
        store.model as never,
      ),
      new MongoTransactionAdapter(store.model.db as never),
      audit as never,
    ),
    store,
    audit,
  };
  return current;
}

const ACTOR_LABEL = 'ops@gogocash.co';

const PERIOD = {
  bonus_period_starts_at: '2026-11-01',
  bonus_period_ends_at: '2026-11-30T16:59:59.999Z',
  bonus_period_max_conversions: 25,
  bonus_period_max_cap: 200.5,
};

const STORED_PERIOD = {
  // 00:00 Bangkok time on 1 Nov: what a date-only 2026-11-01 saves (#5239).
  bonus_period_starts_at: new Date('2026-10-31T17:00:00.000Z'),
  bonus_period_ends_at: new Date('2026-11-30T16:59:59.999Z'),
  bonus_period_max_conversions: 25,
  bonus_period_max_cap: 200.5,
};

const STARTS_WORDS =
  'bonus_period_starts_at must be a date like 2026-11-01, or null to clear it';
const ENDS_WORDS =
  'bonus_period_ends_at must be a date like 2026-11-30, or null to clear it';
const CONVERSIONS_WORDS =
  'bonus_period_max_conversions must be a whole number of 0 or more (0 means no limit), or null';
const CONVERSIONS_CEILING_WORDS =
  'bonus_period_max_conversions cannot be more than 1000';
const CAP_WORDS =
  'bonus_period_max_cap must be an amount of 0 or more (0 means no ceiling), or null';
const CAP_DECIMALS_WORDS =
  'bonus_period_max_cap can have at most 2 decimal places';
const CAP_NEGATIVE_WORDS =
  'bonus_period_max_cap cannot be negative. Use 0 for no ceiling.';
const CAP_CEILING_WORDS = 'bonus_period_max_cap cannot be more than 100000000';
const HOLD_WORDS =
  'Nothing was saved. Pausing or resuming payouts must be saved on its own, without other changes. Reload the page and try again.';
const NOT_SAVED = 'The special bonus period was not saved.';

/** What the classic Inviter reward form sent on every save before #5239. */
const STALE_RULES_FORM = {
  inviter_reward_percent: 12,
  inviter_max_cap: 0,
  inviter_max_conversions: 10,
  friend_purchase_window_days: 90,
  referral_bonus_enabled: false,
  referral_bonus_paused: false,
};

describe('PATCH /point/admin-referral-programme through the real pipe (#5239)', () => {
  let app: INestApplication;
  const passThrough = { canActivate: () => true };
  const signedInSuperadmin = {
    canActivate: (context: ExecutionContext) => {
      context.switchToHttp().getRequest<{ user?: unknown }>().user = {
        sub: 'admin-1',
        username: ACTOR_LABEL,
        role: 'superadmin',
      };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PointController],
      providers: [
        { provide: PointService, useValue: {} },
        { provide: TasksService, useValue: {} },
        { provide: QuestMediaQaService, useValue: {} },
        { provide: QuestTaskCatalogService, useValue: {} },
        { provide: QuestRevisionService, useValue: {} },
        {
          provide: ReferralProgrammeService,
          // Each test arranges its own record; the controller reaches it here.
          useValue: {
            save: (dto: never, actor: never) =>
              current.service.save(dto, actor),
            getForAdmin: () => current.service.getForAdmin(),
          },
        },
        // #5301: the save needs the admin's scope and refuses without one.
        // This admin is head office; the country refusal is pinned in
        // referral-programme.global-write.http.spec.ts.
        {
          provide: AdminScopeService,
          useValue: { resolveFromRequest: async () => HQ_ACCESS },
        },
      ],
    })
      // Nest instantiates every guard the controller references.
      .overrideGuard(AuthAdminGuard)
      .useValue(signedInSuperadmin)
      .overrideGuard(RolesGuard)
      .useValue(passThrough)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(passThrough)
      .overrideGuard(RateLimitGuard)
      .useValue(passThrough)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(passThrough)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  const patch = (body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .patch('/point/admin-referral-programme')
      .send(body);

  const get = () =>
    request(app.getHttpServer()).get('/point/admin-referral-programme');

  describe('the special bonus period', () => {
    it('given all four period fields > then it saves them and answers the period back', async () => {
      const { store } = arrange();

      const response = await patch(PERIOD);

      expect(response.status).toBe(200);
      expect(store.state.doc).toMatchObject(STORED_PERIOD);
      expect(response.body.reward).toMatchObject({
        bonus_period_starts_at: '2026-11-01T00:00:00.000+07:00',
        bonus_period_ends_at: '2026-11-30T23:59:59.999+07:00',
        bonus_period_max_conversions: 25,
        bonus_period_max_cap: 200.5,
      });
    });

    it.each<[string, unknown, unknown]>([
      [
        'bonus_period_starts_at',
        '2026-11-15',
        new Date('2026-11-14T17:00:00.000Z'),
      ],
      [
        'bonus_period_ends_at',
        '2026-12-31T16:59:59.999+00:00',
        new Date('2026-12-31T16:59:59.999Z'),
      ],
      // Zero is "no limit" to the engine, and the classic Unlimited button sends it.
      ['bonus_period_max_conversions', 0, 0],
      // Zero is "no ceiling" while the period runs.
      ['bonus_period_max_cap', 0, 0],
    ])(
      'given only %s > then it saves that field and keeps the stored other three',
      async (field, sent, stored) => {
        const { store } = arrange({ ...STORED_PERIOD });

        const response = await patch({ [field]: sent });

        expect(response.status).toBe(200);
        expect(store.state.doc).toEqual({
          ...STORED_PERIOD,
          [field]: stored,
          updated_by: ACTOR_LABEL,
        });
      },
    );

    it.each<[string, Record<string, unknown>, string]>([
      [
        'a number for a date',
        { bonus_period_starts_at: 20261101 },
        STARTS_WORDS,
      ],
      [
        'a day that does not exist',
        { bonus_period_starts_at: '2026-02-30' },
        STARTS_WORDS,
      ],
      [
        'words for a date',
        { bonus_period_ends_at: 'end of the month' },
        ENDS_WORDS,
      ],
      [
        'a time with no zone',
        { bonus_period_ends_at: '2026-11-30T23:59' },
        ENDS_WORDS,
      ],
      ['an empty date', { bonus_period_ends_at: '' }, ENDS_WORDS],
      [
        'a fractional count',
        { bonus_period_max_conversions: 2.5 },
        CONVERSIONS_WORDS,
      ],
      [
        'a negative count',
        { bonus_period_max_conversions: -1 },
        CONVERSIONS_WORDS,
      ],
      [
        'a count as text',
        { bonus_period_max_conversions: '25' },
        CONVERSIONS_WORDS,
      ],
      [
        'a count over the ceiling',
        { bonus_period_max_conversions: 1001 },
        CONVERSIONS_CEILING_WORDS,
      ],
      ['a negative cap', { bonus_period_max_cap: -1 }, CAP_NEGATIVE_WORDS],
      [
        'a cap with 3 decimals',
        { bonus_period_max_cap: 50.555 },
        CAP_DECIMALS_WORDS,
      ],
      [
        'a cap in exponent notation past 2 decimals',
        { bonus_period_max_cap: 1e-7 },
        CAP_DECIMALS_WORDS,
      ],
      ['a cap as text', { bonus_period_max_cap: '200' }, CAP_WORDS],
      [
        'a cap over the ceiling',
        { bonus_period_max_cap: 100000000.5 },
        CAP_CEILING_WORDS,
      ],
    ])(
      'given %s > then it answers 400 in the field words and writes nothing',
      async (_case, body, words) => {
        const { store, audit } = arrange({ ...STORED_PERIOD });

        const response = await patch(body);

        expect(response.status).toBe(400);
        expect(response.body.message).toContain(words);
        expect(store.updateOne).not.toHaveBeenCalled();
        expect(audit.appendRequired).not.toHaveBeenCalled();
      },
    );

    it('given an end before the start > then it answers 400 with the reason and writes nothing', async () => {
      const { store } = arrange();

      const response = await patch({
        ...PERIOD,
        bonus_period_starts_at: '2026-12-01',
        bonus_period_ends_at: '2026-11-01',
      });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe(
        `${NOT_SAVED} The period cannot end before it starts.`,
      );
      expect(store.updateOne).not.toHaveBeenCalled();
    });

    it('given a new end before the stored start > then it judges it against the stored start', async () => {
      const { store } = arrange({ ...STORED_PERIOD });

      const response = await patch({ bonus_period_ends_at: '2026-10-15' });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe(
        `${NOT_SAVED} The period cannot end before it starts.`,
      );
      expect(store.state.doc).toEqual(STORED_PERIOD);
    });

    it('given one date alone with nothing stored > then it refuses half a period', async () => {
      arrange();

      const response = await patch({ bonus_period_starts_at: '2026-11-01' });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe(
        `${NOT_SAVED} A special bonus period needs both dates. One on its own does nothing at all.`,
      );
    });

    it('PIN: given a save without the period fields > then the stored period stays as it was', async () => {
      const { store } = arrange({ ...STORED_PERIOD });

      const response = await patch({ inviter_max_cap: 50 });

      expect(response.status).toBe(200);
      expect(store.state.doc).toMatchObject({
        ...STORED_PERIOD,
        inviter_max_cap: 50,
      });
    });

    it('given null for all four > then it clears the stored period', async () => {
      const { store } = arrange({ ...STORED_PERIOD });

      const response = await patch({
        bonus_period_starts_at: null,
        bonus_period_ends_at: null,
        bonus_period_max_conversions: null,
        bonus_period_max_cap: null,
      });

      expect(response.status).toBe(200);
      expect(store.state.doc).toEqual({ updated_by: ACTOR_LABEL });
      expect(response.body.reward).toMatchObject({
        bonus_period_starts_at: null,
        bonus_period_ends_at: null,
        bonus_period_max_conversions: null,
        bonus_period_max_cap: null,
      });
    });

    it('given a new period > then the admin activity record names each field, from and to', async () => {
      const { audit } = arrange();

      const response = await patch(PERIOD);

      expect(response.status).toBe(200);
      expect(audit.appendRequired).toHaveBeenCalledTimes(1);
      const [event] = audit.appendRequired.mock.calls[0] as [
        {
          action: string;
          actor_id: string;
          metadata: { changes: unknown[] };
        },
      ];
      expect(event).toMatchObject({
        action: 'referral_programme.updated',
        actor_id: 'admin-1',
      });
      expect(event.metadata.changes).toEqual([
        {
          field: 'bonus_period_starts_at',
          from: null,
          to: '2026-11-01T00:00:00.000+07:00',
        },
        {
          field: 'bonus_period_ends_at',
          from: null,
          to: '2026-11-30T23:59:59.999+07:00',
        },
        { field: 'bonus_period_max_conversions', from: null, to: 25 },
        { field: 'bonus_period_max_cap', from: null, to: 200.5 },
      ]);
    });
  });

  describe('a period covers whole Bangkok days (#5239 slice 2)', () => {
    const NOVEMBER = {
      bonus_period_starts_at: '2026-11-01',
      bonus_period_ends_at: '2026-11-30',
    };
    const MID_NOVEMBER = '2026-11-15T12:00:00+07:00';

    /*
     * The engine's own answer for a friend who joined at `joined` and a
     * purchase approved at `approved`, from the settings the save left: the
     * hook hands rewardSettings() to isInsideBonusPeriod as they are.
     */
    const counts = async (joined: string, approved: string) => {
      const settings = await current.service.rewardSettings();
      return isInsideBonusPeriod({
        friendJoinedAt: new Date(joined),
        approvedAt: new Date(approved),
        period: {
          startsAt: settings.bonus_period_starts_at,
          endsAt: settings.bonus_period_ends_at,
        },
      });
    };

    it('given 1 to 30 Nov > then a friend who joins and buys at 00:00:00 Bangkok time on 1 Nov counts', async () => {
      arrange();
      expect((await patch(NOVEMBER)).status).toBe(200);

      expect(
        await counts('2026-11-01T00:00:00+07:00', '2026-11-01T00:00:00+07:00'),
      ).toBe(true);
      expect(await counts('2026-11-01T00:00:00+07:00', MID_NOVEMBER)).toBe(
        true,
      );
    });

    it('PIN: given 1 to 30 Nov > then 23:59:59 Bangkok time on 31 Oct does not count', async () => {
      arrange();
      expect((await patch(NOVEMBER)).status).toBe(200);

      expect(await counts('2026-10-31T23:59:59+07:00', MID_NOVEMBER)).toBe(
        false,
      );
      expect(
        await counts('2026-10-31T23:59:59+07:00', '2026-10-31T23:59:59+07:00'),
      ).toBe(false);
    });

    it('given 1 to 30 Nov > then a purchase approved at 23:59:59 Bangkok time on 30 Nov counts', async () => {
      arrange();
      expect((await patch(NOVEMBER)).status).toBe(200);

      expect(await counts(MID_NOVEMBER, '2026-11-30T23:59:59+07:00')).toBe(
        true,
      );
      expect(await counts(MID_NOVEMBER, '2026-11-30T23:59:59.999+07:00')).toBe(
        true,
      );
      expect(
        await counts('2026-11-30T23:59:59+07:00', '2026-11-30T23:59:59+07:00'),
      ).toBe(true);
    });

    it('PIN: given 1 to 30 Nov > then 00:00:00 Bangkok time on 1 Dec does not count', async () => {
      arrange();
      expect((await patch(NOVEMBER)).status).toBe(200);

      expect(await counts(MID_NOVEMBER, '2026-12-01T00:00:00+07:00')).toBe(
        false,
      );
    });

    it('given the same start and end day > then that whole Bangkok day counts, and only that day', async () => {
      arrange();
      expect(
        (
          await patch({
            bonus_period_starts_at: '2026-11-15',
            bonus_period_ends_at: '2026-11-15',
          })
        ).status,
      ).toBe(200);

      expect(
        await counts('2026-11-15T00:00:00+07:00', '2026-11-15T00:00:00+07:00'),
      ).toBe(true);
      expect(
        await counts(
          '2026-11-15T00:00:00+07:00',
          '2026-11-15T23:59:59.999+07:00',
        ),
      ).toBe(true);
      expect(
        await counts(
          '2026-11-14T23:59:59.999+07:00',
          '2026-11-15T12:00:00+07:00',
        ),
      ).toBe(false);
      expect(
        await counts('2026-11-15T12:00:00+07:00', '2026-11-16T00:00:00+07:00'),
      ).toBe(false);
    });

    it('PIN: given dates with their zone > then each is kept as that exact instant', async () => {
      const { store } = arrange();
      expect(
        (
          await patch({
            bonus_period_starts_at: '2026-11-01T09:30:00+07:00',
            bonus_period_ends_at: '2026-11-30T18:00:00+07:00',
          })
        ).status,
      ).toBe(200);

      expect(store.state.doc).toMatchObject({
        bonus_period_starts_at: new Date('2026-11-01T02:30:00.000Z'),
        bonus_period_ends_at: new Date('2026-11-30T11:00:00.000Z'),
      });
      expect(await counts('2026-11-01T09:29:59.999+07:00', MID_NOVEMBER)).toBe(
        false,
      );
      expect(await counts('2026-11-01T09:30:00+07:00', MID_NOVEMBER)).toBe(
        true,
      );
      expect(await counts(MID_NOVEMBER, '2026-11-30T18:00:00+07:00')).toBe(
        true,
      );
      expect(await counts(MID_NOVEMBER, '2026-11-30T18:00:00.001+07:00')).toBe(
        false,
      );
    });

    it('given a date-only period saved > then a GET answers the days the admin typed, in Bangkok time', async () => {
      arrange();
      expect((await patch(NOVEMBER)).status).toBe(200);

      const response = await get();

      expect(response.status).toBe(200);
      expect(response.body.reward).toMatchObject({
        bonus_period_starts_at: '2026-11-01T00:00:00.000+07:00',
        bonus_period_ends_at: '2026-11-30T23:59:59.999+07:00',
      });
    });

    it('PIN: given an end day before the start day > then it is still refused in the slice 1 words', async () => {
      const { store } = arrange();

      const response = await patch({
        bonus_period_starts_at: '2026-11-02',
        bonus_period_ends_at: '2026-11-01',
      });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe(
        `${NOT_SAVED} The period cannot end before it starts.`,
      );
      expect(store.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('the payouts hold', () => {
    it('given a rules form opened before payouts were put on hold > then its save cannot release the hold', async () => {
      const { store, audit } = arrange({
        referral_bonus_paused: true,
        inviter_reward_percent: 10,
      });

      const response = await patch(STALE_RULES_FORM);

      expect(response.status).toBe(400);
      expect(response.body.message).toBe(HOLD_WORDS);
      expect(store.state.doc).toEqual({
        referral_bonus_paused: true,
        inviter_reward_percent: 10,
      });
      expect(store.updateOne).not.toHaveBeenCalled();
      expect(audit.appendRequired).not.toHaveBeenCalled();
    });

    it.each<[string, Record<string, unknown>]>([
      ['a rule', { referral_bonus_paused: true, inviter_max_cap: 5 }],
      [
        'the card wording',
        {
          referral_bonus_paused: false,
          cash_tag_en: 'Always earning',
          cash_tag_th: 'ได้ตลอด',
        },
      ],
      [
        'a cleared period field',
        { referral_bonus_paused: true, bonus_period_max_cap: null },
      ],
    ])(
      'given the hold with %s > then nothing is saved',
      async (_case, body) => {
        const { store } = arrange({ referral_bonus_paused: false });

        const response = await patch(body);

        expect(response.status).toBe(400);
        expect(response.body.message).toBe(HOLD_WORDS);
        expect(store.updateOne).not.toHaveBeenCalled();
      },
    );

    it.each<[boolean, boolean]>([
      [false, true],
      [true, false],
    ])(
      'PIN: given the hold alone (stored %s) > then it saves %s',
      async (before, after) => {
        const { store } = arrange({ referral_bonus_paused: before });

        const response = await patch({ referral_bonus_paused: after });

        expect(response.status).toBe(200);
        expect(store.state.doc).toMatchObject({ referral_bonus_paused: after });
        expect(response.body.reward.referral_bonus_paused).toBe(after);
      },
    );

    it('PIN: given a rules save without the hold > then a stored hold stays on', async () => {
      const { store } = arrange({ referral_bonus_paused: true });
      const { referral_bonus_paused: _omitted, ...rules } = STALE_RULES_FORM;

      const response = await patch(rules);

      expect(response.status).toBe(200);
      expect(store.state.doc).toMatchObject({
        referral_bonus_paused: true,
        inviter_reward_percent: 12,
      });
    });
  });

  /*
   * #3960 item 3: page 44's "Pause payouts" reason, through the real pipe. The
   * field is optional, so the classic and redesign pages, which send the hold
   * alone, save exactly as before.
   */
  describe('the payouts hold reason (#3960)', () => {
    const REASON_NEEDS_HOLD =
      'Nothing was saved. A reason is saved only with Pause payouts or Resume payouts.';

    it('given Pause with a reason > then it saves the hold and its row carries the reason', async () => {
      const { store, audit } = arrange({ referral_bonus_paused: false });

      const response = await patch({
        referral_bonus_paused: true,
        hold_reason: 'Partner payout file late',
      });

      expect(response.status).toBe(200);
      expect(response.body.reward.referral_bonus_paused).toBe(true);
      // Only the hold is stored, never the reason.
      expect(store.state.doc).toEqual({
        referral_bonus_paused: true,
        updated_by: ACTOR_LABEL,
      });
      expect(audit.appendRequired).toHaveBeenCalledTimes(1);
      expect(audit.appendRequired.mock.calls[0][0]).toMatchObject({
        action: 'referral_programme.updated',
        metadata: {
          changes: [
            { field: 'referral_bonus_paused', from: false, to: true },
            {
              field: 'hold_reason',
              from: null,
              to: 'Partner payout file late',
            },
          ],
        },
      });
    });

    it('PIN: given the hold alone, as both pages send it today > then it saves with the row it writes today', async () => {
      const { store, audit } = arrange({ referral_bonus_paused: true });

      const response = await patch({ referral_bonus_paused: false });

      expect(response.status).toBe(200);
      expect(store.state.doc).toMatchObject({ referral_bonus_paused: false });
      expect(audit.appendRequired.mock.calls[0][0].metadata).toEqual({
        changes: [{ field: 'referral_bonus_paused', from: true, to: false }],
      });
    });

    /*
     * Review F4: "characters" are Unicode code points, counted before the
     * trim. An emoji is one; a variation selector is one more.
     */
    it.each<[string, string]>([
      ['500 letters', 'r'.repeat(500)],
      ['500 emoji (1000 UTF-16 units)', '\u{1F600}'.repeat(500)],
      ['250 letter + variation selector pairs', 'a\uFE0F'.repeat(250)],
      ['500 Thai characters', 'ก'.repeat(500)],
    ])(
      'given a reason of %s > then it saves and records it',
      async (_label, reason) => {
        const { audit } = arrange({ referral_bonus_paused: false });

        const response = await patch({
          referral_bonus_paused: true,
          hold_reason: reason,
        });

        expect(response.status).toBe(200);
        expect(
          audit.appendRequired.mock.calls[0][0].metadata.changes,
        ).toContainEqual({ field: 'hold_reason', from: null, to: reason });
      },
    );

    const TOO_LONG =
      'hold_reason must be shorter than or equal to 500 characters';
    const NOT_TEXT = 'hold_reason must be a string';
    const BAD_CHARACTER =
      'hold_reason cannot contain control characters, line or paragraph separators, text direction characters or tag characters';

    it.each<[string, unknown, string]>([
      ['501 letters', 'r'.repeat(501), TOO_LONG],
      ['501 emoji', '\u{1F600}'.repeat(501), TOO_LONG],
      [
        '251 letter + variation selector pairs (502 characters)',
        'a\uFE0F'.repeat(251),
        TOO_LONG,
      ],
      [
        '500 letters padded to 503 with spaces',
        ` ${'r'.repeat(500)}  `,
        TOO_LONG,
      ],
      ['a number', 7, NOT_TEXT],
      ['a list', ['late'], NOT_TEXT],
      ['an object', { text: 'late' }, NOT_TEXT],
      ['true', true, NOT_TEXT],
      ['a NUL', 'late\u0000', BAD_CHARACTER],
      ['a line feed', 'late\nnext', BAD_CHARACTER],
      ['a carriage return', 'late\rnext', BAD_CHARACTER],
      ['a tab', 'late\tnext', BAD_CHARACTER],
      ['DEL', 'late\u007f', BAD_CHARACTER],
      ['a C1 control', 'late\u0085next', BAD_CHARACTER],
      ['a right-to-left override', 'late \u202Eevil', BAD_CHARACTER],
      ['a left-to-right embedding', '\u202Alate', BAD_CHARACTER],
      ['a first strong isolate', 'late \u2068x', BAD_CHARACTER],
      ['a pop directional isolate', 'late \u2069', BAD_CHARACTER],
      // Round 2 delta N1: the rest of the line breaks and direction marks,
      // and invisible tag characters.
      ['a line separator (U+2028)', 'late\u2028next', BAD_CHARACTER],
      ['a paragraph separator (U+2029)', 'late\u2029next', BAD_CHARACTER],
      ['a left-to-right mark (U+200E)', 'late\u200E', BAD_CHARACTER],
      ['a right-to-left mark (U+200F)', 'late\u200F', BAD_CHARACTER],
      ['an Arabic letter mark (U+061C)', 'late\u061C', BAD_CHARACTER],
      ['the first tag character (U+E0000)', 'late\u{E0000}', BAD_CHARACTER],
      ['a tag letter (U+E0049)', 'late\u{E0049}\u{E0047}', BAD_CHARACTER],
      ['the cancel tag (U+E007F)', 'late\u{E007F}', BAD_CHARACTER],
    ])(
      'given a reason that is %s > then the pipe answers 400 in exactly its words and nothing is saved',
      async (_label, reason, words) => {
        const { store, audit } = arrange({ referral_bonus_paused: false });

        const response = await patch({
          referral_bonus_paused: true,
          hold_reason: reason,
        });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe(words);
        expect(store.updateOne).not.toHaveBeenCalled();
        expect(store.findOneAndUpdate).not.toHaveBeenCalled();
        expect(audit.appendRequired).not.toHaveBeenCalled();
      },
    );

    /*
     * Round 2 delta N1 and N5: the character rule never refuses text a
     * member's name or an admin's note can hold.
     */
    it.each<[string, string]>([
      [
        'Thai with its combining marks and the arrow',
        'พาร์ทเนอร์ส่งไฟล์ช้า → ตรวจสอบ',
      ],
      ['an emoji', 'late \u{1F600}'],
      ['a ZWJ family emoji', 'late \u{1F468}\u200D\u{1F469}\u200D\u{1F467}'],
      ['an emoji with a skin tone', 'ok \u{1F44D}\u{1F3FD}'],
      ['a flag', 'TH \u{1F1F9}\u{1F1ED}'],
      ['precomposed Vietnamese', 'Tạm dừng chi trả'.normalize('NFC')],
      ['decomposed Vietnamese', 'Tạm dừng chi trả'.normalize('NFD')],
      ['a zero-width non-joiner inside a word', 'late\u200Cr'],
    ])(
      'PIN: given a reason with %s > then it saves exactly as sent',
      async (_label, reason) => {
        const { audit } = arrange({ referral_bonus_paused: false });

        const response = await patch({
          referral_bonus_paused: true,
          hold_reason: reason,
        });

        expect(response.status).toBe(200);
        expect(
          audit.appendRequired.mock.calls[0][0].metadata.changes,
        ).toContainEqual({ field: 'hold_reason', from: null, to: reason });
      },
    );

    it("N1: given a reason made only of zero-width and invisible characters beside Pause > then it is no reason and the row is exactly today's", async () => {
      const { store, audit } = arrange({ referral_bonus_paused: false });

      const response = await patch({
        referral_bonus_paused: true,
        hold_reason: ' \u200B\u200C\u200D\u2060\uFEFF\u00AD ',
      });

      expect(response.status).toBe(200);
      expect(store.state.doc).toMatchObject({ referral_bonus_paused: true });
      expect(audit.appendRequired.mock.calls[0][0]).toMatchObject({
        summary: 'Referral programme: referral_bonus_paused false → true',
        metadata: {
          changes: [{ field: 'referral_bonus_paused', from: false, to: true }],
        },
      });
    });

    it('F2: given Pause with a reason while payouts are already paused > then it answers 200 and records a reason-only row', async () => {
      const { store, audit } = arrange({ referral_bonus_paused: true });

      const response = await patch({
        referral_bonus_paused: true,
        hold_reason: 'Fraud ring found',
      });

      expect(response.status).toBe(200);
      expect(store.state.doc).toMatchObject({ referral_bonus_paused: true });
      expect(audit.appendRequired).toHaveBeenCalledTimes(1);
      expect(audit.appendRequired.mock.calls[0][0]).toMatchObject({
        summary:
          'Referral programme: referral_bonus_paused stays true; hold_reason (see changes)',
        metadata: {
          changes: [
            { field: 'hold_reason', from: null, to: 'Fraud ring found' },
          ],
        },
      });
    });

    it.each<[string, Record<string, unknown>, Doc]>([
      ['an empty reason alone', { hold_reason: '' }, {}],
      ['a blank reason alone', { hold_reason: '   ' }, {}],
      [
        'an invisible reason alone (round 2 delta N1)',
        { hold_reason: '\u200B\u2060' },
        {},
      ],
      [
        'a blank reason with a rules save',
        { hold_reason: ' ', inviter_max_conversions: 12 },
        { inviter_max_conversions: 12 },
      ],
    ])(
      'F6: given %s > then a blank reason counts as none and is not refused',
      async (_label, body, saved) => {
        const { store, audit } = arrange(null);

        const response = await patch(body);

        expect(response.status).toBe(200);
        expect(store.state.doc).toEqual({ ...saved, updated_by: ACTOR_LABEL });
        for (const [event] of audit.appendRequired.mock.calls as [
          { metadata: { changes: { field: string }[] } },
        ][]) {
          expect(
            event.metadata.changes.some((c) => c.field === 'hold_reason'),
          ).toBe(false);
        }
      },
    );

    it('given a reason without Pause or Resume > then it answers 400 in the service words and nothing is saved', async () => {
      const { store, audit } = arrange({ referral_bonus_paused: true });

      const response = await patch({ hold_reason: 'Partner payout file late' });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe(REASON_NEEDS_HOLD);
      expect(store.updateOne).not.toHaveBeenCalled();
      expect(audit.appendRequired).not.toHaveBeenCalled();
    });

    it('given the hold, a reason and a rule > then it is refused as a hold not saved alone', async () => {
      const { store } = arrange({ referral_bonus_paused: false });

      const response = await patch({
        referral_bonus_paused: true,
        hold_reason: 'Partner payout file late',
        inviter_max_cap: 5,
      });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe(HOLD_WORDS);
      expect(store.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('the wording page', () => {
    // The wording page sends the eight copy boxes and no period field at all.
    const WORDING = {
      cash_tag_en: 'Always earning',
      cash_tag_th: 'ได้ตลอด',
      cash_lead_en: "of your friend's cashback",
      cash_lead_th: 'ของเงินคืนที่เพื่อนได้รับ',
      cash_body_en: "Earn {percent} of your friend's cashback",
      cash_body_th: 'รับ {percent} ของเงินคืนที่เพื่อนได้รับ',
      cash_fine_en: 'Up to {limit} for each friend',
      cash_fine_th: 'สูงสุด {limit} ต่อเพื่อน',
    };

    it('given the eight copy boxes and no period field > then the wording is saved and the stored period stays as it was', async () => {
      const { store } = arrange({ ...STORED_PERIOD });

      const response = await patch(WORDING);

      expect(response.status).toBe(200);
      expect(store.state.doc).toMatchObject({ ...STORED_PERIOD, ...WORDING });
    });
  });

  describe('a rules save that read the record before a pause (review L2)', () => {
    it.each<[string, Record<string, unknown>]>([
      ['a rules body', { inviter_reward_percent: 12 }],
      [
        'a rules body that sends the hold as null',
        { inviter_reward_percent: 12, referral_bonus_paused: null },
      ],
    ])(
      'given %s read while payouts ran > then a pause committed before its write is not released',
      async (_case, rules) => {
        const { store } = arrange({
          referral_bonus_paused: false,
          inviter_reward_percent: 10,
        });
        const applyWrite = store.updateOne.getMockImplementation() as (
          filter: Doc,
          update: Update,
          options?: Doc,
        ) => Promise<{
          acknowledged: boolean;
          matchedCount: number;
          before: Doc | null;
        }>;
        const reached = deferred();
        const released = deferred();
        store.updateOne.mockImplementationOnce(
          async (filter, update, options) => {
            reached.resolve();
            await released.promise;
            return applyWrite(filter, update, options);
          },
        );

        const rulesSave = current.service.save(rules as never, ACTOR_LABEL);
        await Promise.race([reached.promise, rulesSave]);
        await current.service.save(
          { referral_bonus_paused: true } as never,
          ACTOR_LABEL,
        );
        released.resolve();
        await rulesSave;

        expect(store.state.doc).toMatchObject({
          referral_bonus_paused: true,
          inviter_reward_percent: 12,
        });
      },
    );
  });

  describe('the payouts hold sent as null (review L4)', () => {
    it('given a null hold with another setting > then the setting saves and the stored hold stays on', async () => {
      const { store } = arrange({ referral_bonus_paused: true });

      const response = await patch({
        referral_bonus_paused: null,
        inviter_max_cap: 5,
      });

      expect(response.status).toBe(200);
      expect(store.state.doc).toMatchObject({
        referral_bonus_paused: true,
        inviter_max_cap: 5,
      });
    });
  });

  describe('a save writes only the fields it carries (#5239 slice 2, review round 2)', () => {
    /*
     * Holds the NEXT write of the record until `release` is called, the way a
     * save that has finished its reads waits on the database. Another save can
     * read and commit in between, as two operators can.
     */
    function holdNextWrite(store: Arranged['store']) {
      const applyWrite = store.updateOne.getMockImplementation() as (
        filter: Doc,
        update: Update,
        options?: Doc,
      ) => Promise<{
        acknowledged: boolean;
        matchedCount: number;
        before: Doc | null;
      }>;
      const reached = deferred();
      const released = deferred();
      store.updateOne.mockImplementationOnce(
        async (filter, update, options) => {
          reached.resolve();
          await released.promise;
          return applyWrite(filter, update, options);
        },
      );
      return { reached: reached.promise, release: released.resolve };
    }

    it('given a Pause that read the rules before a rules save committed > then its write does not restore the old rules', async () => {
      const { store, audit } = arrange({
        referral_bonus_paused: false,
        inviter_reward_percent: 10,
        inviter_max_cap: 0,
      });
      const held = holdNextWrite(store);

      const pause = current.service.save(
        { referral_bonus_paused: true } as never,
        ACTOR_LABEL,
      );
      await Promise.race([held.reached, pause]);
      await current.service.save(
        { inviter_reward_percent: 12, inviter_max_cap: 50 } as never,
        ACTOR_LABEL,
      );
      held.release();
      await pause;

      // The trail still lists only what each save moved.
      const [pauseEvent] = audit.appendRequired.mock.calls[1] as [
        { metadata: { changes: unknown[] } },
      ];
      expect(pauseEvent.metadata.changes).toEqual([
        { field: 'referral_bonus_paused', from: false, to: true },
      ]);
      expect(store.state.doc).toMatchObject({
        referral_bonus_paused: true,
        inviter_reward_percent: 12,
        inviter_max_cap: 50,
      });
    });

    it('given a rules save that read a period before a Clear committed > then its write does not bring the period back', async () => {
      const { store } = arrange({
        ...STORED_PERIOD,
        inviter_reward_percent: 10,
      });
      const held = holdNextWrite(store);

      const rules = current.service.save(
        { inviter_reward_percent: 12 } as never,
        ACTOR_LABEL,
      );
      await Promise.race([held.reached, rules]);
      await current.service.save(
        {
          bonus_period_starts_at: null,
          bonus_period_ends_at: null,
          bonus_period_max_conversions: null,
          bonus_period_max_cap: null,
        } as never,
        ACTOR_LABEL,
      );
      held.release();
      await rules;

      expect(store.state.doc).toEqual({
        inviter_reward_percent: 12,
        updated_by: ACTOR_LABEL,
      });
    });

    it('given a wording save that read the bonus switched off before it was switched on > then its write leaves it on', async () => {
      const { store } = arrange({ referral_bonus_enabled: false });
      const held = holdNextWrite(store);

      const wording = current.service.save(
        { cash_tag_en: 'Always earning', cash_tag_th: 'ได้ตลอด' } as never,
        ACTOR_LABEL,
      );
      await Promise.race([held.reached, wording]);
      await current.service.save(
        { referral_bonus_enabled: true } as never,
        ACTOR_LABEL,
      );
      held.release();
      await wording;

      const written = store.updateOne.mock.calls[0]?.[1] as Update | undefined;
      expect(written?.$set?.referral_bonus_enabled).toBeUndefined();
      expect(store.state.doc).toMatchObject({
        referral_bonus_enabled: true,
        cash_tag_en: 'Always earning',
      });
    });

    it('given a rules save through the API > then the write names only that rule and who saved it', async () => {
      const { store } = arrange({
        referral_bonus_enabled: true,
        inviter_bonus_started_at: new Date('2026-09-22T14:27:00.000Z'),
        inviter_max_cap: 0,
      });

      const response = await patch({ inviter_max_cap: 5 });

      expect(response.status).toBe(200);
      expect(store.updateOne).toHaveBeenCalledTimes(1);
      expect(store.updateOne.mock.calls[0]?.[1]).toEqual({
        $set: { inviter_max_cap: 5, updated_by: ACTOR_LABEL },
      });
    });

    describe('the period dates are one unit (review L1)', () => {
      it("given one save sends only a new start and another only a new end, interleaved > then the stored pair is the held save's complete pair", async () => {
        const { store } = arrange({ ...STORED_PERIOD });
        const held = holdNextWrite(store);

        const startSave = current.service.save(
          { bonus_period_starts_at: '2026-11-05' } as never,
          ACTOR_LABEL,
        );
        await Promise.race([held.reached, startSave]);
        await current.service.save(
          { bonus_period_ends_at: '2026-11-20' } as never,
          ACTOR_LABEL,
        );
        held.release();
        await startSave;

        // The start save's own pair: 5 Nov from its write, and the end it read.
        expect(store.state.doc).toMatchObject({
          bonus_period_starts_at: new Date('2026-11-04T17:00:00.000Z'),
          bonus_period_ends_at: new Date('2026-11-30T16:59:59.999Z'),
        });
      });

      it("given the same two saves the other way round > then the stored pair is the held save's complete pair", async () => {
        const { store } = arrange({ ...STORED_PERIOD });
        const held = holdNextWrite(store);

        const endSave = current.service.save(
          { bonus_period_ends_at: '2026-11-20' } as never,
          ACTOR_LABEL,
        );
        await Promise.race([held.reached, endSave]);
        await current.service.save(
          { bonus_period_starts_at: '2026-11-05' } as never,
          ACTOR_LABEL,
        );
        held.release();
        await endSave;

        // The end save's own pair: the start it read, and 20 Nov from its write.
        expect(store.state.doc).toMatchObject({
          bonus_period_starts_at: new Date('2026-10-31T17:00:00.000Z'),
          bonus_period_ends_at: new Date('2026-11-20T16:59:59.999Z'),
        });
      });

      it("given a held start of 25 Nov and an end of 10 Nov that commits first > then the stored pair is the start save's valid pair, never 25 Nov to 10 Nov (#5256)", async () => {
        const { store } = arrange({ ...STORED_PERIOD });
        const held = holdNextWrite(store);

        const startSave = current.service.save(
          { bonus_period_starts_at: '2026-11-25' } as never,
          ACTOR_LABEL,
        );
        await Promise.race([held.reached, startSave]);
        await current.service.save(
          { bonus_period_ends_at: '2026-11-10' } as never,
          ACTOR_LABEL,
        );
        held.release();
        await startSave;

        // 25 Nov to 30 Nov. The 10 Nov end is undone: the slow save wrote back
        // the end it read, which the audit row does not list. A save that sends its version is refused instead (#5263).
        expect(store.state.doc).toMatchObject({
          bonus_period_starts_at: new Date('2026-11-24T17:00:00.000Z'),
          bonus_period_ends_at: new Date('2026-11-30T16:59:59.999Z'),
        });
      });

      it('given a held clear of the start on a record with no period, and a full pair that commits first > then neither date is left stored, never an end with no start (#5256)', async () => {
        const { store } = arrange({ inviter_max_cap: 5 });
        const held = holdNextWrite(store);

        const clearSave = current.service.save(
          { bonus_period_starts_at: null } as never,
          ACTOR_LABEL,
        );
        await Promise.race([held.reached, clearSave]);
        await current.service.save(
          {
            bonus_period_starts_at: '2026-11-25',
            bonus_period_ends_at: '2026-11-30',
          } as never,
          ACTOR_LABEL,
        );
        held.release();
        await clearSave;

        // The clear carried a date and read none stored, so it unsets both:
        // one consistent state. Unsetting only the one it sent would leave the
        // end of the pair that committed first, which is half a period.
        expect(store.state.doc).not.toHaveProperty('bonus_period_starts_at');
        expect(store.state.doc).not.toHaveProperty('bonus_period_ends_at');
      });
    });

    describe('a save with no period field is never refused by the stored period (review B)', () => {
      it.each<[string, Doc]>([
        [
          'an inverted period',
          {
            ...STORED_PERIOD,
            bonus_period_starts_at: new Date('2026-12-01T00:00:00.000Z'),
            bonus_period_ends_at: new Date('2026-11-15T00:00:00.000Z'),
          },
        ],
        [
          'a half period',
          { bonus_period_starts_at: new Date('2026-11-01T00:00:00.000Z') },
        ],
      ])(
        'given %s stored > then a Pause saved alone is saved, and so is a rules save with no period field',
        async (_case, stored) => {
          const { store } = arrange(stored);

          const pause = await patch({ referral_bonus_paused: true });
          expect(pause.status).toBe(200);
          expect(store.state.doc).toMatchObject({
            referral_bonus_paused: true,
          });

          const rules = await patch({ inviter_max_cap: 5 });
          expect(rules.status).toBe(200);
          expect(store.state.doc).toMatchObject({ inviter_max_cap: 5 });
        },
      );

      it('PIN: given a save that carries a period field > then the stored period is still judged', async () => {
        const { store } = arrange({
          ...STORED_PERIOD,
          bonus_period_starts_at: new Date('2026-12-01T00:00:00.000Z'),
          bonus_period_ends_at: new Date('2026-11-15T00:00:00.000Z'),
        });

        const response = await patch({ bonus_period_max_cap: 10 });

        expect(response.status).toBe(400);
        expect(response.body.message).toBe(
          `${NOT_SAVED} The period cannot end before it starts.`,
        );
        expect(store.updateOne).not.toHaveBeenCalled();
      });
    });

    describe('a save made against an older version (#5263)', () => {
      const STORED_AT = new Date('2026-11-10T12:00:00.000Z');
      const STORED_AT_ISO = '2026-11-10T12:00:00.000Z';
      const STALE_AT_ISO = '2026-11-01T00:00:00.000Z';
      const CHANGED = {
        statusCode: 409,
        code: 'REFERRAL_PROGRAMME_CHANGED',
        message: 'This was changed since you opened it. Reload and try again.',
      };
      const record = (extra: Doc = {}): Doc => ({
        updatedAt: STORED_AT,
        referral_bonus_paused: false,
        inviter_max_cap: 40,
        ...extra,
      });

      it('given a stored record > then the read answers its updated_at as an ISO string', async () => {
        arrange(record());

        const response = await get();

        expect(response.status).toBe(200);
        expect(response.body.updated_at).toBe(STORED_AT_ISO);
      });

      it('given nothing stored yet > then the read answers updated_at null', async () => {
        arrange(null);

        const response = await get();

        expect(response.status).toBe(200);
        expect(response.body.updated_at).toBeNull();
      });

      it('given a rules save with a stale version > then it answers 409 REFERRAL_PROGRAMME_CHANGED and writes nothing', async () => {
        const { store, audit } = arrange(record());

        const response = await patch({
          inviter_max_cap: 50,
          expected_updated_at: STALE_AT_ISO,
        });

        expect(response.status).toBe(409);
        expect(response.body).toMatchObject(CHANGED);
        expect(store.state.doc).toEqual(record());
        expect(audit.appendRequired).not.toHaveBeenCalled();
      });

      it('given a Pause with a stale version > then it answers 409, is not refused as a mixed save, and writes nothing', async () => {
        const { store, audit } = arrange(record());

        const response = await patch({
          referral_bonus_paused: true,
          expected_updated_at: STALE_AT_ISO,
        });

        expect(response.status).toBe(409);
        expect(response.body).toMatchObject(CHANGED);
        expect(store.state.doc).toEqual(record());
        expect(audit.appendRequired).not.toHaveBeenCalled();
      });

      it.each<[string, boolean]>([
        ['Pause', true],
        ['Resume', false],
      ])(
        'given a %s with the current version > then it saves and the answer carries the next version',
        async (_name, to) => {
          const { store, audit } = arrange(
            record({ referral_bonus_paused: !to }),
          );

          const response = await patch({
            referral_bonus_paused: to,
            expected_updated_at: STORED_AT_ISO,
          });

          expect(response.status).toBe(200);
          expect(store.state.doc).toMatchObject({ referral_bonus_paused: to });
          expect(audit.appendRequired).toHaveBeenCalledTimes(1);
          expect(response.body.updated_at).toBe('2026-11-10T12:00:01.000Z');
        },
      );

      it('given a rules save with the current version > then it lands, and the same version a second time is refused', async () => {
        const { store } = arrange(record());

        const first = await patch({
          inviter_max_cap: 50,
          expected_updated_at: STORED_AT_ISO,
        });
        const second = await patch({
          inviter_max_cap: 60,
          expected_updated_at: STORED_AT_ISO,
        });

        expect(first.status).toBe(200);
        expect(second.status).toBe(409);
        expect(second.body).toMatchObject(CHANGED);
        expect(store.state.doc).toMatchObject({ inviter_max_cap: 50 });
      });

      it('given a save that read, then another save committed before its write > then the write is refused, not merely the read', async () => {
        const { store, audit } = arrange(record());
        const held = holdNextWrite(store);

        const stale = current.service.save(
          {
            referral_bonus_paused: true,
            expected_updated_at: STORED_AT_ISO,
          } as never,
          ACTOR_LABEL,
        );
        const outcome = stale.then(
          () => 'saved',
          (error: unknown) => error,
        );
        await Promise.race([held.reached, stale]);
        // The other admin's save carries no version, so it commits first.
        await current.service.save(
          { inviter_max_cap: 50 } as never,
          ACTOR_LABEL,
        );
        held.release();

        expect(await outcome).toMatchObject({ status: 409 });
        expect(store.state.doc).toMatchObject({
          referral_bonus_paused: false,
          inviter_max_cap: 50,
        });
        expect(audit.appendRequired).toHaveBeenCalledTimes(1);
      });

      it.each<[string, Doc]>([
        ['left out', {}],
        ['null', { expected_updated_at: null }],
      ])(
        'given a save whose version is %s > then it stays last write wins',
        async (_name, version) => {
          const { store } = arrange(record());

          const response = await patch({ inviter_max_cap: 50, ...version });
          const pause = await patch({
            referral_bonus_paused: true,
            ...version,
          });

          expect(response.status).toBe(200);
          expect(pause.status).toBe(200);
          expect(store.state.doc).toMatchObject({
            inviter_max_cap: 50,
            referral_bonus_paused: true,
          });
        },
      );

      it('given a version and nothing stored > then it answers 409 and creates no record', async () => {
        const { store } = arrange(null);

        const response = await patch({
          inviter_max_cap: 50,
          expected_updated_at: STORED_AT_ISO,
        });

        expect(response.status).toBe(409);
        expect(store.state.doc).toBeNull();
        expect(store.updateOne.mock.calls[0]?.[2]).toMatchObject({
          upsert: false,
        });
      });

      it.each<[string, unknown]>([
        ['a day only', '2026-11-10'],
        ['words', 'yesterday'],
        ['an offset form', '2026-11-10T19:00:00.000+07:00'],
        ['a number', 1_794_000_000_000],
      ])(
        'given a version that is %s > then it is refused as a 400 and nothing is written',
        async (_name, version) => {
          const { store } = arrange(record());

          const response = await patch({
            inviter_max_cap: 50,
            expected_updated_at: version,
          });

          expect(response.status).toBe(400);
          expect(JSON.stringify(response.body)).toContain(
            'expected_updated_at',
          );
          expect(store.updateOne).not.toHaveBeenCalled();
        },
      );
    });
  });
});
