import { queryReturning } from 'src/test-support/query-returning';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

/**
 * Reviewed release of an `unmatched_attribution` quarantine (#1874).
 *
 * The happy path is one line; the refusals are the design. Every case below is
 * a way a bulk release would have moved money it should not have:
 *
 *  - 4 of the 60 backlog rows were rejected BY THE NETWORK before the
 *    attribution guard quarantined them. Releasing them resurrects a rejected
 *    conversion into a payable state.
 *  - Other quarantine reasons (`amount_out_of_range`, forgeable `offer_name`)
 *    guard different threats and must not be released by this path.
 *  - Without the lifecycle service there is no way to keep quest scoring
 *    consistent, and a bare status write is exactly what this avoids.
 */
describe('releaseQuarantinedAttribution', () => {
  const QUARANTINED_ROW = {
    conversion_id: 4242,
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    flagged: true,
    offer_id: 5043,
    raw: { original_conversion_status: 'pending' },
  };

  function build(
    row: Record<string, unknown> | null,
    lifecycleOutcome: Record<string, unknown> = { outcome: 'applied' },
    withLifecycle = true,
  ) {
    const conversionModel = {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(row),
      }),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    const lifecycle = {
      ingest: jest.fn().mockResolvedValue(lifecycleOutcome),
    };
    const memberModel = { findById: jest.fn() };
    const service = new ConversionIngestService(
      conversionModel as never,
      { findOne: jest.fn() } as never,
      new MongoConversionIngestAdapter(
        { findOne: jest.fn() } as never,
        { exists: jest.fn() } as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        memberModel as never,
      ),
      memberModel as never,
      withLifecycle
        ? (lifecycle as unknown as QuestConversionLifecycleService)
        : undefined,
    );
    return { service, conversionModel, lifecycle };
  }

  beforeEach(() => jest.clearAllMocks());

  it('restores the recorded pre-quarantine status through the lifecycle', async () => {
    const { service, lifecycle } = build(QUARANTINED_ROW);

    const result = await service.releaseQuarantinedAttribution('4242', {
      reviewedBy: 'ops@gogocash.co',
      note: 'pre-#711 Xtra purchase',
    });

    expect(result).toEqual(
      expect.objectContaining({ released: true, restored_status: 'pending' }),
    );
    // Routed, never written directly — quest state has to follow the status.
    expect(lifecycle.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ conversion_status: 'pending', flagged: false }),
      expect.objectContaining({ adapter: 'admin', authoritative: true }),
    );
  });

  it('accepts a non-transactional audit, so a pre-task-v2 database can still release', async () => {
    // Production (2026-08-17) has no canonical task-v2 fence, so the lifecycle
    // refuses a forensic side effect unless the caller opts in. Without this
    // flag the admin Release button is a permanent 503 and the money stays
    // stuck — that was the real state of #1874's release flow.
    const { service, lifecycle } = build(QUARANTINED_ROW);

    await service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' });

    expect(lifecycle.ingest).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ allowNonTransactionalAudit: true }),
    );
  });

  it('restores approved when that is what the network originally said', async () => {
    const { service } = build({
      ...QUARANTINED_ROW,
      raw: { original_conversion_status: 'approved' },
    });

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toEqual(
      expect.objectContaining({ released: true, restored_status: 'approved' }),
    );
  });

  it('never writes back the Keep record it read: a note change landing meanwhile stays (#5218 round 3 delta, Low 1)', async () => {
    const { service, lifecycle } = build({
      ...QUARANTINED_ROW,
      hold_keep: {
        at: new Date('2026-11-05T02:00:00.000Z'),
        by: 'ops',
        note: 'Asked the partner for the order export',
        note_change: { note: 'Read before', by: 'x', at: new Date() },
        version: 1,
      },
    });
    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toMatchObject({ released: true });
    const [payload] = lifecycle.ingest.mock.calls[0];
    expect(payload).not.toHaveProperty('hold_keep');
    // Everything else the release carries is unchanged.
    expect(payload).toMatchObject({
      conversion_status: 'pending',
      flagged: false,
      hold_release: expect.objectContaining({ by: 'ops' }),
    });
  });

  it('preserves the forensic record rather than erasing the quarantine', async () => {
    const { service, lifecycle } = build(QUARANTINED_ROW);

    await service.releaseQuarantinedAttribution('4242', {
      reviewedBy: 'ops',
      note: 'reviewed',
      now: new Date('2026-08-17T00:00:00.000Z'),
    });

    const [payload] = lifecycle.ingest.mock.calls[0];
    // The quarantine history must survive the release that acted on it.
    expect(payload.flag_reason).toBe('unmatched_attribution');
    expect(payload.raw.original_conversion_status).toBe('pending');
    expect(payload.raw).toEqual(
      expect.objectContaining({
        released_by: 'ops',
        released_from_status: 'quarantined',
        released_at: '2026-08-17T00:00:00.000Z',
        release_note: 'reviewed',
      }),
    );
    // The decision lives on the receipt; the raw copy above is forensic only.
    expect(payload.hold_release).toEqual({
      at: new Date('2026-08-17T00:00:00.000Z'),
      by: 'ops',
      reason: 'unmatched_attribution',
    });
  });

  // THE case this method exists to get right.
  it.each(['rejected', 'reversed', 'cancelled', 'declined'])(
    'refuses to release a row the network had already %s',
    async (status) => {
      const { service, lifecycle, conversionModel } = build({
        ...QUARANTINED_ROW,
        raw: { original_conversion_status: status },
      });

      const result = await service.releaseQuarantinedAttribution('4242', {
        reviewedBy: 'ops',
        now: new Date('2026-08-19T00:00:00.000Z'),
      });

      expect(result).toEqual({
        released: false,
        reason: 'original_status_not_releasable',
        restored_status: status,
      });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        { conversion_id: '4242' },
        {
          $set: {
            'raw.release_refused_at': '2026-08-19T00:00:00.000Z',
            'raw.release_refused_reason': 'original_status_not_releasable',
            'raw.release_refused_by': 'ops',
          },
        },
      );
      const set = conversionModel.updateOne.mock.calls[0][1].$set as Record<
        string,
        unknown
      >;
      expect(set).not.toHaveProperty('conversion_status');
      expect(set).not.toHaveProperty('flag_reason');
      expect(Object.keys(set)).toEqual([
        'raw.release_refused_at',
        'raw.release_refused_reason',
        'raw.release_refused_by',
      ]);
    },
  );

  it('refuses an unrecognised original status rather than passing it through', async () => {
    // Allowlist, not denylist: a status nobody enumerated must not reach a
    // payable state just because it is not spelled "rejected".
    const { service, lifecycle } = build({
      ...QUARANTINED_ROW,
      raw: { original_conversion_status: 'some_future_status' },
    });

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toEqual(
      expect.objectContaining({ reason: 'original_status_not_releasable' }),
    );
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('refuses when no pre-quarantine status was recorded', async () => {
    const { service } = build({ ...QUARANTINED_ROW, raw: {} });

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toEqual({
      released: false,
      reason: 'original_status_missing',
    });
  });

  it('refuses a quarantine raised for a different reason', async () => {
    const { service, lifecycle } = build({
      ...QUARANTINED_ROW,
      flag_reason: 'amount_out_of_range',
    });

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toEqual({ released: false, reason: 'wrong_flag_reason' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  /*
   * SEC-9 — postbacks dated before the member's tracking link, and Involve
   * approvals we had never seen, are held for review. Optimise and Accesstrade
   * have no authoritative pull, so the reviewed Release is the only way out;
   * it restores the recorded status exactly as for a missing click record.
   */
  it.each(['predates_mint', 'unconfirmed_first_approval'])(
    'releases a %s quarantine through the same reviewed path (SEC-9)',
    async (reason) => {
      const { service, lifecycle } = build({
        ...QUARANTINED_ROW,
        flag_reason: reason,
        raw: { original_conversion_status: 'approved' },
      });

      await expect(
        service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
      ).resolves.toEqual(
        expect.objectContaining({
          released: true,
          restored_status: 'approved',
        }),
      );
      expect(lifecycle.ingest).toHaveBeenCalledWith(
        expect.objectContaining({
          conversion_status: 'approved',
          flag_reason: reason,
        }),
        expect.objectContaining({ adapter: 'admin' }),
      );
    },
  );

  /*
   * #3484 S1 review L6. A held row can carry a forged referral-bonus name behind
   * a releasable reason. The release replays it into the lifecycle, so it must
   * run the same integrity guard the claim-attach runs.
   */
  it('refuses a held row forged to read as a referral bonus, with integrity_hold, before any lifecycle write', async () => {
    const { service, conversionModel, lifecycle } = build({
      ...QUARANTINED_ROW,
      offer_name: 'referral_bonus_conversion',
    });

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toEqual({ released: false, reason: 'integrity_hold' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
    // The refusal is recorded on the row, so the Held screen stops offering a
    // Release that the guard would refuse again (#3484 S1 review L6).
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      { conversion_id: '4242' },
      {
        $set: expect.objectContaining({
          'raw.release_refused_reason': 'integrity_hold',
          'raw.release_refused_by': 'ops',
        }),
      },
    );
  });

  it('refuses a row that is not quarantined', async () => {
    const { service } = build({
      ...QUARANTINED_ROW,
      conversion_status: 'approved',
      raw: { original_conversion_status: 'pending' },
    });

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toEqual({ released: false, reason: 'not_quarantined' });
  });

  it('refuses a held row still waiting for a USD rate, without recording a refusal (#3097)', async () => {
    // Release replays the stored row past pricing; its amounts are still VND.
    const { service, lifecycle, conversionModel } = build({
      ...QUARANTINED_ROW,
      currency: 'VND',
      payout: 50000,
      ingest_fx_pending: true,
    });

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toEqual({ released: false, reason: 'fx_pending' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
    // Transient: once a pull prices the row, the release becomes available.
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it('is idempotent — a second release is a no-op, not a second transition', async () => {
    const { service, lifecycle } = build({
      ...QUARANTINED_ROW,
      conversion_status: 'pending',
      hold_release: {
        at: new Date('2026-08-17T00:00:00.000Z'),
        by: 'ops',
        reason: 'unmatched_attribution',
      },
      raw: {
        original_conversion_status: 'pending',
        released_at: '2026-08-17T00:00:00.000Z',
      },
    });

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toEqual(
      expect.objectContaining({ released: false, reason: 'already_released' }),
    );
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('releases a hold whose raw carries a release a partner wrote, because only the receipt counts (#3108)', async () => {
    // A postback writes `raw`, so a forged released_at there must neither block
    // the release nor be taken for one; the receipt goes on the top-level field.
    const { service, lifecycle } = build({
      ...QUARANTINED_ROW,
      raw: {
        original_conversion_status: 'pending',
        released_at: '2026-08-01T00:00:00.000Z',
      },
    });
    const now = new Date('2026-08-17T00:00:00.000Z');

    await expect(
      service.releaseQuarantinedAttribution('4242', {
        reviewedBy: 'ops',
        now,
      }),
    ).resolves.toEqual(
      expect.objectContaining({ released: true, restored_status: 'pending' }),
    );
    expect(lifecycle.ingest).toHaveBeenCalledWith(
      expect.objectContaining({
        hold_release: { at: now, by: 'ops', reason: 'unmatched_attribution' },
      }),
      expect.anything(),
    );
  });

  it('refuses without a reviewer — money moving on judgement needs a name', async () => {
    const { service, lifecycle } = build(QUARANTINED_ROW);

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: '   ' }),
    ).resolves.toEqual({ released: false, reason: 'reviewer_required' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('refuses when the lifecycle service is unavailable', async () => {
    // Falling back to a direct status write is the one thing this must never
    // do: it desyncs quest scoring from the conversion.
    const { service, conversionModel } = build(
      QUARANTINED_ROW,
      { outcome: 'applied' },
      false,
    );

    await expect(
      service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
    ).resolves.toEqual({ released: false, reason: 'lifecycle_unavailable' });
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('refuses a missing conversion', async () => {
    const { service } = build(null);

    await expect(
      service.releaseQuarantinedAttribution('nope', { reviewedBy: 'ops' }),
    ).resolves.toEqual({ released: false, reason: 'not_found' });
  });

  it('reports a lifecycle quarantine instead of claiming success', async () => {
    const { service, conversionModel } = build(QUARANTINED_ROW, {
      outcome: 'quarantined',
    });

    await expect(
      service.releaseQuarantinedAttribution('4242', {
        reviewedBy: 'ops',
        now: new Date('2026-08-19T00:00:00.000Z'),
      }),
    ).resolves.toEqual({ released: false, reason: 'lifecycle_quarantined' });
    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      { conversion_id: '4242' },
      {
        $set: {
          'raw.release_refused_at': '2026-08-19T00:00:00.000Z',
          'raw.release_refused_reason': 'lifecycle_quarantined',
          'raw.release_refused_by': 'ops',
        },
      },
    );
  });

  it.each(['duplicate', 'stale', 'ignored_regression'])(
    'reports a lifecycle %s as lifecycle_rejected and stamps the refusal',
    async (outcome) => {
      const { service, conversionModel } = build(QUARANTINED_ROW, { outcome });

      await expect(
        service.releaseQuarantinedAttribution('4242', {
          reviewedBy: 'ops',
          now: new Date('2026-08-19T00:00:00.000Z'),
        }),
      ).resolves.toEqual({ released: false, reason: 'lifecycle_rejected' });
      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        { conversion_id: '4242' },
        expect.objectContaining({
          $set: expect.objectContaining({
            'raw.release_refused_reason': 'lifecycle_rejected',
          }),
        }),
      );
    },
  );

  it('#6358 Part 2 A1b: a guard stale (conversion_update_raced) is a lost race: the answer is read from the row again and nothing is stamped, so the next press can release', async () => {
    const { service, conversionModel } = build(QUARANTINED_ROW, {
      outcome: 'stale',
      stale_reason: 'conversion_update_raced',
    });

    await expect(
      service.releaseQuarantinedAttribution('4242', {
        reviewedBy: 'ops',
        now: new Date('2026-08-19T00:00:00.000Z'),
      }),
    ).resolves.toEqual({ released: false, reason: 'lifecycle_rejected' });
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
    // The release's own read, then the lost-race answer's read of the row.
    expect(conversionModel.findOne).toHaveBeenCalledTimes(2);
  });

  it('does not stamp a refusal on a successful release', async () => {
    const { service, conversionModel } = build(QUARANTINED_ROW);

    await service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' });

    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it.each([
    ['reviewer_required', { reviewedBy: '   ' }, QUARANTINED_ROW],
    [
      'already_released',
      { reviewedBy: 'ops' },
      {
        ...QUARANTINED_ROW,
        conversion_status: 'pending',
        hold_release: {
          at: new Date('2026-08-17T00:00:00.000Z'),
          by: 'ops',
          reason: 'unmatched_attribution',
        },
        raw: {
          original_conversion_status: 'pending',
          released_at: '2026-08-17T00:00:00.000Z',
        },
      },
    ],
    [
      'not_quarantined',
      { reviewedBy: 'ops' },
      {
        ...QUARANTINED_ROW,
        conversion_status: 'approved',
        raw: { original_conversion_status: 'pending' },
      },
    ],
  ] as const)(
    'does not stamp a %s refusal — that answer is not about leftover policy',
    async (_reason, release, row) => {
      const { service, conversionModel } = build(row);

      await service.releaseQuarantinedAttribution('4242', release);

      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    },
  );

  it('passes the caller audit hook into the same transaction', async () => {
    const { service, lifecycle } = build(QUARANTINED_ROW);
    const afterApplyInTransaction = jest.fn();

    await service.releaseQuarantinedAttribution('4242', {
      reviewedBy: 'ops',
      afterApplyInTransaction,
    });

    expect(lifecycle.ingest).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ afterApplyInTransaction }),
    );
  });

  /*
   * #5185 (founder decision, 7 Nov 2026): the conversion table's reviewed
   * release waits until the click proof can be read. The caller reads it
   * (`clickProofReadable`); this path asks after every refusal of its own and
   * before the write.
   */
  describe('click proof (#5185)', () => {
    it('refuses as click_proof_unread when the caller could not read the click proof: no lifecycle write and nothing recorded on the row', async () => {
      const { service, conversionModel, lifecycle } = build(QUARANTINED_ROW);
      const clickProofReadable = jest.fn().mockResolvedValue(false);

      await expect(
        service.releaseQuarantinedAttribution('4242', {
          reviewedBy: 'ops',
          clickProofReadable,
        }),
      ).resolves.toEqual({ released: false, reason: 'click_proof_unread' });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
      // Not stamped as a refusal: a re-read that works releases it.
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    });

    it('asks about the row it is about to release, and releases when the proof was read', async () => {
      const { service, lifecycle } = build(QUARANTINED_ROW);
      const clickProofReadable = jest.fn().mockResolvedValue(true);

      await expect(
        service.releaseQuarantinedAttribution('4242', {
          reviewedBy: 'ops',
          clickProofReadable,
        }),
      ).resolves.toMatchObject({ released: true, restored_status: 'pending' });
      expect(clickProofReadable).toHaveBeenCalledTimes(1);
      expect(clickProofReadable).toHaveBeenCalledWith(QUARANTINED_ROW);
      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'already_released',
        {
          ...QUARANTINED_ROW,
          conversion_status: 'pending',
          hold_release: {
            at: new Date('2026-08-17T00:00:00.000Z'),
            by: 'ops',
            reason: 'unmatched_attribution',
          },
        },
      ],
      [
        'not_quarantined',
        { ...QUARANTINED_ROW, conversion_status: 'approved' },
      ],
      ['fx_pending', { ...QUARANTINED_ROW, ingest_fx_pending: true }],
      [
        'wrong_flag_reason',
        { ...QUARANTINED_ROW, flag_reason: 'amount_out_of_range' },
      ],
      ['original_status_missing', { ...QUARANTINED_ROW, raw: {} }],
      [
        'original_status_not_releasable',
        { ...QUARANTINED_ROW, raw: { original_conversion_status: 'rejected' } },
      ],
      [
        'integrity_hold',
        { ...QUARANTINED_ROW, offer_name: 'referral_bonus_conversion' },
      ],
    ])(
      'a refusal of the row itself answers first (%s), and the click proof is not asked about',
      async (reason, row) => {
        const { service, lifecycle } = build(row);
        const clickProofReadable = jest.fn().mockResolvedValue(false);

        await expect(
          service.releaseQuarantinedAttribution('4242', {
            reviewedBy: 'ops',
            clickProofReadable,
          }),
        ).resolves.toMatchObject({ released: false, reason });
        expect(clickProofReadable).not.toHaveBeenCalled();
        expect(lifecycle.ingest).not.toHaveBeenCalled();
      },
    );

    it('without a click-proof check (the held decide, whose preview read it) the release is unchanged', async () => {
      const { service, lifecycle } = build(QUARANTINED_ROW);

      await expect(
        service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
      ).resolves.toMatchObject({ released: true });
      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    });
  });

  /*
   * #5185 (#5740 review L4): two Releases of one row at once both passed the
   * checks above on a row that was still held. The write is conditional on
   * the row still being an open hold, so the one that loses writes nothing
   * and answers from the row as it is now. The race itself runs on a real
   * replica set in `src/admin/release-quarantined-race.mongo.spec.ts`.
   */
  describe('two releases at once (#5185)', () => {
    /*
     * The row the release checked, as a clause of its write: still held for
     * the reason it read, no receipt, the original status it restores, no
     * FX wait, and (#5185 review round 1, M1) the same money it copies back.
     * QUARANTINED_ROW carries no amounts, so none are in its guard.
     */
    const OPEN_HOLD = {
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
      hold_release: { $exists: false },
      'raw.original_conversion_status': 'pending',
      ingest_fx_pending: { $ne: true },
    };
    const RECEIPT = {
      at: new Date('2026-11-07T03:00:00.000Z'),
      by: 'other-admin',
      reason: 'unmatched_attribution',
    };

    /** The lifecycle refused the write: the row stopped being an open hold. */
    function lostRace(rowNow: Record<string, unknown> | null) {
      const built = build(QUARANTINED_ROW, { outcome: 'precondition_failed' });
      built.conversionModel.findOne
        .mockReturnValueOnce({
          lean: jest.fn().mockResolvedValue(QUARANTINED_ROW),
        })
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue(rowNow) });
      return built;
    }

    it('asks the lifecycle to write only while the row is still an open hold, the Keep write condition', async () => {
      const { service, lifecycle } = build(QUARANTINED_ROW);

      await expect(
        service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
      ).resolves.toMatchObject({ released: true });
      expect(lifecycle.ingest).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ onlyIfStoredMatches: OPEN_HOLD }),
      );
    });

    /*
     * #5185 review round 1, M1: a network rejection that lands during the
     * click-proof read keeps the row held and sets its original status to
     * `rejected`. The release copies back the original it read, so the
     * write must still find that original, and the amounts it copies back.
     */
    it('the write carries the original status it restores and the money it copies back (#5185 round 1, M1)', async () => {
      const { service, lifecycle } = build({
        ...QUARANTINED_ROW,
        payout: 50,
        sale_amount: 1000,
        currency: 'THB',
        raw: { original_conversion_status: 'approved' },
      });

      await expect(
        service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
      ).resolves.toMatchObject({ released: true });
      expect(lifecycle.ingest.mock.calls[0][1].onlyIfStoredMatches).toEqual({
        ...OPEN_HOLD,
        'raw.original_conversion_status': 'approved',
        payout: 50,
        sale_amount: 1000,
        currency: 'THB',
      });
    });

    it('an amount the schema would cast is left out of the guard, so the equality can still match the row (#5185 round 1, M1)', async () => {
      const { service, lifecycle } = build({
        ...QUARANTINED_ROW,
        payout: '50',
        sale_amount: null,
        currency: 7,
      });

      await expect(
        service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
      ).resolves.toMatchObject({ released: true });
      expect(lifecycle.ingest.mock.calls[0][1].onlyIfStoredMatches).toEqual(
        OPEN_HOLD,
      );
    });

    it('the release that lost to another one answers already_released with the status it restored, and writes nothing', async () => {
      const afterApplyInTransaction = jest.fn();
      const { service, conversionModel, lifecycle } = lostRace({
        ...QUARANTINED_ROW,
        conversion_status: 'pending',
        flagged: false,
        hold_release: RECEIPT,
      });

      await expect(
        service.releaseQuarantinedAttribution('4242', {
          reviewedBy: 'ops',
          afterApplyInTransaction,
        }),
      ).resolves.toEqual({
        released: false,
        reason: 'already_released',
        restored_status: 'pending',
      });
      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
      // The row is read again by its id, for the answer only.
      expect(conversionModel.findOne).toHaveBeenCalledTimes(2);
      expect(conversionModel.findOne).toHaveBeenLastCalledWith({
        conversion_id: '4242',
      });
      // No refusal stamp on the released row, and no audit row.
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
      expect(afterApplyInTransaction).not.toHaveBeenCalled();
    });

    it.each([
      [
        'a receipt the receipt check cannot read (null)',
        { hold_release: null },
      ],
      [
        'a malformed receipt',
        { hold_release: { at: 'not a date', by: '', reason: 'x' } },
      ],
    ])(
      'a row that is not an open hold because of %s answers already_released, as the Keep write treats it',
      async (_label, change) => {
        const { service } = lostRace({ ...QUARANTINED_ROW, ...change });

        await expect(
          service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
        ).resolves.toEqual({
          released: false,
          reason: 'already_released',
          restored_status: 'quarantined',
        });
      },
    );

    it.each([
      ['not_found', null],
      [
        'not_quarantined',
        { ...QUARANTINED_ROW, conversion_status: 'approved' },
      ],
      [
        'wrong_flag_reason',
        { ...QUARANTINED_ROW, flag_reason: 'amount_out_of_range' },
      ],
    ])(
      'when no release won, the answer is the check that refuses the row now (%s), and nothing is written',
      async (reason, rowNow) => {
        const { service, conversionModel } = lostRace(rowNow);

        await expect(
          service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
        ).resolves.toEqual({ released: false, reason });
        expect(conversionModel.updateOne).not.toHaveBeenCalled();
      },
    );

    /*
     * #5185 review round 1, L1: the answer runs the release's own row
     * checks, in its order, on the row as it is now. None is stamped on the
     * row here: the next press reads the row and records its own answer.
     */
    it('the network rejected the order during the read: original_status_not_releasable with the rejected original, and no stamp (#5185 round 1, M1 and L1)', async () => {
      const { service, conversionModel } = lostRace({
        ...QUARANTINED_ROW,
        raw: { original_conversion_status: 'rejected' },
      });

      await expect(
        service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
      ).resolves.toEqual({
        released: false,
        reason: 'original_status_not_releasable',
        restored_status: 'rejected',
      });
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    });

    it('a row that started waiting for a USD rate during the read answers fx_pending (#5185 round 1, L1)', async () => {
      const { service, conversionModel } = lostRace({
        ...QUARANTINED_ROW,
        ingest_fx_pending: true,
      });

      await expect(
        service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
      ).resolves.toEqual({ released: false, reason: 'fx_pending' });
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    });

    it('a row that is still an open, releasable hold (its amount changed) is not called wrong_flag_reason: lifecycle_rejected, and no stamp, so a second press can release it (#5185 round 1, L1)', async () => {
      const { service, conversionModel } = lostRace({
        ...QUARANTINED_ROW,
        payout: 75,
      });

      await expect(
        service.releaseQuarantinedAttribution('4242', { reviewedBy: 'ops' }),
      ).resolves.toEqual({ released: false, reason: 'lifecycle_rejected' });
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    });
  });

  /*
   * #5185 review round 1, L2: the release's write, the Keep's write and the
   * held screens all read a row that carries `hold_release` as closed,
   * whatever its value. A null or malformed one used to pass this check and
   * miss in the write, so the screens kept offering a Release that always
   * answered already_released.
   */
  it.each([
    ['null', null],
    ['malformed', { at: 'not a date', by: '', reason: 'x' }],
  ])(
    'a held row whose hold_release is %s answers already_released before the click proof or any write (#5185 round 1, L2)',
    async (_label, receipt) => {
      const { service, lifecycle, conversionModel } = build({
        ...QUARANTINED_ROW,
        hold_release: receipt,
      });
      const clickProofReadable = jest.fn().mockResolvedValue(true);

      await expect(
        service.releaseQuarantinedAttribution('4242', {
          reviewedBy: 'ops',
          clickProofReadable,
        }),
      ).resolves.toEqual({
        released: false,
        reason: 'already_released',
        restored_status: 'quarantined',
      });
      expect(clickProofReadable).not.toHaveBeenCalled();
      expect(lifecycle.ingest).not.toHaveBeenCalled();
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    },
  );

  describe('approval time (#3107 D3)', () => {
    const RELEASE_AT = new Date('2026-11-12T03:00:00.000Z');
    const EARLIER = new Date('2026-09-01T00:00:00.000Z');
    const APPROVED_HOLD = {
      ...QUARANTINED_ROW,
      raw: { original_conversion_status: 'approved' },
    };

    it('a release that restores approved writes the approval time with the status, dated the release', async () => {
      const { service, lifecycle } = build(APPROVED_HOLD);

      await expect(
        service.releaseQuarantinedAttribution('4242', {
          reviewedBy: 'ops',
          now: RELEASE_AT,
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          released: true,
          restored_status: 'approved',
        }),
      );

      const [payload] = lifecycle.ingest.mock.calls[0];
      expect(payload).toMatchObject({
        conversion_status: 'approved',
        partner_approved_at: RELEASE_AT,
      });
    });

    it('a held row that stores the approval time as null is stamped', async () => {
      const { service, lifecycle } = build({
        ...APPROVED_HOLD,
        partner_approved_at: null,
      });

      await service.releaseQuarantinedAttribution('4242', {
        reviewedBy: 'ops',
        now: RELEASE_AT,
      });

      const [payload] = lifecycle.ingest.mock.calls[0];
      expect(payload.partner_approved_at).toEqual(RELEASE_AT);
    });

    it('a release that restores pending writes no approval time', async () => {
      const { service, lifecycle } = build(QUARANTINED_ROW);

      await service.releaseQuarantinedAttribution('4242', {
        reviewedBy: 'ops',
        now: RELEASE_AT,
      });

      const [payload] = lifecycle.ingest.mock.calls[0];
      expect(payload).not.toHaveProperty('partner_approved_at');
    });

    it('a release keeps an approval time the row already carries, so the stamp stays write-once', async () => {
      const { service, lifecycle } = build({
        ...APPROVED_HOLD,
        partner_approved_at: EARLIER,
      });

      await service.releaseQuarantinedAttribution('4242', {
        reviewedBy: 'ops',
        now: RELEASE_AT,
      });

      const [payload] = lifecycle.ingest.mock.calls[0];
      expect(payload.partner_approved_at).toEqual(EARLIER);
    });
  });
});

/**
 * #2889 — "Keep" on the Held-conversions screen. A decision record only: it
 * must never move status or money, and must never land on a released row.
 */
describe('recordQuarantineKeep', () => {
  function build(matchedCount: number) {
    const conversionModel = {
      updateOne: jest.fn().mockResolvedValue({ matchedCount }),
    };
    const memberModel = { findById: jest.fn() };
    const service = new ConversionIngestService(
      conversionModel as never,
      { findOne: jest.fn() } as never,
      new MongoConversionIngestAdapter(
        { findOne: jest.fn() } as never,
        { exists: jest.fn() } as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        memberModel as never,
      ),
      memberModel as never,
      undefined,
    );
    return { service, conversionModel };
  }

  it('stamps only raw.hold_kept_* on an unreleased reviewable hold not kept yet', async () => {
    const { service, conversionModel } = build(1);
    const now = new Date('2026-09-28T03:00:00.000Z');
    const session = { id: 'session' };

    await expect(
      service.recordQuarantineKeep(
        '4242',
        { keptBy: 'ops@gogocash.co', note: 'no click evidence yet', now },
        session as never,
      ),
    ).resolves.toBe(true);

    const [filter, update, options] = conversionModel.updateOne.mock.calls[0];
    expect(filter).toEqual({
      conversion_id: '4242',
      conversion_status: 'quarantined',
      // The reasons the reviewed release accepts, SEC-9 holds included.
      flag_reason: {
        $in: [
          'unmatched_attribution',
          'predates_mint',
          'unconfirmed_first_approval',
        ],
      },
      hold_release: { $exists: false },
      // #5218: a row already kept takes no second Keep: neither the Keep
      // record nor the stamp a Keep wrote in `raw` before it.
      hold_keep: { $exists: false },
      'raw.hold_kept_at': { $exists: false },
    });
    expect(update).toEqual({
      $set: {
        // #5218: the record decides, in a field no partner write touches.
        hold_keep: {
          at: now,
          by: 'ops@gogocash.co',
          note: 'no click evidence yet',
        },
        // The copy in `raw` is forensic only, as the release's is.
        'raw.hold_kept_at': now.toISOString(),
        'raw.hold_kept_by': 'ops@gogocash.co',
        'raw.hold_kept_note': 'no click evidence yet',
      },
    });
    expect(options).toEqual({ session });
  });

  it('reports false when the row is no longer an open hold', async () => {
    const { service } = build(0);
    await expect(
      service.recordQuarantineKeep('4242', {
        keptBy: 'ops',
        note: 'still no evidence',
        now: new Date(),
      }),
    ).resolves.toBe(false);
  });
});

/**
 * #5218 round 3 (founder option B): a second Keep on a kept row changes only
 * its note, behind a compare-and-set on the record's version.
 */
describe('recordQuarantineKeepNote', () => {
  function build(matchedCount: number) {
    const conversionModel = {
      updateOne: jest.fn().mockResolvedValue({ matchedCount }),
    };
    const memberModel = { findById: jest.fn() };
    const service = new ConversionIngestService(
      conversionModel as never,
      { findOne: jest.fn() } as never,
      new MongoConversionIngestAdapter(
        { findOne: jest.fn() } as never,
        { exists: jest.fn() } as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        memberModel as never,
      ),
      memberModel as never,
      undefined,
    );
    return { service, conversionModel };
  }
  const OPEN_HOLD = {
    conversion_id: '4242',
    conversion_status: 'quarantined',
    flag_reason: {
      $in: [
        'unmatched_attribution',
        'predates_mint',
        'unconfirmed_first_approval',
      ],
    },
    hold_release: { $exists: false },
  };
  const now = new Date('2026-11-06T03:00:00.000Z');

  it('sets only the note change and the next version, on the version it read', async () => {
    const { service, conversionModel } = build(1);
    const session = { id: 'session' };
    await expect(
      service.recordQuarantineKeepNote(
        '4242',
        {
          by: 'ops',
          note: 'A new note for the hold',
          now,
          version: 2,
          legacy: null,
        },
        session as never,
      ),
    ).resolves.toBe(true);
    const [filter, update, options] = conversionModel.updateOne.mock.calls[0];
    expect(filter).toEqual({
      ...OPEN_HOLD,
      hold_keep: { $type: 'object' },
      'hold_keep.version': 2,
    });
    expect(update).toEqual({
      $set: {
        'hold_keep.note_change': {
          note: 'A new note for the hold',
          by: 'ops',
          at: now,
        },
        'hold_keep.version': 3,
      },
    });
    expect(options).toEqual({ session });
  });

  it('a record with no note change yet is version 0: it has no version field', async () => {
    const { service, conversionModel } = build(1);
    await service.recordQuarantineKeepNote('4242', {
      by: 'ops',
      note: 'A new note for the hold',
      now,
      version: 0,
      legacy: null,
    });
    const [filter, update] = conversionModel.updateOne.mock.calls[0];
    expect(filter).toEqual({
      ...OPEN_HOLD,
      hold_keep: { $type: 'object' },
      'hold_keep.version': { $exists: false },
    });
    expect(update.$set['hold_keep.version']).toBe(1);
  });

  it('a row with only the stamp gets the record, the first Keep copied unchanged, on a row still without one', async () => {
    const { service, conversionModel } = build(1);
    const legacy = {
      at: '2026-10-01T03:00:00.000Z',
      by: 'old',
      note: 'Kept before the record existed',
    };
    await service.recordQuarantineKeepNote('4242', {
      by: 'ops',
      note: 'A new note for the hold',
      now,
      version: 0,
      legacy,
    });
    const [filter, update] = conversionModel.updateOne.mock.calls[0];
    expect(filter).toEqual({
      ...OPEN_HOLD,
      hold_keep: { $exists: false },
      'raw.hold_kept_at': { $exists: true },
    });
    expect(update).toEqual({
      $set: {
        hold_keep: {
          ...legacy,
          note_change: { note: 'A new note for the hold', by: 'ops', at: now },
          version: 1,
        },
      },
    });
  });

  it('reports false when the version moved or the hold closed', async () => {
    const { service } = build(0);
    await expect(
      service.recordQuarantineKeepNote('4242', {
        by: 'ops',
        note: 'A new note for the hold',
        now,
        version: 0,
        legacy: null,
      }),
    ).resolves.toBe(false);
  });
});

/**
 * #3108: Involve re-reads against a stored release. The lifecycle is mocked, as
 * in the claim-attach re-read tests; the real-lifecycle proof is in
 * conversion-hold-release.lifecycle.spec.ts. Most cases are guards that hold
 * before and after the change. The predecessor-projection case pins the select
 * that #4085 added, so it fails on the code before #4085. The read-count cases
 * fail on the code that read the stored row a third time for its trust step.
 * The block covers Involve pulls, Involve postbacks and the AccessTrade network
 * postback.
 */
describe('Involve re-reads and a reviewed release (#3108)', () => {
  const MEMBER = 'aaaaaaaaaaaaaaaaaaaa3516';
  const OTHER_MEMBER = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const RECEIPT = {
    at: new Date('2026-10-22T03:00:00.000Z'),
    by: 'ops@gogocash.co',
    reason: 'unmatched_attribution',
  };

  function buildReRead(stored: Record<string, unknown> | null) {
    // Every `.select()` the service sends, so a test can see what a read asks for.
    const projections: string[] = [];
    const conversionModel = {
      findOne: jest.fn(() => {
        const query = queryReturning(stored);
        return {
          ...query,
          select: (projection: string) => {
            projections.push(projection);
            return query;
          },
        };
      }),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    const lifecycle = {
      ingest: jest.fn().mockResolvedValue({ outcome: 'duplicate' }),
    };
    // The Lazada offer resolves to its merchant; no manual binding exists.
    const offerModel = {
      findOne: jest.fn((filter: Record<string, unknown>) =>
        queryReturning(
          filter.source === 'involve' && filter.offer_id === 4648
            ? { merchant_id: 1 }
            : null,
        ),
      ),
    };
    const memberModel = { findById: jest.fn(() => queryReturning(null)) };
    const service = new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      new MongoConversionIngestAdapter(
        offerModel as never,
        { exists: jest.fn().mockResolvedValue(null) } as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        memberModel as never,
      ),
      memberModel as never,
      lifecycle as never,
    );
    return { service, lifecycle, projections };
  }

  function pull(overrides: Record<string, unknown> = {}) {
    return {
      conversion_id: 900003516,
      conversion_status: 'approved',
      offer_id: 4648,
      merchant_id: 1,
      offer_name: 'Lazada Talent TH',
      datetime_conversion: new Date('2026-07-31T05:00:00.000Z'),
      currency: 'THB',
      sale_amount: 1000,
      payout: 30,
      aff_sub1: '',
      raw: { from: 'involve-api' },
      ...overrides,
    };
  }

  function written(lifecycle: { ingest: jest.Mock }) {
    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    return lifecycle.ingest.mock.calls[0][0] as Record<string, unknown>;
  }

  it('a receipt for one member is no receipt for another, so a pull tagged for them is still held', async () => {
    const { service, lifecycle } = buildReRead({
      conversion_id: 900003516,
      source: 'involve',
      conversion_status: 'approved',
      flag_reason: 'unmatched_attribution',
      flagged: false,
      offer_id: 4648,
      merchant_id: 1,
      aff_sub1: `user_id:${MEMBER}`,
      user_id: MEMBER,
      hold_release: RECEIPT,
      raw: { original_conversion_status: 'approved' },
    });

    await service.upsertFromAuthoritativePull(
      pull({ aff_sub1: `user_id:${OTHER_MEMBER}` }),
      'involve',
    );

    expect(written(lifecycle)).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
  });

  it('a release that exists only in raw is not a receipt, so an approved pull is held', async () => {
    const { service, lifecycle } = buildReRead({
      conversion_id: 900003516,
      source: 'involve',
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
      flagged: true,
      offer_id: 4648,
      merchant_id: 1,
      aff_sub1: `user_id:${MEMBER}`,
      user_id: MEMBER,
      raw: {
        original_conversion_status: 'approved',
        released_at: '2026-10-21T00:00:00.000Z',
        released_by: 'ops@gogocash.co',
      },
    });

    await service.upsertFromAuthoritativePull(
      pull({ aff_sub1: `user_id:${MEMBER}` }),
      'involve',
    );

    expect(written(lifecycle)).toMatchObject({
      conversion_status: 'quarantined',
    });
  });

  it('the predecessor read projects the receipt, the member and the raw release copy it decides on', async () => {
    const { service, projections } = buildReRead({
      conversion_id: 900003516,
      source: 'involve',
      conversion_status: 'approved',
      flag_reason: 'unmatched_attribution',
      flagged: false,
      offer_id: 4648,
      merchant_id: 1,
      aff_sub1: `user_id:${MEMBER}`,
      user_id: MEMBER,
      hold_release: RECEIPT,
      raw: {
        original_conversion_status: 'approved',
        released_at: '2026-10-22T03:00:00.000Z',
        released_by: 'ops@gogocash.co',
      },
    });

    await service.upsertFromAuthoritativePull(
      pull({ aff_sub1: `user_id:${MEMBER}` }),
      'involve',
    );

    expect(projections.map((fields) => fields.split(/\s+/))).toContainEqual(
      expect.arrayContaining([
        'hold_release',
        'user_id',
        'aff_sub1',
        'raw.released_at',
        'raw.released_by',
      ]),
    );
  });

  /** A row a reviewed release left: approved again, with its receipt. */
  function releasedRow(): Record<string, unknown> {
    return {
      conversion_id: 900003516,
      source: 'involve',
      conversion_status: 'approved',
      flag_reason: 'unmatched_attribution',
      flagged: false,
      offer_id: 4648,
      merchant_id: 1,
      aff_sub1: `user_id:${MEMBER}`,
      user_id: MEMBER,
      hold_release: RECEIPT,
      raw: { original_conversion_status: 'approved' },
    };
  }

  it('a postback is not a receipt, and it never re-holds a released row: an approved Involve postback is skipped', async () => {
    const { service, lifecycle } = buildReRead(releasedRow());

    await expect(
      service.upsertFromPostback({
        conversion_id: '900003516',
        offer_id: '4648',
        status: 'approved',
        aff_sub: `user_id:${MEMBER}`,
        currency: 'THB',
        sale_amount: '1000',
        payout: '30',
        datetime_conversion: '2026-07-31 12:00:00',
      }),
    ).resolves.toBe('skipped');

    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('a network postback is not a receipt either, and it never re-holds a released row: an approved one is skipped', async () => {
    const { service, lifecycle } = buildReRead(releasedRow());

    await expect(
      service.upsertFromNetworkPostback(
        pull({ aff_sub1: `user_id:${MEMBER}` }),
        'accesstrade',
      ),
    ).resolves.toBeNull();

    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  /** A held row with no receipt: the state a first partner read sees. */
  function heldRowWithoutReceipt(): Record<string, unknown> {
    return {
      conversion_id: 900003516,
      source: 'involve',
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
      flagged: true,
      offer_id: 4648,
      merchant_id: 1,
      aff_sub1: `user_id:${MEMBER}`,
      user_id: MEMBER,
      raw: { original_conversion_status: 'approved' },
    };
  }

  /**
   * How many reads of the stored row selected its release receipt. A write
   * makes two: the decision read, and the compensation read at write time
   * (#3114). The trust step must reuse the decision read, not read the row a
   * third time.
   */
  function receiptReads(projections: string[]): number {
    return projections.filter((fields) =>
      fields.split(/\s+/).includes('hold_release'),
    ).length;
  }

  it('a receipt the stored row cannot tie to a member is no receipt for a pull that names one (#3108)', async () => {
    const { service, lifecycle } = buildReRead({
      conversion_id: 900003516,
      source: 'involve',
      conversion_status: 'approved',
      flag_reason: 'unmatched_attribution',
      flagged: false,
      offer_id: 4648,
      merchant_id: 1,
      hold_release: RECEIPT,
      raw: { original_conversion_status: 'approved' },
    });

    await service.upsertFromAuthoritativePull(
      pull({ aff_sub1: `user_id:${MEMBER}` }),
      'involve',
    );

    expect(written(lifecycle)).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
  });

  it('a same-member pull re-read is kept by its receipt, and the payload is stamped with that receipt (#3108)', async () => {
    const { service, lifecycle } = buildReRead({
      conversion_id: 900003516,
      source: 'involve',
      conversion_status: 'approved',
      flag_reason: 'unmatched_attribution',
      flagged: false,
      offer_id: 4648,
      merchant_id: 1,
      aff_sub1: `user_id:${MEMBER}`,
      user_id: MEMBER,
      hold_release: RECEIPT,
      raw: { original_conversion_status: 'approved' },
    });

    await service.upsertFromAuthoritativePull(
      pull({ aff_sub1: `user_id:${MEMBER}` }),
      'involve',
    );

    const payload = written(lifecycle);
    expect(payload.conversion_status).not.toBe('quarantined');
    expect(payload.raw).toMatchObject({
      attribution_receipt_source: 'hold_release',
    });
  });

  it('a pull that names no member keeps the receipt of a released row that carries one (#3108)', async () => {
    const { service, lifecycle } = buildReRead(releasedRow());

    await service.upsertFromAuthoritativePull(
      pull({ aff_sub1: '' }),
      'involve',
    );

    const payload = written(lifecycle);
    expect(payload.conversion_status).not.toBe('quarantined');
    expect(payload.raw).toMatchObject({
      attribution_receipt_source: 'hold_release',
    });
  });

  it('an unmatched authoritative pull does not re-read the stored row for its trust step (#3108)', async () => {
    const { service, projections } = buildReRead(heldRowWithoutReceipt());

    await service.upsertFromAuthoritativePull(
      pull({ aff_sub1: `user_id:${OTHER_MEMBER}` }),
      'involve',
    );

    expect(receiptReads(projections)).toBe(2);
  });

  it('an unmatched Involve postback does not re-read the stored row for its trust step (#3108)', async () => {
    const { service, projections } = buildReRead(heldRowWithoutReceipt());

    await service.upsertFromPostback({
      conversion_id: '900003516',
      offer_id: '4648',
      status: 'approved',
      aff_sub: `user_id:${OTHER_MEMBER}`,
      currency: 'THB',
      sale_amount: '1000',
      payout: '30',
      datetime_conversion: '2026-07-31 12:00:00',
    });

    expect(receiptReads(projections)).toBe(2);
  });

  it('an unmatched network postback does not re-read the stored row for its trust step (#3108)', async () => {
    const { service, projections } = buildReRead(heldRowWithoutReceipt());

    await service.upsertFromNetworkPostback(
      pull({ aff_sub1: `user_id:${OTHER_MEMBER}` }),
      'accesstrade',
    );

    expect(receiptReads(projections)).toBe(2);
  });
});
