import { Types } from 'mongoose';
import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

/**
 * Claim-attach for a held `unattributed_manual_link` Involve row (#3103).
 *
 * The attach is the only way such a row gets a member, so every fence below is
 * a way it could credit the wrong person or credit twice: a row that already
 * has a member, a row that is not held for this reason, a row the network
 * rejected, a row still waiting for an FX rate, a member who cannot be paid,
 * or a state that changed after the operator's preview.
 */
const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';
const OTHER_USER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const KEY = 'claim-attach-3103-key-0001';

const HELD_ROW = {
  _id: new Types.ObjectId(),
  conversion_id: 900003516,
  source: 'involve',
  conversion_status: 'quarantined',
  flag_reason: 'unattributed_manual_link',
  flagged: true,
  offer_id: 4648,
  merchant_id: 1,
  offer_name: 'Lazada Talent TH',
  aff_sub1: '',
  currency: 'THB',
  sale_amount: 1000,
  payout: 30,
  datetime_conversion: new Date('2026-07-31T05:00:00.000Z'),
  raw: { original_conversion_status: 'approved' },
};

const MEMBER = {
  _id: new Types.ObjectId(USER_ID),
  market: 'TH',
  disabled: false,
  deletion_requested_at: null,
};

type Row = Record<string, unknown>;

function build(
  row: Row | null,
  options: {
    member?: Row | null;
    count?: number;
    outcome?: Record<string, unknown>;
    lifecycle?: boolean;
  } = {},
) {
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(row)),
    countDocuments: jest.fn(() =>
      queryReturning(options.count ?? (row ? 1 : 0)),
    ),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
  };
  const userModel = {
    findById: jest.fn(() =>
      queryReturning(options.member === undefined ? MEMBER : options.member),
    ),
  };
  const lifecycle = {
    ingest: jest.fn(
      async (
        _payload: Row,
        lifecycleOptions: {
          afterApplyInTransaction?: (
            session: undefined,
            outcome: Record<string, unknown>,
          ) => Promise<void>;
        },
      ) => {
        const outcome = options.outcome ?? { outcome: 'legacy_applied' };
        if (
          lifecycleOptions.afterApplyInTransaction &&
          (outcome.outcome === 'legacy_applied' ||
            outcome.outcome === 'applied')
        ) {
          await lifecycleOptions.afterApplyInTransaction(undefined, outcome);
        }
        return outcome;
      },
    ),
  };
  const service = new ConversionIngestService(
    conversionModel as never,
    { findOne: jest.fn() } as never,
    new MongoConversionIngestAdapter(
      { findOne: jest.fn() } as never,
      { exists: jest.fn() } as never,
      conversionModel as never,
      undefined as never,
      undefined as never,
      userModel as never,
    ),
    userModel as never,
    options.lifecycle === false ? undefined : (lifecycle as never),
  );
  return { service, conversionModel, userModel, lifecycle };
}

function attachInput(overrides: Record<string, unknown> = {}) {
  return {
    userId: USER_ID,
    reviewedBy: 'ops@gogocash.co',
    reason: 'Member missing-order claim for order 9000000000003516 (#3103)',
    orderId: '9000000000003516',
    idempotencyKey: KEY,
    verifyStateHash: jest.fn(() => true),
    audit: jest.fn(async () => undefined),
    now: new Date('2026-10-21T03:00:00.000Z'),
    ...overrides,
  };
}

