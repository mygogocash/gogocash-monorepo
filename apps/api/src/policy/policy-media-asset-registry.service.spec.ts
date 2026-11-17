import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

import { CategoryIntegrityModule } from './category-integrity.module';
import {
  MongoPolicyMediaAssetRegistryAdapter,
  POLICY_MEDIA_ASSET_REGISTRY_PORT_PROVIDER,
  POLICY_MEDIA_REGISTRY_CALLER_SESSION_PROVIDER,
} from './policy-media-asset-registry.mongo.adapter';
import type { PolicyMediaAssetRegistryPort } from './policy-media-asset-registry.port';
import type { PolicyMediaRegistryCallerSession } from './policy-media-asset-registry.session';
import {
  normalizePolicyMediaUrl,
  policyMediaUrlHash,
  PolicyMediaAssetRegistryService,
} from './policy-media-asset-registry.service';

const asset: CommandOwnedStoredMediaAsset = {
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: 'policy-save-1',
  owner_attempt_token: 'attempt-1',
  url: ' https://media.example/Policy/Icon.PNG?version=A ',
  bucket: 'media',
  object_key: `categories/policy-save-1/attempt-1/${'a'.repeat(64)}.png`,
  sha256: 'a'.repeat(64),
  original_name: 'Icon.PNG',
  content_type: 'image/png',
};

const tx: TransactionToken = { kind: 'transaction-token' };

function makeHarness() {
  const registry = {
    registerActive: jest.fn(),
    touchActive: jest.fn(),
    findForTouch: jest.fn(),
    findForDelete: jest.fn(),
    countCategories: jest.fn(),
    countOffers: jest.fn(),
    countBrands: jest.fn(),
    claimDelete: jest.fn(),
    finalizeDeleted: jest.fn(),
    failDelete: jest.fn(),
  };
  const callerSessions = {
    registerActiveInSession: jest.fn(),
    touchActiveInSession: jest.fn(),
    findForTouchInSession: jest.fn(),
    findForDeleteInSession: jest.fn(),
    countCategoriesInSession: jest.fn(),
    countOffersInSession: jest.fn(),
    countBrandsInSession: jest.fn(),
    claimDeleteInSession: jest.fn(),
    finalizeDeletedInSession: jest.fn(),
    failDeleteInSession: jest.fn(),
  };
  const service = new PolicyMediaAssetRegistryService(
    registry as unknown as PolicyMediaAssetRegistryPort,
    callerSessions as unknown as PolicyMediaRegistryCallerSession,
  );
  return {
    service,
    registry,
    callerSessions,
    session: { id: 'session-a' } as never,
  };
}

describe('policy media URL identity', () => {
  it('trims only and hashes the exact case-sensitive URL including its query', () => {
    expect(normalizePolicyMediaUrl(asset.url)).toBe(
      'https://media.example/Policy/Icon.PNG?version=A',
    );
    expect(policyMediaUrlHash(asset.url)).toMatch(/^[a-f0-9]{64}$/);
    expect(policyMediaUrlHash(asset.url)).not.toBe(
      policyMediaUrlHash('https://media.example/policy/icon.png?version=a'),
    );
  });

  it('rejects blank and non-string URL identities', () => {
    expect(() => normalizePolicyMediaUrl('   ')).toThrow(BadRequestException);
    expect(() => normalizePolicyMediaUrl(null)).toThrow(BadRequestException);
  });
});

