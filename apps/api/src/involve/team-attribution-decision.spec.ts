import {
  CLAIM_ATTACHED_USER_ID,
  hasReleasedDecision,
  preserveTeamDecisionStamps,
  readClaimAttachedUserId,
  readTeamAttributionDecision,
  RELEASED_AT,
} from './team-attribution-decision';

describe('team-attribution-decision (#3108)', () => {
  it('reads a valid claim_attached_user_id from raw', () => {
    expect(
      readClaimAttachedUserId({
        [CLAIM_ATTACHED_USER_ID]: '69633368bff67c7fc8e5c7c2',
      }),
    ).toBe('69633368bff67c7fc8e5c7c2');
  });

  it('rejects malformed or missing claim_attached_user_id', () => {
    expect(readClaimAttachedUserId({})).toBeNull();
    expect(
      readClaimAttachedUserId({ [CLAIM_ATTACHED_USER_ID]: 'not-hex' }),
    ).toBeNull();
    expect(readClaimAttachedUserId(null)).toBeNull();
  });

  it('detects a reviewed release stamp', () => {
    expect(
      hasReleasedDecision({ [RELEASED_AT]: '2026-10-02T00:00:00.000Z' }),
    ).toBe(true);
    expect(hasReleasedDecision({})).toBe(false);
  });

  it('prefers claim-attach over release when both stamps exist', () => {
    expect(
      readTeamAttributionDecision({
        [RELEASED_AT]: '2026-10-02T00:00:00.000Z',
        [CLAIM_ATTACHED_USER_ID]: '69633368bff67c7fc8e5c7c2',
      }),
    ).toEqual({
      kind: 'claim_attached',
      userId: '69633368bff67c7fc8e5c7c2',
    });
  });

  it('returns released when only the release stamp is present', () => {
    expect(
      readTeamAttributionDecision({
        [RELEASED_AT]: '2026-10-02T00:00:00.000Z',
        released_by: 'ops@gogocash.co',
      }),
    ).toEqual({ kind: 'released' });
  });

  it('preserves decision stamps across a partner re-read raw rebuild', () => {
    const preserved = preserveTeamDecisionStamps(
      {
        conversion_status: 'approved',
        raw: { source: 'involve', datetime_conversion: '2026-10-01 12:00:00' },
      },
      {
        [RELEASED_AT]: '2026-10-02T00:00:00.000Z',
        released_by: 'ops@gogocash.co',
        original_conversion_status: 'approved',
        hold_kept_note: 'should stay',
      },
    );
    expect(preserved.raw).toEqual(
      expect.objectContaining({
        source: 'involve',
        datetime_conversion: '2026-10-01 12:00:00',
        [RELEASED_AT]: '2026-10-02T00:00:00.000Z',
        released_by: 'ops@gogocash.co',
        original_conversion_status: 'approved',
        hold_kept_note: 'should stay',
      }),
    );
  });

  it('does not overwrite inbound decision stamps with older stored values', () => {
    const preserved = preserveTeamDecisionStamps(
      {
        raw: {
          [RELEASED_AT]: '2026-10-07T00:00:00.000Z',
          released_by: 'new-ops',
        },
      },
      {
        [RELEASED_AT]: '2026-10-01T00:00:00.000Z',
        released_by: 'old-ops',
      },
    );
    expect(preserved.raw).toEqual({
      [RELEASED_AT]: '2026-10-07T00:00:00.000Z',
      released_by: 'new-ops',
    });
  });
});
