import type { ClientSession } from 'mongoose';

import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';

import {
  DISABLED,
  GUARD,
  LOCK,
  NO_ACCOUNT,
  OTHER,
  SG,
  USER,
  USER2,
  oid,
  plus,
  tag,
  type Env,
  type Row,
} from './testing/conversion-ingest-recording';
import {
  RIVAL_AT,
  firstWrite,
  orderHeldByAnother,
  p,
  rivalDeletes,
  rivalSets,
  touching,
  useAdminRig,
  type AdminOptions,
} from './testing/conversion-ingest-admin';

// The exchange-rate lookup is the one call that leaves the process (an
// exchange-rate website). It is replaced by a stand-in whose calls are
// recorded; everything else in `utils/helper` is the real module.
const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

/**
 * #6466 Part 3, the claim attach. The commands and the answers of
 * `ConversionIngestService.previewClaimAttach` and
 * `attachClaimMemberToUnattributedConversion` (#3103, #5185), recorded on the
 * code before its database calls move behind the data-access layer. Each step
 * runs on a real MongoDB replica set (`npm run test:mongo`; skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI) and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-admin-claim-attach/`. The
 * release, the keep and the held click proofs have a spec each; the harness is
 * shared (`./testing/`).
 *
 * CALLER. `AdminMoneyOperationsService.previewClaimAttach` and `claimAttach`:
 * the preview is read-only and keeps the state hash the service computes; the
 * attach passes the reviewer's label, the reason, the order id, the idempotency
 * key, `verifyStateHash` (true only when the hash the attach computes now is
 * the one the admin previewed) and `audit` (`AdminActivityService.appendRequired`,
 * which the lifecycle runs as its `afterApplyInTransaction`). Both are stand-ins
 * that record their calls. In an attach step the preview is taken in the stage,
 * before the step starts, so its reads are no command of the step and its hash
 * is the one the attach must match; a direct write between the preview and the
 * attach (`afterPreview`) is how a row changes after the admin looked.
 *
 * REAL: the service, the conversion lifecycle with its legacy writer (the one
 * production runs today) and, in the `v2` steps, its task-v2 writer (a MongoDB
 * transaction), the helpers under `withdraw/` (cashback lock). Every held order
 * is stored by the real service, the way production stores it: a pull of an
 * Involve order that names no member (`unattributed_manual_link`), or for the
 * wrong-reason step a pull for a member with no link, and an earlier attach
 * made through the service. A few fields no writer produces (a paid-out marker,
 * a forged amount, a hold time of a switch that is now off) are set by a direct
 * write after that, and the step name says so. STUBBED, with every call
 * recorded: analytics, notifications, the provisional score queue, sponsor
 * attribution, tracking taps, the partner order notice log, the rejection reason
 * queue, the task-v2 transaction gate, the revision fence, the exchange rate
 * lookup, the audit row and the state hash check.
 *
 * KEPT, per step: the call; what it answered or threw; the Nest log lines; the
 * calls the stand-ins received; the driver commands on every collection of the
 * step's database, with `inTransaction` and the commit and abort rows; and the
 * rows left behind (conversions, ledger lines, transitions, quarantines,
 * outbox). Every step starts with a second untagged held order of another id,
 * stored first, in the same state (except 50f, 52a, 56, 110 and 110a, which
 * seed or store the one order they need): a write that lost its `conversion_id`
 * clause would land on it, and where a clause is refused the order of the step
 * differs from that second order in that clause alone. A state hash is shown
 * with its last 16 hex digits (the recording keeps a longer hash that way), so a
 * change to what the hash covers shows.
 *
 * INJECTED, not real: a failure injected before the driver (`fail`) sends no
 * command of its own, so a recording shows it by its effect (the error, the
 * abort, the rows). A rival writer (`rival`) writes through a second connection
 * that does not monitor commands, just before the lifecycle write, so the race
 * is real and the rival's write is no command of the step. The step's recorded
 * call carries an `injected` line saying so.
 *
 * Not recorded: `not_involve`, which the row read cannot return (it asks for
 * source involve or none); the lifecycle outcomes `duplicate` and
 * `ignored_regression`, which the attach maps to `lifecycle_rejected` like the
 * update guard's give-up (steps 92 and 92a record that one): no state an
 * untagged held order can hold reaches them (an admin write is never a backwards
 * move, and a payload that gives the order a member is never a duplicate); and
 * the arms that only shape a value no caller reads or that a caller never sends:
 * the time of a compensation line that is missing, text or no date (the answer of
 * the compensation read is only tested for existing), a member id passed as
 * null (the admin service validates it first) and a replay answer for an
 * attached order that stores no status. The fakes of `conversion-claim-attach.spec.ts`
 * pin the first two.
 *
 * A step's clock is 12:00 on 17 Nov 2026 in Bangkok plus its own number in
 * minutes (a letter suffix shares its number's clock). Every id is synthetic,
 * hosts end in `example.test`, and the clock and the environment variables are
 * set per step and restored in `finally`. A failed step does not stop the later
 * steps of its test: every failure is listed when the test ends.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const REVIEWER = 'Synthetic Reviewer';
const REASON = 'Claim filed by the member';
const ORDER_ID = 'ORDER-CLAIM-1';
const KEY = 'idem-claim-1';
const CLAIMANT = USER2.toHexString();
const DELETING = oid('a1', 20);
/** A member created before accounts had a market. */
const NO_MARKET = oid('a1', 21);