describe('PolicyMediaAssetRegistryService', () => {
  it('registers through the port inside a transaction and returns that row', async () => {
    const { service, registry, callerSessions } = makeHarness();
    const row = {
      url: normalizePolicyMediaUrl(asset.url),
      state: 'active',
      revision: 1,
    };
    registry.registerActive.mockResolvedValue(row);

    await expect(service.registerCommandOwned(asset, tx)).resolves.toBe(row);
    expect(registry.registerActive).toHaveBeenCalledWith(
      expect.objectContaining({
        url_hash: policyMediaUrlHash(asset.url),
        url: normalizePolicyMediaUrl(asset.url),
        provider: 'r2',
        ownership: 'command-owned',
        owner_key: asset.owner_key,
        content_sha256: asset.sha256,
        content_type: 'image/png',
      }),
      tx,
    );
    expect(callerSessions.registerActiveInSession).not.toHaveBeenCalled();
  });

  it("registers through the caller session and keeps today's duplicate conflict", async () => {
    const { service, registry, callerSessions, session } = makeHarness();
    const row = {
      url: normalizePolicyMediaUrl(asset.url),
      state: 'active',
      revision: 1,
    };
    callerSessions.registerActiveInSession.mockResolvedValue(row);

    await expect(
      service.registerCommandOwnedInSession(asset, session),
    ).resolves.toBe(row);
    expect(callerSessions.registerActiveInSession).toHaveBeenCalledWith(
      expect.objectContaining({ url: normalizePolicyMediaUrl(asset.url) }),
      session,
    );
    expect(registry.registerActive).not.toHaveBeenCalled();

    callerSessions.registerActiveInSession.mockResolvedValue('duplicate');
    await expect(
      service.registerCommandOwnedInSession(asset, session),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'POLICY_MEDIA_ASSET_REGISTRY_CONFLICT',
        message:
          'The media URL is already registered with another identity or lifecycle state.',
      }),
    });
  });

  it('a duplicate inside the transaction stays DuplicateKeyError', async () => {
    const { service, registry } = makeHarness();
    const raw = Object.assign(new Error('E11000'), { code: 11000 });
    const wrapped = new DuplicateKeyError(undefined, { cause: raw });
    registry.registerActive.mockRejectedValue(wrapped);

    await expect(service.registerCommandOwned(asset, tx)).rejects.toBe(wrapped);
  });

  it('a caller session gets its own raw store error back, by cause identity', async () => {
    const { service, callerSessions, session } = makeHarness();
    const raw = Object.assign(new Error('E11000 duplicate key'), {
      code: 11000,
    });
    callerSessions.findForDeleteInSession.mockRejectedValue(
      new DuplicateKeyError(undefined, { cause: raw }),
    );

    await expect(
      service.beginDeleteInSession(normalizePolicyMediaUrl(asset.url), session),
    ).rejects.toBe(raw);
    expect(callerSessions.countCategoriesInSession).not.toHaveBeenCalled();
  });

  it('a duplicate wrapper on the caller session register is still the 409', async () => {
    const { service, callerSessions, session } = makeHarness();
    const raw = Object.assign(new Error('E11000'), { code: 11000 });
    callerSessions.registerActiveInSession.mockRejectedValue(
      new DuplicateKeyError(undefined, { cause: raw }),
    );

    await expect(
      service.registerCommandOwnedInSession(asset, session),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects incomplete or unverified assets before touching the registry', async () => {
    const { service, registry, callerSessions, session } = makeHarness();
    await expect(
      service.registerCommandOwnedInSession(
        { ...asset, sha256: undefined },
        session,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(callerSessions.registerActiveInSession).not.toHaveBeenCalled();
    expect(registry.registerActive).not.toHaveBeenCalled();
  });

  it('allows a missing legacy URL to remain untracked', async () => {
    const { service, callerSessions, session } = makeHarness();
    callerSessions.touchActiveInSession.mockResolvedValue(null);
    callerSessions.findForTouchInSession.mockResolvedValue(null);

    await expect(
      service.touchAttachInSession('https://legacy.example/icon.png', session),
    ).resolves.toEqual({ tracked: false });
    expect(callerSessions.touchActiveInSession).toHaveBeenCalledWith(
      policyMediaUrlHash('https://legacy.example/icon.png'),
      'https://legacy.example/icon.png',
      session,
    );
    expect(callerSessions.findForTouchInSession).toHaveBeenCalled();
  });

  it.each(['deleting', 'deleted'] as const)(
    'rejects attachment while a tracked URL is %s',
    async (state) => {
      const { service, callerSessions, session } = makeHarness();
      const url = normalizePolicyMediaUrl(asset.url);
      callerSessions.touchActiveInSession.mockResolvedValue(null);
      callerSessions.findForTouchInSession.mockResolvedValue({
        url,
        state,
        revision: 2,
      });

      await expect(
        service.touchAttachInSession(asset.url, session),
      ).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('a missed touch that throws does not read the hash', async () => {
    const { service, callerSessions, session } = makeHarness();
    callerSessions.touchActiveInSession.mockRejectedValue(
      new Error('touch down'),
    );

    await expect(
      service.touchAttachInSession(asset.url, session),
    ).rejects.toThrow('touch down');
    expect(callerSessions.findForTouchInSession).not.toHaveBeenCalled();
  });

  it('a hash read that throws after a missed touch leaves that error', async () => {
    const { service, callerSessions, session } = makeHarness();
    callerSessions.touchActiveInSession.mockResolvedValue(null);
    callerSessions.findForTouchInSession.mockRejectedValue(
      new Error('find down'),
    );

    await expect(
      service.touchAttachInSession(asset.url, session),
    ).rejects.toThrow('find down');
  });

  it('never claims an untracked legacy URL and skips reference scans', async () => {
    const { service, callerSessions, session } = makeHarness();
    callerSessions.findForDeleteInSession.mockResolvedValue(null);

    await expect(
      service.beginDeleteInSession('https://legacy.example/icon.png', session),
    ).resolves.toEqual({ claimed: false, reason: 'untracked' });
    expect(callerSessions.claimDeleteInSession).not.toHaveBeenCalled();
    expect(callerSessions.countCategoriesInSession).not.toHaveBeenCalled();
    expect(callerSessions.countOffersInSession).not.toHaveBeenCalled();
    expect(callerSessions.countBrandsInSession).not.toHaveBeenCalled();
  });

  it('returns exact Category, Offer, and Brand reference counts without claiming', async () => {
    const { service, callerSessions, session } = makeHarness();
    const url = normalizePolicyMediaUrl(asset.url);
    callerSessions.findForDeleteInSession.mockResolvedValue({
      _id: 'registry-a',
      url,
      state: 'active',
      revision: 4,
    });
    callerSessions.countCategoriesInSession.mockResolvedValue(1);
    callerSessions.countOffersInSession.mockResolvedValue(2);
    callerSessions.countBrandsInSession.mockResolvedValue(3);

    await expect(service.beginDeleteInSession(url, session)).resolves.toEqual({
      claimed: false,
      reason: 'referenced',
      references: { categories: 1, offers: 2, brands: 3, total: 6 },
    });
    expect(callerSessions.claimDeleteInSession).not.toHaveBeenCalled();
  });

  it('a category count failure does not count offers or claim', async () => {
    const { service, callerSessions, session } = makeHarness();
    const url = normalizePolicyMediaUrl(asset.url);
    callerSessions.findForDeleteInSession.mockResolvedValue({
      _id: 'registry-a',
      url,
      state: 'active',
      revision: 4,
    });
    callerSessions.countCategoriesInSession.mockRejectedValue(
      new Error('categories down'),
    );

    await expect(service.beginDeleteInSession(url, session)).rejects.toThrow(
      'categories down',
    );
    expect(callerSessions.countOffersInSession).not.toHaveBeenCalled();
    expect(callerSessions.countBrandsInSession).not.toHaveBeenCalled();
    expect(callerSessions.claimDeleteInSession).not.toHaveBeenCalled();
  });

  it('an offer count failure does not count brands or claim', async () => {
    const { service, callerSessions, session } = makeHarness();
    const url = normalizePolicyMediaUrl(asset.url);
    callerSessions.findForDeleteInSession.mockResolvedValue({
      _id: 'registry-a',
      url,
      state: 'active',
      revision: 4,
    });
    callerSessions.countCategoriesInSession.mockResolvedValue(0);
    callerSessions.countOffersInSession.mockRejectedValue(
      new Error('offers down'),
    );

    await expect(service.beginDeleteInSession(url, session)).rejects.toThrow(
      'offers down',
    );
    expect(callerSessions.countBrandsInSession).not.toHaveBeenCalled();
    expect(callerSessions.claimDeleteInSession).not.toHaveBeenCalled();
  });

  it('a brand count failure does not claim', async () => {
    const { service, callerSessions, session } = makeHarness();
    const url = normalizePolicyMediaUrl(asset.url);
    callerSessions.findForDeleteInSession.mockResolvedValue({
      _id: 'registry-a',
      url,
      state: 'active',
      revision: 4,
    });
    callerSessions.countCategoriesInSession.mockResolvedValue(0);
    callerSessions.countOffersInSession.mockResolvedValue(0);
    callerSessions.countBrandsInSession.mockRejectedValue(
      new Error('brands down'),
    );

    await expect(service.beginDeleteInSession(url, session)).rejects.toThrow(
      'brands down',
    );
    expect(callerSessions.claimDeleteInSession).not.toHaveBeenCalled();
  });

  it('a claim failure leaves the error after the counts', async () => {
    const { service, callerSessions, session } = makeHarness();
    const url = normalizePolicyMediaUrl(asset.url);
    callerSessions.findForDeleteInSession.mockResolvedValue({
      _id: 'registry-a',
      url,
      state: 'active',
      revision: 4,
    });
    callerSessions.countCategoriesInSession.mockResolvedValue(0);
    callerSessions.countOffersInSession.mockResolvedValue(0);
    callerSessions.countBrandsInSession.mockResolvedValue(0);
    callerSessions.claimDeleteInSession.mockRejectedValue(
      new Error('claim down'),
    );

    await expect(service.beginDeleteInSession(url, session)).rejects.toThrow(
      'claim down',
    );
  });

  it('a registry read failure does not count or claim', async () => {
    const { service, callerSessions, session } = makeHarness();
    callerSessions.findForDeleteInSession.mockRejectedValue(
      new Error('registry down'),
    );

    await expect(
      service.beginDeleteInSession(normalizePolicyMediaUrl(asset.url), session),
    ).rejects.toThrow('registry down');
    expect(callerSessions.countCategoriesInSession).not.toHaveBeenCalled();
    expect(callerSessions.claimDeleteInSession).not.toHaveBeenCalled();
  });

  it('claims an expired deleting lease through the session bridge', async () => {
    const { service, callerSessions, session } = makeHarness();
    const url = normalizePolicyMediaUrl(asset.url);
    const expired = {
      _id: 'registry-expired',
      url,
      state: 'deleting',
      revision: 7,
      delete_token: 'dead-worker',
      delete_lease_expires_at: new Date(Date.now() - 1_000),
    };
    callerSessions.findForDeleteInSession.mockResolvedValue(expired);
    callerSessions.countCategoriesInSession.mockResolvedValue(0);
    callerSessions.countOffersInSession.mockResolvedValue(0);
    callerSessions.countBrandsInSession.mockResolvedValue(0);
    callerSessions.claimDeleteInSession.mockImplementation(async (spec) => ({
      ...expired,
      state: 'deleting',
      revision: 8,
      delete_token: spec.deleteToken,
    }));

    await expect(
      service.beginDeleteInSession(url, session),
    ).resolves.toMatchObject({
      claimed: true,
      delete_token: expect.any(String),
      references: { categories: 0, offers: 0, brands: 0, total: 0 },
    });
    expect(callerSessions.claimDeleteInSession).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expired._id,
        revision: expired.revision,
        url,
      }),
      session,
    );
  });

  it('returns busy without claiming an unexpired deletion lease, after a full rescan', async () => {
    const { service, callerSessions, session } = makeHarness();
    const url = normalizePolicyMediaUrl(asset.url);
    callerSessions.findForDeleteInSession.mockResolvedValue({
      _id: 'registry-busy',
      url,
      state: 'deleting',
      revision: 3,
      delete_token: 'active-worker',
      delete_lease_expires_at: new Date(Date.now() + 60_000),
    });
    callerSessions.countCategoriesInSession.mockResolvedValue(0);
    callerSessions.countOffersInSession.mockResolvedValue(0);
    callerSessions.countBrandsInSession.mockResolvedValue(0);

    await expect(service.beginDeleteInSession(url, session)).resolves.toEqual({
      claimed: false,
      reason: 'busy',
      references: { categories: 0, offers: 0, brands: 0, total: 0 },
    });
    expect(callerSessions.countCategoriesInSession).toHaveBeenCalledTimes(1);
    expect(callerSessions.countOffersInSession).toHaveBeenCalledTimes(1);
    expect(callerSessions.countBrandsInSession).toHaveBeenCalledTimes(1);
    expect(callerSessions.claimDeleteInSession).not.toHaveBeenCalled();
  });

  it('finalizes and fails through the caller session', async () => {
    const { service, callerSessions, registry, session } = makeHarness();
    const url = normalizePolicyMediaUrl(asset.url);
    callerSessions.finalizeDeletedInSession.mockResolvedValue(true);
    callerSessions.failDeleteInSession.mockResolvedValue(true);

    await expect(
      service.finalizeDeleted(url, 'worker-a', session),
    ).resolves.toBe(true);
    expect(callerSessions.finalizeDeletedInSession).toHaveBeenCalledWith(
      url,
      policyMediaUrlHash(url),
      'worker-a',
      expect.any(Date),
      session,
    );
    expect(registry.finalizeDeleted).not.toHaveBeenCalled();

    await expect(
      service.failDelete(url, 'worker-b', new Error('R2 unavailable'), session),
    ).resolves.toBe(true);
    expect(callerSessions.failDeleteInSession).toHaveBeenCalledWith(
      url,
      policyMediaUrlHash(url),
      'worker-b',
      'R2 unavailable',
      expect.any(Date),
      session,
    );
  });

  it('the module provides the registry port', () => {
    const providers =
      (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        CategoryIntegrityModule,
      ) as unknown[]) ?? [];
    expect(providers).toContain(MongoPolicyMediaAssetRegistryAdapter);
    expect(providers).toContain(POLICY_MEDIA_ASSET_REGISTRY_PORT_PROVIDER);
    expect(providers).toContain(POLICY_MEDIA_REGISTRY_CALLER_SESSION_PROVIDER);
    expect(providers).toContain(PolicyMediaAssetRegistryService);
  });
});
