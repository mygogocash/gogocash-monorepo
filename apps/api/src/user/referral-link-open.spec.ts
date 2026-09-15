import { recordReferralLinkOpen } from './referral-link-open';

/**
 * Recording that an invite link was opened (#2608, corrected by #2739).
 *
 * The shape is supplied by the caller, never derived here. The server cannot
 * observe it: the landing URL — and LINE's `liff.state` wrapper in particular —
 * only ever exists on the client. Deriving it from the value's format could
 * produce two of the three shapes and silently filed every LINE arrival as
 * `ref`.
 *
 * The row still holds nothing about the person who opened the link.
 */

function model() {
  return { create: jest.fn().mockResolvedValue(undefined) };
}

const NOW = new Date('2026-09-14T00:00:00.000Z');

describe('recordReferralLinkOpen', () => {
  it('records a resolved open against the code that was opened', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: 'K7M2QX',
      linkShape: 'ref',
      resolved: true,
      now: NOW,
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
      linkShape: 'ref',
      resolved: false,
      now: NOW,
    });

    expect(linkOpenModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ referral_code: 'ZZZZZZ', resolved: false }),
    );
  });

  it('records the legacy raw-id shape the caller reports', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: '507f1f77bcf86cd799439021',
      linkShape: 'referral_id',
      resolved: true,
      now: NOW,
    });

    expect(linkOpenModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ link_shape: 'referral_id' }),
    );
  });

  /**
   * The shape this whole correction exists for. A LINE arrival carries its code
   * inside `liff.state`, which never reaches the server as anything but the
   * already-extracted code — so format alone would file it as `ref` and the
   * funnel would report that LINE invites do not happen.
   */
  it('records a LINE arrival as liff_state, which no server-side format check could tell', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: 'K7M2QX',
      linkShape: 'liff_state',
      resolved: true,
      now: NOW,
    });

    expect(linkOpenModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        link_shape: 'liff_state',
        referral_code: 'K7M2QX',
      }),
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
      linkShape: 'ref',
      resolved: true,
      now: NOW,
    });

    expect(linkOpenModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ referral_code: 'K7M2QX' }),
    );
  });

  /*
   * The caller is a public, unauthenticated endpoint, so the shape is untrusted
   * input rather than a fact. An unknown value must not reach the enum on the
   * schema, and must not be guessed at from the code's format either.
   */
  it('writes nothing for a shape outside the contract', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: 'K7M2QX',
      linkShape: 'qr_poster' as never,
      resolved: true,
      now: NOW,
    });

    expect(linkOpenModel.create).not.toHaveBeenCalled();
  });

  it('writes nothing when no shape is reported at all', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: 'K7M2QX',
      linkShape: undefined as never,
      resolved: true,
      now: NOW,
    });

    expect(linkOpenModel.create).not.toHaveBeenCalled();
  });

  /*
   * The caller is a fire-and-forget beacon from a landing page. A failed write
   * is a lost row; a thrown write is an error surfaced to a friend who is in
   * the middle of deciding whether to sign up.
   */
  it('never lets a failed write reach the caller', async () => {
    const linkOpenModel = {
      create: jest.fn().mockRejectedValue(new Error('mongo unreachable')),
    };

    await expect(
      recordReferralLinkOpen(linkOpenModel as never, {
        value: 'K7M2QX',
        linkShape: 'ref',
        resolved: true,
        now: NOW,
      }),
    ).resolves.toBeUndefined();
  });

  it('writes nothing for a value that is neither a code nor a raw id', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: 'not-a-code-at-all',
      linkShape: 'ref',
      resolved: false,
      now: NOW,
    });

    expect(linkOpenModel.create).not.toHaveBeenCalled();
  });

  it('writes nothing for an empty value', async () => {
    const linkOpenModel = model();

    await recordReferralLinkOpen(linkOpenModel as never, {
      value: '   ',
      linkShape: 'ref',
      resolved: false,
      now: NOW,
    });

    expect(linkOpenModel.create).not.toHaveBeenCalled();
  });
});
