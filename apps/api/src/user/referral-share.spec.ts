import { Types } from 'mongoose';
import {
  REFERRAL_SHARE_CHANNELS,
  isReferralShareChannel,
  recordReferralShare,
} from './referral-share';

const REFERRER = '507f1f77bcf86cd799439011';
const NOW = new Date('2026-09-15T04:00:00.000Z');
const MS_DAY = 86_400_000;

function model() {
  return { create: jest.fn().mockResolvedValue({}) };
}

function baseInput() {
  return {
    channel: 'facebook' as const,
    now: NOW,
    referralCode: 'K7M2QX',
    referrerUserId: REFERRER,
  };
}

describe('referral share channels', () => {
  it('given the list > then it is every way the screen can send a link', () => {
    expect(REFERRAL_SHARE_CHANNELS).toEqual([
      'copy',
      'code_copy',
      'facebook',
      'instagram',
      'linkedin',
      'x',
      'share_sheet',
      'qr_save',
      'line',
      'messenger',
      'more',
    ]);
  });

  it('given the branded share sheet > then its LINE, Messenger and More buttons are channels', () => {
    expect(isReferralShareChannel('line')).toBe(true);
    expect(isReferralShareChannel('messenger')).toBe(true);
    expect(isReferralShareChannel('more')).toBe(true);
    expect(isReferralShareChannel('LINE')).toBe(false);
  });

  it('given an unknown channel > then it is not one', () => {
    expect(isReferralShareChannel('facebook')).toBe(true);
    expect(isReferralShareChannel('share_sheet')).toBe(true);
    expect(isReferralShareChannel('qr_save')).toBe(true);
    expect(isReferralShareChannel('carrier_pigeon')).toBe(false);
    expect(isReferralShareChannel(null)).toBe(false);
  });
});

describe('recordReferralShare', () => {
  it('given a share > then the row names who sent it, on what, and when', async () => {
    const shareModel = model();
    await recordReferralShare(shareModel, baseInput());

    const [row] = shareModel.create.mock.calls[0];
    expect(row).toEqual({
      channel: 'facebook',
      expires_at: new Date(NOW.getTime() + 90 * MS_DAY),
      referral_code: 'K7M2QX',
      referrer_id: new Types.ObjectId(REFERRER),
      shared_at: NOW,
    });
  });

  /*
   * A member who copies their link five times has tried to invite five times.
   * Collapsing those into one row would make an enthusiastic inviter look like
   * a quiet one, which is the opposite of what this collection is for.
   */
  it('given the same link shared twice > then both are kept', async () => {
    const shareModel = model();
    await recordReferralShare(shareModel, baseInput());
    await recordReferralShare(shareModel, baseInput());

    expect(shareModel.create).toHaveBeenCalledTimes(2);
  });

  it('given a lowercase code > then it is stored the way every other row stores it', async () => {
    const shareModel = model();
    await recordReferralShare(shareModel, {
      ...baseInput(),
      referralCode: ' k7m2qx ',
    });

    const [row] = shareModel.create.mock.calls[0];
    expect(row.referral_code).toBe('K7M2QX');
  });

  it('given a channel outside the list > then nothing is written', async () => {
    const shareModel = model();
    await recordReferralShare(shareModel, {
      ...baseInput(),
      channel: 'carrier_pigeon' as never,
    });

    expect(shareModel.create).not.toHaveBeenCalled();
  });

  it('given a code that was never a real invite > then nothing is written', async () => {
    const shareModel = model();
    await recordReferralShare(shareModel, {
      ...baseInput(),
      referralCode: 'nonsense-value',
    });

    expect(shareModel.create).not.toHaveBeenCalled();
  });

  it('given no usable referrer > then nothing is written', async () => {
    const shareModel = model();
    await recordReferralShare(shareModel, {
      ...baseInput(),
      referrerUserId: 'not-an-id',
    });

    expect(shareModel.create).not.toHaveBeenCalled();
  });

  /*
   * Same contract as every other funnel write: the member just tapped Share and
   * is watching for the share sheet. A lost row costs one line of data; a thrown
   * write costs them the share they were trying to make.
   */
  it('given the database fails > then it never throws', async () => {
    const shareModel = {
      create: jest.fn().mockRejectedValue(new Error('down')),
    };
    await expect(
      recordReferralShare(shareModel, baseInput()),
    ).resolves.toBeUndefined();
  });
});
