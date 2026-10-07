import { Types } from 'mongoose';

import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';

import { ConversionIngestService } from './conversion-ingest.service';
import {
  CLAIM_ATTACHED_AT,
  CLAIM_ATTACHED_BY,
  CLAIM_ATTACHED_USER_ID,
} from './claim-attach-unattributed';

/**
 * Claim-attach for held `unattributed_manual_link` rows (#3103 / #3108).
 *
 * Distinct from `releaseQuarantinedAttribution` (unmatched_attribution only):
 * this path stamps a member onto a row that arrived with no tag, and the stamp
 * must survive later Involve re-reads.
 */
describe('attachClaimMemberToUnattributedConversion', () => {
  const USER_ID = '69633368bff67c7fc8e5c7c2';
  const HELD_ROW = {
    conversion_id: 787184292,
    conversion_status: 'quarantined',
    flag_reason: 'unattributed_manual_link',
    flagged: true,
    offer_id: 4648,
    raw: { original_conversion_status: 'approved' },
  };

  function build(
    row: Record<string, unknown> | null,
    lifecycleOutcome: Record<string, unknown> = { outcome: 'applied' },
    withLifecycle = true,
    userExists = true,
  ) {
    const conversionModel = {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(row),
        select: jest.fn().mockReturnValue({
          lean: jest
            .fn()
            .mockResolvedValue(
              row ? { raw: (row as { raw?: unknown }).raw } : null,
            ),
        }),
      }),
      findOneAndUpdate: jest.fn(),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };
    const userModel = {
      findById: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest
            .fn()
            .mockResolvedValue(
              userExists ? { _id: new Types.ObjectId(USER_ID) } : null,
            ),
        }),
      }),
    };
    const lifecycle = {
      ingest: jest.fn().mockResolvedValue(lifecycleOutcome),
    };
    const service = new ConversionIngestService(
      conversionModel as never,
      { findOne: jest.fn() } as never,
      { exists: jest.fn() } as never,
      userModel as never,
      withLifecycle
        ? (lifecycle as unknown as QuestConversionLifecycleService)
        : undefined,
    );
    return { service, conversionModel, lifecycle, userModel };
  }

  beforeEach(() => jest.clearAllMocks());

  it('attaches the claim member and restores the partner status through the lifecycle', async () => {
    const { service, lifecycle } = build(HELD_ROW);

    const result = await service.attachClaimMemberToUnattributedConversion(
      '787184292',
      {
        userId: USER_ID,
        reviewedBy: 'ops@gogocash.co',
        note: 'owner decision #3103',
        orderId: '1118418530280252',
      },
    );

    expect(result).toEqual(
      expect.objectContaining({
        attached: true,
        user_id: USER_ID,
        restored_status: 'approved',
      }),
    );
    expect(lifecycle.ingest).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_status: 'approved',
        flagged: false,
        aff_sub1: `user_id:${USER_ID}`,
        user_id: new Types.ObjectId(USER_ID),
        raw: expect.objectContaining({
          [CLAIM_ATTACHED_BY]: 'ops@gogocash.co',
          [CLAIM_ATTACHED_USER_ID]: USER_ID,
          [CLAIM_ATTACHED_AT]: expect.any(String),
        }),
      }),
      expect.objectContaining({
        adapter: 'admin',
        authoritative: true,
        allowNonTransactionalAudit: true,
      }),
    );
  });

  it('is idempotent when the same member is already claim-attached', async () => {
    const { service, lifecycle } = build({
      ...HELD_ROW,
      conversion_status: 'approved',
      flagged: false,
      raw: {
        original_conversion_status: 'approved',
        [CLAIM_ATTACHED_USER_ID]: USER_ID,
        [CLAIM_ATTACHED_AT]: '2026-10-02T00:00:00.000Z',
      },
    });

    await expect(
      service.attachClaimMemberToUnattributedConversion('787184292', {
        userId: USER_ID,
        reviewedBy: 'ops',
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        attached: false,
        reason: 'already_attached',
        user_id: USER_ID,
      }),
    );
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('refuses attaching a different member than an existing claim-attach', async () => {
    const other = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const { service } = build({
      ...HELD_ROW,
      raw: {
        original_conversion_status: 'approved',
        [CLAIM_ATTACHED_USER_ID]: other,
      },
    });

    await expect(
      service.attachClaimMemberToUnattributedConversion('787184292', {
        userId: USER_ID,
        reviewedBy: 'ops',
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        attached: false,
        reason: 'already_attached_other_user',
        user_id: other,
      }),
    );
  });

  it('refuses unmatched_attribution — that path stays releaseQuarantinedAttribution', async () => {
    const { service } = build({
      ...HELD_ROW,
      flag_reason: 'unmatched_attribution',
    });

    await expect(
      service.attachClaimMemberToUnattributedConversion('787184292', {
        userId: USER_ID,
        reviewedBy: 'ops',
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        attached: false,
        reason: 'wrong_flag_reason',
      }),
    );
  });

  it('refuses when the member does not exist', async () => {
    const { service } = build(HELD_ROW, { outcome: 'applied' }, true, false);

    await expect(
      service.attachClaimMemberToUnattributedConversion('787184292', {
        userId: USER_ID,
        reviewedBy: 'ops',
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        attached: false,
        reason: 'user_not_found',
      }),
    );
  });

  it('refuses network-rejected originals', async () => {
    const { service } = build({
      ...HELD_ROW,
      raw: { original_conversion_status: 'rejected' },
    });

    await expect(
      service.attachClaimMemberToUnattributedConversion('787184292', {
        userId: USER_ID,
        reviewedBy: 'ops',
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        attached: false,
        reason: 'original_status_not_releasable',
      }),
    );
  });
});

