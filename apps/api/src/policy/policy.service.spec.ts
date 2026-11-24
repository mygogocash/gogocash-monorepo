import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import type { UpsertPolicyDto } from './dto/upsert-policy.dto';
import { PolicyService } from './policy.service';
import { FakePolicyStore } from './testing/fake-policy-store';

/**
 * Service-level tests of the validation contract, the rules that protect the
 * Policy collection from bad writes, on the in-memory `FakePolicyStore`
 * (#6462 Part 11: the service reads and writes through `PolicyPort`).
 */

const VALID_CATEGORY_ID = '507f1f77bcf86cd799439011';
const NONEXISTENT_CATEGORY_ID = '507f1f77bcf86cd799439099';
const RETIRED_CATEGORY_ID = '507f1f77bcf86cd799439022';
const OTHER_CATEGORY_ID = '507f1f77bcf86cd799439033';
const NOW = new Date('2026-11-20T03:00:00.000Z');
const STORED_AT = new Date('2026-10-01T00:00:00.000Z');

const validBanner: UpsertPolicyDto['banner'] = {
  primary_locale: 'th',
  translations: { th: 'Banner TH', en: 'Banner' },
};

const validTerms: UpsertPolicyDto['terms'] = {
  primary_locale: 'th',
  translations: { th: 'Terms TH', en: 'Terms' },
};

function makeService(opts: { policyExists?: boolean } = {}) {
  const store = new FakePolicyStore(() => NOW);
  store.storeCategories([
    {
      _id: new Types.ObjectId(VALID_CATEGORY_ID),
      name: 'Shopping',
      lifecycle_status: 'active',
    },
    {
      _id: new Types.ObjectId(RETIRED_CATEGORY_ID),
      name: 'Old',
      lifecycle_status: 'retired',
    },
  ]);
  if (opts.policyExists ?? true) {
    store.storePolicies([
      {
        _id: new Types.ObjectId('507f1f77bcf86cd799439111'),
        category_id: new Types.ObjectId(VALID_CATEGORY_ID),
        banner: { primary_locale: 'th', translations: { th: 'Old banner' } },
        terms: { primary_locale: 'th', translations: { th: 'Old terms' } },
        createdAt: STORED_AT,
        updatedAt: STORED_AT,
      },
    ]);
  }
  return { service: new PolicyService(store), store };
}

/** The stored policy of the valid category, as stored. */
const storedPolicy = (store: FakePolicyStore) =>
  store.policies.find((row) => String(row.category_id) === VALID_CATEGORY_ID);

