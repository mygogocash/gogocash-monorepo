import {
  adjudicateMyCashbackLink,
  type MyCashbackAdjudicationInput,
} from './mycashback-adjudication';

const USER = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const THIRD = 'cccccccccccccccccccccccc';
const ACCOUNT = '111111111111111111111111';

/** The refusal's message ('' when permitted). */
const messageOf = (verdict: ReturnType<typeof adjudicateMyCashbackLink>) =>
  'message' in verdict ? verdict.message : '';

function input(
  overrides: Partial<MyCashbackAdjudicationInput> = {},
): MyCashbackAdjudicationInput {
  return {
    userId: USER,
    accountId: ACCOUNT,
    userHasExistingLinks: false,
    accountOwnerUserId: null,
    settledOwnerUserIds: [],
    otherClaimantUserIds: [],
    erasedUserIds: [],
    ...overrides,
  };
}

/*
 * Measured on production (#1468): 774 users scanned, 407 linked and working,
 * 345 with no candidate, and 20 stranded holding 16,843.59 THB. All 20 sit in
 * operator-only buckets — the three deterministic rules resolve none of them.
 *
 * So this is the write path for a HUMAN decision, and its job is to say no to
 * the pairings a human is not entitled to make.
 */
describe('adjudicateMyCashbackLink', () => {
  it('given an unlinked user and an unowned account > then permits the link', () => {
    expect(adjudicateMyCashbackLink(input())).toEqual({
      ok: true,
      warnings: [],
    });
  });

  it('given the account is already held by someone else > then refuses', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ accountOwnerUserId: OTHER }),
    );

    expect(verdict.ok).toBe(false);
    expect(verdict).toMatchObject({ refusal: 'account_already_owned' });
  });

  it('given the user already holds a link > then refuses rather than adding a second', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ userHasExistingLinks: true }),
    );

    expect(verdict.ok).toBe(false);
    expect(verdict).toMatchObject({ refusal: 'user_already_linked' });
  });

  /*
   * The one refusal that is not about bookkeeping. A settled withdrawal is money
   * that already moved against this balance for a named person. Letting an
   * operator override it would authorise a SECOND person to draw the same funds,
   * which is the #810 defect arriving by a different door.
   */
  it('given settled withdrawals name another user > then refuses, and does not merely warn', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ settledOwnerUserIds: [OTHER] }),
    );

    expect(verdict.ok).toBe(false);
    expect(verdict).toMatchObject({
      refusal: 'settled_history_names_another_user',
    });
  });

  it('given settled withdrawals name THIS user > then permits and records the support', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ settledOwnerUserIds: [USER] }),
    );

    expect(verdict.ok).toBe(true);
    expect(verdict.ok && verdict.warnings.join(' ')).toContain('SUPPORTED');
  });

  it('given the account is already owned AND settled elsewhere > then reports ownership first', () => {
    // Ordering matters for the operator: "already linked to X" is actionable
    // (release it), whereas the settled refusal reads as a dead end.
    const verdict = adjudicateMyCashbackLink(
      input({ accountOwnerUserId: OTHER, settledOwnerUserIds: [THIRD] }),
    );

    expect(verdict).toMatchObject({ refusal: 'account_already_owned' });
  });

  /*
   * The reported case: two GoGoCash accounts on one recycled Thai mobile, both
   * claiming one account, no settled history either way. The system genuinely
   * cannot tell. It must permit the operator's decision AND make it impossible
   * for them to make it without seeing that someone else loses.
   */
  it('given a contested account with no settled history > then permits but warns loudly', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ otherClaimantUserIds: [OTHER] }),
    );

    expect(verdict.ok).toBe(true);
    expect(verdict.ok && verdict.warnings.join(' ')).toContain('CONTESTED');
    expect(verdict.ok && verdict.warnings.join(' ')).toContain(OTHER);
  });

  it('given the user appears in its own claimant list > then does not warn about itself', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ otherClaimantUserIds: [USER] }),
    );

    expect(verdict).toEqual({ ok: true, warnings: [] });
  });

  // #4786 review round 1: once the purge has removed a settled owner's
  // personal data, they are never the pick, and the settled history still
  // refuses everyone else.
  it('given the user is a settled owner whose personal data was removed > then refuses in the contact edits words, before the SUPPORTED warning', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ settledOwnerUserIds: [USER], erasedUserIds: [USER] }),
    );

    expect(verdict).toEqual({
      ok: false,
      refusal: 'user_erased',
      message:
        "This member's personal data was removed, so their profile and contacts can't be changed.",
    });
  });

  it('given settled withdrawals name only an erased member > then a live user is still refused, and told the erased member cannot be linked either', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ settledOwnerUserIds: [OTHER], erasedUserIds: [OTHER] }),
    );

    expect(verdict).toMatchObject({
      ok: false,
      refusal: 'settled_history_names_another_user',
    });
    expect(messageOf(verdict)).toContain(
      `${OTHER} had their personal data removed, so this account cannot be linked to them either.`,
    );
  });

  it('given settled withdrawals name a live member > then the refusal says nothing of removed data', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ settledOwnerUserIds: [OTHER, THIRD], erasedUserIds: [THIRD] }),
    );

    expect(messageOf(verdict)).toContain(
      `${THIRD} had their personal data removed`,
    );
    expect(messageOf(verdict)).not.toContain(
      `${OTHER} had their personal data removed`,
    );
  });

  it('given the user is the only settled owner > then does not refuse on its own history', () => {
    const verdict = adjudicateMyCashbackLink(
      input({ settledOwnerUserIds: [USER, USER] }),
    );

    expect(verdict.ok).toBe(true);
  });
});
