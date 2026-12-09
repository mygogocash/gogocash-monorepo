import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type { PartnerReversalPort } from './partner-reversal.port';
import {
  PostgresPartnerReversalAdapter,
  type PostgresPartnerReversalHooks,
  type PostgresPartnerReversalOptions,
} from './partner-reversal.postgres.adapter';
import {
  applyPartnerReversal,
  type PartnerReversalVerdict,
} from './partner-reversal-line';
import {
  assertAllRecordedStepsReplayed,
  assertPgConfiguredIfRequired,
  bootPgOfferSchema,
  createPgTestDb,
  describePgOfferRecorded,
  insertPgWalletAdjustment,
  readRecordedStepJson,
  replacePgConversions,
  replacePgFeeRates,
  replacePgOffers,
  replacePgUsers,
  replacePgWalletAdjustments,
  type PgRow,
} from './testing/withdraw.recorded.postgres.kit';

assertPgConfiguredIfRequired();

const SUITE = 'partner-reversal-line';

const ROW = new Types.ObjectId('6405b4020000000000000001');
const MEMBER = new Types.ObjectId('6405b4010000000000000001');
const KEPT = new Types.ObjectId('6405b4010000000000000002');
const OTHER_MEMBER = new Types.ObjectId('6405b4010000000000000003');
const FEE = new Types.ObjectId('6405b4030000000000000001');
const OFFER = new Types.ObjectId('6405b4040000000000000001');
const OFFER_OTHER_SOURCE = new Types.ObjectId('6405b4040000000000000002');
const OFFER_MANUAL_SOURCE = new Types.ObjectId('6405b4040000000000000003');

const NOW = new Date('2026-11-15T05:00:00.000Z');
const EARLIER = new Date('2026-11-10T05:00:00.000Z');
const ORDERED = new Date('2026-10-20T00:00:00.000Z');
const STORED_AT = new Date('2026-10-20T00:05:00.000Z');

const ON: NodeJS.Dict<string> = { PARTNER_REVERSAL_LINE_ENABLED: '1' };
const OFF: NodeJS.Dict<string> = { PARTNER_REVERSAL_LINE_ENABLED: '0' };

const REJECT = {
  adapter: 'authoritative_pull',
  authoritative: true,
  partnerWord: 'rejected',
} as const;
const PULL_APPROVED = {
  adapter: 'authoritative_pull',
  authoritative: true,
  partnerWord: 'approved',
} as const;
const ADMIN_WRITE = {
  adapter: 'admin',
  authoritative: false,
} as const;

const notice = (over: PgRow = {}): PgRow => ({
  conversion_id: 3402,
  source: 'involve',
  conversion_status: 'rejected',
  rejection_reason_type: 'cancelled_or_returned',
  ...over,
});

const confirmedRow = (over: PgRow = {}): PgRow => ({
  _id: ROW,
  conversion_id: 3402,
  source: 'involve',
  offer_id: 10,
  offer_name: 'Lazada TH - CPS',
  user_id: MEMBER,
  aff_sub1: `user_id:${MEMBER.toHexString()}`,
  conversion_status: 'approved',
  currency: 'THB',
  payout: 170,
  terms_fee_percent: 20,
  terms_max_cap: 50,
  datetime_conversion: ORDERED,
  createdAt: STORED_AT,
  updatedAt: STORED_AT,
  ...over,
});

function withoutSavedTerms(row: PgRow): PgRow {
  const copy = { ...row };
  delete copy.terms_fee_percent;
  delete copy.terms_max_cap;
  return copy;
}

const takeBackKey = (episode: number) =>
  `partner-reversal:${ROW.toHexString()}:${episode}:take_back`;
const restoreKey = (episode: number) =>
  `partner-reversal:${ROW.toHexString()}:${episode}:restore`;