// Calls go through a loose handle so this spec fails by assertion, not by a
// type error, against code that does not have the methods yet.
function claimAttach(service: ConversionIngestService) {
  return service as unknown as {
    previewClaimAttach: (
      conversionId: string,
      userId: string,
    ) => Promise<Record<string, unknown>>;
    attachClaimMemberToUnattributedConversion: (
      conversionId: string,
      input: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
  };
}

describe('previewClaimAttach (#3103)', () => {
  it('shows the change and writes nothing', async () => {
    const { service, conversionModel, lifecycle } = build(HELD_ROW);

    const preview = await claimAttach(service).previewClaimAttach(
      '900003516',
      USER_ID,
    );

    expect(preview).toMatchObject({
      attachable: true,
      conversion_id: '900003516',
      user_id: USER_ID,
      restored_status: 'approved',
      before: {
        conversion_status: 'quarantined',
        flag_reason: 'unattributed_manual_link',
        user_id: null,
        market: null,
      },
      after: {
        conversion_status: 'approved',
        flagged: false,
        user_id: USER_ID,
        attribution_source: 'member_claim',
        market: 'TH',
      },
      evidence: { offer_id: 4648, currency: 'THB', payout: 30 },
    });
    expect(preview.state_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(lifecycle.ingest).not.toHaveBeenCalled();
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it('reads only the Involve row for that conversion id', async () => {
    const { service, conversionModel } = build(HELD_ROW);

    await claimAttach(service).previewClaimAttach('900003516', USER_ID);

    expect(conversionModel.findOne).toHaveBeenCalledWith({
      conversion_id: '900003516',
      source: { $in: ['involve', null] },
    });
  });

  it('changes the state hash when the held row changes', async () => {
    const first = await claimAttach(build(HELD_ROW).service).previewClaimAttach(
      '900003516',
      USER_ID,
    );
    const second = await claimAttach(
      build({ ...HELD_ROW, payout: 31 }).service,
    ).previewClaimAttach('900003516', USER_ID);

    expect(first.state_hash).not.toBe(second.state_hash);
  });
});

describe('attachClaimMemberToUnattributedConversion (#3103)', () => {
  it('attaches the member through the lifecycle and restores the partner status', async () => {
    const { service, lifecycle } = build(HELD_ROW);
    const input = attachInput();

    const result = await claimAttach(
      service,
    ).attachClaimMemberToUnattributedConversion('900003516', input);

    expect(result).toEqual(
      expect.objectContaining({
        attached: true,
        replayed: false,
        conversion_id: '900003516',
        user_id: USER_ID,
        restored_status: 'approved',
      }),
    );
    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    const [payload, options] = lifecycle.ingest.mock.calls[0] as unknown as [
      Row,
      Row,
    ];
    expect(payload).toMatchObject({
      conversion_id: 900003516,
      conversion_status: 'approved',
      flagged: false,
      // The hold's reason stays for the forensic record.
      flag_reason: 'unattributed_manual_link',
      user_id: new Types.ObjectId(USER_ID),
      attribution_source: 'member_claim',
      market: 'TH',
    });
    // The partner's own tag is left as stored: rewriting it would conflict
    // with the write-once `aff_sub1` and stop every later partner update.
    expect(payload.aff_sub1).toBe('');
    expect(payload.raw).toEqual({
      original_conversion_status: 'approved',
      claim_attached_at: '2026-10-21T03:00:00.000Z',
      claim_attached_by: 'ops@gogocash.co',
      claim_attached_user_id: USER_ID,
      claim_attach_order_id: '9000000000003516',
      claim_attach_reason:
        'Member missing-order claim for order 9000000000003516 (#3103)',
      claim_attach_idempotency_key: KEY,
    });
    expect(options).toMatchObject({
      adapter: 'admin',
      authoritative: true,
      allowNonTransactionalAudit: true,
    });
  });

  it('never writes back the Keep record it read (#5218 round 3 delta, Low 1)', async () => {
    const { service, lifecycle } = build({
      ...HELD_ROW,
      hold_keep: {
        at: new Date('2026-11-05T02:00:00.000Z'),
        by: 'ops',
        note: 'Asked the partner for the order export',
      },
    });
    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({ attached: true });
    const [payload] = lifecycle.ingest.mock.calls[0] as unknown as [Row, Row];
    expect(payload).not.toHaveProperty('hold_keep');
    expect(payload).toMatchObject({
      conversion_status: 'approved',
      attribution_source: 'member_claim',
    });
  });

  it('writes the audit with what changed, and only after the lifecycle applied it', async () => {
    const { service } = build(HELD_ROW);
    const input = attachInput();

    await claimAttach(service).attachClaimMemberToUnattributedConversion(
      '900003516',
      input,
    );

    expect(input.audit).toHaveBeenCalledTimes(1);
    expect(input.audit).toHaveBeenCalledWith(
      {
        before: expect.objectContaining({
          conversion_status: 'quarantined',
          user_id: null,
        }),
        after: expect.objectContaining({
          conversion_status: 'approved',
          user_id: USER_ID,
          attribution_source: 'member_claim',
        }),
      },
      undefined,
    );
  });

  it('checks the preview against the same state it is about to change', async () => {
    const preview = await claimAttach(
      build(HELD_ROW).service,
    ).previewClaimAttach('900003516', USER_ID);
    const { service } = build(HELD_ROW);
    const input = attachInput();

    await claimAttach(service).attachClaimMemberToUnattributedConversion(
      '900003516',
      input,
    );

    expect(input.verifyStateHash).toHaveBeenCalledWith(preview.state_hash);
  });

  it('refuses when the state changed since the preview', async () => {
    const { service, lifecycle } = build(HELD_ROW);
    const input = attachInput({ verifyStateHash: jest.fn(() => false) });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        input,
      ),
    ).resolves.toEqual({ attached: false, reason: 'preview_stale' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
    expect(input.audit).not.toHaveBeenCalled();
  });

  it('replays the first answer for the same idempotency key without writing again', async () => {
    const { service, lifecycle } = build({
      ...HELD_ROW,
      conversion_status: 'approved',
      flagged: false,
      user_id: new Types.ObjectId(USER_ID),
      attribution_source: 'member_claim',
      raw: {
        original_conversion_status: 'approved',
        claim_attached_user_id: USER_ID,
        claim_attach_idempotency_key: KEY,
      },
    });
    const input = attachInput();

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        input,
      ),
    ).resolves.toEqual({
      attached: true,
      replayed: true,
      conversion_id: '900003516',
      user_id: USER_ID,
      restored_status: 'approved',
    });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
    expect(input.audit).not.toHaveBeenCalled();
  });

  it('never attaches a second time, to the same member or another', async () => {
    const attached = {
      ...HELD_ROW,
      conversion_status: 'approved',
      user_id: new Types.ObjectId(USER_ID),
      attribution_source: 'member_claim',
      raw: { claim_attach_idempotency_key: 'an-earlier-request-key' },
    };

    const same = build(attached);
    await expect(
      claimAttach(same.service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toEqual({
      attached: false,
      reason: 'already_attached',
      user_id: USER_ID,
    });

    const other = build(attached);
    await expect(
      claimAttach(other.service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput({ userId: OTHER_USER_ID }),
      ),
    ).resolves.toEqual({
      attached: false,
      reason: 'already_attached_other_user',
      user_id: USER_ID,
    });
    expect(same.lifecycle.ingest).not.toHaveBeenCalled();
    expect(other.lifecycle.ingest).not.toHaveBeenCalled();
  });

  it.each([
    ['a stored member id', { user_id: new Types.ObjectId(OTHER_USER_ID) }],
    ['a member tag', { aff_sub1: `user_id:${OTHER_USER_ID}` }],
    ['a recorded attribution', { attribution_source: 'gototrack' }],
  ])(
    'refuses a row that already carries %s',
    async (_label, overrides: Row) => {
      const { service, lifecycle } = build({ ...HELD_ROW, ...overrides });

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          attachInput(),
        ),
      ).resolves.toMatchObject({
        attached: false,
        reason: 'already_has_member',
      });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['purchase points awarded', { add_point: true }],
    ['a legacy payout key', { legacy_point_payout_key: 'purchase:1' }],
    ['a quest payout key', { quest_payout_key: 'quest:1' }],
    ['a referral payout key', { referral_bonus_payout_key: 'ref:1' }],
  ])('refuses a row already paid out (%s)', async (_label, overrides: Row) => {
    const { service, lifecycle } = build({ ...HELD_ROW, ...overrides });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({ attached: false, reason: 'already_paid' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it.each([
    ['an approved row', { conversion_status: 'approved' }, 'not_quarantined'],
    [
      'an unmatched_attribution hold',
      { flag_reason: 'unmatched_attribution' },
      'wrong_flag_reason',
    ],
    [
      'a guest hold',
      { flag_reason: 'unattributed_guest' },
      'wrong_flag_reason',
    ],
    ['a row waiting for an FX rate', { ingest_fx_pending: true }, 'fx_pending'],
    [
      'a network-rejected original',
      { raw: { original_conversion_status: 'rejected' } },
      'original_status_not_releasable',
    ],
    ['a missing original status', { raw: {} }, 'original_status_missing'],
    [
      'a second machine verdict under the hold',
      {
        raw: {
          original_conversion_status: 'approved',
          original_flag_reason: 'amount_out_of_range',
        },
      },
      'other_hold_recorded',
    ],
    ['an out-of-range amount', { payout: 2_000_000_000 }, 'integrity_hold'],
    ['a non-Involve row', { source: 'optimise' }, 'not_involve'],
  ])('refuses %s', async (_label, overrides: Row, reason: string) => {
    const { service, lifecycle } = build({ ...HELD_ROW, ...overrides });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({ attached: false, reason });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('refuses a conversion id more than one stored row answers to', async () => {
    const { service, lifecycle } = build(HELD_ROW, { count: 2 });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({
      attached: false,
      reason: 'ambiguous_conversion_id',
    });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', null, 'user_not_found'],
    ['disabled', { ...MEMBER, disabled: true }, 'user_disabled'],
    [
      'waiting for deletion',
      { ...MEMBER, deletion_requested_at: new Date('2026-10-01') },
      'user_deletion_pending',
    ],
  ])(
    'refuses a member who is %s',
    async (_label, member: Row | null, reason: string) => {
      const { service, lifecycle } = build(HELD_ROW, { member });

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          attachInput(),
        ),
      ).resolves.toMatchObject({ attached: false, reason });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['reviewer_required', { reviewedBy: ' ' }],
    ['reason_required', { reason: '' }],
    ['idempotency_key_required', { idempotencyKey: '' }],
    ['user_id_invalid', { userId: 'user_id:guest' }],
  ])('refuses without valid input (%s)', async (reason, overrides) => {
    const { service, conversionModel } = build(HELD_ROW);

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(overrides),
      ),
    ).resolves.toEqual({ attached: false, reason });
    expect(conversionModel.findOne).not.toHaveBeenCalled();
  });

  it('refuses without the lifecycle, rather than writing the status directly', async () => {
    const { service, conversionModel } = build(HELD_ROW, { lifecycle: false });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toEqual({ attached: false, reason: 'lifecycle_unavailable' });
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it.each([
    ['quarantined', 'lifecycle_quarantined'],
    ['duplicate', 'lifecycle_rejected'],
    ['stale', 'lifecycle_rejected'],
    ['ignored_regression', 'lifecycle_rejected'],
  ])(
    'reports a lifecycle %s outcome as a refusal, with no audit',
    async (outcome, reason) => {
      const { service } = build(HELD_ROW, { outcome: { outcome } });
      const input = attachInput();

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          input,
        ),
      ).resolves.toEqual({ attached: false, reason });
      expect(input.audit).not.toHaveBeenCalled();
    },
  );

  it('answers not_found for an unknown conversion', async () => {
    const { service } = build(null);

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toEqual({ attached: false, reason: 'not_found' });
  });

  /*
   * #5185 review round 1, M1 (the claim-attach half): the attach checks the
   * row, reads the member and the order's compensation, then writes a copy
   * of the row it read. A network rejection landing in between kept the row
   * held with `raw.original_conversion_status: rejected`, and the stale copy
   * brought it back as approved for the member. The write now lands only on
   * the row it checked; a loser writes nothing and answers from the row as
   * it is now.
   */
  describe('the row changes between the checks and the write (#5185 round 1, M1)', () => {
    const GUARD = {
      conversion_status: 'quarantined',
      flag_reason: 'unattributed_manual_link',
      'raw.original_conversion_status': 'approved',
      'raw.original_flag_reason': { $exists: false },
      ingest_fx_pending: { $ne: true },
      add_point: { $ne: true },
      payout: 30,
      sale_amount: 1000,
      currency: 'THB',
    };

    /** The lifecycle refused the write; the row now reads as `rowNow`. */
    function lostRace(rowNow: Row | null) {
      const built = build(HELD_ROW, {
        outcome: { outcome: 'precondition_failed' },
      });
      built.conversionModel.findOne
        .mockImplementationOnce(() => queryReturning(HELD_ROW))
        .mockImplementationOnce(() => queryReturning(rowNow));
      return built;
    }

    it('asks the lifecycle to write only on the row it checked: held for this reason, the original it restores, and the same money', async () => {
      const { service, lifecycle } = build(HELD_ROW);

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          attachInput(),
        ),
      ).resolves.toMatchObject({ attached: true });
      const [, options] = lifecycle.ingest.mock.calls[0] as unknown as [
        Row,
        Row,
      ];
      expect(options.onlyIfStoredMatches).toEqual(GUARD);
    });

    it('the network rejected the order meanwhile: original_status_not_releasable, no audit, nothing written', async () => {
      const input = attachInput();
      const { service, conversionModel } = lostRace({
        ...HELD_ROW,
        raw: { original_conversion_status: 'rejected' },
      });

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          input,
        ),
      ).resolves.toEqual({
        attached: false,
        reason: 'original_status_not_releasable',
        restored_status: 'rejected',
      });
      expect(input.audit).not.toHaveBeenCalled();
      expect(conversionModel.updateOne).not.toHaveBeenCalled();
    });

    it('the same request attached it meanwhile (a double press): the first answer replays', async () => {
      const input = attachInput();
      const { service } = lostRace({
        ...HELD_ROW,
        conversion_status: 'approved',
        flagged: false,
        user_id: new Types.ObjectId(USER_ID),
        attribution_source: 'member_claim',
        raw: {
          original_conversion_status: 'approved',
          claim_attached_user_id: USER_ID,
          claim_attach_idempotency_key: KEY,
        },
      });

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          input,
        ),
      ).resolves.toEqual({
        attached: true,
        replayed: true,
        conversion_id: '900003516',
        user_id: USER_ID,
        restored_status: 'approved',
      });
      expect(input.audit).not.toHaveBeenCalled();
    });

    it('another member was attached meanwhile: already_attached_other_user', async () => {
      const { service } = lostRace({
        ...HELD_ROW,
        conversion_status: 'approved',
        user_id: new Types.ObjectId(OTHER_USER_ID),
        attribution_source: 'member_claim',
      });

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          attachInput(),
        ),
      ).resolves.toEqual({
        attached: false,
        reason: 'already_attached_other_user',
        user_id: OTHER_USER_ID,
      });
    });

    it('a row that could still be attached (its amount changed) answers preview_stale, so the admin previews the new amount', async () => {
      const { service } = lostRace({ ...HELD_ROW, payout: 45 });

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          attachInput(),
        ),
      ).resolves.toEqual({ attached: false, reason: 'preview_stale' });
    });

    it('a row that is gone answers not_found', async () => {
      const { service } = lostRace(null);

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          attachInput(),
        ),
      ).resolves.toEqual({ attached: false, reason: 'not_found' });
    });
  });
});

