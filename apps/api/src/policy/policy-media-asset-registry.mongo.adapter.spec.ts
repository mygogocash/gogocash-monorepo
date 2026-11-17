import { MongoPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.mongo.adapter';
import type { PolicyMediaRegistryIdentity } from './policy-media-asset-registry.port';

function query<T>(value: T) {
  return {
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(value),
    exec: jest.fn().mockResolvedValue(value),
  };
}

const identity: PolicyMediaRegistryIdentity = {
  url_hash: 'h'.repeat(64),
  url: 'https://media.example/Policy/Icon.PNG?version=A',
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: 'policy-save-1',
  owner_attempt_token: 'attempt-1',
  bucket: 'media',
  object_key: 'categories/policy-save-1/attempt-1/object.png',
  content_sha256: 'a'.repeat(64),
  original_name: 'Icon.PNG',
  content_type: 'image/png',
};

function makeHarness() {
  const registryModel: any = {
    findOne: jest.fn(() => query(null)),
    findOneAndUpdate: jest.fn(() => query(null)),
  };
  const categoryModel: any = {
    countDocuments: jest.fn(() => query(0)),
  };
  const offerModel: any = {
    countDocuments: jest.fn(() => query(0)),
  };
  const brandModel: any = {
    countDocuments: jest.fn(() => query(0)),
  };
  const adapter = new MongoPolicyMediaAssetRegistryAdapter(
    registryModel,
    categoryModel,
    offerModel,
    brandModel,
  );
  return {
    adapter,
    registryModel,
    categoryModel,
    offerModel,
    brandModel,
    session: { id: 'session-a' } as never,
  };
}

describe('MongoPolicyMediaAssetRegistryAdapter session queries', () => {
  it('upserts the active fence with the caller session', async () => {
    const { adapter, registryModel, session } = makeHarness();
    const row = { ...identity, state: 'active', revision: 1 };
    registryModel.findOneAndUpdate.mockReturnValue(query(row));

    await expect(
      adapter.registerActiveInSession(identity, session),
    ).resolves.toMatchObject(row);
    expect(registryModel.findOneAndUpdate).toHaveBeenCalledWith(
      { ...identity, state: 'active' },
      {
        $setOnInsert: { ...identity, state: 'active' },
        $inc: { revision: 1 },
      },
      expect.objectContaining({
        upsert: true,
        session,
        setDefaultsOnInsert: false,
        returnDocument: 'after',
      }),
    );
  });

  it('names a duplicate on the caller session and rethrows any other store error', async () => {
    const { adapter, registryModel, session } = makeHarness();
    const duplicate = Object.assign(new Error('E11000'), { code: 11000 });
    registryModel.findOneAndUpdate.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockRejectedValue(duplicate),
    });

    await expect(
      adapter.registerActiveInSession(identity, session),
    ).resolves.toBe('duplicate');

    const other = Object.assign(new Error('socket'), { code: 6 });
    registryModel.findOneAndUpdate.mockReturnValue({
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockRejectedValue(other),
    });
    await expect(
      adapter.registerActiveInSession(identity, session),
    ).rejects.toBe(other);
  });

  it('touches only the active url and then reads the hash on its own call', async () => {
    const { adapter, registryModel, session } = makeHarness();
    await adapter.touchActiveInSession(
      identity.url_hash,
      identity.url,
      session,
    );
    await adapter.findForTouchInSession(identity.url_hash, session);
    await adapter.findForDeleteInSession(identity.url_hash, session);

    expect(registryModel.findOneAndUpdate).toHaveBeenCalledWith(
      { url_hash: identity.url_hash, url: identity.url, state: 'active' },
      { $inc: { revision: 1 } },
      expect.objectContaining({ upsert: false, session }),
    );
    expect(registryModel.findOne).toHaveBeenCalledTimes(2);
    expect(registryModel.findOne).toHaveBeenCalledWith({
      url_hash: identity.url_hash,
    });
  });

  it("counts each owner model with that model's media fields only", async () => {
    const { adapter, categoryModel, offerModel, brandModel, session } =
      makeHarness();
    await adapter.countCategoriesInSession(identity.url, session);
    await adapter.countOffersInSession(identity.url, session);
    await adapter.countBrandsInSession(identity.url, session);

    expect(categoryModel.countDocuments).toHaveBeenCalledWith({
      $or: [
        { image: identity.url },
        { banner: identity.url },
        { 'image_asset.url': identity.url },
        { 'banner_asset.url': identity.url },
      ],
    });
    expect(offerModel.countDocuments).toHaveBeenCalledWith({
      $or: [
        { logo: identity.url },
        { logo_desktop: identity.url },
        { logo_mobile: identity.url },
        { logo_circle: identity.url },
        { banner: identity.url },
        { banner_mobile: identity.url },
        { 'logo_asset.url': identity.url },
        { 'banner_asset.url': identity.url },
      ],
    });
    expect(brandModel.countDocuments).toHaveBeenCalledWith({
      $or: [
        { logo: identity.url },
        { logo_circle: identity.url },
        { banner: identity.url },
        { 'logo_asset.url': identity.url },
        { 'logo_circle_asset.url': identity.url },
        { 'banner_asset.url': identity.url },
      ],
    });
  });

  it('claims, finalizes and fails with the caller session', async () => {
    const { adapter, registryModel, session } = makeHarness();
    const now = new Date('2026-11-17T00:00:00.000Z');
    const lease = new Date('2026-11-17T00:01:00.000Z');
    registryModel.findOneAndUpdate.mockReturnValue(
      query({ state: 'deleting' }),
    );

    await adapter.claimDeleteInSession(
      {
        id: 'registry-a',
        urlHash: identity.url_hash,
        url: identity.url,
        revision: 4,
        now,
        deleteToken: 'worker-a',
        deleteLeaseExpiresAt: lease,
      },
      session,
    );
    expect(registryModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        _id: 'registry-a',
        url_hash: identity.url_hash,
        url: identity.url,
        revision: 4,
        $or: expect.arrayContaining([
          expect.objectContaining({ state: 'active' }),
          expect.objectContaining({ state: 'deleting' }),
        ]),
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          state: 'deleting',
          delete_token: 'worker-a',
          deleting_at: now,
        }),
        $inc: { revision: 1 },
      }),
      expect.objectContaining({ session }),
    );

    await adapter.finalizeDeletedInSession(
      identity.url,
      identity.url_hash,
      'worker-a',
      now,
      session,
    );
    expect(registryModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      {
        url_hash: identity.url_hash,
        url: identity.url,
        state: 'deleting',
        delete_token: 'worker-a',
      },
      expect.objectContaining({
        $set: expect.objectContaining({ state: 'deleted', deleted_at: now }),
        $unset: expect.objectContaining({ delete_token: 1 }),
        $inc: { revision: 1 },
      }),
      expect.objectContaining({ returnDocument: 'after', session }),
    );

    await adapter.failDeleteInSession(
      identity.url,
      identity.url_hash,
      'worker-b',
      'R2 unavailable',
      now,
      session,
    );
    expect(registryModel.findOneAndUpdate).toHaveBeenNthCalledWith(
      3,
      {
        url_hash: identity.url_hash,
        url: identity.url,
        state: 'deleting',
        delete_token: 'worker-b',
      },
      expect.objectContaining({
        $set: expect.objectContaining({
          state: 'deleting',
          last_error: 'R2 unavailable',
          last_failure_at: now,
        }),
        $unset: expect.objectContaining({
          delete_token: 1,
          delete_lease_expires_at: 1,
        }),
        $inc: { revision: 1 },
      }),
      expect.objectContaining({ returnDocument: 'after', session }),
    );
  });
});
