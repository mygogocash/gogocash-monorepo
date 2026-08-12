import {
  applyReviewedMerchantDomainManifest,
  inventoryMerchantDomainAuthorities,
  manifestChecksum,
} from './merchant-domain-authority-backfill';

const TARGET =
  'gogocash-mongo-target/v1:sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function row(overrides: Record<string, unknown> = {}) {
  return {
    _id: '68bf99fed9667685c1637607',
    source: 'involve',
    offer_id: 41,
    merchant_id: 42,
    merchant_domains: undefined,
    updatedAt: new Date('2026-08-12T00:00:00.000Z'),
    ...overrides,
  };
}

describe('merchant-domain authority inventory', () => {
  it('projects only immutable identity, reviewed domains, and concurrency state', async () => {
    const collection = {
      find: jest.fn(() => ({
        toArray: async () => [
          row(),
          row({
            _id: '68bf99fed9667685c1637608',
            merchant_domains: ['shop.tiktok.com'],
          }),
          row({
            _id: '68bf99fed9667685c1637609',
            merchant_domains: ['https://not-a-host.tiktok.com'],
          }),
        ],
      })),
    };

    const report = await inventoryMerchantDomainAuthorities(
      collection as never,
    );

    expect(collection.find).toHaveBeenCalledWith(
      expect.objectContaining({
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
      }),
      expect.objectContaining({
        projection: {
          _id: 1,
          source: 1,
          offer_id: 1,
          merchant_id: 1,
          merchant_domains: 1,
          updatedAt: 1,
        },
      }),
    );
    expect(report.counts).toEqual({
      eligible: 3,
      covered: 1,
      missing: 1,
      malformed: 1,
    });
    expect(report.offers[0]).toEqual(
      expect.objectContaining({
        _id: '68bf99fed9667685c1637607',
        source: 'involve',
        status: 'missing',
        expected_current_domains_state: 'absent',
      }),
    );
    expect(JSON.stringify(report)).not.toContain('tracking_link');
    expect(JSON.stringify(report)).not.toContain('preview_url');
    expect(JSON.stringify(report)).not.toContain(
      'https://not-a-host.tiktok.com',
    );
  });
});

describe('reviewed merchant-domain manifest apply', () => {
  const manifest = {
    schema: 'gogocash.merchant-domain-authority-manifest.v1' as const,
    target_fingerprint: TARGET,
    entries: [
      {
        _id: '68bf99fed9667685c1637607',
        source: 'involve' as const,
        offer_id: 41,
        merchant_id: 42,
        merchant_domains: ['shop.tiktok.com', 'www.tiktok.com'],
        expected_current_domains_state: 'absent' as const,
        expected_updated_at: '2026-08-12T00:00:00.000Z',
        review_reference: 'OPS-1516-review-1',
      },
    ],
  };

  function request(overrides: Record<string, unknown> = {}) {
    const checksum = manifestChecksum(manifest);
    return {
      apply: true,
      actualTargetFingerprint: TARGET,
      expectedTargetFingerprint: TARGET,
      expectedManifestChecksum: checksum,
      secondReviewConfirmation: `merchant-domain-authority-apply:${TARGET.slice(-12)}:${checksum.slice(0, 12)}`,
      ...overrides,
    };
  }

  it('defaults to dry-run, and applies only after exact target, checksum, and second review confirmation', async () => {
    const current = row();
    const collection = {
      findOne: jest.fn(async () => current),
      updateOne: jest.fn(async () => ({ matchedCount: 1, modifiedCount: 1 })),
    };

    const dryRun = await applyReviewedMerchantDomainManifest(
      collection as never,
      manifest,
      { ...request(), apply: false },
    );
    expect(dryRun).toMatchObject({
      mode: 'dry-run',
      would_apply: 1,
      applied: 0,
    });
    expect(collection.updateOne).not.toHaveBeenCalled();

    const applied = await applyReviewedMerchantDomainManifest(
      collection as never,
      manifest,
      request(),
    );
    expect(applied).toMatchObject({ mode: 'apply', applied: 1, idempotent: 0 });
    expect(collection.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: '68bf99fed9667685c1637607',
        offer_id: 41,
        merchant_id: 42,
        updatedAt: new Date('2026-08-12T00:00:00.000Z'),
        merchant_domains: { $exists: false },
      }),
      {
        $set: { merchant_domains: ['shop.tiktok.com', 'tiktok.com'] },
        $currentDate: { updatedAt: true },
      },
    );
  });

  it('refuses a changed nonempty allowlist and treats the exact reviewed replay as idempotent', async () => {
    const collection = {
      findOne: jest.fn(async () =>
        row({ merchant_domains: ['www.other.tiktok.com'] }),
      ),
      updateOne: jest.fn(),
    };
    await expect(
      applyReviewedMerchantDomainManifest(
        collection as never,
        manifest,
        request(),
      ),
    ).rejects.toThrow(/different non-empty/i);
    expect(collection.updateOne).not.toHaveBeenCalled();

    collection.findOne.mockResolvedValue(
      row({ merchant_domains: ['shop.tiktok.com', 'tiktok.com'] }),
    );
    await expect(
      applyReviewedMerchantDomainManifest(
        collection as never,
        manifest,
        request(),
      ),
    ).resolves.toMatchObject({ applied: 0, idempotent: 1 });
    expect(collection.updateOne).not.toHaveBeenCalled();
  });

  it('rejects an unmatched target before any write', async () => {
    const collection = { findOne: jest.fn(), updateOne: jest.fn() };
    await expect(
      applyReviewedMerchantDomainManifest(collection as never, manifest, {
        ...request(),
        actualTargetFingerprint: TARGET.replace(/a$/, 'b'),
      }),
    ).rejects.toThrow(/target/i);
    expect(collection.findOne).not.toHaveBeenCalled();
    expect(collection.updateOne).not.toHaveBeenCalled();
  });

  it('rejects URL-derived domains before any write', async () => {
    const badManifest = {
      ...manifest,
      entries: [
        {
          ...manifest.entries[0],
          merchant_domains: ['https://merchant.example'],
        },
      ],
    };
    const collection = { findOne: jest.fn(), updateOne: jest.fn() };
    await expect(
      applyReviewedMerchantDomainManifest(collection as never, badManifest, {
        ...request({ expectedManifestChecksum: manifestChecksum(badManifest) }),
      }),
    ).rejects.toThrow(/hostname-only/i);
    expect(collection.findOne).not.toHaveBeenCalled();
    expect(collection.updateOne).not.toHaveBeenCalled();
  });
});
