import { Types } from 'mongoose';
import { resolveReferrerCard } from './referrer-card';

const ANN = '64b7f2c1a2d4e5f6a7b8c9d0';

/**
 * The friend landing on an invite link sees who sent them — profile picture and
 * username, nothing else (founder decision 2026-08-31, no reward promise). This
 * is the ONLY pre-auth read of another member's row, so the field list is the
 * security boundary: anything that leaks here leaks to anyone holding a link.
 */
describe('resolveReferrerCard', () => {
  const model = (row: unknown) => ({
    findOne: jest.fn().mockReturnValue({ lean: async () => row }),
  });

  it('given a short code > returns only the username and avatar', async () => {
    const userModel = model({
      _id: new Types.ObjectId(ANN),
      username: 'Nok',
      avatar_url: 'https://img/nok.png',
      email: 'nok@example.com',
      phone: '+66811111111',
      referral_code: 'K7M2QX',
    });

    await expect(
      resolveReferrerCard(userModel as never, 'K7M2QX'),
    ).resolves.toEqual({ username: 'Nok', avatar_url: 'https://img/nok.png' });
    // The projection is the security boundary: anyone holding a link can call
    // this, so it must never widen beyond these fields.
    expect(userModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ referral_code: 'K7M2QX' }),
      'username avatar_url disabled',
    );
  });

  it('given a raw referrer id > looks the member up by _id', async () => {
    const userModel = model({ _id: new Types.ObjectId(ANN), username: 'Nok' });

    await expect(resolveReferrerCard(userModel as never, ANN)).resolves.toEqual(
      {
        username: 'Nok',
        avatar_url: null,
      },
    );
    expect(userModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: expect.anything() }),
      'username avatar_url disabled',
    );
  });

  it('normalizes a code typed off a screenshot (lower case, look-alikes)', async () => {
    const userModel = model({ _id: new Types.ObjectId(ANN), username: 'Nok' });

    await expect(
      resolveReferrerCard(userModel as never, 'k7m2qx'),
    ).resolves.toEqual({ username: 'Nok', avatar_url: null });
  });

  it('given a disabled member > returns null rather than advertising them', async () => {
    const userModel = model({
      _id: new Types.ObjectId(ANN),
      username: 'Nok',
      disabled: true,
    });

    await expect(
      resolveReferrerCard(userModel as never, 'K7M2QX'),
    ).resolves.toBeNull();
  });

  it('given no match > returns null', async () => {
    await expect(
      resolveReferrerCard(model(null) as never, 'K7M2QX'),
    ).resolves.toBeNull();
  });

  it.each(['', '   ', 'not-a-code', 'K7M2Q', 'x'.repeat(200), null, undefined])(
    'given junk (%p) > returns null without querying',
    async (value) => {
      const userModel = model(null);
      await expect(
        resolveReferrerCard(userModel as never, value as string),
      ).resolves.toBeNull();
      expect(userModel.findOne).not.toHaveBeenCalled();
    },
  );
});