describe('PolicyService.upsert', () => {
  it('rejects a banner-only first upsert because new policies require terms', async () => {
    const { service, store } = makeService({ policyExists: false });

    await expect(
      service.upsert(
        { category_id: VALID_CATEGORY_ID, banner: validBanner },
        null,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Terms & conditions are required for a new policy.',
    });
    expect(store.policies).toEqual([]);
  });

  it('rejects a no-op first upsert because it would create an empty policy', async () => {
    const { service, store } = makeService({ policyExists: false });

    await expect(
      service.upsert({ category_id: VALID_CATEGORY_ID }, null),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Terms & conditions are required for a new policy.',
    });
    expect(store.policies).toEqual([]);
  });

  it('rejects a first upsert that clears the terms it sends nothing else for', async () => {
    const { service, store } = makeService({ policyExists: false });

    await expect(
      service.upsert(
        {
          category_id: VALID_CATEGORY_ID,
          banner: validBanner,
          clear_terms: true,
        },
        null,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Terms & conditions are required for a new policy.',
    });
    expect(store.policies).toEqual([]);
  });

  it('accepts non-empty terms on the first policy upsert and answers the stored row', async () => {
    const { service, store } = makeService({ policyExists: false });

    const row = await service.upsert(
      { category_id: VALID_CATEGORY_ID, terms: validTerms },
      null,
    );

    expect(row).toEqual({
      _id: expect.any(String),
      category_id: VALID_CATEGORY_ID,
      terms: validTerms,
      createdAt: NOW,
      updatedAt: NOW,
      __v: 0,
    });
    expect(store.policies).toHaveLength(1);
  });

  it('permits a banner-only partial update when the policy already exists, and keeps the terms', async () => {
    const { service, store } = makeService({ policyExists: true });

    await service.upsert(
      { category_id: VALID_CATEGORY_ID, banner: validBanner },
      null,
    );

    expect(storedPolicy(store)).toEqual(
      expect.objectContaining({
        banner: validBanner,
        terms: { primary_locale: 'th', translations: { th: 'Old terms' } },
        createdAt: STORED_AT,
        updatedAt: NOW,
      }),
    );
  });

  it('explicitly unsets cleared blocks on an existing policy', async () => {
    const { service, store } = makeService({ policyExists: true });

    await service.upsert(
      { category_id: VALID_CATEGORY_ID, clear_terms: true, clear_banner: true },
      null,
    );

    expect(storedPolicy(store)).not.toHaveProperty('banner');
    expect(storedPolicy(store)).not.toHaveProperty('terms');
  });

  it('rejects a block value and its clear flag in the same request, and writes nothing', async () => {
    for (const dto of [
      { category_id: VALID_CATEGORY_ID, terms: validTerms, clear_terms: true },
      {
        category_id: VALID_CATEGORY_ID,
        banner: validBanner,
        clear_banner: true,
      },
    ]) {
      const { service, store } = makeService({ policyExists: true });
      const before = JSON.stringify(store.policies);

      await expect(service.upsert(dto, null)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(JSON.stringify(store.policies)).toBe(before);
    }
  });

  it('rejects a missing and a retired category with NotFoundException, and writes nothing', async () => {
    for (const categoryId of [NONEXISTENT_CATEGORY_ID, RETIRED_CATEGORY_ID]) {
      const { service, store } = makeService({ policyExists: false });

      await expect(
        service.upsert({ category_id: categoryId, terms: validTerms }, null),
      ).rejects.toMatchObject({ status: 404, message: 'Category not found' });
      expect(store.policies).toEqual([]);
    }
  });

  it('rejects unsupported locale keys in banner.translations', async () => {
    const { service } = makeService();
    await expect(
      service.upsert(
        {
          category_id: VALID_CATEGORY_ID,
          banner: {
            primary_locale: 'th',
            translations: { th: 'ok', xx: 'pirate' },
          },
        },
        null,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message:
        'banner.translations contains unsupported locale "xx". Allowed: th, en, ja, ko, zh',
    });
  });

  it('rejects unsupported locale keys in terms.additional_terms', async () => {
    const { service } = makeService();
    await expect(
      service.upsert(
        {
          category_id: VALID_CATEGORY_ID,
          terms: {
            ...validTerms,
            additional_terms: { th: 'ok', martian: 'no' },
          },
        },
        null,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: 'terms.additional_terms contains an unsupported locale',
    });
  });

  it('rejects when no translation has any non-empty value', async () => {
    const { service } = makeService();
    await expect(
      service.upsert(
        {
          category_id: VALID_CATEGORY_ID,
          banner: { primary_locale: 'th', translations: { th: '   ', en: '' } },
        },
        null,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: 'banner requires at least one non-empty translation',
    });
  });

  it('accepts a translation of exactly the per-locale cap and rejects one character more', async () => {
    const { service, store } = makeService();
    await service.upsert(
      {
        category_id: VALID_CATEGORY_ID,
        banner: {
          primary_locale: 'th',
          translations: { th: 'x'.repeat(50_000) },
        },
      },
      null,
    );
    expect(
      (storedPolicy(store).banner as { translations: { th: string } })
        .translations.th,
    ).toHaveLength(50_000);

    await expect(
      service.upsert(
        {
          category_id: VALID_CATEGORY_ID,
          banner: {
            primary_locale: 'th',
            translations: { th: 'x'.repeat(50_001) },
          },
        },
        null,
      ),
    ).rejects.toMatchObject({
      status: 400,
      message: 'banner.translations.th exceeds 50000 characters',
    });
  });

  it('stores allow-listed additional_terms as a copy, with the template fields', async () => {
    const { service, store } = makeService();
    const additional = { th: 'Extra TH', en: 'Extra EN' };
    await service.upsert(
      {
        category_id: VALID_CATEGORY_ID,
        terms: {
          primary_locale: 'en',
          translations: { en: 'Terms' },
          content_source: 'template_plus',
          template_id: 'tpl-standard-v1',
          additional_terms: additional,
        },
      },
      null,
    );

    const stored = storedPolicy(store).terms as {
      additional_terms: Record<string, string>;
    };
    expect(stored).toEqual({
      primary_locale: 'en',
      translations: { en: 'Terms' },
      content_source: 'template_plus',
      template_id: 'tpl-standard-v1',
      additional_terms: additional,
    });
    expect(stored.additional_terms).not.toBe(additional);
  });

  it('accepts a happy-path banner+terms upsert and strips empty translations', async () => {
    const { service, store } = makeService();
    await service.upsert(
      {
        category_id: VALID_CATEGORY_ID,
        banner: {
          primary_locale: 'th',
          // ja is empty: dropped before storage
          translations: { th: 'Banner TH', en: 'Banner', ja: '' },
        },
        terms: validTerms,
      },
      null,
    );

    expect(storedPolicy(store).banner).toEqual({
      primary_locale: 'th',
      translations: { th: 'Banner TH', en: 'Banner' },
    });
  });

  describe('when two refusals are true at once, the earlier one answers', () => {
    it('a missing category before a value and its clear flag', async () => {
      const { service } = makeService({ policyExists: false });
      await expect(
        service.upsert(
          {
            category_id: NONEXISTENT_CATEGORY_ID,
            terms: validTerms,
            clear_terms: true,
          },
          null,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('terms and clear_terms before banner and clear_banner', async () => {
      const { service } = makeService();
      await expect(
        service.upsert(
          {
            category_id: VALID_CATEGORY_ID,
            terms: validTerms,
            clear_terms: true,
            banner: validBanner,
            clear_banner: true,
          },
          null,
        ),
      ).rejects.toMatchObject({
        message: 'terms and clear_terms cannot be sent together',
      });
    });

    it('banner and clear_banner before the terms a new policy needs', async () => {
      const { service } = makeService({ policyExists: false });
      await expect(
        service.upsert(
          {
            category_id: VALID_CATEGORY_ID,
            banner: validBanner,
            clear_banner: true,
          },
          null,
        ),
      ).rejects.toMatchObject({
        message: 'banner and clear_banner cannot be sent together',
      });
    });

    it('the terms a new policy needs before a refused banner locale', async () => {
      const { service } = makeService({ policyExists: false });
      await expect(
        service.upsert(
          {
            category_id: VALID_CATEGORY_ID,
            banner: { primary_locale: 'th', translations: { xx: 'pirate' } },
          },
          null,
        ),
      ).rejects.toMatchObject({
        message: 'Terms & conditions are required for a new policy.',
      });
    });

    it('a refused banner before a refused terms block', async () => {
      const { service } = makeService();
      await expect(
        service.upsert(
          {
            category_id: VALID_CATEGORY_ID,
            banner: { primary_locale: 'th', translations: { th: ' ' } },
            terms: { primary_locale: 'th', translations: { xx: 'pirate' } },
          },
          null,
        ),
      ).rejects.toMatchObject({
        message: 'banner requires at least one non-empty translation',
      });
    });
  });
});

describe('PolicyService.findByCategory', () => {
  it('rejects malformed category id with BadRequestException', async () => {
    const { service } = makeService();
    await expect(
      service.findByCategory('not-a-mongo-id'),
    ).rejects.toMatchObject({ status: 400, message: 'Invalid category id' });
  });

  it("answers an active category's policy as a plain row", async () => {
    const { service } = makeService();
    await expect(service.findByCategory(VALID_CATEGORY_ID)).resolves.toEqual({
      _id: '507f1f77bcf86cd799439111',
      category_id: VALID_CATEGORY_ID,
      banner: { primary_locale: 'th', translations: { th: 'Old banner' } },
      terms: { primary_locale: 'th', translations: { th: 'Old terms' } },
      createdAt: STORED_AT,
      updatedAt: STORED_AT,
    });
  });

  it('hides a policy when its category is not active or missing, and answers null with no policy yet', async () => {
    const { service, store } = makeService();
    store.storePolicies([
      {
        _id: new Types.ObjectId(),
        category_id: new Types.ObjectId(RETIRED_CATEGORY_ID),
        terms: validTerms,
      },
      {
        _id: new Types.ObjectId(),
        category_id: new Types.ObjectId(NONEXISTENT_CATEGORY_ID),
        terms: validTerms,
      },
    ]);
    expect(await service.findByCategory(RETIRED_CATEGORY_ID)).toBeNull();
    expect(await service.findByCategory(NONEXISTENT_CATEGORY_ID)).toBeNull();

    const empty = makeService({ policyExists: false });
    expect(await empty.service.findByCategory(VALID_CATEGORY_ID)).toBeNull();
  });
});

describe('PolicyService.list', () => {
  it('lists the policies of active categories only, latest updatedAt first', async () => {
    const { service, store } = makeService();
    store.storeCategories([
      { _id: new Types.ObjectId(OTHER_CATEGORY_ID), name: 'Food' },
    ]);
    store.storePolicies([
      {
        _id: new Types.ObjectId(),
        category_id: new Types.ObjectId(RETIRED_CATEGORY_ID),
        terms: validTerms,
        updatedAt: NOW,
      },
      {
        _id: new Types.ObjectId(),
        category_id: new Types.ObjectId(OTHER_CATEGORY_ID),
        terms: validTerms,
        updatedAt: NOW,
      },
    ]);

    expect((await service.list()).map((row) => row.category_id)).toEqual([
      OTHER_CATEGORY_ID,
      VALID_CATEGORY_ID,
    ]);
  });

  it('answers [] when no category is active', async () => {
    const store = new FakePolicyStore(() => NOW);
    store.storeCategories([
      {
        _id: new Types.ObjectId(RETIRED_CATEGORY_ID),
        name: 'Old',
        lifecycle_status: 'retired',
      },
    ]);
    expect(await new PolicyService(store).list()).toEqual([]);
  });
});

describe('PolicyService.remove', () => {
  it('rejects malformed category id with BadRequestException', async () => {
    const { service, store } = makeService();
    await expect(service.remove('not-a-mongo-id')).rejects.toMatchObject({
      status: 400,
      message: 'Invalid category id',
    });
    expect(store.policies).toHaveLength(1);
  });

  it('returns deleted=true when a row was removed', async () => {
    const { service, store } = makeService();
    expect(await service.remove(VALID_CATEGORY_ID)).toEqual({ deleted: true });
    expect(store.policies).toEqual([]);
  });

  it('returns deleted=false when nothing matched (idempotent)', async () => {
    const { service } = makeService({ policyExists: false });
    expect(await service.remove(VALID_CATEGORY_ID)).toEqual({ deleted: false });
  });
});