describe('claim-attach approval time (#3107 D3)', () => {
  const ATTACHED_AT = new Date('2026-10-21T03:00:00.000Z');
  const EARLIER = new Date('2026-09-01T00:00:00.000Z');
  const ingested = (lifecycle: { ingest: jest.Mock }) =>
    (lifecycle.ingest.mock.calls[0] as unknown as [Row, Row])[0];

  it('an attach that restores approved writes the approval time with the status, dated the attach', async () => {
    const { service, lifecycle } = build(HELD_ROW);

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({ attached: true, restored_status: 'approved' });
    expect(ingested(lifecycle)).toMatchObject({
      conversion_status: 'approved',
      partner_approved_at: ATTACHED_AT,
    });
  });

  it('an attach that restores pending writes no approval time', async () => {
    const { service, lifecycle } = build({
      ...HELD_ROW,
      raw: { original_conversion_status: 'pending' },
    });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({ attached: true, restored_status: 'pending' });
    expect(ingested(lifecycle)).not.toHaveProperty('partner_approved_at');
  });

  it('an attach keeps an approval time the held row already carries', async () => {
    const { service, lifecycle } = build({
      ...HELD_ROW,
      partner_approved_at: EARLIER,
    });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({ attached: true });
    expect(ingested(lifecycle).partner_approved_at).toEqual(EARLIER);
  });
});

