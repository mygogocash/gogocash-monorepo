import { Types } from 'mongoose';

import { MongoSavedItemsMemberDataAdapter } from './saved-items-member-data.mongo.adapter';
import { SavedItemsMemberDataService } from './saved-items-member-data.service';

const USER_ID = '507f1f77bcf86cd799439011';

function makeService(rows: unknown[] = []) {
  const lean = jest.fn().mockResolvedValue(rows);
  const sort = jest.fn().mockReturnValue({ lean });
  const savedModel = {
    find: jest.fn().mockReturnValue({ sort }),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 2 }),
  };
  const service = new SavedItemsMemberDataService(
    new MongoSavedItemsMemberDataAdapter(savedModel as never),
  );
  return { service, savedModel, sort };
}

/**
 * A member's saved shops and products are keyed to them, so an access (PDPA
 * s.30) or portability (s.31) request must include them, and account erasure
 * must remove them.
 */
describe('SavedItemsMemberDataService', () => {
  it('gatherForUser > given saved rows > then exports kind, ref and savedAt only, oldest first', async () => {
    const savedAt = new Date('2026-10-10T09:00:00Z');
    const { service, savedModel, sort } = makeService([
      {
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(USER_ID),
        kind: 'shop',
        ref: '2422275',
        createdAt: savedAt,
        updatedAt: savedAt,
        __v: 0,
      },
    ]);

    const bundle = await service.gatherForUser(USER_ID);

    expect(savedModel.find).toHaveBeenCalledWith({
      user_id: new Types.ObjectId(USER_ID),
    });
    expect(sort).toHaveBeenCalledWith({ createdAt: 1 });
    expect(bundle).toEqual({
      savedItems: [{ kind: 'shop', ref: '2422275', savedAt }],
    });
  });

  it('gatherForUser > given an id that is not an ObjectId > then an empty section and no read', async () => {
    const { service, savedModel } = makeService();

    await expect(service.gatherForUser('nope')).resolves.toEqual({
      savedItems: [],
    });
    expect(savedModel.find).not.toHaveBeenCalled();
  });

  it('purgeForUser > given a member > then deletes every saved row of theirs and reports the count', async () => {
    const { service, savedModel } = makeService();
    const oid = new Types.ObjectId(USER_ID);

    await expect(service.purgeForUser(oid)).resolves.toEqual({ items: 2 });
    expect(savedModel.deleteMany).toHaveBeenCalledWith({ user_id: oid });
  });

  it('purgeForUser > given the store fails > then the error propagates, so erasure retries the account', async () => {
    const { service, savedModel } = makeService();
    savedModel.deleteMany.mockRejectedValue(new Error('mongo unreachable'));

    await expect(
      service.purgeForUser(new Types.ObjectId(USER_ID)),
    ).rejects.toThrow('mongo unreachable');
  });
});