function lineRow(
  n: number,
  key: string,
  over: { user_id?: Types.ObjectId; kind?: string; episode?: number } = {},
): PgRow {
  const kind = over.kind ?? 'take_back';
  const episode = over.episode ?? 1;
  return {
    _id: new Types.ObjectId(`6405b405${n.toString(16).padStart(16, '0')}`),
    user_id: over.user_id ?? MEMBER,
    type: kind === 'restore' ? 'credit' : 'debit',
    amount: 50,
    currency: 'THB',
    reason: 'synthetic line',
    partner_reversal: {
      kind,
      conversion_object_id: ROW,
      conversion_id: '3402',
      source: 'involve',
      episode,
      partner_status: kind === 'restore' ? 'approved' : 'rejected',
      brand: 'Lazada',
    },
    admin_id: 'system:partner-reversal',
    admin_name: 'Partner notice (automatic)',
    idempotency_key: key,
    idempotency_effect_hash: 'e'.repeat(64),
    createdAt: EARLIER,
    updatedAt: EARLIER,
  };
}

/**
 * Bridges `applyPartnerReversal` calls directly onto `PartnerReversalPort`
 * (`PostgresPartnerReversalAdapter`) so all 21 recorded steps run end-to-end
 * against PostgreSQL 19.
 */
function depsOverPort(
  port: PartnerReversalPort,
  conversion: PgRow,
  txToken: unknown,
  env: NodeJS.Dict<string>,
  hasUsers: boolean,
  hasFeeRates: boolean,
  hasWalletAdjustments: boolean,
) {
  const tx = (txToken ?? null) as never;
  const loader = port.mergeLinkLoader(tx);
  const toLeanQuery = <T>(work: () => Promise<T>) => ({
    lean: work,
  });

  const conversionModel = {
    findOne: () => toLeanQuery(() => port.findOrderRow(tx, conversion)),
    updateOne: async (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ) => {
      const set = update.$set as
        | { partner_reversal_open_at?: Date; partner_reversal_count?: number }
        | undefined;
      if (set?.partner_reversal_open_at && set?.partner_reversal_count) {
        const outcome = await port.openMarker(
          tx,
          filter._id,
          set.partner_reversal_count,
          set.partner_reversal_open_at,
        );
        return { modifiedCount: outcome === 'changed' ? 1 : 0 };
      }
      if (typeof filter.partner_reversal_count === 'number') {
        const outcome = await port.closeMarker(
          tx,
          filter._id,
          filter.partner_reversal_count,
        );
        return { modifiedCount: outcome === 'changed' ? 1 : 0 };
      }
      return { modifiedCount: 0 };
    },
  };

  const offerModel = {
    find: (filter: Record<string, unknown>) => ({
      lean: async () => {
        const ids =
          (filter.offer_id as { $in?: number[] } | undefined)?.$in ?? [];
        const rows: PgRow[] = [];
        for (const source of ['involve', 'accesstrade', 'shopee', 'tiktok']) {
          const capIndex = await port.readOfferMaxCaps(
            tx,
            ids.map((id) => ({ offer_id: id, source })),
          );
          for (const id of ids) {
            const found = capIndex.get(`${source}\u0000${String(id)}`);
            if (found) {
              rows.push({
                offer_id: id,
                source,
                max_cap: found.max_cap,
              });
            }
          }
        }
        return rows;
      },
    }),
  };

  const feeRateModel = hasFeeRates
    ? { findOne: () => toLeanQuery(() => port.readFeeSingleton(tx)) }
    : null;

  const userModel =
    hasUsers && loader
      ? {
          findById: (id: unknown) => loader(id as Types.ObjectId),
        }
      : null;

  const walletAdjustmentModel = hasWalletAdjustments
    ? {
        findOne: (filter: Record<string, unknown>) =>
          toLeanQuery(() => {
            const rawUser = filter.user_id;
            const ownerIds: Types.ObjectId[] =
              rawUser &&
              typeof rawUser === 'object' &&
              '$in' in rawUser &&
              Array.isArray((rawUser as { $in?: unknown[] }).$in)
                ? (rawUser as { $in: Types.ObjectId[] }).$in
                : [rawUser as Types.ObjectId];
            return port.findLine(
              tx,
              ownerIds,
              String(filter.idempotency_key ?? ''),
            );
          }),
        create: async (docOrDocs: PgRow | PgRow[]) => {
          const doc = Array.isArray(docOrDocs) ? docOrDocs[0] : docOrDocs;
          await port.createLineOnce(
            tx,
            doc.user_id as Types.ObjectId,
            String(doc.idempotency_key ?? ''),
            doc,
          );
          return docOrDocs;
        },
      }
    : null;

  return {
    conversionModel: conversionModel as never,
    offerModel: offerModel as never,
    feeRateModel: feeRateModel as never,
    walletAdjustmentModel: walletAdjustmentModel as never,
    userModel: userModel as never,
    env,
    now: () => NOW,
    // Keep session undefined for model bridge; real PG transaction travels in `tx`.
  };
}