/**
 * The failure the archive version had: once attached, the next Involve
 * re-read (nightly reconciliation, admin Re-sync, or a postback) still carries
 * no member tag and held the row again, taking the member's money back.
 */
describe('Involve re-reads keep a claim-attach (#3103)', () => {
  const ATTACHED = {
    conversion_id: 900003516,
    source: 'involve',
    conversion_status: 'approved',
    flag_reason: 'unattributed_manual_link',
    user_id: new Types.ObjectId(USER_ID),
    attribution_source: 'member_claim',
    raw: {
      claim_attached_at: '2026-10-21T03:00:00.000Z',
      claim_attached_by: 'ops@gogocash.co',
      claim_attached_user_id: USER_ID,
      claim_attach_order_id: '9000000000003516',
      claim_attach_reason: 'Member missing-order claim (#3103)',
      claim_attach_idempotency_key: KEY,
    },
  };

  // #3107: a test that pins the postback write path the D36 brake restores
  // sets the brake off itself.
  afterEach(() => {
    delete process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED;
  });

  function buildReRead(stored: Row | null, mintExists = false) {
    const conversionModel = {
      findOne: jest.fn(() => queryReturning(stored)),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    const lifecycle = {
      ingest: jest.fn().mockResolvedValue({ outcome: 'duplicate' }),
    };
    // The Lazada offer resolves to its merchant; no manual binding exists.
    const offerModel = {
      findOne: jest.fn((filter: Row) =>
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
        {
          exists: jest.fn().mockResolvedValue(mintExists ? { _id: 'm' } : null),
        } as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        memberModel as never,
      ),
      memberModel as never,
      lifecycle as never,
    );
    return { service, lifecycle };
  }

  function involvePull(overrides: Row = {}): Row {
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

  function written(lifecycle: { ingest: jest.Mock }): Row {
    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    return lifecycle.ingest.mock.calls[0][0] as Row;
  }

  it('an untagged pull keeps the attached row payable and carries the record forward', async () => {
    const { service, lifecycle } = buildReRead(ATTACHED);

    await service.upsertFromAuthoritativePull(involvePull(), 'involve');

    const payload = written(lifecycle);
    expect(payload.conversion_status).toBe('approved');
    expect(payload.flagged).not.toBe(true);
    expect(payload.raw).toMatchObject({
      ...ATTACHED.raw,
      attribution_receipt_source: 'member_claim',
    });
  });

  it('an untagged postback keeps the attached row payable', async () => {
    // #3107 (#4483 follow-up 3): with the brake on, an approved postback for an
    // order stored as approved writes nothing (postback-trust-quarantine.spec.ts).
    // This pins the write path the brake restores.
    process.env.INVOLVE_POSTBACK_WAITS_FOR_PULL_ENABLED = 'false';
    const { service, lifecycle } = buildReRead(ATTACHED);

    await service.upsertFromPostback({
      conversion_id: '900003516',
      offer_id: '4648',
      status: 'approved',
      currency: 'THB',
      sale_amount: '1000',
      payout: '30',
      datetime_conversion: '2026-07-31 12:00:00',
    });

    const payload = written(lifecycle);
    expect(payload.conversion_status).toBe('approved');
    expect(payload.raw).toMatchObject(ATTACHED.raw);
  });

  it('a later tag for the same member, with no mint, still keeps it', async () => {
    const { service, lifecycle } = buildReRead(ATTACHED);

    await service.upsertFromAuthoritativePull(
      involvePull({ aff_sub1: `user_id:${USER_ID}` }),
      'involve',
    );

    expect(written(lifecycle).conversion_status).toBe('approved');
  });

  it('a tag for a different member is not covered by the claim-attach', async () => {
    const { service, lifecycle } = buildReRead(ATTACHED);

    await service.upsertFromAuthoritativePull(
      involvePull({ aff_sub1: `user_id:${OTHER_USER_ID}` }),
      'involve',
    );

    expect(written(lifecycle)).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
  });

  it('a claim-attach record in raw alone proves nothing (partner fields live there)', async () => {
    // A postback copies its query string into raw, so these keys can come
    // from outside. Only attribution_source + user_id, which no partner
    // payload can set, count.
    const { service, lifecycle } = buildReRead({
      conversion_id: 900003516,
      source: 'involve',
      conversion_status: 'quarantined',
      flag_reason: 'unattributed_manual_link',
      raw: { claim_attached_user_id: USER_ID },
    });

    await service.upsertFromPostback({
      conversion_id: '900003516',
      offer_id: '4648',
      status: 'approved',
      claim_attached_user_id: USER_ID,
      datetime_conversion: '2026-07-31 12:00:00',
    });

    expect(written(lifecycle)).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unattributed_manual_link',
    });
  });

  it('an untagged row that was never attached is still held', async () => {
    const { service, lifecycle } = buildReRead(null);

    await service.upsertFromAuthoritativePull(involvePull(), 'involve');

    expect(written(lifecycle)).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unattributed_manual_link',
    });
  });

  it('a pull for another network never reads an Involve claim-attach', async () => {
    const { service, lifecycle } = buildReRead(ATTACHED);

    await service.upsertFromAuthoritativePull(
      involvePull({ source: 'optimise' }),
      'optimise',
    );

    expect(written(lifecycle)).toMatchObject({
      conversion_status: 'quarantined',
    });
  });
});

