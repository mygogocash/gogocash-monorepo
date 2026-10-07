import {
  buildIssue3103Plan,
  CLAIM_ATTACHED_USER_ID,
  ISSUE_3103_CLAIM_ATTACH,
  ISSUE_3103_RESYNC_CONVERSION_IDS,
  readClaimAttachedUserId,
} from './claim-attach-unattributed';

describe('claim-attach-unattributed helpers (#3103)', () => {
  it('reads a valid claim_attached_user_id from raw', () => {
    expect(
      readClaimAttachedUserId({
        [CLAIM_ATTACHED_USER_ID]: ISSUE_3103_CLAIM_ATTACH.userId,
      }),
    ).toBe(ISSUE_3103_CLAIM_ATTACH.userId);
  });

  it('rejects malformed or missing claim_attached_user_id', () => {
    expect(readClaimAttachedUserId(undefined)).toBeNull();
    expect(readClaimAttachedUserId(null)).toBeNull();
    expect(readClaimAttachedUserId({})).toBeNull();
    expect(
      readClaimAttachedUserId({ [CLAIM_ATTACHED_USER_ID]: 'not-an-oid' }),
    ).toBeNull();
    expect(
      readClaimAttachedUserId({ [CLAIM_ATTACHED_USER_ID]: ' user_id:guest ' }),
    ).toBeNull();
  });

  it('builds the #3103 plan: four resyncs then one claim-attach', () => {
    const plan = buildIssue3103Plan();
    expect(plan).toHaveLength(5);
    const resyncIds = plan
      .filter((step) => step.kind === 'resync')
      .map((step) => step.conversionId);
    expect(resyncIds).toEqual([...ISSUE_3103_RESYNC_CONVERSION_IDS]);
    expect(plan[4]).toMatchObject({
      kind: 'claim_attach',
      conversionId: ISSUE_3103_CLAIM_ATTACH.conversionId,
      userId: ISSUE_3103_CLAIM_ATTACH.userId,
      orderId: ISSUE_3103_CLAIM_ATTACH.orderId,
    });
  });
});