describe('upsertWithAttributionReceipt honors claim-attach (#3103)', () => {
  const USER_ID = '69633368bff67c7fc8e5c7c2';

  function buildWithClaimAttach() {
    const persisted: Record<string, unknown>[] = [];
    const conversionModel = {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          raw: { [CLAIM_ATTACHED_USER_ID]: USER_ID },
        }),
      }),
      findOneAndUpdate: jest.fn(
        (_filter: unknown, payload: Record<string, unknown>) => {
          persisted.push(payload);
          return Promise.resolve(payload);
        },
      ),
    };
    const offerModel = {
      findOne: jest.fn(() => ({
        select: () => ({ lean: () => Promise.resolve(null) }),
      })),
    };
    const deeplinkModel = {
      exists: jest.fn().mockResolvedValue(null),
    };
    const userModel = {
      findById: jest.fn(() => ({
        lean: () => ({ exec: () => Promise.resolve(null) }),
      })),
    };
    const service = new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      deeplinkModel as never,
      userModel as never,
    );
    return { service, deeplinkModel, persisted };
  }

  it('does not re-quarantine an untagged Involve re-read after claim-attach', async () => {
    const { service, deeplinkModel, persisted } = buildWithClaimAttach();

    await service.upsertFromAuthoritativePull(
      {
        conversion_id: 787184292,
        conversion_status: 'approved',
        offer_id: 4648,
        merchant_id: 1,
        offer_name: 'Lazada Talent TH',
        datetime_conversion: new Date('2026-07-31T00:00:00.000Z'),
        currency: 'THB',
        sale_amount: 100,
        payout: 5,
        // Partner still has no member tag — the failure mode that held the row.
        aff_sub1: '',
        source: 'involve',
      },
      'involve',
    );

    // Claim-attach is the receipt; no mint lookup required.
    expect(deeplinkModel.exists).not.toHaveBeenCalled();
    expect(persisted[0]).toMatchObject({
      conversion_status: 'approved',
      aff_sub1: `user_id:${USER_ID}`,
      user_id: new Types.ObjectId(USER_ID),
    });
    expect(persisted[0].conversion_status).not.toBe('quarantined');
  });
});