const PROGRAMME: Env = { PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1' };
const CAP_GUARD: Env = { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' };
const CAP_DRY_RUN: Env = { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: 'dry-run' };
const HELD_AT = new Date('2026-11-16T05:00:00.000Z');

/** What an attach step may set, on top of the shared options. */
type AttachOptions = AdminOptions & {
  /** The member to attach; default USER2 (no link, a live account). */
  userId?: string;
  reviewer?: string;
  reason?: string;
  /** The order id of the admin's request; `null` leaves it out. */
  orderId?: string | null;
  idempotencyKey?: string;
  /** The audit row written with the attach: written or failing. */
  audit?: 'appends' | 'fails';
  /** A direct write after the preview and before the attach. */
  afterPreview?: () => Promise<void>;
  /** The conversion id cannot be previewed (it is not a number). */
  noPreview?: boolean;
};

describeLocalMongo(
  'conversion ingest claim attach, recorded before the layer list (#6466 Part 3)',
  () => {
    jest.setTimeout(240_000);

    const { rig, run, stagePull, withNeighbour, withoutRate } = useAdminRig({
      recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-admin-claim-attach`,
      databasePrefix: 'recorded_ingest_claim',
      baseMongoUri: baseMongoUri!,
      fxToUsd: mockFxToUsd,
      callKeys: ['verifyStateHash'],
    });
    const { calls, pick, setRow, stages } = rig;

    /** The order the attach acts on: an Involve order that names no member. */
    const untagged = (over: Row = {}): Row =>
      p({ aff_sub1: undefined, ...over });
    /** The same, with another order of another id stored before it. */
    const untaggedWithNeighbour = (over: Row = {}) =>
      withNeighbour(untagged(over));
    /** A direct write on the order of the step (id 7001) alone. */
    const set = (fields: Row) => setRow({ conversion_id: 7001 }, fields);

    /** A wallet line: the compensation a member received for an order. */
    const compensation = (user: typeof USER, over: Row = {}): Row => ({
      user_id: user,
      type: 'credit',
      reward_kind: 'compensation',
      amount: 10,
      currency: 'THB',
      compensation_order: { order_number_key: 'ORDER-11111111' },
      createdAt: new Date('2026-11-14T05:00:00.000Z'),
      ...over,
    });
    const compensatedOrder = untagged({ adv_sub1: 'ORDER-11111111' });

    /** An attach made through the service by an earlier reviewer, as production makes it. */
    const attachedBefore = async () => {
      await pick('legacy').attachClaimMemberToUnattributedConversion('7001', {
        userId: CLAIMANT,
        reviewedBy: 'Earlier Reviewer',
        reason: REASON,
        orderId: ORDER_ID,
        idempotencyKey: KEY,
        verifyStateHash: () => true,
        audit: async () => undefined,
      });
    };

    /**
     * An AccessTrade order that holds the same conversion id, inserted after the
     * Involve order is stored (the legacy writer addresses an Involve order by
     * its id alone, so storing the twin first would change what is stored).
     */
    const accessTradeTwinAdded = async () => {
      await rig.models.conversions.collection.insertOne({
        _id: oid('e1', 1),
        conversion_id: 7001,
        source: 'accesstrade',
        provider_account: 'default',
        provider_conversion_id: '7001',
        offer_id: 5101,
        merchant_id: 5101,
        user_id: USER,
        aff_sub1: tag(USER),
        conversion_status: 'pending',
        currency: 'THB',
        payout: 12,
        sale_amount: 400,
        datetime_conversion: new Date('2026-11-15T05:00:00.000Z'),
        createdAt: new Date('2026-11-15T05:00:00.000Z'),
        updatedAt: new Date('2026-11-15T05:00:00.000Z'),
      } as never);
    };

    // ------------------------------------------------------------ the preview

    /** One `previewClaimAttach` step, called as the admin's preview calls it. */
    const preview = (
      name: string,
      note: string,
      conversionId: string,
      userId: string,
      options: AdminOptions = {},
    ) =>
      run(
        name,
        {
          method: 'previewClaimAttach',
          note,
          conversion_id: conversionId,
          user_id: userId,
        },
        () =>
          pick(options.kind ?? 'legacy').previewClaimAttach(
            conversionId,
            userId,
          ),
        options,
      );

    it('records the preview of a claim attach that would apply', async () => {
      await preview(
        '50-held-pending-order-would-be-attached-to-a-live-member',
        'reads only: the order, the count of rows with its id, the member; the answer carries the change, the evidence and the state hash',
        '7001',
        CLAIMANT,
        { stage: untaggedWithNeighbour() },
      );
      await preview(
        '50a-held-approved-order-would-be-restored-to-approved',
        'original status approved: the pull held an untagged approved order, so raw.original_conversion_status is approved',
        '7001',
        CLAIMANT,
        { stage: untaggedWithNeighbour({ conversion_status: 'approved' }) },
      );
      await preview(
        '50b-member-id-in-capitals-is-read-as-lower-case',
        'the id is trimmed and lower-cased before it is read',
        '7001',
        ` ${CLAIMANT.toUpperCase()} `,
        { stage: untaggedWithNeighbour() },
      );
      await preview(
        '50c-order-with-no-market-takes-the-members-market',
        'a member of the SG market (the stored order has no market)',
        '7001',
        SG.toHexString(),
        { stage: untaggedWithNeighbour() },
      );
      await preview(
        '50d-order-with-a-market-keeps-its-own',
        'the order says TH (direct write), the member is SG: the change keeps TH',
        '7001',
        SG.toHexString(),
        { stage: stages(untaggedWithNeighbour(), set({ market: 'TH' })) },
      );
      await preview(
        '50e-order-shows-the-merchant-order-references-it-stored',
        'adv_sub2 and adv_sub5 are listed in the evidence, in field order',
        '7001',
        CLAIMANT,
        {
          stage: untaggedWithNeighbour({
            adv_sub2: 'ORDER-90001',
            adv_sub5: 'ITEM-5',
          }),
        },
      );
      await preview(
        '50f-legacy-order-with-no-source-is-found',
        'a legacy order has no source field: the read asks for involve or none (direct seed)',
        '7001',
        CLAIMANT,
        {
          world: plus({
            conversions: [
              {
                conversion_id: 7001,
                offer_id: 10,
                merchant_id: 77,
                offer_name: 'Synthetic Shop',
                conversion_status: 'quarantined',
                flag_reason: 'unattributed_manual_link',
                flagged: true,
                currency: 'THB',
                payout: 37.55,
                sale_amount: 1250.5,
                datetime_conversion: new Date('2026-11-15T05:00:00.000Z'),
                raw: { original_conversion_status: 'pending' },
                createdAt: new Date('2026-11-15T05:00:00.000Z'),
                updatedAt: new Date('2026-11-15T05:00:00.000Z'),
              },
            ],
          }),
        },
      );
      await preview(
        '50g-member-with-no-market-leaves-the-order-unmarked',
        'an account created before the market field existed: the change carries no market (null) and the row is not marked',
        '7001',
        NO_MARKET.toHexString(),
        {
          world: plus({ users: [{ _id: NO_MARKET }] }),
          stage: untaggedWithNeighbour(),
        },
      );
    });

    it('records the refusals of the preview that read only the order', async () => {
      await preview(
        '51-blank-member-id-is-invalid-and-reads-nothing',
        'whitespace only: no command',
        '7001',
        '   ',
        { stage: untaggedWithNeighbour() },
      );
      await preview(
        '51a-member-id-that-is-not-24-hex-is-invalid-and-reads-nothing',
        'no command',
        '7001',
        'abc123',
        { stage: untaggedWithNeighbour() },
      );
      await preview(
        '52-unknown-conversion-is-not-found',
        'one read, nothing else',
        '7777',
        CLAIMANT,
        { stage: untaggedWithNeighbour() },
      );
      await preview(
        '52a-order-of-another-network-with-this-id-is-not-found',
        'an AccessTrade order holds the id and no Involve order does: the read asks for involve or none (direct seed)',
        '7001',
        CLAIMANT,
        {
          world: plus({
            conversions: [
              {
                _id: oid('e1', 1),
                conversion_id: 7001,
                source: 'accesstrade',
                provider_account: 'default',
                provider_conversion_id: '7001',
                offer_id: 5101,
                merchant_id: 5101,
                conversion_status: 'quarantined',
                flag_reason: 'unattributed_manual_link',
                flagged: true,
                currency: 'THB',
                payout: 12,
                sale_amount: 400,
                datetime_conversion: new Date('2026-11-15T05:00:00.000Z'),
                raw: { original_conversion_status: 'pending' },
                createdAt: new Date('2026-11-15T05:00:00.000Z'),
                updatedAt: new Date('2026-11-15T05:00:00.000Z'),
              },
            ],
          }),
        },
      );
      await preview(
        '53-order-attached-to-this-member-is-already-attached',
        'an earlier attach made through the service: the answer names the member',
        '7001',
        CLAIMANT,
        { stage: stages(untaggedWithNeighbour(), attachedBefore) },
      );
      await preview(
        '53a-order-attached-to-another-member-is-already-attached-to-that-one',
        'the same order, asked for SG: already_attached_other_user, naming the first member',
        '7001',
        SG.toHexString(),
        { stage: stages(untaggedWithNeighbour(), attachedBefore) },
      );
      await preview(
        '53b-order-marked-as-attached-with-no-member-id-is-not-read-as-attached',
        'attribution_source is member_claim and no member id is stored (direct write): there is no member to name, so the order is refused as already having a member',
        '7001',
        CLAIMANT,
        {
          stage: stages(
            untaggedWithNeighbour(),
            set({ attribution_source: 'member_claim' }),
          ),
        },
      );
      await preview(
        '54-conversion-id-another-network-also-holds-is-ambiguous',
        'the lifecycle addresses an Involve row by conversion_id alone, so two rows with the id refuse it; the neighbour of another id does not count (direct insert of the AccessTrade order after the Involve order)',
        '7001',
        CLAIMANT,
        { stage: stages(untaggedWithNeighbour(), accessTradeTwinAdded) },
      );
      await preview(
        '55-order-that-is-not-held-is-not-quarantined',
        'an untagged order the partner approved after it was held (direct write of the status)',
        '7001',
        CLAIMANT,
        {
          stage: stages(
            untaggedWithNeighbour(),
            set({ conversion_status: 'approved' }),
          ),
        },
      );
      await preview(
        '55a-hold-for-lack-of-a-click-is-the-wrong-reason',
        "unmatched_attribution is the release's: a tag without a link must never go to another member",
        '7001',
        CLAIMANT,
        {
          stage: stages(
            stagePull(untagged({ conversion_id: 6999 })),
            stagePull(p({ aff_sub1: tag(OTHER) })),
          ),
        },
      );
      await preview(
        '55b-order-with-a-member-id-already-has-a-member',
        'user_id is set (direct write): already_has_member, naming that member',
        '7001',
        CLAIMANT,
        {
          stage: stages(untaggedWithNeighbour(), set({ user_id: OTHER })),
        },
      );
      await preview(
        '55c-order-with-a-member-tag-already-has-a-member',
        'aff_sub1 names a member (direct write): already_has_member, naming that member',
        '7001',
        CLAIMANT,
        {
          stage: stages(untaggedWithNeighbour(), set({ aff_sub1: tag(OTHER) })),
        },
      );
      await preview(
        '55d-order-with-an-attribution-source-already-has-a-member',
        'attribution_source is set and no member is (direct write): already_has_member with no member named',
        '7001',
        CLAIMANT,
        {
          stage: stages(
            untaggedWithNeighbour(),
            set({ attribution_source: 'gototrack' }),
          ),
        },
      );
      for (const [name, field, value] of [
        ['55e-order-with-points-added-is-already-paid', 'add_point', true],
        [
          '55f-order-with-a-legacy-point-payout-key-is-already-paid',
          'legacy_point_payout_key',
          'payout-key-1',
        ],
        [
          '55g-order-with-a-legacy-point-reconciliation-is-already-paid',
          'legacy_point_reconciled_at',
          HELD_AT,
        ],
        [
          '55h-order-with-a-quest-payout-key-is-already-paid',
          'quest_payout_key',
          'quest-key-1',
        ],
        [
          '55i-order-with-a-bonus-payout-key-is-already-paid',
          'referral_bonus_payout_key',
          'bonus-key-1',
        ],
      ] as const) {
        await preview(
          name,
          `${field} is set (direct write): its money already reached a member`,
          '7001',
          CLAIMANT,
          { stage: stages(untaggedWithNeighbour(), set({ [field]: value })) },
        );
      }
      await preview(
        '56-order-waiting-for-an-exchange-rate-is-refused',
        'fx_pending: a pull must price it first',
        '7001',
        CLAIMANT,
        {
          stage: withoutRate(stagePull(untagged({ currency: 'SGD' }))),
        },
      );
      await preview(
        '56a-order-with-another-hold-recorded-is-refused',
        'raw.original_flag_reason is set (direct write): other_hold_recorded',
        '7001',
        CLAIMANT,
        {
          stage: stages(
            untaggedWithNeighbour(),
            set({ 'raw.original_flag_reason': 'amount_out_of_range' }),
          ),
        },
      );
      await preview(
        '56b-order-with-no-recorded-original-status-is-refused',
        'raw stored as {} (direct write): original_status_missing',
        '7001',
        CLAIMANT,
        { stage: stages(untaggedWithNeighbour(), set({ raw: {} })) },
      );
      await preview(
        '56j-order-with-raw-stored-as-null-has-no-original-status',
        'a legacy row with no raw at all (direct write of null): original_status_missing',
        '7001',
        CLAIMANT,
        { stage: stages(untaggedWithNeighbour(), set({ raw: null })) },
      );
      await preview(
        '56c-network-rejected-original-is-refused',
        'original status rejected (direct write): original_status_not_releasable, naming the status',
        '7001',
        CLAIMANT,
        {
          stage: stages(
            untaggedWithNeighbour(),
            set({ 'raw.original_conversion_status': 'rejected' }),
          ),
        },
      );
      await preview(
        '56d-amount-above-the-cap-is-refused-by-the-integrity-guard',
        'payout over 10,000,000 (direct write): integrity_hold',
        '7001',
        CLAIMANT,
        {
          stage: stages(untaggedWithNeighbour(), set({ payout: 20_000_000 })),
        },
      );
      const programmeHeld = stages(
        untaggedWithNeighbour(),
        set({ programme_cashback_held_at: HELD_AT }),
      );
      await preview(
        '56e-order-carrying-the-programme-hold-time-waits-for-that-hold',
        'switch on (direct write of the hold time): programme_hold, answered before the member checks (the member is read first)',
        '7001',
        CLAIMANT,
        { env: PROGRAMME, stage: programmeHeld },
      );
      await preview(
        '56f-programme-hold-time-with-the-switch-off-is-attachable',
        'switch unset: the same order previews as attachable',
        '7001',
        CLAIMANT,
        { stage: programmeHeld },
      );
      const capHeld = stages(
        untaggedWithNeighbour(),
        set({ cap_currency_held_at: HELD_AT }),
      );
      await preview(
        '56g-order-carrying-the-cap-currency-hold-time-waits-for-that-hold',
        'switch 1 (direct write of the hold time): cap_currency_hold',
        '7001',
        CLAIMANT,
        { env: CAP_GUARD, stage: capHeld },
      );
      await preview(
        '56h-cap-currency-hold-time-with-the-dry-run-switch-waits-too',
        'switch dry-run still refuses',
        '7001',
        CLAIMANT,
        { env: CAP_DRY_RUN, stage: capHeld },
      );
      await preview(
        '56i-cap-currency-hold-time-with-the-switch-off-is-attachable',
        'switch unset: the same order previews as attachable',
        '7001',
        CLAIMANT,
        { stage: capHeld },
      );
    });

    it('records the refusals of the preview that read the member and the compensation', async () => {
      await preview(
        '57-member-with-no-account-is-not-found',
        'a valid id no users row holds: user_not_found',
        '7001',
        NO_ACCOUNT.toHexString(),
        { stage: untaggedWithNeighbour() },
      );
      await preview(
        '57a-disabled-member-is-refused',
        'users.disabled is true',
        '7001',
        DISABLED.toHexString(),
        { stage: untaggedWithNeighbour() },
      );
      await preview(
        '57b-member-who-asked-for-deletion-is-refused',
        'users.deletion_requested_at is set',
        '7001',
        DELETING.toHexString(),
        {
          world: plus({
            users: [
              {
                _id: DELETING,
                market: 'TH',
                deletion_requested_at: new Date('2026-11-12T05:00:00.000Z'),
              },
            ],
          }),
          stage: untaggedWithNeighbour(),
        },
      );
      await preview(
        '58-member-compensated-for-the-order-is-refused',
        'a credit of reward kind compensation for the order key adv_sub1 names: order_compensated, read after the member',
        '7001',
        CLAIMANT,
        {
          world: plus({ lines: [compensation(USER2)] }),
          stage: withNeighbour(compensatedOrder),
        },
      );
      await preview(
        '58a-compensation-of-another-member-does-not-block',
        'the line belongs to OTHER: the read is scoped to the member asked for',
        '7001',
        CLAIMANT,
        {
          world: plus({ lines: [compensation(OTHER)] }),
          stage: withNeighbour(compensatedOrder),
        },
      );
      await preview(
        '58b-debit-line-for-the-order-does-not-block',
        'type debit, same member and key: only a credit counts',
        '7001',
        CLAIMANT,
        {
          world: plus({ lines: [compensation(USER2, { type: 'debit' })] }),
          stage: withNeighbour(compensatedOrder),
        },
      );
      await preview(
        '58c-line-of-another-reward-kind-does-not-block',
        'reward kind bonus, same member and key: only a compensation counts',
        '7001',
        CLAIMANT,
        {
          world: plus({
            lines: [compensation(USER2, { reward_kind: 'bonus' })],
          }),
          stage: withNeighbour(compensatedOrder),
        },
      );
      await preview(
        '58d-compensation-for-another-order-does-not-block',
        "a credit of reward kind compensation of the same member for another order key: the read asks for the order's own keys",
        '7001',
        CLAIMANT,
        {
          world: plus({
            lines: [
              compensation(USER2, {
                compensation_order: { order_number_key: 'ORDER-99999999' },
              }),
            ],
          }),
          stage: withNeighbour(compensatedOrder),
        },
      );
    });

    it('records each read of the preview failing on its own', async () => {
      const fails = (
        name: string,
        note: string,
        fail: AdminOptions['fail'],
        injected: string,
        options: AdminOptions = {},
      ) =>
        preview(name, note, '7001', CLAIMANT, {
          stage: untaggedWithNeighbour(),
          fail,
          injected,
          ...options,
        });
      await fails(
        '59-order-read-fails-and-nothing-else-runs',
        'the error reaches the caller',
        { collection: 'conversions', op: 'findOne' },
        'the order read (findOne on conversions) rejects',
      );
      await fails(
        '59a-count-of-rows-with-the-id-fails',
        'the order was read; the count rejects (injected) and reaches the caller',
        { collection: 'conversions', op: 'countDocuments' },
        'the count of rows with the id (countDocuments on conversions) rejects',
      );
      await fails(
        '59b-member-read-fails',
        'the order and the count were read; the member read rejects (injected)',
        { collection: 'users', op: 'findOne' },
        'the member read (findById on users) rejects',
      );
      await fails(
        '59c-compensation-read-fails',
        'the order was held, the member is live; the compensation read rejects (injected)',
        { collection: 'walletadjustments', op: 'findOne' },
        'the compensation read (findOne on walletadjustments) rejects',
        { stage: withNeighbour(compensatedOrder) },
      );
    });

    // ------------------------------------------------------------- the attach

    /** One `attachClaimMemberToUnattributedConversion` step. */
    const attach = (
      name: string,
      note: string,
      conversionId: string,
      options: AttachOptions = {},
    ) => {
      const kind = options.kind ?? 'legacy';
      const userId = options.userId ?? CLAIMANT;
      const reviewer = options.reviewer ?? REVIEWER;
      const reason = options.reason ?? REASON;
      const orderId =
        options.orderId === undefined ? ORDER_ID : options.orderId;
      const idempotencyKey = options.idempotencyKey ?? KEY;
      const audit = options.audit ?? 'appends';
      // The preview the admin took: made in the stage, its hash kept.
      let previewed: string | undefined;
      const takePreview = async () => {
        if (options.noPreview) return;
        const answer = await pick(kind).previewClaimAttach(
          conversionId,
          userId,
        );
        previewed = answer.attachable ? answer.state_hash : undefined;
      };
      return run(
        name,
        {
          method: 'attachClaimMemberToUnattributedConversion',
          note,
          conversion_id: conversionId,
          attach: {
            userId,
            reviewedBy: reviewer,
            reason,
            ...(orderId === null ? {} : { orderId }),
            idempotencyKey,
            audit,
          },
        },
        () =>
          pick(kind).attachClaimMemberToUnattributedConversion(conversionId, {
            userId,
            reviewedBy: reviewer,
            reason,
            ...(orderId === null ? {} : { orderId }),
            idempotencyKey,
            verifyStateHash: (stateHash: string) => {
              const matches =
                previewed !== undefined && stateHash === previewed;
              calls.verifyStateHash.push({ matches });
              return matches;
            },
            audit: async (
              change: unknown,
              session: ClientSession | undefined,
            ) => {
              calls.adminActivity.push({
                session: session !== undefined && session !== null,
                change,
              });
              if (audit === 'fails') {
                throw new Error('audit write down (injected)');
              }
            },
          }),
        {
          ...options,
          stage: stages(
            options.stage ?? (async () => undefined),
            takePreview,
            options.afterPreview ?? (async () => undefined),
          ),
        },
      );
    };

    it('records the claim attach of a held order, legacy writer', async () => {
      await attach(
        '80-held-pending-order-is-attached-to-the-member',
        'the member, the claim source and the claim record are written once, status restored to pending, the audit hook after the row moved, the score queue',
        '7001',
        { stage: untaggedWithNeighbour() },
      );
      await attach(
        '80a-order-id-of-the-request-is-left-out-of-the-record',
        'no orderId: raw has no claim_attach_order_id',
        '7001',
        { orderId: null, stage: untaggedWithNeighbour() },
      );
      await attach(
        '80b-amount-stored-as-text-is-left-out-of-the-write-guard',
        'payout stored as text, as a legacy row has it (direct write): the guard asks for no payout equality, because a cast filter could never match the text, so the attach goes on',
        '7001',
        { stage: stages(untaggedWithNeighbour(), set({ payout: '37.55' })) },
      );
      await attach(
        '81-held-approved-order-is-attached-and-restored-to-approved',
        'the approval time is stamped with the attach',
        '7001',
        { stage: untaggedWithNeighbour({ conversion_status: 'approved' }) },
      );
      await attach(
        '81a-approval-time-the-order-already-has-is-kept',
        'the stamp is write-once: partner_approved_at keeps its stored day (direct write)',
        '7001',
        {
          stage: stages(
            untaggedWithNeighbour({ conversion_status: 'approved' }),
            set({ partner_approved_at: new Date('2026-11-10T05:00:00.000Z') }),
          ),
        },
      );
      await attach(
        '81b-approved-attach-with-the-cashback-lock-on-runs-the-lock',
        'CASHBACK_LOCK_ENABLED=1: the attach locks the order it restored to approved',
        '7001',
        {
          env: LOCK,
          stage: untaggedWithNeighbour({ conversion_status: 'approved' }),
        },
      );
      await attach(
        '82-member-market-is-written-on-an-order-with-none',
        'attaching an SG member to an order that stores no market: the change and the row say SG',
        '7001',
        { userId: SG.toHexString(), stage: untaggedWithNeighbour() },
      );
      await attach(
        '82a-order-market-is-not-overwritten',
        'the order says TH (direct write), the member is SG: the row keeps TH',
        '7001',
        {
          userId: SG.toHexString(),
          stage: stages(untaggedWithNeighbour(), set({ market: 'TH' })),
        },
      );
      await attach(
        '82b-member-with-no-market-writes-no-market-on-the-order',
        'an account created before the market field existed: the payload carries no market and the row stays unmarked',
        '7001',
        {
          userId: NO_MARKET.toHexString(),
          world: plus({ users: [{ _id: NO_MARKET }] }),
          stage: untaggedWithNeighbour(),
        },
      );
      await attach(
        '83-keep-record-the-order-carries-is-not-written-back',
        'hold_keep is set (direct write of a record no Keep would make on this reason): the attach never writes it, the stored record stays',
        '7001',
        {
          stage: stages(
            untaggedWithNeighbour(),
            set({
              hold_keep: { at: HELD_AT, by: 'Synthetic Keeper', note: 'kept' },
            }),
          ),
        },
      );
    });

    it('records the claim attach refusals that write nothing', async () => {
      await attach(
        '84-blank-reviewer-is-refused-before-any-read',
        'whitespace only: no command',
        '7001',
        { reviewer: '   ', stage: untaggedWithNeighbour() },
      );
      await attach(
        '84a-blank-reason-is-refused-before-any-read',
        'whitespace only: no command',
        '7001',
        { reason: '   ', stage: untaggedWithNeighbour() },
      );
      await attach(
        '84b-blank-idempotency-key-is-refused-before-any-read',
        'whitespace only: no command',
        '7001',
        { idempotencyKey: '   ', stage: untaggedWithNeighbour() },
      );
      await attach(
        '84c-invalid-member-id-is-refused-before-any-read',
        'not 24 hex: no command',
        '7001',
        { userId: 'abc123', stage: untaggedWithNeighbour() },
      );
      await attach(
        '84d-service-with-no-lifecycle-refuses-before-any-read',
        'no lifecycle service: a bare status write would leave quest state behind; no command',
        '7001',
        { kind: 'bare', stage: untaggedWithNeighbour() },
      );
      await attach(
        '85-unknown-conversion-is-not-found',
        'one read, nothing written',
        '7777',
        { stage: untaggedWithNeighbour() },
      );
      await attach(
        '85a-conversion-id-that-is-not-a-number-is-a-cast-error',
        'the filter cannot be cast: the error reaches the caller before any command',
        'seven-thousand',
        { noPreview: true, stage: untaggedWithNeighbour() },
      );
      await attach(
        '86-same-request-again-replays-the-first-answer-and-writes-nothing',
        'the same member and the same idempotency key (a double press): attached, replayed, the status the first attach restored',
        '7001',
        { stage: stages(untaggedWithNeighbour(), attachedBefore) },
      );
      await attach(
        '86a-same-member-with-another-key-is-already-attached',
        'a second request for the member the order already has',
        '7001',
        {
          idempotencyKey: 'idem-claim-2',
          stage: stages(untaggedWithNeighbour(), attachedBefore),
        },
      );
      await attach(
        '86b-another-member-after-an-attach-is-refused-and-the-first-stays',
        'already_attached_other_user, naming the first member',
        '7001',
        {
          userId: SG.toHexString(),
          stage: stages(untaggedWithNeighbour(), attachedBefore),
        },
      );
      await attach(
        '87-conversion-id-another-network-also-holds-is-ambiguous',
        'two rows with the id: refused before the member is read (direct insert of the AccessTrade order after the Involve order)',
        '7001',
        { stage: stages(untaggedWithNeighbour(), accessTradeTwinAdded) },
      );
      await attach(
        '88-order-with-a-member-already-has-a-member-and-names-it',
        'aff_sub1 names a member (direct write): the refusal carries the member',
        '7001',
        {
          stage: stages(untaggedWithNeighbour(), set({ aff_sub1: tag(OTHER) })),
        },
      );
      await attach(
        '88a-network-rejected-original-is-refused-and-names-the-status',
        'original status rejected (direct write): the refusal carries the status, nothing is stamped',
        '7001',
        {
          stage: stages(
            untaggedWithNeighbour(),
            set({ 'raw.original_conversion_status': 'rejected' }),
          ),
        },
      );
      await attach(
        '88b-hold-for-lack-of-a-click-is-refused-as-the-wrong-reason',
        "unmatched_attribution is the release's: the refusal carries neither member nor status",
        '7001',
        {
          stage: stages(
            stagePull(untagged({ conversion_id: 6999 })),
            stagePull(p({ aff_sub1: tag(OTHER) })),
          ),
        },
      );
      await attach(
        '88c-member-with-no-account-is-refused',
        'user_not_found',
        '7001',
        {
          userId: NO_ACCOUNT.toHexString(),
          stage: untaggedWithNeighbour(),
        },
      );
      await attach(
        '88d-member-compensated-for-the-order-is-refused',
        'order_compensated: refused before the state hash is compared',
        '7001',
        {
          world: plus({ lines: [compensation(USER2)] }),
          stage: withNeighbour(compensatedOrder),
        },
      );
      await attach(
        '89-order-changed-after-the-preview-is-preview_stale-and-writes-nothing',
        'the payout moved after the admin looked (direct write): the state hash no longer matches, no lifecycle write, no audit row',
        '7001',
        {
          stage: untaggedWithNeighbour(),
          afterPreview: set({ payout: 40 }),
        },
      );
      await attach(
        '89a-member-moved-to-another-market-after-the-preview-is-preview_stale',
        'the member row changed after the preview (direct write of the market): the hash covers the member too',
        '7001',
        {
          stage: untaggedWithNeighbour(),
          afterPreview: async () => {
            await rig.models.users.collection.updateOne(
              { _id: USER2 },
              { $set: { market: 'MY' } },
            );
          },
        },
      );
    });

    // --------------------------------------------------------- two at once

    // The order moves between the attach's checks and its write: a rival writes
    // through the second connection just before the lifecycle's guarded write.
    const attachedByRival = (user: typeof USER, key: string): Row => ({
      conversion_status: 'pending',
      flagged: false,
      user_id: user,
      attribution_source: 'member_claim',
      'raw.claim_attached_at': RIVAL_AT.toISOString(),
      'raw.claim_attached_by': 'Rival Reviewer',
      'raw.claim_attached_user_id': user.toHexString(),
      'raw.claim_attach_reason': REASON,
      'raw.claim_attach_idempotency_key': key,
    });

    it('records an attach whose order moved after its checks, legacy writer', async () => {
      const race = (
        name: string,
        note: string,
        fields: Row,
        options: AttachOptions = {},
      ) =>
        attach(name, note, '7001', {
          stage: untaggedWithNeighbour(),
          rival: { ...firstWrite, act: rivalSets(fields) },
          injected:
            'a rival writes the order through a second connection just before the lifecycle write',
          ...options,
        });
      await race(
        '90-same-request-attached-it-meanwhile-and-the-first-answer-replays',
        'a double press: the guarded write matches nothing, the answer is read from the row and replays the first attach (attached, replayed); no audit row of its own',
        attachedByRival(USER2, KEY),
      );
      await race(
        '90a-another-member-was-attached-meanwhile',
        'already_attached_other_user, naming the member the rival attached',
        attachedByRival(SG, 'idem-rival'),
      );
      await race(
        '90b-member-written-alone-meanwhile-trips-the-backfill-fence',
        'only user_id and attribution_source appear (the status stays held): the write that backfills them matches nothing while the guard still holds, so the lifecycle parks it as an immutable attribution conflict: lifecycle_quarantined',
        { user_id: OTHER, attribution_source: 'member_claim' },
      );
      await race(
        '90c-member-and-another-hold-written-meanwhile-answer-with-the-member',
        'user_id appears together with raw.original_flag_reason: the guard fails on the second, and the answer read from the row refuses as already_has_member, naming the member',
        { user_id: OTHER, 'raw.original_flag_reason': 'amount_out_of_range' },
      );
      await race(
        '91-status-changed-meanwhile-fails-the-status-clause',
        'the order is approved by another path: not_quarantined',
        { conversion_status: 'approved' },
      );
      await race(
        '91a-reason-changed-meanwhile-fails-the-reason-clause',
        'unmatched_attribution written over unattributed_manual_link: wrong_flag_reason',
        { flag_reason: 'unmatched_attribution' },
      );
      await race(
        '91b-network-rejection-meanwhile-fails-the-original-status-clause',
        'raw.original_conversion_status becomes rejected: original_status_not_releasable, never paid',
        { 'raw.original_conversion_status': 'rejected' },
      );
      await race(
        '91c-other-hold-recorded-meanwhile-fails-the-other-hold-clause',
        'raw.original_flag_reason appears: other_hold_recorded',
        { 'raw.original_flag_reason': 'amount_out_of_range' },
      );
      await race(
        '91d-order-waiting-for-a-rate-meanwhile-fails-the-fx-clause',
        'ingest_fx_pending becomes true: fx_pending',
        { ingest_fx_pending: true },
      );
      await race(
        '91e-points-added-meanwhile-fail-the-paid-clause',
        'add_point becomes true: already_paid',
        { add_point: true },
      );
      await race(
        '91f-payout-changed-meanwhile-fails-the-payout-clause',
        'the stale copy is not written back: preview_stale, the admin previews the new amount',
        { payout: 40 },
      );
      await race(
        '91g-sale-amount-changed-meanwhile-fails-the-sale-amount-clause',
        'preview_stale',
        { sale_amount: 1300 },
      );
      await race(
        '91h-currency-changed-meanwhile-fails-the-currency-clause',
        'preview_stale',
        { currency: 'USD' },
      );
      await attach(
        '91i-order-removed-meanwhile-is-not-found',
        'the guarded write matches nothing and the row is gone: not_found',
        '7001',
        {
          stage: untaggedWithNeighbour(),
          rival: {
            ...firstWrite,
            act: rivalDeletes,
          },
          injected:
            'a rival deletes the order through a second connection just before the lifecycle write',
        },
      );
    });

    it('records an attach under the update guard when the order keeps moving', async () => {
      await attach(
        '92-update-guard-on-row-touched-once-is-attached-on-the-second-try',
        'CONVERSION_UPDATE_GUARD_ENABLED=1: the first guarded write finds the row moved, the lifecycle reads it again and the second write attaches the member',
        '7001',
        {
          env: GUARD,
          stage: untaggedWithNeighbour(),
          rival: touching(),
          injected:
            'a rival touches updatedAt through a second connection before the first guarded write only',
        },
      );
      await attach(
        '92a-update-guard-on-row-touched-on-every-try-is-lifecycle_rejected',
        'three tries each find the row moved: conversion_update_raced is logged and the lifecycle answers stale, which the attach reports as lifecycle_rejected (unlike the release, it does not read the row again); nothing is written, no audit row',
        '7001',
        {
          env: GUARD,
          stage: untaggedWithNeighbour(),
          rival: { ...touching(), every: true },
          injected:
            'a rival touches updatedAt through a second connection before every guarded write',
        },
      );
    });

    // ------------------------------------------------------ the task-v2 writer

    it('records the claim attach on the task-v2 writer, which opens a transaction', async () => {
      const untaggedV2 = (over: Row = {}) =>
        withNeighbour(untagged(over), {}, 'v2');
      await attach(
        '100-v2-held-pending-order-is-attached-in-a-transaction',
        'the audit hook runs inside the transaction of the applied write, the journal and the outbox are written',
        '7001',
        { kind: 'v2', stage: untaggedV2() },
      );
      await attach(
        '100a-v2-held-approved-order-is-attached-in-a-transaction',
        'approval time stamped with the status in the same write',
        '7001',
        { kind: 'v2', stage: untaggedV2({ conversion_status: 'approved' }) },
      );
      await attach(
        '101-v2-same-request-attached-it-meanwhile-and-the-first-answer-replays',
        'the rival commits after the transaction snapshot: WriteConflict, the driver runs the transaction again, the guard read fails, nothing is written',
        '7001',
        {
          kind: 'v2',
          stage: untaggedV2(),
          rival: { ...firstWrite, act: rivalSets(attachedByRival(USER2, KEY)) },
          injected:
            'a rival writes the order through a second connection just before the transaction write',
        },
      );
      await attach(
        '101a-v2-payout-changed-meanwhile-is-preview_stale',
        'the guard read finds the payout moved: preview_stale',
        '7001',
        {
          kind: 'v2',
          stage: untaggedV2(),
          rival: { ...firstWrite, act: rivalSets({ payout: 40 }) },
          injected:
            'a rival changes the payout through a second connection just before the transaction write',
        },
      );
      await attach(
        '101b-v2-order-removed-meanwhile-is-not-found',
        'the retried transaction finds no row: not_found',
        '7001',
        {
          kind: 'v2',
          stage: untaggedV2(),
          rival: {
            ...firstWrite,
            act: rivalDeletes,
          },
          injected:
            'a rival deletes the order through a second connection just before the transaction write',
        },
      );
    });

    // ------------------------------------------------------ the lifecycle parks it

    it('records the attach the lifecycle parks as a merchant order conflict', async () => {
      await attach(
        '110-merchant-order-another-order-holds-parks-the-attach',
        'the lifecycle refuses the restored order (merchant order identity conflict): lifecycle_quarantined, the quarantine record written, no audit row, the member is not attached',
        '7001',
        {
          world: plus({ conversions: [orderHeldByAnother('ORDER-90001')] }),
          stage: stagePull(untagged({ adv_sub2: 'ORDER-90001' })),
        },
      );
      await attach(
        '110a-v2-merchant-order-another-order-holds-parks-the-attach',
        'the same on the task-v2 writer: the quarantine record is written in the transaction',
        '7001',
        {
          kind: 'v2',
          world: plus({ conversions: [orderHeldByAnother('ORDER-90001')] }),
          stage: stagePull(untagged({ adv_sub2: 'ORDER-90001' }), {}, 'v2'),
        },
      );
    });

    // ------------------------------------------------------ store failures

    it('records each store call of the attach failing on its own', async () => {
      const attachFails = (
        name: string,
        note: string,
        options: AttachOptions,
        injected: string,
      ) =>
        attach(name, note, '7001', {
          stage: untaggedWithNeighbour(),
          injected,
          ...options,
        });
      await attachFails(
        '120-order-read-fails-and-nothing-else-runs',
        'the error reaches the caller; no write',
        { fail: { collection: 'conversions', op: 'findOne' } },
        'the first read of conversions (findOne) rejects',
      );
      await attachFails(
        '120a-count-of-rows-with-the-id-fails',
        'the order was read; the count rejects (injected) and reaches the caller',
        { fail: { collection: 'conversions', op: 'countDocuments' } },
        'the count of rows with the id (countDocuments on conversions) rejects',
      );
      await attachFails(
        '120b-member-read-fails',
        'the member read rejects (injected) and reaches the caller',
        { fail: { collection: 'users', op: 'findOne' } },
        'the member read (findById on users) rejects',
      );
      await attachFails(
        '120c-compensation-read-fails',
        'the compensation read rejects (injected) and reaches the caller',
        {
          fail: { collection: 'walletadjustments', op: 'findOne' },
          stage: withNeighbour(compensatedOrder),
        },
        'the compensation read (findOne on walletadjustments) rejects',
      );
      await attachFails(
        '121-lifecycle-write-fails-and-the-order-stays-held',
        'legacy writer: the guarded write rejects (injected): no member, no audit row, the score is not queued',
        { fail: { collection: 'conversions', op: 'findOneAndUpdate' } },
        'the lifecycle write (findOneAndUpdate) rejects',
      );
      await attachFails(
        '121a-audit-hook-fails-after-the-legacy-write-and-the-caller-hears-it',
        'no transaction on this path: the order is already attached, the hook rejects (injected), so the call rejects; the score is not queued',
        { audit: 'fails' },
        'the audit hook (appendRequired) rejects after the write',
      );
      await attachFails(
        '121b-v2-audit-hook-fails-and-the-transaction-aborts',
        'the hook rejects (injected) inside the transaction: it aborts, the order stays held, no member',
        {
          kind: 'v2',
          audit: 'fails',
          stage: withNeighbour(untagged(), {}, 'v2'),
        },
        'the audit hook (appendRequired) rejects inside the transaction',
      );
      await attachFails(
        '121c-v2-transaction-write-fails-and-the-order-stays-held',
        'the transaction write rejects (injected) before the driver: the transaction aborts, nothing is attached',
        {
          kind: 'v2',
          stage: withNeighbour(untagged(), {}, 'v2'),
          fail: { collection: 'conversions', op: 'findOneAndUpdate' },
        },
        'the transaction write (findOneAndUpdate) rejects',
      );
      await attachFails(
        '122-answer-read-after-a-lost-race-fails-and-the-error-reaches-the-caller',
        'another request attached it meanwhile; the fourth read of conversions (the answer, after the guard read) rejects (injected)',
        {
          rival: {
            ...firstWrite,
            act: rivalSets(attachedByRival(USER2, KEY)),
          },
          fail: { collection: 'conversions', op: 'findOne', nth: 4 },
        },
        'a rival writes first through a second connection; the fourth read of conversions (findOne: the order, the lifecycle, the guard, then the answer) rejects',
      );
      await attachFails(
        '123-lock-write-fails-after-the-attach-and-the-attach-stands',
        'CASHBACK_LOCK_ENABLED=1: the lock write rejects (injected) after the order moved: logged, the attach is answered',
        {
          env: LOCK,
          stage: untaggedWithNeighbour({ conversion_status: 'approved' }),
          fail: { collection: 'conversions', op: 'updateOne' },
        },
        'the cashback lock write (updateOne on conversions) rejects',
      );
    });
  },
);
