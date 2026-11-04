import { ObjectId } from 'mongodb';
import {
  WAS_LIVE_AUDIT_WINDOW_MS,
  WAS_LIVE_BACKFILL_FILTER,
  assertApplyTarget,
  parseWasLiveBackfillArgs,
  planWasLiveBackfill,
  runWasLiveBackfill,
  wasLiveUpdate,
  type HiddenAuditRow,
  type MarkerlessHiddenRow,
  type WasLiveBackfillCollections,
} from '../../scripts/backfill-partner-hidden-was-live';

/**
 * #4108 follow-up. The one-off backfill gives programmes hidden by the old
 * catalogue code the `partner_hidden_was_live` mark, copied from the
 * `catalogue.brand_hidden` audit row written with each hide. Each fixture below
 * states one matching or mismatching fact, so a failing test names its cause.
 */
const HIDDEN_AT = new Date('2026-10-27T22:00:09.120Z');
const ID_1 = '6720f0c1a1b2c3d4e5f60711';
const ID_2 = '6720f0c1a1b2c3d4e5f60712';
const ID_3 = '6720f0c1a1b2c3d4e5f60713';

function markerlessRow(
  overrides: Partial<MarkerlessHiddenRow> = {},
): MarkerlessHiddenRow {
  return {
    _id: ID_1,
    offer_id: 101,
    source: 'involve',
    offer_name: 'Brand One',
    offer_name_display: null,
    partner_hidden_reason: 'partner_dropped',
    partner_hidden_at: HIDDEN_AT,
    ...overrides,
  };
}

function auditRow(overrides: Partial<HiddenAuditRow> = {}): HiddenAuditRow {
  return {
    entity_id: ID_1,
    occurred_at: new Date(HIDDEN_AT.getTime() + 6_000),
    metadata: { reason: 'partner_dropped', was_live: true },
    ...overrides,
  };
}

function thrownMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

