import type { ClientSession } from 'mongoose';

import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';

import {
  keepNoteVersion,
  legacyHoldKeepOf,
  type LegacyHoldKeep,
} from './hold-keep-record';
import {
  OTHER,
  SG,
  USER2,
  stamp,
  tag,
  type Row,
} from './testing/conversion-ingest-recording';
import {
  p,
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
 * #6466 Part 3, the Keep and the change of a Keep's note. The commands and the
 * answers of `ConversionIngestService.recordQuarantineKeep` (#2889, #5218) and
 * `recordQuarantineKeepNote` (#5218 round 3), recorded on the code before its
 * database calls move behind the data-access layer. Each step runs on a real
 * MongoDB replica set (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI) and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-admin-keep/`. The release, the
 * claim attach and the held click proofs have a spec each; the harness is
 * shared (`./testing/`).
 *
 * CALLER. `AdminMoneyOperationsService` (the held decide), which opens a
 * transaction (`inTransaction`: a session, `withTransaction`), passes its session
 * to the write, and writes its audit row in the same transaction only when the
 * write matched (`appendRequired`, a stand-in that records its call). A failing
 * audit row aborts the transaction, so the Keep is rolled back with it. The
 * session is optional in the service: a step runs the write with none too. The
 * keep note's caller first reads the row (its own `loadConversion`, not a
 * command of this service: here a read through the second connection, which
 * records nothing) and derives the version and the pre-#5218 stamp from it
 * with the module's own helpers (`keepNoteVersion`, `legacyHoldKeepOf`).
 *
 * REAL: the service and, to store the held orders, the conversion lifecycle and
 * the helpers under `withdraw/`. Every held order is stored by the real service
 * (a pull for a member with no link, a postback for the two postback-trust holds,
 * and an earlier Keep made through the service); a few fields no writer
 * produces (a null receipt, a stale caller's version, the pre-#5218 stamp) are
 * set by a direct write after that, and the step name says so. STUBBED, with
 * every call recorded: analytics, notifications, the provisional score queue,
 * sponsor attribution, tracking taps, the partner order notice log, the
 * rejection reason queue, the task-v2 transaction gate, the revision fence, the
 * exchange rate lookup and the audit row.
 *
 * KEPT, per step: the call; what it answered or threw; the Nest log lines; the
 * calls the stand-ins received; the driver commands on every collection of the
 * step's database, with `inTransaction` and the commit and abort rows; and the
 * rows left behind. Every step starts with a second hold of another member,
 * stored first, in the state the write wants (a Keep wants an open hold, a note
 * change a kept one): a write that lost its `conversion_id` clause would land on
 * it. Where a clause is refused, the order of the step differs from that second
 * hold in that clause alone, except 02b, whose second hold is the order a Keep
 * would take.
 *
 * INJECTED, not real: a failure injected before the driver (`fail`) sends no
 * command of its own, so a recording shows it by its effect (the error, the
 * abort, the rows). The step's recorded call carries an `injected` line saying
 * so.
 *
 * A step's clock is 12:00 on 17 Nov 2026 in Bangkok plus its own number in
 * minutes (a letter suffix shares its number's clock). Every id is synthetic,
 * and the clock and the environment variables are set per step and restored in
 * `finally`. A failed step does not stop the later steps of its test: every
 * failure is listed when the test ends.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const KEEPER = 'Synthetic Keeper';
const KEEP_NOTE = 'kept for review';
const EDITOR = 'Synthetic Editor';
const NEW_NOTE = 'kept, the partner answered';

/** What a Keep or a note step may set, on top of the shared options. */
type KeepOptions = AdminOptions & {
  /** The admin's transaction around the write, or no session at all. */
  session?: 'transaction' | 'none';
  /** The audit row written in the same transaction: written or failing. */
  audit?: 'appends' | 'fails';
};

describeLocalMongo(
  'conversion ingest keep and keep note, recorded before the layer list (#6466 Part 3)',
  () => {
    jest.setTimeout(240_000);

    const { rig, run, stagePull, stagePostback, withNeighbour, inTransaction } =
      useAdminRig({
        recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-admin-keep`,
        databasePrefix: 'recorded_ingest_keep',
        baseMongoUri: baseMongoUri!,
        fxToUsd: mockFxToUsd,
      });
    const { calls, pick, setRow, stages } = rig;

    /** The held order of USER2, who has no link: held for lack of a click. */
    const held = (over: Row = {}): Row => p({ aff_sub1: tag(USER2), ...over });
    const heldWithNeighbour = () => withNeighbour(held());
    /** A direct write on the order of the step (id 7001) alone. */
    const set = (fields: Row) => setRow({ conversion_id: 7001 }, fields);
    /** A direct write on both orders: the step's and its neighbour's. */
    const setBoth = (fields: Row) => async () => {
      await rig.models.conversions.collection.updateMany(
        { conversion_id: { $in: [6999, 7001] } },
        { $set: fields },
      );
    };

    /** A Keep made through the service, as the held decide makes it. */
    const keepStage = (ids: string[]) => async () => {
      for (const id of ids) {
        await pick('legacy').recordQuarantineKeep(id, {
          keptBy: KEEPER,
          note: KEEP_NOTE,
          now: new Date(),
        });
      }
    };
    const keptBoth = keepStage(['6999', '7001']);
    /** The stamp a Keep left in `raw` before the keep record existed (#5218). */
    const OLD_STAMP: Row = {
      'raw.hold_kept_at': '2026-11-16T05:00:00.000Z',
      'raw.hold_kept_by': KEEPER,
      'raw.hold_kept_note': KEEP_NOTE,
    };

    // ------------------------------------------------------------- the Keep

    /** One `recordQuarantineKeep` step, called as the held decide calls it. */
    const keep = (
      name: string,
      note: string,
      conversionId: string,
      options: KeepOptions = {},
    ) => {
      const kind = options.kind ?? 'legacy';
      const mode = options.session ?? 'transaction';
      const audit = options.audit ?? 'appends';
      return run(
        name,
        {
          method: 'recordQuarantineKeep',
          note,
          conversion_id: conversionId,
          keep: { keptBy: KEEPER, note: KEEP_NOTE, session: mode, audit },
        },
        async () => {
          const write = (session?: ClientSession) =>
            pick(kind).recordQuarantineKeep(
              conversionId,
              { keptBy: KEEPER, note: KEEP_NOTE, now: new Date() },
              session,
            );
          if (mode === 'none') return write();
          return inTransaction(async (session) => {
            const matched = await write(session);
            if (!matched) return false;
            calls.adminActivity.push({
              session: true,
              action: 'conversion.quarantine_keep',
            });
            if (audit === 'fails') {
              throw new Error('audit write down (injected)');
            }
            return true;
          });
        },
        options,
      );
    };

    it('records the Keep of a held order', async () => {
      await keep(
        '01-open-hold-is-kept-in-a-transaction',
        'unmatched_attribution: the keep record and the raw stamp are written in the session, the audit row follows in the same transaction',
        '7001',
        { stage: heldWithNeighbour() },
      );
      await keep(
        '01a-keep-with-no-session-writes-the-same-fields',
        'the session is optional in the service: no transaction, no commit',
        '7001',
        { session: 'none', stage: heldWithNeighbour() },
      );
      const OLD = stamp(new Date('2026-10-20T05:00:00.000Z'));
      await keep(
        '01b-hold-of-a-purchase-dated-before-the-first-link-is-kept',
        'predates_mint, stored by a postback: matches the reason list through its own entry',
        '7001',
        {
          stage: stages(
            stagePostback({
              conversion_id: '6999',
              aff_sub: tag(SG),
              datetime_conversion: OLD,
            }),
            stagePostback({ datetime_conversion: OLD }),
          ),
        },
      );
      await keep(
        '01c-hold-of-a-first-seen-approval-is-kept',
        'unconfirmed_first_approval, stored by a postback: the third entry of the reason list',
        '7001',
        {
          stage: stages(
            stagePostback({
              conversion_id: '6999',
              aff_sub: tag(SG),
              status: 'approved',
            }),
            stagePostback({ status: 'approved' }),
          ),
        },
      );
    });

    it('records the Keep refused because the order is not an open hold', async () => {
      await keep(
        '02-order-released-before-is-not-kept',
        'the receipt closes the hold: the write matches nothing, no audit row',
        '7001',
        {
          stage: stages(heldWithNeighbour(), async () => {
            await pick('legacy').releaseQuarantinedAttribution('7001', {
              reviewedBy: 'Earlier Reviewer',
            });
          }),
        },
      );
      await keep(
        '02a-receipt-stored-as-null-is-not-kept',
        'any hold_release field closes the hold (direct write): the clause reads only an absent receipt',
        '7001',
        { stage: stages(heldWithNeighbour(), set({ hold_release: null })) },
      );
      await keep(
        '02b-order-that-is-not-held-is-not-kept',
        'an approved order of a member with a link, beside a held order of another member',
        '7001',
        {
          stage: stages(
            stagePull(held({ conversion_id: 6999 })),
            stagePull(p({ conversion_status: 'approved' })),
          ),
        },
      );
      await keep(
        '02c-hold-for-an-untagged-link-is-not-kept',
        'unattributed_manual_link is not a reason a Keep records; the order of another member, held for lack of a click, is stored first',
        '7001',
        {
          stage: stages(
            stagePull(held({ conversion_id: 6999, aff_sub1: tag(OTHER) })),
            stagePull(p({ aff_sub1: undefined })),
          ),
        },
      );
      await keep(
        '02d-amount-out-of-range-hold-is-not-kept',
        'a reason the Keep never records (direct write of the reason)',
        '7001',
        {
          stage: stages(
            heldWithNeighbour(),
            set({ flag_reason: 'amount_out_of_range' }),
          ),
        },
      );
      await keep(
        '02e-order-kept-before-is-not-kept-again-and-keeps-the-first-record',
        'a second Keep never overwrites who kept it, when and why',
        '7001',
        {
          stage: stages(
            heldWithNeighbour(),
            keepStage(['7001']),
            set({ 'hold_keep.note': 'the first Keep' }),
          ),
        },
      );
      await keep(
        '02f-order-kept-before-the-keep-record-existed-is-not-kept-again',
        'raw.hold_kept_at is enough (direct write of the old stamp)',
        '7001',
        { stage: stages(heldWithNeighbour(), set(OLD_STAMP)) },
      );
      await keep(
        '02i-order-whose-status-moved-on-with-no-receipt-is-not-kept',
        'a hold released before receipts existed (direct write of the status): the reason stays releasable and there is no receipt and no Keep, so only the status clause refuses it',
        '7001',
        {
          stage: stages(
            heldWithNeighbour(),
            set({ conversion_status: 'pending' }),
          ),
        },
      );
      await keep(
        '02j-order-kept-whose-raw-a-partner-write-replaced-is-not-kept-again',
        'a partner re-read replaced raw (direct write), so the raw stamp is gone but the Keep record stays: the record alone refuses a second Keep',
        '7001',
        {
          stage: stages(
            heldWithNeighbour(),
            keepStage(['7001']),
            set({ raw: { original_conversion_status: 'pending' } }),
          ),
        },
      );
      await keep(
        '02g-unknown-conversion-matches-nothing',
        'the write finds no row: false, no audit row',
        '7777',
        { stage: heldWithNeighbour() },
      );
      await keep(
        '02h-conversion-id-that-is-not-a-number-is-a-cast-error',
        'the filter cannot be cast: the error reaches the caller before any command is sent',
        'seven-thousand',
        { stage: heldWithNeighbour() },
      );
    });

    it('records the Keep failing in its own write and in its audit row', async () => {
      await keep(
        '03-keep-write-fails-and-nothing-is-kept',
        'the update rejects (injected) before the driver, inside the session: no command is sent, the error reaches the caller, nothing is kept, no audit row',
        '7001',
        {
          stage: heldWithNeighbour(),
          fail: { collection: 'conversions', op: 'updateOne' },
          injected: 'the keep write (updateOne on conversions) rejects',
        },
      );
      await keep(
        '03a-audit-row-fails-and-the-keep-is-rolled-back',
        'the update matched, the audit row rejects (injected): the transaction aborts and the order is not kept',
        '7001',
        {
          audit: 'fails',
          stage: heldWithNeighbour(),
          injected: 'the audit row (appendRequired) rejects in the transaction',
        },
      );
      await keep(
        '03b-keep-write-with-no-session-fails-and-the-error-reaches-the-caller',
        'the update rejects (injected): nothing is kept',
        '7001',
        {
          session: 'none',
          stage: heldWithNeighbour(),
          fail: { collection: 'conversions', op: 'updateOne' },
          injected: 'the keep write (updateOne on conversions) rejects',
        },
      );
    });

    // --------------------------------------------------------- the keep note

    /** One `recordQuarantineKeepNote` step, called as the held decide calls it. */
    const note = (
      name: string,
      what: string,
      conversionId: string,
      options: KeepOptions & {
        /** The version the caller read, when it is not the row's. */
        readVersion?: number;
        /** The pre-#5218 stamp the caller read, when it is not the row's. */
        readLegacy?: LegacyHoldKeep | null;
      } = {},
    ) => {
      const kind = options.kind ?? 'legacy';
      const mode = options.session ?? 'transaction';
      const audit = options.audit ?? 'appends';
      return run(
        name,
        {
          method: 'recordQuarantineKeepNote',
          note: what,
          conversion_id: conversionId,
          change: {
            by: EDITOR,
            note: NEW_NOTE,
            session: mode,
            audit,
            ...(options.readVersion === undefined
              ? {}
              : { version_read: options.readVersion }),
            ...(options.readLegacy === undefined
              ? {}
              : { legacy_read: options.readLegacy }),
          },
        },
        async () => {
          // The caller's own read of the row, through the second connection.
          const row = (await rig
            .side()
            .collection('conversions')
            .findOne({ conversion_id: Number(conversionId) })) as Row | null;
          const version = options.readVersion ?? keepNoteVersion(row);
          const legacy =
            options.readLegacy === undefined
              ? legacyHoldKeepOf(row)
              : options.readLegacy;
          const write = (session?: ClientSession) =>
            pick(kind).recordQuarantineKeepNote(
              conversionId,
              {
                by: EDITOR,
                note: NEW_NOTE,
                now: new Date(),
                version,
                legacy,
              },
              session,
            );
          if (mode === 'none') return write();
          return inTransaction(async (session) => {
            const matched = await write(session);
            if (!matched) return false;
            calls.adminActivity.push({
              session: true,
              action: 'conversion.quarantine_keep_note',
              version: version + 1,
            });
            if (audit === 'fails') {
              throw new Error('audit write down (injected)');
            }
            return true;
          });
        },
        options,
      );
    };
    /** Two orders of two members, both kept through the service. */
    const keptWithNeighbour = stages(heldWithNeighbour(), keptBoth);

    it('records the change of a Keep note', async () => {
      await note(
        '10-first-note-change-is-written-on-the-version-the-caller-read',
        'version 0 has no version field: the filter asks for none, the write sets the change and version 1, the first Keep stays',
        '7001',
        { stage: keptWithNeighbour },
      );
      await note(
        '10a-second-note-change-is-written-on-version-one',
        'the filter pins version 1, the write sets the new change and version 2',
        '7001',
        {
          stage: stages(
            keptWithNeighbour,
            setBoth({
              'hold_keep.note_change': {
                note: 'an earlier change',
                by: EDITOR,
                at: new Date('2026-11-16T06:00:00.000Z'),
              },
              'hold_keep.version': 1,
            }),
          ),
        },
      );
      await note(
        '10b-order-kept-before-the-keep-record-existed-gets-the-record',
        'the stamp is copied into a new record with the change and version 1, on a row that still has no record (direct write of the old stamp on both orders)',
        '7001',
        {
          stage: stages(heldWithNeighbour(), setBoth(OLD_STAMP)),
        },
      );
      await note(
        '10c-note-change-with-no-session-writes-the-same-fields',
        'the session is optional in the service: no transaction, no commit',
        '7001',
        { session: 'none', stage: keptWithNeighbour },
      );
      const OLD = stamp(new Date('2026-10-20T05:00:00.000Z'));
      await note(
        '10d-note-change-on-a-kept-hold-of-a-purchase-dated-before-the-first-link',
        'predates_mint kept through the service: the reason list matches through its own entry',
        '7001',
        {
          stage: stages(
            stagePostback({
              conversion_id: '6999',
              aff_sub: tag(SG),
              datetime_conversion: OLD,
            }),
            stagePostback({ datetime_conversion: OLD }),
            keptBoth,
          ),
        },
      );
      await note(
        '10e-note-change-on-a-kept-hold-of-a-first-seen-approval',
        'unconfirmed_first_approval kept through the service: the third entry of the reason list',
        '7001',
        {
          stage: stages(
            stagePostback({
              conversion_id: '6999',
              aff_sub: tag(SG),
              status: 'approved',
            }),
            stagePostback({ status: 'approved' }),
            keptBoth,
          ),
        },
      );
    });

    it('records the note changes the write refuses', async () => {
      await note(
        '11-note-changed-meanwhile-moves-the-version-and-the-change-is-refused',
        'the caller read version 0, the order is at version 1 (direct write of the other change): compare and set matches nothing, no audit row; the neighbour is still at version 0',
        '7001',
        {
          readVersion: 0,
          stage: stages(
            keptWithNeighbour,
            set({
              'hold_keep.note_change': {
                note: 'the other change',
                by: 'Other Editor',
                at: new Date('2026-11-16T06:00:00.000Z'),
              },
              'hold_keep.version': 1,
            }),
          ),
        },
      );
      await note(
        '11a-order-released-meanwhile-is-refused',
        'the receipt closes the hold: the change never lands on a released order',
        '7001',
        {
          stage: stages(keptWithNeighbour, async () => {
            await pick('legacy').releaseQuarantinedAttribution('7001', {
              reviewedBy: 'Earlier Reviewer',
            });
          }),
        },
      );
      await note(
        '11b-receipt-stored-as-null-is-refused',
        'any hold_release field closes the hold (direct write)',
        '7001',
        { stage: stages(keptWithNeighbour, set({ hold_release: null })) },
      );
      await note(
        '11c-order-that-is-not-quarantined-is-refused',
        'a kept order the partner approved meanwhile (direct write of the status)',
        '7001',
        {
          stage: stages(
            keptWithNeighbour,
            set({ conversion_status: 'approved' }),
          ),
        },
      );
      await note(
        '11d-keep-record-that-is-not-an-object-is-refused',
        'hold_keep stored as text (a manual edit): the record must be an object',
        '7001',
        {
          stage: stages(keptWithNeighbour, set({ hold_keep: 'kept' })),
        },
      );
      await note(
        '11e-order-that-was-never-kept-is-refused',
        'no keep record, no stamp: the change has nothing to change',
        '7001',
        { stage: heldWithNeighbour() },
      );
      await note(
        '11f-caller-that-read-a-stamp-on-an-order-with-a-record-is-refused',
        'the caller saw only the pre-#5218 stamp, the order has a keep record now: the copy matches nothing and the record is not replaced',
        '7001',
        {
          readLegacy: {
            at: '2026-11-16T05:00:00.000Z',
            by: KEEPER,
            note: KEEP_NOTE,
          },
          stage: keptWithNeighbour,
        },
      );
      await note(
        '11g-caller-that-read-a-stamp-on-an-order-with-none-is-refused',
        'the stamp is gone from raw (direct write): the copy asks for raw.hold_kept_at and matches nothing; the neighbour still has one',
        '7001',
        {
          readLegacy: {
            at: '2026-11-16T05:00:00.000Z',
            by: KEEPER,
            note: KEEP_NOTE,
          },
          stage: stages(
            heldWithNeighbour(),
            setBoth(OLD_STAMP),
            set({ raw: {} }),
          ),
        },
      );
      await note(
        '11h-kept-hold-of-an-untagged-link-is-refused',
        'unattributed_manual_link is not a reason a Keep records (direct write of a keep record on both orders); the order of another member is held for lack of a click and kept',
        '7001',
        {
          stage: stages(
            stagePull(held({ conversion_id: 6999, aff_sub1: tag(OTHER) })),
            stagePull(p({ aff_sub1: undefined })),
            setBoth({
              hold_keep: {
                at: new Date('2026-11-16T05:00:00.000Z'),
                by: KEEPER,
                note: KEEP_NOTE,
              },
            }),
          ),
        },
      );
      await note(
        '11i-unknown-conversion-matches-nothing',
        'the caller found no row to read: version 0, no stamp; the write matches nothing',
        '7777',
        { stage: keptWithNeighbour },
      );
      await note(
        '11j-conversion-id-that-is-not-a-number-is-a-cast-error',
        'the filter cannot be cast: the error reaches the caller before any command is sent',
        'seven-thousand',
        { stage: keptWithNeighbour },
      );
    });

    it('records the note change failing in its own write and in its audit row', async () => {
      await note(
        '12-note-write-fails-and-the-note-stays',
        'the update rejects (injected) before the driver, inside the session: no command is sent, the error reaches the caller, the note stays, no audit row',
        '7001',
        {
          stage: keptWithNeighbour,
          fail: { collection: 'conversions', op: 'updateOne' },
          injected: 'the note write (updateOne on conversions) rejects',
        },
      );
      await note(
        '12a-audit-row-fails-and-the-note-change-is-rolled-back',
        'the update matched, the audit row rejects (injected): the transaction aborts and the note is unchanged',
        '7001',
        {
          audit: 'fails',
          stage: keptWithNeighbour,
          injected: 'the audit row (appendRequired) rejects in the transaction',
        },
      );
    });
  },
);
