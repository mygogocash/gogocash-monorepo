import {
  heldMemberId,
  heldShopTarget,
} from 'src/admin/money-operations/held-click-proof-shop';
import type { ConversionLifecycleOutcome } from 'src/quest-task-engine/conversion-lifecycle.service';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
} from 'src/test-support/local-postgres';

import {
  GUARD,
  LOCK,
  SG,
  USER2,
  plus,
  stamp,
  tag,
  type Env,
  type Row,
} from './testing/conversion-ingest-recording.postgres';
import {
  RIVAL_AT,
  firstWrite,
  orderHeldByAnother,
  p,
  rivalDeletes,
  rivalSets,
  touching,
  usePgAdminRig,
  type PgAdminOptions,
} from './testing/conversion-ingest-admin.postgres';

// The exchange-rate lookup is the one call that leaves the process (an
// exchange-rate website). It is replaced by a stand-in whose calls are
// recorded; everything else in `utils/helper` is the real module.
const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

/**
 * #6466 Part 3, the reviewed release. The commands and the answers of
 * `ConversionIngestService.releaseQuarantinedAttribution` (#1874, #5185),
 * recorded on the code before its database calls move behind the data-access
 * layer. Parts 1 and 2 record the postback and pull entry points
 * (`conversion-ingest.recorded.mongo.spec.ts`,
 * `conversion-ingest.pull.recorded.mongo.spec.ts`); the keep, the claim attach
 * and the held click proofs have a spec each. The harness is shared
 * (`./testing/`). Each step runs on a real MongoDB replica set
 * (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback URI)
 * and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-admin-release/`.
 *
 * CALLERS. `AdminService.releaseQuarantinedConversion` (the conversion table's
 * Release, which waits for the click proof) and, through it, the held
 * decide (`AdminMoneyOperationsService`, whose preview read the proof). Both
 * pass the reviewer's label, an optional note and the audit hook
 * (`afterApplyInTransaction`, `AdminActivityService.appendRequired`), which a
 * stand-in records. The table's Release also passes `clickProofReadable`: a
 * stand-in with the same rule (`heldMemberId`, `heldShopTarget`, then the two
 * proof reads of the real service, here one after the other so the commands
 * keep one order); a failed read makes it answer false, as the admin service
 * does. The held decide passes none.
 *
 * REAL: the service, the conversion lifecycle with its legacy writer (the one
 * production runs today) and, in the `v2` steps, its task-v2 writer (a MongoDB
 * transaction), the `withdraw/` helpers (cashback lock), the flagged programme
 * hold service. Every held order is stored by the real service, the way
 * production stores it: a pull for a member with no link (`unmatched_attribution`),
 * a postback for the two postback-trust holds, and an earlier release or keep
 * made through the service. A few fields no writer produces (a null receipt, a
 * forged amount, a hold time of a switch that is now off) are set by a direct
 * write after that, and the step name says so. STUBBED, with every call
 * recorded: analytics, notifications, the provisional score queue, sponsor
 * attribution, tracking taps, the partner order notice log, the rejection reason
 * queue, the task-v2 transaction gate, the revision fence, the exchange rate
 * lookup, the audit hook and the click proof.
 *
 * KEPT, per step: the call; what it answered or threw; the Nest log lines
 * (log, warn and error); the calls the stand-ins received; the driver commands
 * on every collection of the step's database; and the rows left behind
 * (conversions, ledger lines, transitions, quarantines, outbox). Stored rows
 * are recorded with their keys sorted, generated ids are numbered by first
 * appearance in the step, and `inTransaction` and the commit and abort rows are
 * kept (see `./testing/conversion-ingest-recording.ts`). Every step that writes
 * starts with a second order of another member, stored first, in the same state
 * (steps 03 and 03a: a held order of SG; steps 22 and 52: the approved order
 * that holds the merchant order): a write that lost its `conversion_id` clause
 * would land on it. The steps that write nothing and name no clause (10, 11, 12a,
 * 14, 15) have none.
 *
 * INJECTED, not real: a failure injected before the driver (`fail`) sends no
 * command of its own, so a recording shows it by its effect (the error, the
 * abort, the rows). The step's recorded call carries an `injected` line saying
 * so. A rival writer (`rival`) writes through a second connection that does not
 * monitor commands, just before the store call the step names, so the race is
 * real and the rival's write is no command of the step. A key written after a
 * transaction's snapshot is a WriteConflict the driver retries itself.
 *
 * Not recorded: the lifecycle outcomes `duplicate`, `stale` (other than the
 * guard's `conversion_update_raced`) and `ignored_regression`, which the
 * release maps to `lifecycle_rejected` (no state a held row can hold reaches
 * them: an admin write is never a backwards move, and a payload that changes
 * the status is never a duplicate); that branch is pinned with fake outcomes by
 * `conversion-quarantine-release.spec.ts`. The `now` option, which no caller
 * passes.
 *
 * A step's clock is 12:00 on 17 Nov 2026 in Bangkok plus its own number in
 * minutes (a letter suffix shares its number's clock). Every id is synthetic,
 * hosts end in `example.test`, and the clock and the environment variables are
 * set per step and restored in `finally`. A failed step does not stop the later
 * steps of its test: every failure is listed when the test ends.
 */