describePgOfferRecorded(
  'partner reversal line against real PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(90_000);
    let stop: (() => Promise<void>) | undefined;
    let pool: Pool;
    const schema = 'public';
    const replayed = new Set<string>();

    beforeAll(async () => {
      const booted = await bootPgOfferSchema(schema);
      pool = booted.pool;
      stop = async () => {
        await booted.server.stop();
      };
    });

    afterAll(async () => {
      jest.useRealTimers();
      await stop?.();
      assertAllRecordedStepsReplayed(SUITE, replayed);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    function freezeDate(): void {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
    }

    async function seed(
      rows: {
        conversions?: PgRow[];
        lines?: PgRow[];
        fees?: PgRow[];
        offers?: PgRow[];
        users?: PgRow[];
      } = {},
    ): Promise<void> {
      freezeDate();
      await replacePgConversions(pool, schema, rows.conversions ?? []);
      await replacePgWalletAdjustments(pool, schema, rows.lines ?? []);
      await replacePgFeeRates(
        pool,
        schema,
        rows.fees ?? [{ _id: FEE, system: 20, max_cap: 50, store: 0 }],
      );
      await replacePgOffers(
        pool,
        schema,
        rows.offers ?? [
          {
            _id: OFFER,
            offer_id: 10,
            merchant_id: 1,
            offer_name: 'Lazada TH - CPS',
            source: 'involve',
            max_cap: 50,
          },
        ],
      );
      await replacePgUsers(
        pool,
        schema,
        rows.users ?? [{ _id: MEMBER }, { _id: KEPT }, { _id: OTHER_MEMBER }],
      );
    }

    function raceAfterFirstRead(
      adapter: PostgresPartnerReversalAdapter,
      race: () => Promise<unknown>,
    ): PartnerReversalPort {
      let armed = true;
      return new Proxy(adapter, {
        get(target, prop, receiver) {
          const value: unknown = Reflect.get(target, prop, receiver);
          if (prop !== 'findOrderRow' || typeof value !== 'function') {
            return typeof value === 'function' ? value.bind(target) : value;
          }
          return async (...args: unknown[]) => {
            const found: unknown = await (
              value as (...a: unknown[]) => Promise<unknown>
            ).apply(target, args);
            if (armed) {
              armed = false;
              await race();
            }
            return found;
          };
        },
      });
    }

    async function runStep(
      stepName: string,
      conversion: PgRow,
      context: {
        adapter?: string;
        authoritative: boolean;
        partnerWord?: string;
      },
      options: {
        session?: boolean;
        storeOptions?: PostgresPartnerReversalOptions;
        hooks?: PostgresPartnerReversalHooks;
        raceAfterRead?: () => Promise<unknown>;
        env?: NodeJS.Dict<string>;
      } = {},
    ): Promise<void> {
      replayed.add(stepName);
      const recorded = readRecordedStepJson<{
        output: { returned?: PartnerReversalVerdict; threw?: string };
        effects?: {
          conversions?: Array<{ op: string; row: PgRow }>;
          lines?: Array<{ op: string; row: PgRow }>;
        };
      }>(SUITE, stepName);

      const { tx } = createPgTestDb(pool);
      const storeOpts = options.storeOptions ?? {};
      const baseAdapter = new PostgresPartnerReversalAdapter(
        pool,
        { schemaName: schema, ...storeOpts },
        options.hooks,
      );
      const port = options.raceAfterRead
        ? raceAfterFirstRead(baseAdapter, options.raceAfterRead)
        : baseAdapter;

      const execApply = (txToken: unknown) => {
        const deps = depsOverPort(
          port,
          conversion,
          txToken,
          options.env ?? ON,
          storeOpts.hasUsers ?? true,
          storeOpts.hasFeeRates ?? true,
          storeOpts.hasWalletAdjustments ?? true,
        );
        return applyPartnerReversal(deps, conversion, context);
      };

      let actualOutput: Record<string, unknown>;
      try {
        const returned = options.session
          ? await tx.run((t) => execApply(t))
          : await execApply(null);
        actualOutput = { returned };
      } catch (error) {
        const err = error instanceof Error ? error : new Error('unknown');
        actualOutput = { threw: err.name, message: err.message };
      }

      if (recorded.output.returned !== undefined) {
        expect(actualOutput).toEqual({ returned: recorded.output.returned });
      } else if (recorded.output.threw) {
        expect(actualOutput.threw).toBe(recorded.output.threw);
      }

      if (recorded.effects?.lines) {
        const dbLines = await pool.query<{
          user_id: string;
          idempotency_key: string;
          type: string;
          amount: string;
        }>(
          `SELECT user_id, idempotency_key, type, amount::text
           FROM "${schema}".wallet_adjustments
           ORDER BY created_at ASC, id ASC`,
        );
        for (const change of recorded.effects.lines) {
          if (change.op === 'inserted') {
            const expectedKey = String(change.row.idempotency_key);
            const expectedUser = (change.row.user_id as { $oid?: string })
              ?.$oid;
            const match = dbLines.rows.find(
              (r) =>
                r.idempotency_key === expectedKey && r.user_id === expectedUser,
            );
            expect(match).toBeDefined();
            expect(Number(match?.amount)).toBe(Number(change.row.amount));
            expect(match?.type).toBe(change.row.type);
          }
        }
      }
    }

    it('01 take back without a session writes the line then the marker', async () => {
      await seed({ conversions: [confirmedRow()] });
      await runStep(
        '01-take-back-without-a-session-writes-the-line-then-the-marker',
        notice(),
        REJECT,
      );
    });

    it('02 take back in a session sends every read and write in the transaction', async () => {
      await seed({ conversions: [confirmedRow()] });
      await runStep(
        '02-take-back-in-a-session-sends-every-read-and-write-in-the-transaction',
        notice(),
        REJECT,
        { session: true },
      );
    });

    it('03 restore without a session writes the credit then closes the marker', async () => {
      await seed({
        conversions: [
          confirmedRow({
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 1,
          }),
        ],
        lines: [lineRow(1, takeBackKey(1))],
      });
      await runStep(
        '03-restore-without-a-session-writes-the-credit-then-closes-the-marker',
        notice({ conversion_status: 'approved' }),
        PULL_APPROVED,
      );
    });

    it('04 restore in a session sends every read and write in the transaction', async () => {
      await seed({
        conversions: [
          confirmedRow({
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 1,
          }),
        ],
        lines: [lineRow(1, takeBackKey(1))],
      });
      await runStep(
        '04-restore-in-a-session-sends-every-read-and-write-in-the-transaction',
        notice({ conversion_status: 'approved' }),
        PULL_APPROVED,
        { session: true },
      );
    });

    it('05 second episode take back after a restore guards the marker on count 1', async () => {
      await seed({
        conversions: [confirmedRow({ partner_reversal_count: 1 })],
        lines: [
          lineRow(1, takeBackKey(1)),
          lineRow(2, restoreKey(1), { kind: 'restore' }),
          lineRow(3, takeBackKey(2), { user_id: OTHER_MEMBER, episode: 2 }),
        ],
      });
      await runStep(
        '05-second-episode-take-back-after-a-restore-guards-the-marker-on-count-1',
        notice(),
        REJECT,
      );
    });

    it('06 merged member take back lands on the kept account after a two owner read', async () => {
      await seed({
        conversions: [confirmedRow()],
        users: [
          { _id: MEMBER, merged_into_user_id: KEPT },
          { _id: KEPT },
          { _id: OTHER_MEMBER },
        ],
        lines: [lineRow(1, takeBackKey(1), { user_id: OTHER_MEMBER })],
      });
      await runStep(
        '06-merged-member-take-back-lands-on-the-kept-account-after-a-two-owner-read',
        notice(),
        REJECT,
      );
    });

    it('07 merged member line already on the stored account is found across both owners', async () => {
      await seed({
        conversions: [confirmedRow()],
        users: [
          { _id: MEMBER, merged_into_user_id: KEPT },
          { _id: KEPT },
          { _id: OTHER_MEMBER },
        ],
        lines: [lineRow(1, takeBackKey(1), { user_id: MEMBER })],
      });
      await runStep(
        '07-merged-member-line-already-on-the-stored-account-is-found-across-both-owners',
        notice(),
        REJECT,
      );
    });

    it('08 stale open marker loses its guard to a racing marker and the verdict stands', async () => {
      await seed({ conversions: [confirmedRow()] });
      await runStep(
        '08-stale-open-marker-loses-its-guard-to-a-racing-marker-and-the-verdict-stands',
        notice(),
        REJECT,
        {
          raceAfterRead: () =>
            pool.query(
              `UPDATE "${schema}".conversions
               SET partner_reversal_open_at = $1::timestamptz,
                   partner_reversal_count = 1
               WHERE id = $2`,
              [EARLIER.toISOString(), ROW.toHexString()],
            ),
        },
      );
    });

    it('09 stale close marker loses its guard to a racing close and the verdict stands', async () => {
      await seed({
        conversions: [
          confirmedRow({
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 1,
          }),
        ],
        lines: [lineRow(1, takeBackKey(1))],
      });
      await runStep(
        '09-stale-close-marker-loses-its-guard-to-a-racing-close-and-the-verdict-stands',
        notice({ conversion_status: 'approved' }),
        PULL_APPROVED,
        {
          raceAfterRead: () =>
            pool.query(
              `UPDATE "${schema}".conversions
               SET partner_reversal_open_at = NULL,
                   stored_absent_keys = array_append(COALESCE(stored_absent_keys, '{}'::text[]), 'partner_reversal_open_at')
               WHERE id = $1`,
              [ROW.toHexString()],
            ),
        },
      );
    });

    it('10 fee singleton absent skips the take back as fee unreadable', async () => {
      await seed({ conversions: [confirmedRow()], fees: [] });
      await runStep(
        '10-fee-singleton-absent-skips-the-take-back-as-fee-unreadable',
        notice(),
        REJECT,
      );
    });

    it('11 no fee store skips the take back with no fee read', async () => {
      await seed({ conversions: [confirmedRow()] });
      await runStep(
        '11-no-fee-store-skips-the-take-back-with-no-fee-read',
        notice(),
        REJECT,
        { storeOptions: { hasFeeRates: false } },
      );
    });

    it('12 offer cap read in a session joins the involve offer past other sources', async () => {
      await seed({
        conversions: [withoutSavedTerms(confirmedRow())],
        offers: [
          {
            _id: OFFER_OTHER_SOURCE,
            offer_id: 10,
            merchant_id: 1,
            offer_name: 'Other',
            source: 'accesstrade',
            max_cap: 5,
          },
          {
            _id: OFFER_MANUAL_SOURCE,
            offer_id: 10,
            merchant_id: 1,
            offer_name: 'Manual',
            source: 'manual',
            max_cap: 7,
          },
          {
            _id: OFFER,
            offer_id: 10,
            merchant_id: 1,
            offer_name: 'Lazada TH - CPS',
            source: 'involve',
            max_cap: 40,
          },
        ],
      });
      await runStep(
        '12-offer-cap-read-in-a-session-joins-the-involve-offer-past-other-sources',
        notice(),
        REJECT,
        { session: true },
      );
    });

    it('13 no line store skips the take back and reads no owner or line', async () => {
      await seed({ conversions: [confirmedRow()] });
      await runStep(
        '13-no-line-store-skips-the-take-back-and-reads-no-owner-or-line',
        notice(),
        REJECT,
        { storeOptions: { hasWalletAdjustments: false } },
      );
    });

    it('14 no line store skips the restore and reads no owner or line', async () => {
      await seed({
        conversions: [
          confirmedRow({
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 1,
          }),
        ],
      });
      await runStep(
        '14-no-line-store-skips-the-restore-and-reads-no-owner-or-line',
        notice({ conversion_status: 'approved' }),
        PULL_APPROVED,
        { storeOptions: { hasWalletAdjustments: false } },
      );
    });

    it('15 admin write off approved on an open take back is refused', async () => {
      await seed({
        conversions: [
          confirmedRow({
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 1,
          }),
        ],
      });
      await runStep(
        '15-admin-write-off-approved-on-an-open-take-back-is-refused',
        notice(),
        ADMIN_WRITE,
      );
    });

    it('16 admin write in a session with no open take back is not judged', async () => {
      await seed({ conversions: [confirmedRow()] });
      await runStep(
        '16-admin-write-in-a-session-with-no-open-take-back-is-not-judged',
        notice(),
        ADMIN_WRITE,
        { session: true },
      );
    });

    it('17 another network notice reads the row by its canonical address', async () => {
      await seed({
        conversions: [
          confirmedRow({
            source: 'impact',
            provider_account: 'acct-1',
            provider_conversion_id: 'imp-99',
          }),
        ],
      });
      await runStep(
        '17-another-network-notice-reads-the-row-by-its-canonical-address',
        {
          source: 'impact',
          provider_account: 'acct-1',
          provider_conversion_id: 'imp-99',
          conversion_status: 'rejected',
        },
        REJECT,
      );
    });

    it('18 split take back pair in a session gets its marker and answers the take back', async () => {
      await seed({
        conversions: [confirmedRow()],
        lines: [lineRow(1, takeBackKey(1))],
      });
      await runStep(
        '18-split-take-back-pair-in-a-session-gets-its-marker-and-answers-the-take-back',
        notice(),
        REJECT,
        { session: true },
      );
    });

    it('19 split restore pair closes the marker then a rejection opens episode 2', async () => {
      await seed({
        conversions: [
          confirmedRow({
            partner_reversal_open_at: EARLIER,
            partner_reversal_count: 1,
          }),
        ],
        lines: [
          lineRow(1, takeBackKey(1)),
          lineRow(2, restoreKey(1), { kind: 'restore' }),
        ],
      });
      await runStep(
        '19-split-restore-pair-closes-the-marker-then-a-rejection-opens-episode-2',
        notice(),
        REJECT,
      );
    });

    it('20 racing line without a session answers existed from the duplicate key', async () => {
      const stepName =
        '20-racing-line-without-a-session-answers-existed-from-the-duplicate-key';
      replayed.add(stepName);
      await seed({ conversions: [confirmedRow()] });
      const recorded = readRecordedStepJson<{
        output: { returned: string };
      }>(SUITE, stepName);
      const adapter = new PostgresPartnerReversalAdapter(
        pool,
        { schemaName: schema },
        {
          onBeforeLineInsert: async () => {
            await insertPgWalletAdjustment(
              pool,
              schema,
              lineRow(99, takeBackKey(1)),
            );
          },
        },
      );
      const draft = lineRow(1, takeBackKey(1));
      delete draft._id;
      const outcome = await adapter.createLineOnce(
        null,
        MEMBER,
        takeBackKey(1),
        draft,
      );
      expect(outcome).toBe(recorded.output.returned);
    });

    it('21 switch off a rejection is read and answered off with nothing written', async () => {
      await seed({ conversions: [confirmedRow()] });
      await runStep(
        '21-switch-off-a-rejection-is-read-and-answered-off-with-nothing-written',
        notice(),
        REJECT,
        { env: OFF },
      );
    });
  },
);
