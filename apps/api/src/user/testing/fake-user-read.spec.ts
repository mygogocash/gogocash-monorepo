import { Types } from 'mongoose';

import { castUserId, createFakeUserRead } from './fake-user-read';

/**
 * The fake compares `_id` the way Mongoose casts an ObjectId path, and it
 * does not cast any other value (#6399 Part 0).
 */
const MEMBER = new Types.ObjectId('639900000000000000000001');

describe('fake user read: ObjectId _id cast, and no other cast', () => {
  it('matches an ObjectId by an equal ObjectId and by its 24-hex string', () => {
    const fake = createFakeUserRead();
    fake.insert({ _id: MEMBER, market: 'TH', email: 'member@example.com' });

    expect(castUserId(MEMBER)?.equals(MEMBER)).toBe(true);
    expect(castUserId(MEMBER.toHexString())?.equals(MEMBER)).toBe(true);
    expect(castUserId('not-an-object-id')).toBeNull();
    expect(castUserId(1)).toBeNull();
  });

  it('exists matches the hex string Mongoose would cast, and not a different id', async () => {
    const fake = createFakeUserRead();
    fake.insert({ _id: MEMBER, market: 'TH' });

    await expect(
      fake.model.exists({ _id: MEMBER.toHexString() }),
    ).resolves.toEqual({ _id: MEMBER });
    await expect(fake.model.exists({ _id: MEMBER })).resolves.toEqual({
      _id: MEMBER,
    });
    await expect(
      fake.model.exists({ _id: new Types.ObjectId() }),
    ).resolves.toBeNull();
    await expect(
      fake.model.exists({ _id: 'not-an-object-id' }),
    ).rejects.toMatchObject({ name: 'CastError' });
    await expect(fake.model.exists({})).resolves.toEqual({ _id: MEMBER });
  });

  it('a projection keeps only the asked field and _id', async () => {
    const fake = createFakeUserRead();
    fake.insert({
      _id: MEMBER,
      market: 'TH',
      email: 'member@example.com',
      name: 'Secret Name',
    });

    const query = fake.model.findById(MEMBER.toHexString()) as {
      select(fields: Record<string, number>): { lean(): Promise<unknown> };
    };
    const row = await query.select({ market: 1 }).lean();

    expect(row).toEqual({ _id: MEMBER, market: 'TH' });
  });

  it('no projection returns every stored field', async () => {
    const fake = createFakeUserRead();
    fake.insert({ _id: MEMBER, market: 'TH', email: 'member@example.com' });

    const query = fake.model.findById(MEMBER) as {
      lean(): Promise<unknown>;
    };
    const row = await query.lean();

    expect(row).toEqual({
      _id: MEMBER,
      market: 'TH',
      email: 'member@example.com',
    });
  });

  it('findOne applies a projection and { lean: true } given as its second and third arguments (#6400 Part 24a)', async () => {
    const fake = createFakeUserRead();
    fake.insert({
      _id: MEMBER,
      merged_into_user_id: 'pointer',
      email: 'member@example.com',
    });

    const row = await (fake.model.findOne(
      { _id: MEMBER },
      { _id: 1, merged_into_user_id: 1 },
      { lean: true },
    ) as unknown as Promise<unknown>);
    expect(row).toEqual({ _id: MEMBER, merged_into_user_id: 'pointer' });
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);

    // Without them, the read is the whole document, not a plain row.
    const whole = await (fake.model.findOne({
      _id: MEMBER,
    }) as unknown as Promise<unknown>);
    expect(Object.getPrototypeOf(whole)).not.toBe(Object.prototype);
    expect({ ...(whole as object) }).toEqual({
      _id: MEMBER,
      merged_into_user_id: 'pointer',
      email: 'member@example.com',
    });
  });
});