externalPostgresConfigured();
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;

const REVIEWER = 'Synthetic Reviewer';

/** What a release step may set, on top of the shared options. */
type ReleaseOptions = PgAdminOptions & {
  /** The reviewer's label; default `Synthetic Reviewer`. */
  reviewer?: string;
  /** The reviewer's note. */
  note?: string;
  /** The audit hook the admin passes: written, failing, or not passed. */
  audit?: 'appends' | 'fails' | 'none';
  /** The click proof the conversion table's release waits for. */
  proof?: 'none' | 'reads';
};

const PROGRAMME: Env = { PROGRAMME_NO_CASHBACK_HOLD_ENABLED: '1' };
const CAP_GUARD: Env = { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' };
const CAP_DRY_RUN: Env = { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: 'dry-run' };

describePostgres(
  'conversion ingest reviewed release, recorded on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(240_000);

    const { rig, run, stagePull, stagePostback, withNeighbour, withoutRate } =
      usePgAdminRig({
        recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-admin-release`,
        schemaPrefix: 'recorded_ingest_release',
        fxToUsd: mockFxToUsd,
        callKeys: ['clickProof'],
      });
    const { calls, pick, setRow, stages } = rig;

    /** The held order of USER2, who has no link: held for lack of a click. */
    const held = (over: Row = {}): Row => p({ aff_sub1: tag(USER2), ...over });
    /** The same, with the order of another member stored before it. */
    const heldWithNeighbour = (over: Row = {}) => withNeighbour(held(over));
    /** A direct write on the order of the step (id 7001). */
    const set = (fields: Row) => setRow({ conversion_id: 7001 }, fields);

    /** One `releaseQuarantinedAttribution` step, called as the admin calls it. */
    const release = (
      name: string,
      note: string,
      conversionId: string,
      options: ReleaseOptions = {},
    ) => {
      const kind = options.kind ?? 'legacy';
      const reviewer = options.reviewer ?? REVIEWER;
      const audit = options.audit ?? 'appends';
      const proof = options.proof ?? 'none';
      // `AdminService.clickProofReadable`, with the two reads one after the
      // other, so the commands of a step sit in one fixed order.
      const clickProofReadable = async (
        row: Record<string, unknown>,
      ): Promise<boolean> => {
        const memberId = heldMemberId(row);
        const target = memberId === null ? null : heldShopTarget(row, memberId);
        calls.clickProof.push({
          conversion_id: row.conversion_id,
          reads: target === null ? null : `${target.source} ${target.offerId}`,
        });
        if (memberId === null || target === null) return true;
        try {
          const { offerId, source, merchantId } = target;
          await pick(kind).issuedMintIds(memberId, offerId, source, merchantId);
          await pick(kind).earliestIssuedMintAt(
            memberId,
            offerId,
            source,
            merchantId,
          );
          return true;
        } catch {
          return false;
        }
      };
      return run(
        name,
        {
          method: 'releaseQuarantinedAttribution',
          note,
          conversion_id: conversionId,
          release: {
            reviewedBy: reviewer,
            ...(options.note ? { note: options.note } : {}),
            audit,
            clickProof: proof,
          },
        },
        () =>
          pick(kind).releaseQuarantinedAttribution(conversionId, {
            reviewedBy: reviewer,
            note: options.note,
            ...(audit === 'none'
              ? {}
              : {
                  afterApplyInTransaction: async (
                    session: unknown | undefined,
                    outcome: ConversionLifecycleOutcome,
                  ) => {
                    calls.adminActivity.push({
                      session:
                        (session !== undefined && session !== null) ||
                        kind === 'v2',
                      outcome: outcome.outcome,
                    });
                    if (audit === 'fails') {
                      throw new Error('audit write down (injected)');
                    }
                  },
                }),
            ...(proof === 'none' ? {} : { clickProofReadable }),
          }),
        options,
      );
    };

    // The state an earlier reviewer's work leaves, made through the service.
    const keptBefore = async () => {
      await pick('legacy').recordQuarantineKeep('7001', {
        keptBy: 'Synthetic Keeper',
        note: 'kept for review',
        now: new Date(),
      });
    };
    /** The stamp a Keep left in `raw` before the keep record existed (#5218). */
    const keptWithOnlyTheStamp = set({
      'raw.hold_kept_at': '2026-11-16T05:00:00.000Z',
      'raw.hold_kept_by': 'Synthetic Keeper',
      'raw.hold_kept_note': 'kept for review',
    });
    const releasedBefore = async () => {
      await pick('legacy').releaseQuarantinedAttribution('7001', {
        reviewedBy: 'Earlier Reviewer',
      });
    };
    // The two postback-trust holds, stored by the real postback. The order of
    // another member (SG, who has a link) is stored first, in the same state.
    /** A purchase dated ten days before USER's first link: held `predates_mint`. */
    const OLD_PURCHASE = stamp(new Date('2026-10-20T05:00:00.000Z'));
    const heldPredatesMint = stages(
      stagePostback({
        conversion_id: '6999',
        aff_sub: tag(SG),
        datetime_conversion: OLD_PURCHASE,
      }),
      stagePostback({ datetime_conversion: OLD_PURCHASE }),
    );
    /** A first-seen approval of a postback: held `unconfirmed_first_approval`. */
    const heldFirstApproval = stages(
      stagePostback({
        conversion_id: '6999',
        aff_sub: tag(SG),
        status: 'approved',
      }),
      stagePostback({ status: 'approved' }),
    );

    // ------------------------------------------------------------- applied

    it('records the reviewed release of a held order, legacy writer', async () => {
      await release(
        '01-held-pending-order-is-released-and-restored-to-pending',
        'no click proof (the held decide): the receipt, the release record, the audit hook after the row moved, the score queue',
        '7001',
        { stage: heldWithNeighbour() },
      );
      await release(
        '01a-reviewer-note-is-kept-on-the-release-record',
        'raw.release_note',
        '7001',
        { note: 'Checked the partner statement', stage: heldWithNeighbour() },
      );
      await release(
        '02-held-approved-order-is-released-and-restored-to-approved',
        'original status approved: the approval time is stamped with the release',
        '7001',
        { stage: heldWithNeighbour({ conversion_status: 'approved' }) },
      );
      await release(
        '02a-approval-time-the-order-already-has-is-kept',
        'the stamp is write-once: partner_approved_at keeps its stored day',
        '7001',
        {
          stage: stages(
            heldWithNeighbour({ conversion_status: 'approved' }),
            set({ partner_approved_at: new Date('2026-11-10T05:00:00.000Z') }),
          ),
        },
      );
      await release(
        '02b-approval-time-stored-as-null-is-stamped',
        'a held row that stores the approval time as null gets the release time',
        '7001',
        {
          stage: stages(
            heldWithNeighbour({ conversion_status: 'approved' }),
            set({ partner_approved_at: null }),
          ),
        },
      );
      await release(
        '02c-paid-original-is-answered-as-paid-and-stored-as-approved-and-dated',
        'a row held before the paid word was folded keeps `paid` as its original status (direct write): the answer names it, the lifecycle folds it to approved, the approval time is stamped',
        '7001',
        {
          stage: stages(
            heldWithNeighbour({ conversion_status: 'approved' }),
            set({ 'raw.original_conversion_status': 'paid' }),
          ),
        },
      );
      await release(
        '02d-amount-stored-as-text-is-left-out-of-the-write-guard',
        'payout stored as text, as a legacy row has it (direct write): the guard asks for no payout equality, because a cast filter could never match the text, so the release goes on',
        '7001',
        { stage: stages(heldWithNeighbour(), set({ payout: '37.55' })) },
      );
      await release(
        '03-hold-of-a-purchase-dated-before-the-first-link-is-released',
        'predates_mint, stored by a postback',
        '7001',
        { stage: heldPredatesMint },
      );
      await release(
        '03a-hold-of-a-first-seen-approval-is-released',
        'unconfirmed_first_approval, stored by a postback',
        '7001',
        { stage: heldFirstApproval },
      );
      await release(
        '04-kept-order-is-released-and-keeps-its-keep-record',
        'the Keep made through the service stays: the release never writes hold_keep back',
        '7001',
        { stage: stages(heldWithNeighbour(), keptBefore) },
      );
      await release(
        '04a-order-kept-before-the-keep-record-existed-keeps-its-stamp',
        'raw.hold_kept_* stays in the stored raw (direct write of the old stamp)',
        '7001',
        { stage: stages(heldWithNeighbour(), keptWithOnlyTheStamp) },
      );
      await release(
        '05-approved-release-with-the-cashback-lock-on-runs-the-lock',
        'CASHBACK_LOCK_ENABLED=1: the release locks the order it restored to approved',
        '7001',
        {
          env: LOCK,
          stage: heldWithNeighbour({ conversion_status: 'approved' }),
        },
      );
      await release(
        '05a-pending-release-with-the-cashback-lock-on-locks-nothing',
        'the lock reads a pending order and leaves it',
        '7001',
        { env: LOCK, stage: heldWithNeighbour() },
      );
      await release(
        '06-score-queue-off-enqueues-nothing',
        'enabledForIngestion answers false',
        '7001',
        { score: 'off', stage: heldWithNeighbour() },
      );
      await release(
        '06a-score-queue-down-is-logged-and-the-release-stands',
        'the enqueue rejects (injected): one error line, the release is answered',
        '7001',
        {
          score: 'fails',
          stage: heldWithNeighbour(),
          injected: 'the provisional score enqueue rejects',
        },
      );
    });

    // ------------------------------------------------------------- refused

    it('records the refusals the release makes from the order it read', async () => {
      await release(
        '10-blank-reviewer-is-refused-before-any-read',
        'whitespace only: no command',
        '7001',
        { reviewer: '   ', stage: stagePull(held()) },
      );
      await release(
        '11-service-with-no-lifecycle-refuses-before-any-read',
        'no lifecycle service: a bare status write is what the release exists to avoid; no command',
        '7001',
        { kind: 'bare', stage: stagePull(held()) },
      );
      await release(
        '12-unknown-conversion-is-not-found',
        'one read, nothing written',
        '7777',
        { stage: heldWithNeighbour() },
      );
      await release(
        '12a-conversion-id-that-is-not-a-number-is-a-cast-error',
        'the filter cannot be cast: the error reaches the caller and no command is sent',
        'seven-thousand',
        { stage: stagePull(held()) },
      );
      await release(
        '13-order-released-before-is-already-released',
        'the receipt is the decision: the answer names the status the first release restored; nothing is written',
        '7001',
        { stage: stages(heldWithNeighbour(), releasedBefore) },
      );
      await release(
        '13a-receipt-stored-as-null-is-already-released',
        'any hold_release field closes the hold, readable or not (direct write)',
        '7001',
        { stage: stages(heldWithNeighbour(), set({ hold_release: null })) },
      );
      await release(
        '13b-receipt-stored-as-text-is-already-released',
        'a malformed receipt closes the hold too (direct write)',
        '7001',
        {
          stage: stages(heldWithNeighbour(), set({ hold_release: 'released' })),
        },
      );
      await release(
        '14-order-that-is-not-held-is-not-quarantined',
        'an approved order of a member with a link',
        '7001',
        { stage: stagePull(p({ conversion_status: 'approved' })) },
      );
      await release(
        '15-held-order-waiting-for-an-exchange-rate-is-refused-and-not-stamped',
        'fx_pending: the row is released only after a pull prices it',
        '7001',
        { stage: withoutRate(stagePull(held({ currency: 'SGD' }))) },
      );
      await release(
        '16-hold-for-an-untagged-link-is-refused-as-the-wrong-reason',
        'unattributed_manual_link belongs to the claim attach: nothing is stamped',
        '7001',
        { stage: withNeighbour(p({ aff_sub1: undefined })) },
      );
      await release(
        '16a-amount-out-of-range-hold-is-refused-as-the-wrong-reason',
        'a reason the release never lifts (direct write of the reason)',
        '7001',
        {
          stage: stages(
            heldWithNeighbour(),
            set({ flag_reason: 'amount_out_of_range' }),
          ),
        },
      );
      await release(
        '17-hold-with-no-recorded-original-status-is-refused',
        'raw stored as {} (direct write): original_status_missing, not stamped',
        '7001',
        { stage: stages(heldWithNeighbour(), set({ raw: {} })) },
      );
      await release(
        '17a-blank-original-status-is-refused-as-missing',
        'a blank text counts as none (direct write)',
        '7001',
        {
          stage: stages(
            heldWithNeighbour(),
            set({ 'raw.original_conversion_status': '  ' }),
          ),
        },
      );
      await release(
        '17b-order-with-raw-stored-as-null-has-no-original-status',
        'a legacy row with no raw at all (direct write of null)',
        '7001',
        { stage: stages(heldWithNeighbour(), set({ raw: null })) },
      );
      for (const [name, word] of [
        ['18-network-rejected-original-is-refused-and-stamped', 'rejected'],
        ['18a-reversed-original-is-refused-and-stamped', 'reversed'],
        ['18b-original-status-nobody-listed-is-refused-and-stamped', 'on_hold'],
      ] as const) {
        await release(
          name,
          `original status ${word} (direct write): the allowlist refuses it, the refusal is recorded on the row with dotted $set only`,
          '7001',
          {
            stage: stages(
              heldWithNeighbour(),
              set({ 'raw.original_conversion_status': word }),
            ),
          },
        );
      }
      await release(
        '19-amount-above-the-cap-is-refused-by-the-integrity-guard-and-stamped',
        'payout over 10,000,000 behind a releasable reason (direct write): integrity_hold',
        '7001',
        {
          stage: stages(heldWithNeighbour(), set({ payout: 20_000_000 })),
        },
      );
      await release(
        '19a-forged-bonus-name-is-refused-by-the-integrity-guard-and-stamped',
        'offer_name referral_bonus_conversion behind a releasable reason (direct write): integrity_hold',
        '7001',
        {
          stage: stages(
            heldWithNeighbour(),
            set({ offer_name: 'referral_bonus_conversion' }),
          ),
        },
      );
      const programmeHeld = stages(
        heldWithNeighbour(),
        set({
          programme_cashback_held_at: new Date('2026-11-16T05:00:00.000Z'),
        }),
      );
      await release(
        '20-order-carrying-the-programme-hold-time-waits-for-that-hold',
        'switch on (direct write of the hold time): programme_hold, nothing stamped, nothing written',
        '7001',
        { env: PROGRAMME, stage: programmeHeld },
      );
      await release(
        '20a-programme-hold-time-with-the-switch-off-releases-as-today',
        'switch unset: the same order is released',
        '7001',
        { stage: programmeHeld },
      );
      const capHeld = stages(
        heldWithNeighbour(),
        set({ cap_currency_held_at: new Date('2026-11-16T05:00:00.000Z') }),
      );
      await release(
        '21-order-carrying-the-cap-currency-hold-time-waits-for-that-hold',
        'switch 1 (direct write of the hold time): cap_currency_hold, nothing stamped',
        '7001',
        { env: CAP_GUARD, stage: capHeld },
      );
      await release(
        '21a-cap-currency-hold-time-with-the-dry-run-switch-waits-too',
        'switch dry-run still refuses (review L1 of #5438)',
        '7001',
        { env: CAP_DRY_RUN, stage: capHeld },
      );
      await release(
        '21b-cap-currency-hold-time-with-the-switch-off-releases-as-today',
        'switch unset: the same order is released',
        '7001',
        { stage: capHeld },
      );
      await release(
        '22-merchant-order-another-order-holds-parks-the-release',
        'the lifecycle refuses the restored order (merchant order identity conflict): lifecycle_quarantined, stamped on the row, the quarantine record written',
        '7001',
        {
          world: plus({ conversions: [orderHeldByAnother('ORDER-90001')] }),
          stage: stagePull(held({ adv_sub2: 'ORDER-90001' })),
        },
      );
    });

    // --------------------------------------------------------- click proof

    it('records the click proof the conversion table waits for', async () => {
      await release(
        '30-click-proof-of-a-member-with-no-link-is-read-and-the-release-goes-on',
        'the two proof reads find nothing; the release is not refused for that',
        '7001',
        { proof: 'reads', stage: heldWithNeighbour() },
      );
      await release(
        '30a-click-proof-reads-the-members-link-and-the-release-goes-on',
        'predates_mint hold of a member who has a link: the reads find it',
        '7001',
        { proof: 'reads', stage: heldPredatesMint },
      );
      await release(
        '30b-click-proof-that-cannot-be-read-refuses-and-writes-nothing',
        'the proof read fails (injected), so the callback answers false: click_proof_unread, no refusal stamped, no lifecycle write',
        '7001',
        {
          proof: 'reads',
          stage: heldWithNeighbour(),
          fail: { collection: 'deeplinks', op: 'find' },
          injected: 'the links read (find on deeplinks) rejects',
        },
      );
      await release(
        '30c-order-refused-for-its-own-reason-is-never-asked-about-its-click-proof',
        'original status rejected: the row refusal answers first, the callback is not called, no proof read',
        '7001',
        {
          proof: 'reads',
          stage: stages(
            heldWithNeighbour(),
            set({ 'raw.original_conversion_status': 'rejected' }),
          ),
        },
      );
    });

    // ------------------------------------------------------ two at once

    // The order moves between the release's checks and its write: a rival
    // writes through the second connection just before the lifecycle's guarded
    // write, as a second release, a partner notice or an admin edit would.
    const anotherRelease: Row = {
      conversion_status: 'pending',
      flagged: false,
      hold_release: {
        at: RIVAL_AT,
        by: 'Rival Reviewer',
        reason: 'unmatched_attribution',
      },
      'raw.released_at': RIVAL_AT.toISOString(),
      'raw.released_by': 'Rival Reviewer',
      'raw.released_from_status': 'quarantined',
    };

    it('records a release whose order moved after its checks, legacy writer', async () => {
      const race = (
        name: string,
        note: string,
        fields: Row,
        options: ReleaseOptions = {},
      ) =>
        release(name, note, '7001', {
          stage: heldWithNeighbour(),
          rival: { ...firstWrite, act: rivalSets(fields) },
          injected:
            'a rival writes the order through a second connection just before the lifecycle write',
          ...options,
        });
      await race(
        '40-another-release-wrote-first-so-this-one-answers-already-released',
        'the guarded write matches nothing: no receipt, no audit row, no stamp; the answer is read from the row and names the status the first release restored',
        anotherRelease,
      );
      await race(
        '40a-a-receipt-alone-fails-the-no-receipt-clause-of-the-guard',
        'only hold_release appears (the status stays quarantined): already_released',
        { hold_release: anotherRelease.hold_release },
      );
      await race(
        '41-hold-reason-changed-meanwhile-fails-the-reason-clause',
        'predates_mint written over unmatched_attribution: the row still passes every check, so lifecycle_rejected and nothing stamped',
        { flag_reason: 'predates_mint' },
      );
      await race(
        '41a-status-changed-meanwhile-fails-the-status-clause',
        'the order is approved by another path: not_quarantined',
        { conversion_status: 'approved' },
      );
      await race(
        '41b-network-rejection-during-the-read-fails-the-original-status-clause',
        'raw.original_conversion_status becomes rejected: original_status_not_releasable, not stamped, never paid',
        { 'raw.original_conversion_status': 'rejected' },
      );
      await race(
        '41c-order-waiting-for-a-rate-meanwhile-fails-the-fx-clause',
        'ingest_fx_pending becomes true: fx_pending',
        { ingest_fx_pending: true },
      );
      await race(
        '41d-payout-changed-meanwhile-fails-the-payout-clause',
        'the stale copy is not written back: lifecycle_rejected, nothing stamped, a second press can release',
        { payout: 40 },
      );
      await race(
        '41e-sale-amount-changed-meanwhile-fails-the-sale-amount-clause',
        'lifecycle_rejected',
        { sale_amount: 1300 },
      );
      await race(
        '41f-currency-changed-meanwhile-fails-the-currency-clause',
        'lifecycle_rejected',
        { currency: 'USD' },
      );
      await release(
        '41g-order-removed-meanwhile-is-not-found',
        'the guarded write matches nothing and the row is gone: not_found',
        '7001',
        {
          stage: heldWithNeighbour(),
          rival: {
            ...firstWrite,
            act: rivalDeletes,
          },
          injected:
            'a rival deletes the order through a second connection just before the lifecycle write',
        },
      );
      await release(
        '42-order-removed-before-the-lifecycle-reads-it-is-not-found',
        'the lifecycle finds no row for a conditional caller: precondition_failed, answered not_found',
        '7001',
        {
          stage: heldWithNeighbour(),
          rival: {
            collection: 'conversions',
            op: 'findOne',
            nth: 2,
            act: rivalDeletes,
          },
          injected:
            'a rival deletes the order through a second connection just before the lifecycle read (the second read of conversions)',
        },
      );
      await release(
        '43-update-guard-on-row-touched-once-is-released-on-the-second-try',
        'CONVERSION_UPDATE_GUARD_ENABLED=1: the first guarded write finds the row moved, the lifecycle reads it again and the second write releases it',
        '7001',
        {
          env: GUARD,
          stage: heldWithNeighbour(),
          rival: touching(),
          injected:
            'a rival touches updatedAt through a second connection before the first guarded write only',
        },
      );
      await release(
        '43a-update-guard-on-row-touched-on-every-try-is-given-up-and-not-stamped',
        'three tries each find the row moved: conversion_update_raced is logged, the answer is read from the row (lifecycle_rejected), nothing is written or stamped',
        '7001',
        {
          env: GUARD,
          stage: heldWithNeighbour(),
          rival: { ...touching(), every: true },
          injected:
            'a rival touches updatedAt through a second connection before every guarded write',
        },
      );
    });

    // ------------------------------------------------------ the task-v2 writer

    it('records the release on the task-v2 writer, which opens a transaction', async () => {
      const heldV2 = (over: Row = {}) => withNeighbour(held(over), {}, 'v2');
      await release(
        '50-v2-held-pending-order-is-released-in-a-transaction',
        'the audit hook runs inside the transaction of the applied write, the journal and the outbox are written',
        '7001',
        { kind: 'v2', stage: heldV2() },
      );
      await release(
        '50a-v2-held-approved-order-is-released-in-a-transaction',
        'approval time stamped with the status in the same write',
        '7001',
        { kind: 'v2', stage: heldV2({ conversion_status: 'approved' }) },
      );
      await release(
        '51-v2-another-release-wrote-first-so-this-one-answers-already-released',
        'the rival commits after the transaction snapshot: WriteConflict, the driver runs the transaction again, the guard read finds the receipt, nothing is written',
        '7001',
        {
          kind: 'v2',
          stage: heldV2(),
          rival: { ...firstWrite, act: rivalSets(anotherRelease) },
          injected:
            'a rival writes the order through a second connection just before the transaction write',
        },
      );
      await release(
        '51a-v2-payout-changed-meanwhile-is-lifecycle-rejected',
        'the guard read finds the payout moved: lifecycle_rejected, nothing stamped',
        '7001',
        {
          kind: 'v2',
          stage: heldV2(),
          rival: { ...firstWrite, act: rivalSets({ payout: 40 }) },
          injected:
            'a rival changes the payout through a second connection just before the transaction write',
        },
      );
      await release(
        '51b-v2-order-removed-meanwhile-is-not-found',
        'the retried transaction finds no row: not_found',
        '7001',
        {
          kind: 'v2',
          stage: heldV2(),
          rival: {
            ...firstWrite,
            act: rivalDeletes,
          },
          injected:
            'a rival deletes the order through a second connection just before the transaction write',
        },
      );
      await release(
        '52-v2-merchant-order-another-order-holds-parks-the-release',
        "the claim is another order's: the quarantine record is written in the transaction, lifecycle_quarantined, stamped on the row",
        '7001',
        {
          kind: 'v2',
          world: plus({ conversions: [orderHeldByAnother('ORDER-90001')] }),
          stage: stagePull(held({ adv_sub2: 'ORDER-90001' }), {}, 'v2'),
        },
      );
    });

    // ------------------------------------------------------ store failures

    it('records each store call of the release failing on its own', async () => {
      const injectedAt = (what: string) => `${what} rejects`;
      await release(
        '60-first-read-fails-and-nothing-else-runs',
        'the error reaches the caller; no refusal, no write',
        '7001',
        {
          stage: heldWithNeighbour(),
          fail: { collection: 'conversions', op: 'findOne' },
          injected: injectedAt('the first read of conversions (findOne)'),
        },
      );
      await release(
        '61-refusal-stamp-fails-and-the-error-reaches-the-caller',
        'original status rejected: the dotted $set that records the refusal fails (injected), so the call rejects instead of answering',
        '7001',
        {
          stage: stages(
            heldWithNeighbour(),
            set({ 'raw.original_conversion_status': 'rejected' }),
          ),
          fail: { collection: 'conversions', op: 'updateOne' },
          injected: injectedAt('the refusal stamp (updateOne on conversions)'),
        },
      );
      await release(
        '62-lifecycle-write-fails-and-the-order-stays-held',
        'legacy writer: the guarded write rejects (injected); no receipt, no audit row, the score is not queued',
        '7001',
        {
          stage: heldWithNeighbour(),
          fail: { collection: 'conversions', op: 'findOneAndUpdate' },
          injected: injectedAt('the lifecycle write (findOneAndUpdate)'),
        },
      );
      await release(
        '63-audit-hook-fails-after-the-legacy-write-and-the-caller-hears-it',
        'no transaction on this path: the order is already released, the hook rejects (injected), so the call rejects and the operator learns the audit mirror is missing; the score is not queued',
        '7001',
        {
          audit: 'fails',
          stage: heldWithNeighbour(),
          injected: 'the audit hook (appendRequired) rejects after the write',
        },
      );
      await release(
        '63a-v2-audit-hook-fails-and-the-transaction-aborts',
        'the hook rejects (injected) inside the transaction: it aborts, the order stays held, no receipt',
        '7001',
        {
          kind: 'v2',
          audit: 'fails',
          stage: withNeighbour(held(), {}, 'v2'),
          injected:
            'the audit hook (appendRequired) rejects inside the transaction',
        },
      );
      await release(
        '64-answer-read-after-a-lost-race-fails-and-the-error-reaches-the-caller',
        'another release wrote first; the third read of conversions (the answer) rejects (injected)',
        '7001',
        {
          stage: heldWithNeighbour(),
          rival: { ...firstWrite, act: rivalSets(anotherRelease) },
          fail: { collection: 'conversions', op: 'findOne', nth: 3 },
          injected:
            'a rival writes first through a second connection; the third read of conversions (findOne) rejects',
        },
      );
      await release(
        '65-v2-transaction-write-fails-and-the-order-stays-held',
        'the transaction write rejects (injected): the transaction aborts, nothing is released',
        '7001',
        {
          kind: 'v2',
          stage: withNeighbour(held(), {}, 'v2'),
          fail: { collection: 'conversions', op: 'findOneAndUpdate' },
          injected: injectedAt('the transaction write (findOneAndUpdate)'),
        },
      );
      await release(
        '66-lock-write-fails-after-the-release-and-the-release-stands',
        'CASHBACK_LOCK_ENABLED=1: the lock write rejects (injected) after the order moved: logged, the release is answered',
        '7001',
        {
          env: LOCK,
          stage: heldWithNeighbour({ conversion_status: 'approved' }),
          fail: { collection: 'conversions', op: 'updateOne' },
          injected: injectedAt(
            'the cashback lock write (updateOne on conversions)',
          ),
        },
      );
    });
  },
);
