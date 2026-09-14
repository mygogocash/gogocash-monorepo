import {
  readReferrerCardRecordingOpen,
  recordReferralLinkOpen,
} from './referral-link-open';

/**
 * Recording that an invite link was opened (#2608).
 *
 * The write sits on a PUBLIC, pre-authentication endpoint that exists to render
 * a landing page. Two things therefore matter more than the record itself: it
 * must never break that page, and it must never hold anything about the person
 * who opened the link.
 */

function model() {
  return { create: jest.fn().mockResolvedValue(undefined) };
}

describe('recordReferralLinkOpen', () => {
  it('records a resolved open against the code that was opened', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: 'K7M2QX',
      resolved: true,
      now: new Date('2026-09-14T00:00:00.000Z'),
    });

    expect(linkOpenModel.create).toHaveBeenCalledWith({
      referral_code: 'K7M2QX',
      link_shape: 'ref',
      resolved: true,
      // 90 days on from the open — the life the owner set for a link's claim.
      expires_at: new Date('2026-12-13T00:00:00.000Z'),
    });
  });

  /*
   * The bad-link signal. A code that matches nobody showed the friend no card,
   * which is the owner's own definition of a link that blocks a signup — and it
   * is exactly the case that leaves no other trace anywhere.
   */
  it('records an open that matched nobody, rather than dropping it', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: 'ZZZZZZ',
      resolved: false,
      now: new Date('2026-09-14T00:00:00.000Z'),
    });

    expect(linkOpenModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ referral_code: 'ZZZZZZ', resolved: false }),
    );
  });

  it('tells the two link shapes apart', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: '507f1f77bcf86cd799439021',
      resolved: true,
      now: new Date('2026-09-14T00:00:00.000Z'),
    });

    expect(linkOpenModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ link_shape: 'referral_id' }),
    );
  });

  /*
   * Someone reading a code off a screenshot and someone following a link must
   * land on one row, not two. Same folding the resolver applies.
   */
  it('normalises a code the way the resolver does, so look-alikes are one code', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: 'k7m2qx',
      resolved: true,
      now: new Date('2026-09-14T00:00:00.000Z'),
    });

    expect(linkOpenModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ referral_code: 'K7M2QX' }),
    );
  });

  /*
   * The landing page is the whole point of the endpoint. A failed write is a
   * lost row; a thrown write is a friend who cannot see who invited them.
   */
  it('never lets a failed write reach the landing page', async () => {
    const linkOpenModel = {
      create: jest.fn().mockRejectedValue(new Error('mongo unreachable')),
    };

    await expect(
      recordReferralLinkOpen(linkOpenModel as never, {
        value: 'K7M2QX',
        resolved: true,
        now: new Date('2026-09-14T00:00:00.000Z'),
      }),
    ).resolves.toBeUndefined();
  });

  it('writes nothing for a value that is neither shape', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: 'not-a-code-at-all',
      resolved: false,
      now: new Date('2026-09-14T00:00:00.000Z'),
    });

    expect(linkOpenModel.create).not.toHaveBeenCalled();
  });

  it('writes nothing for an empty value', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: '   ',
      resolved: false,
      now: new Date('2026-09-14T00:00:00.000Z'),
    });

    expect(linkOpenModel.create).not.toHaveBeenCalled();
  });
});

/**
 * The pairing, kept in one place on purpose.
 *
 * "Every card read is recorded" is the whole funnel's foundation. Left as two
 * calls at the call site it is a thing somebody has to remember; here it is a
 * fact, and this is the test that holds it.
 */
describe('readReferrerCardRecordingOpen', () => {
  const CARD = { avatar_url: null, username: 'ann' };

  function userModel(row: unknown) {
    return { findOne: jest.fn().mockReturnValue({ lean: () => row }) };
  }

  it('returns the card and records the open that produced it', async () => {
    const linkOpenModel = { create: jest.fn().mockResolvedValue(undefined) };

    const card = await readReferrerCardRecordingOpen(
      userModel({ username: 'ann', avatar_url: null }) as never,
      linkOpenModel as never,
      'K7M2QX',
    );

    expect(card).toEqual(CARD);
    expect(linkOpenModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ referral_code: 'K7M2QX', resolved: true }),
    );
  });

  /*
   * The row that matters most. A code matching nobody showed the friend an
   * empty landing page, and it is the only failure in the whole flow that
   * leaves no other trace anywhere.
   */
  it('records the open even when the code matched nobody', async () => {
    const linkOpenModel = { create: jest.fn().mockResolvedValue(undefined) };

    const card = await readReferrerCardRecordingOpen(
      userModel(null) as never,
      linkOpenModel as never,
      'ZZZZZZ',
    );

    expect(card).toBeNull();
    expect(linkOpenModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ resolved: false }),
    );
  });

  it('still serves the card when there is nowhere to record the open', async () => {
    await expect(
      readReferrerCardRecordingOpen(
        userModel({ username: 'ann', avatar_url: null }) as never,
        null,
        'K7M2QX',
      ),
    ).resolves.toEqual(CARD);
  });
});