/**
 * #3118 (the #4796 review LOW 1; review-3118-low3 LOW 2): while the
 * flagged-programme hold is on, an untagged order that carries its hold time
 * waits for that hold's own review. An off window can leave such an order held
 * as unattributed_manual_link beside the hold time. The attach writes no
 * receipt and an approved order is never moved back, so attaching it would
 * credit the order with no programme review.
 */
describe('claim-attach and the flagged-programme hold (#3118)', () => {
  const SWITCH = 'PROGRAMME_NO_CASHBACK_HOLD_ENABLED';
  const PROGRAMME_HELD: Row = {
    ...HELD_ROW,
    programme_cashback_held_at: new Date('2026-10-30T04:00:00.000Z'),
  };
  let previousSwitch: string | undefined;

  beforeEach(() => {
    previousSwitch = process.env[SWITCH];
    process.env[SWITCH] = '1';
  });

  afterEach(() => {
    if (previousSwitch === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = previousSwitch;
  });

  it('P1: with the switch on, refuses to attach an untagged order that carries the hold time, and writes nothing', async () => {
    const { service, conversionModel, lifecycle } = build(PROGRAMME_HELD);
    const input = attachInput();

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        input,
      ),
    ).resolves.toEqual({ attached: false, reason: 'programme_hold' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
    expect(input.audit).not.toHaveBeenCalled();
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it('P2: with the switch on, the preview refuses it too, so no attach is offered', async () => {
    const { service } = build(PROGRAMME_HELD);

    await expect(
      claimAttach(service).previewClaimAttach('900003516', USER_ID),
    ).resolves.toEqual({
      attachable: false,
      conversion_id: '900003516',
      reason: 'programme_hold',
    });
  });

  it('P3 (PIN): with the switch off, attaches the same order and restores approved, as today', async () => {
    delete process.env[SWITCH];
    const { service, lifecycle } = build(PROGRAMME_HELD);

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({ attached: true, restored_status: 'approved' });
    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
  });

  it('P4 (PIN): with the switch on, an untagged order with no hold time still attaches, as today', async () => {
    const { service, lifecycle } = build(HELD_ROW);

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({ attached: true, restored_status: 'approved' });
    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
  });

  it('P5 (PIN): with the switch on, an order held for the programme itself is still refused as the wrong hold, as today', async () => {
    const { service, lifecycle } = build({
      ...PROGRAMME_HELD,
      flag_reason: 'programme_cashback_not_allowed',
      raw: {
        original_conversion_status: 'approved',
        original_flag_reason: 'unattributed_manual_link',
      },
    });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toEqual({ attached: false, reason: 'wrong_flag_reason' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  /*
   * #3118 (the #4803 review LOW 1): the attach guard is checked after every
   * row fence. P1 to P5 pass with it anywhere after the scope fence; P6 fails
   * if it moves above the other-hold fence, P7 if it moves above the integrity
   * guard.
   */
  it('P6 (PIN): with the switch on, an order that carries the hold time and records another hold still answers other_hold_recorded, as today', async () => {
    const { service, lifecycle } = build({
      ...PROGRAMME_HELD,
      raw: {
        original_conversion_status: 'approved',
        original_flag_reason: 'predates_mint',
      },
    });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toEqual({ attached: false, reason: 'other_hold_recorded' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('P7 (PIN): with the switch on, an order that carries the hold time and would trip the integrity guard still answers integrity_hold, as today', async () => {
    const { service, lifecycle } = build({
      ...PROGRAMME_HELD,
      payout: 2_000_000_000,
    });

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toEqual({ attached: false, reason: 'integrity_hold' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });
});

/*
 * #5438 slice 2: the same rule for the cap-currency hold. An untagged reason
 * an off window left on a purchase that carries the cap-currency hold time
 * must not restore it while PROGRAM_CAP_CURRENCY_GUARD_ENABLED is `1`: the
 * attach writes no receipt, and an approved purchase is never moved back.
 */
describe('claim-attach and the cap-currency hold (#5438 slice 2)', () => {
  const SWITCH = 'PROGRAM_CAP_CURRENCY_GUARD_ENABLED';
  const CURRENCY_HELD: Row = {
    ...HELD_ROW,
    cap_currency_held_at: new Date('2026-11-05T04:00:00.000Z'),
  };
  let previousSwitch: string | undefined;

  beforeEach(() => {
    previousSwitch = process.env[SWITCH];
    process.env[SWITCH] = '1';
  });

  afterEach(() => {
    if (previousSwitch === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = previousSwitch;
  });

  it('K1: with the switch at 1, refuses to attach an untagged purchase that carries the hold time, and writes nothing', async () => {
    const { service, conversionModel, lifecycle } = build(CURRENCY_HELD);
    const input = attachInput();

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        input,
      ),
    ).resolves.toEqual({ attached: false, reason: 'cap_currency_hold' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
    expect(input.audit).not.toHaveBeenCalled();
    expect(conversionModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(conversionModel.updateOne).not.toHaveBeenCalled();
  });

  it('K2: with the switch at 1, the preview refuses it too', async () => {
    const { service } = build(CURRENCY_HELD);

    await expect(
      claimAttach(service).previewClaimAttach('900003516', USER_ID),
    ).resolves.toEqual({
      attachable: false,
      conversion_id: '900003516',
      reason: 'cap_currency_hold',
    });
  });

  it('K2b: with the switch at dry-run, refuses it too (review L1)', async () => {
    process.env[SWITCH] = 'dry-run';
    const { service, lifecycle } = build(CURRENCY_HELD);

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toEqual({ attached: false, reason: 'cap_currency_hold' });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it.each([undefined, '0'])(
    'K3 (PIN): with the switch %p, attaches the same purchase and restores approved, as today',
    async (value) => {
      if (value === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = value;
      const { service, lifecycle } = build(CURRENCY_HELD);

      await expect(
        claimAttach(service).attachClaimMemberToUnattributedConversion(
          '900003516',
          attachInput(),
        ),
      ).resolves.toMatchObject({ attached: true, restored_status: 'approved' });
      expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    },
  );

  it('K4 (PIN): with the switch at 1, an untagged purchase with no hold time still attaches, as today', async () => {
    const { service, lifecycle } = build(HELD_ROW);

    await expect(
      claimAttach(service).attachClaimMemberToUnattributedConversion(
        '900003516',
        attachInput(),
      ),
    ).resolves.toMatchObject({ attached: true, restored_status: 'approved' });
    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
  });
});