describe('partner-hidden was-live backfill helpers', () => {
  describe('parseWasLiveBackfillArgs', () => {
    it('given no flags > then it is a dry run with no target', () => {
      expect(parseWasLiveBackfillArgs([])).toEqual({
        apply: false,
        confirmTarget: null,
      });
    });

    it('given --apply > then it applies', () => {
      expect(parseWasLiveBackfillArgs(['--apply'])).toEqual({
        apply: true,
        confirmTarget: null,
      });
    });

    it('given --apply and --dry-run > then dry run wins', () => {
      expect(parseWasLiveBackfillArgs(['--apply', '--dry-run'])).toEqual({
        apply: false,
        confirmTarget: null,
      });
    });

    it('given --confirm-target > then it reads the target value', () => {
      expect(
        parseWasLiveBackfillArgs([
          '--apply',
          '--confirm-target=host-a:27017/gogocash',
        ]),
      ).toEqual({ apply: true, confirmTarget: 'host-a:27017/gogocash' });
    });
  });

  describe('WAS_LIVE_BACKFILL_FILTER', () => {
    it('given the saved reasons > then it selects markerless unavailable hides for exactly those reasons', () => {
      expect(WAS_LIVE_BACKFILL_FILTER).toEqual({
        partner_availability: 'unavailable',
        partner_hidden_reason: {
          $in: ['partner_dropped', 'link_paused', 'mint_failures'],
        },
        partner_hidden_was_live: { $exists: false },
      });
    });
  });

  describe('planWasLiveBackfill', () => {
    const plan = (row: MarkerlessHiddenRow, audits: HiddenAuditRow[]) =>
      planWasLiveBackfill([row], audits)[0];

    it('given a matching audit with was_live true > then it sets true', () => {
      expect(plan(markerlessRow(), [auditRow()])).toMatchObject({
        kind: 'set',
        wasLive: true,
      });
    });

    it('given a matching audit with was_live false > then it sets false', () => {
      const audit = auditRow({
        metadata: { reason: 'partner_dropped', was_live: false },
      });
      expect(plan(markerlessRow(), [audit])).toMatchObject({
        kind: 'set',
        wasLive: false,
      });
    });

    it('given an audit from before the hide > then it skips as no_audit', () => {
      const older = auditRow({
        occurred_at: new Date(HIDDEN_AT.getTime() - 1),
      });
      expect(plan(markerlessRow(), [older])).toMatchObject({
        kind: 'skip',
        why: 'no_audit',
      });
    });

    it('given an audit exactly the window after the hide > then it sets', () => {
      const edge = auditRow({
        occurred_at: new Date(HIDDEN_AT.getTime() + WAS_LIVE_AUDIT_WINDOW_MS),
      });
      expect(plan(markerlessRow(), [edge])).toMatchObject({
        kind: 'set',
        wasLive: true,
      });
    });

    it('given an audit one millisecond past the window > then it skips as no_audit', () => {
      const late = auditRow({
        occurred_at: new Date(
          HIDDEN_AT.getTime() + WAS_LIVE_AUDIT_WINDOW_MS + 1,
        ),
      });
      expect(plan(markerlessRow(), [late])).toMatchObject({
        kind: 'skip',
        why: 'no_audit',
      });
    });

    it('given a link_paused hide whose audit has the same time > then it sets', () => {
      const row = markerlessRow({ partner_hidden_reason: 'link_paused' });
      const audit = auditRow({
        occurred_at: new Date(HIDDEN_AT.getTime()),
        metadata: { reason: 'link_paused', was_live: true },
      });
      expect(plan(row, [audit])).toMatchObject({ kind: 'set', wasLive: true });
    });

    it('given an audit with another saved reason > then it skips as no_audit', () => {
      const audit = auditRow({
        metadata: { reason: 'link_paused', was_live: true },
      });
      expect(
        plan(markerlessRow({ partner_hidden_reason: 'partner_dropped' }), [
          audit,
        ]),
      ).toMatchObject({ kind: 'skip', why: 'no_audit' });
    });

    it('given an audit for another programme > then it skips as no_audit', () => {
      expect(
        plan(markerlessRow(), [auditRow({ entity_id: ID_2 })]),
      ).toMatchObject({ kind: 'skip', why: 'no_audit' });
    });

    it('given matching audits with no boolean was_live > then it skips as audit_without_was_live', () => {
      const audits = [
        auditRow({ metadata: { reason: 'partner_dropped', was_live: null } }),
        auditRow({ metadata: { reason: 'partner_dropped' } }),
      ];
      expect(plan(markerlessRow(), audits)).toMatchObject({
        kind: 'skip',
        why: 'audit_without_was_live',
      });
    });

    it('given matching audits that disagree > then it skips as conflicting_audits', () => {
      const audits = [
        auditRow({ metadata: { reason: 'partner_dropped', was_live: true } }),
        auditRow({ metadata: { reason: 'partner_dropped', was_live: false } }),
      ];
      expect(plan(markerlessRow(), audits)).toMatchObject({
        kind: 'skip',
        why: 'conflicting_audits',
      });
    });

    it('given two matching audits that agree > then it sets their value', () => {
      const audits = [
        auditRow(),
        auditRow({ occurred_at: new Date(HIDDEN_AT.getTime() + 7_000) }),
      ];
      expect(plan(markerlessRow(), audits)).toMatchObject({
        kind: 'set',
        wasLive: true,
      });
    });

    it('given no partner_hidden_at > then it skips as no_hidden_at', () => {
      expect(
        plan(markerlessRow({ partner_hidden_at: null }), [auditRow()]),
      ).toMatchObject({ kind: 'skip', why: 'no_hidden_at' });
    });

    it('given an ObjectId programme id > then its hex string matches the audit', () => {
      const row = markerlessRow({
        _id: new ObjectId('6720f0c1a1b2c3d4e5f60718'),
      });
      const audit = auditRow({ entity_id: '6720f0c1a1b2c3d4e5f60718' });
      expect(plan(row, [audit])).toMatchObject({ kind: 'set', wasLive: true });
    });

    it('given three rows > then decisions come back in input order', () => {
      const rows = [
        markerlessRow({ _id: ID_1 }),
        markerlessRow({ _id: ID_2 }),
        markerlessRow({ _id: ID_3 }),
      ];
      const audits = [
        auditRow({ entity_id: ID_1 }),
        auditRow({
          entity_id: ID_3,
          metadata: { reason: 'partner_dropped', was_live: false },
        }),
      ];
      const decisions = planWasLiveBackfill(rows, audits);
      expect(decisions.map((decision) => decision.row._id)).toEqual([
        ID_1,
        ID_2,
        ID_3,
      ]);
      expect(decisions.map((decision) => decision.kind)).toEqual([
        'set',
        'skip',
        'set',
      ]);
    });
  });

  describe('wasLiveUpdate', () => {
    it('given a set-true decision > then it guards the same hide and sets the mark', () => {
      expect(
        wasLiveUpdate({ kind: 'set', row: markerlessRow(), wasLive: true }),
      ).toEqual({
        filter: {
          _id: ID_1,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'partner_dropped',
          partner_hidden_at: HIDDEN_AT,
          partner_hidden_was_live: { $exists: false },
        },
        update: { $set: { partner_hidden_was_live: true } },
      });
    });
  });

  describe('assertApplyTarget', () => {
    it('given a URI with no database > then it refuses to apply', () => {
      expect(() =>
        assertApplyTarget('mongodb://user:s3cret@host-a:27017', null),
      ).toThrow(/name its database/);
    });

    it('given a confirm value for another target > then it names the expected target without the password', () => {
      const message = thrownMessage(() =>
        assertApplyTarget(
          'mongodb://user:s3cret@host-a:27017/gogocash',
          'host-a:27017/other',
        ),
      );
      expect(message).toContain('--confirm-target=host-a:27017/gogocash');
      expect(message).not.toContain('s3cret');
    });

    it('given the matching confirm value > then it returns the target label', () => {
      expect(
        assertApplyTarget(
          'mongodb://user:s3cret@host-a:27017/gogocash',
          'host-a:27017/gogocash',
        ),
      ).toBe('host-a:27017/gogocash');
    });

    it('given a URI that cannot be read safely > then it throws', () => {
      expect(() => assertApplyTarget('not-a-uri', null)).toThrow();
    });
  });

  describe('runWasLiveBackfill', () => {
    const R1 = markerlessRow({ _id: ID_1, offer_id: 101 });
    const R2 = markerlessRow({
      _id: ID_2,
      offer_id: 102,
      partner_hidden_reason: 'link_paused',
    });
    const R3 = markerlessRow({ _id: ID_3, offer_id: 103 });
    const AUDITS: HiddenAuditRow[] = [
      auditRow({ entity_id: ID_1 }),
      auditRow({
        entity_id: ID_2,
        metadata: { reason: 'link_paused', was_live: false },
      }),
    ];

    function fakeCollections(
      rows: MarkerlessHiddenRow[],
      audits: HiddenAuditRow[],
      updateResults: { modifiedCount: number }[] = [],
    ) {
      const offersFind = jest.fn(() => ({ toArray: async () => rows }));
      const offersUpdateOne = jest.fn();
      for (const result of updateResults) {
        offersUpdateOne.mockResolvedValueOnce(result);
      }
      offersUpdateOne.mockResolvedValue({ modifiedCount: 1 });
      const activityFind = jest.fn(() => ({ toArray: async () => audits }));
      const collections: WasLiveBackfillCollections = {
        offers: { find: offersFind, updateOne: offersUpdateOne },
        activity: { find: activityFind },
      };
      return { collections, offersFind, offersUpdateOne, activityFind };
    }

    it('given a dry run > then it reads both collections and writes nothing', async () => {
      const { collections, offersFind, offersUpdateOne, activityFind } =
        fakeCollections([R1, R2, R3], AUDITS);
      const lines: string[] = [];

      const report = await runWasLiveBackfill({
        collections,
        apply: false,
        log: (line) => lines.push(line),
      });

      expect(offersUpdateOne).not.toHaveBeenCalled();
      expect(offersFind).toHaveBeenCalledTimes(1);
      expect(offersFind).toHaveBeenCalledWith(WAS_LIVE_BACKFILL_FILTER, {
        projection: {
          _id: 1,
          offer_id: 1,
          source: 1,
          offer_name: 1,
          offer_name_display: 1,
          partner_hidden_reason: 1,
          partner_hidden_at: 1,
        },
      });
      expect(activityFind).toHaveBeenCalledTimes(1);
      expect(activityFind).toHaveBeenCalledWith(
        {
          action: 'catalogue.brand_hidden',
          entity_type: 'offer',
          entity_id: { $in: [ID_1, ID_2, ID_3] },
        },
        {
          projection: {
            entity_id: 1,
            occurred_at: 1,
            'metadata.reason': 1,
            'metadata.was_live': 1,
          },
        },
      );
      expect(report).toEqual({
        selected: 3,
        setTrue: 1,
        setFalse: 1,
        skipped: {
          no_hidden_at: 0,
          no_audit: 1,
          audit_without_was_live: 0,
          conflicting_audits: 0,
        },
        changedSinceRead: 0,
        applied: false,
      });
      expect(
        lines.some((line) => line.startsWith(`SET was_live=true ${ID_1} `)),
      ).toBe(true);
      expect(
        lines.some((line) => line.startsWith(`SKIP no_audit ${ID_3} `)),
      ).toBe(true);
      expect(lines.some((line) => line.startsWith('APPLIED'))).toBe(false);
    });

    it('given apply > then it sets the planned marks in order and never touches a skipped row', async () => {
      const { collections, offersUpdateOne } = fakeCollections(
        [R1, R2, R3],
        AUDITS,
      );
      const lines: string[] = [];

      const report = await runWasLiveBackfill({
        collections,
        apply: true,
        log: (line) => lines.push(line),
      });

      const first = wasLiveUpdate({ kind: 'set', row: R1, wasLive: true });
      const second = wasLiveUpdate({ kind: 'set', row: R2, wasLive: false });
      expect(offersUpdateOne).toHaveBeenCalledTimes(2);
      expect(offersUpdateOne).toHaveBeenNthCalledWith(
        1,
        first.filter,
        first.update,
      );
      expect(offersUpdateOne).toHaveBeenNthCalledWith(
        2,
        second.filter,
        second.update,
      );
      expect(report).toMatchObject({ setTrue: 1, setFalse: 1, applied: true });
      expect(lines).toContain(
        `APPLIED ${ID_1} was_live=true reason=partner_dropped hidden_at=${HIDDEN_AT.toISOString()}`,
      );
      expect(lines).toContain(
        `APPLIED ${ID_2} was_live=false reason=link_paused hidden_at=${R2.partner_hidden_at.toISOString()}`,
      );
    });

    it('given a row that changed since the read > then it counts it as unchanged and logs it', async () => {
      const { collections } = fakeCollections([R1, R2, R3], AUDITS, [
        { modifiedCount: 0 },
        { modifiedCount: 1 },
      ]);
      const lines: string[] = [];

      const report = await runWasLiveBackfill({
        collections,
        apply: true,
        log: (line) => lines.push(line),
      });

      expect(report).toMatchObject({
        changedSinceRead: 1,
        setTrue: 0,
        setFalse: 1,
      });
      expect(lines.some((line) => line.startsWith(`UNCHANGED ${ID_1}: `))).toBe(
        true,
      );
      expect(lines.some((line) => line.startsWith(`APPLIED ${ID_1} `))).toBe(
        false,
      );
      expect(lines.some((line) => line.startsWith(`APPLIED ${ID_2} `))).toBe(
        true,
      );
    });

    it('given no markerless rows > then it reports zero without reading audits', async () => {
      const { collections, activityFind } = fakeCollections([], AUDITS);

      const report = await runWasLiveBackfill({
        collections,
        apply: true,
        log: () => undefined,
      });

      expect(activityFind).not.toHaveBeenCalled();
      expect(report).toMatchObject({
        selected: 0,
        setTrue: 0,
        setFalse: 0,
        changedSinceRead: 0,
        applied: true,
      });
    });
  });
});
