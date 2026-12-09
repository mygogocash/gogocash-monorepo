import { createHash } from 'node:crypto';

import { policyMediaUrlHash } from 'src/policy/policy-media-asset-registry.service';
import { policyMediaWritePayloadHash } from 'src/policy/policy-media-write.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  CALLERS,
  MEDIA,
  SEEDED_AT,
  aliasRow,
  categoryId,
  categoryRow,
  cleanupId,
  commandId,
  offerId,
  registryId,
  updateCategory,
  updateCategoryForm,
  useAdminF7CategoryRoutesApp,
  uuidOf,
  withInstalled,
} from './admin-f7-categories.kit';
import {
  RECORDING_ADMIN,
  type Row,
} from './brand-grouping/testing/recorded-effects';

const skipReason = postgresTestSkipReason();
const describePg = skipReason ? describe.skip : describe;

const caller: Row = structuredClone(RECORDING_ADMIN);

function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

const sha256 = (text: string) =>
  createHash('sha256').update(text).digest('hex');

const TARGET = categoryId(2).toHexString();
const FIRST = categoryRow(1);
const OTHER = categoryRow(3);
const RETIRED = categoryRow(4, {
  name: 'Synthetic Retired',
  name_normalized: 'synthetic retired',
  lifecycle_status: 'retired',
  revision: 2,
});
const UNKEYED = without(
  categoryRow(5, { name: 'Synthetic Unkeyed' }),
  'name_normalized',
);
const withTarget = (target: Row): Row[] => [
  FIRST,
  target,
  OTHER,
  RETIRED,
  UNKEYED,
];

const ALIASES: Row[] = [
  aliasRow(1),
  aliasRow(2),
  aliasRow(3),
  aliasRow(6, {
    category_id: categoryId(9),
    source_key: 'synthetic gone',
    active: false,
    tombstoned: true,
  }),
  aliasRow(7, {
    category_id: categoryId(8),
    source_key: 'synthetic paused',
    active: false,
  }),
  aliasRow(8, {
    category_id: categoryId(3),
    source: 'involve',
    source_key: 'synthetic involve',
    request_key: 'involve-category:seed-8',
  }),
  aliasRow(9, {
    category_id: categoryId(2),
    source: 'involve',
    source_key: 'synthetic partner',
    request_key: 'involve-category:seed-9',
  }),
  aliasRow(10, {
    category_id: categoryId(2),
    source_key: 'synthetic novels',
  }),
];

function pendingCleanup(n: number, requestKey: string, owner: number): Row {
  const url = `${MEDIA}/categories/stale-${n}.png`;
  const hash = sha256(url);
  return {
    _id: cleanupId(n),
    owner_type: 'category',
    owner_id: categoryId(owner),
    category_id: categoryId(owner),
    request_key: requestKey,
    payload_hash: sha256(`synthetic cleanup ${n}`),
    attempt_token: requestKey,
    reason: 'legacy-category-replaced',
    asset: {
      provider: 'legacy-unverified',
      ownership: 'legacy-unverified',
      url,
      object_key: `legacy-reference/${hash}`,
      sha256: hash,
      original_name: `legacy-reference-${hash.slice(0, 16)}`,
    },
    status: 'pending',
    attempts: 0,
    reconciliation_required: false,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
  };
}

const OTHER_CLEANUP = pendingCleanup(
  1,
  `legacy-category-media:${categoryId(1).toHexString()}:v1`,
  1,
);

const OLD_KEY = `category-media:${TARGET}:seed-earlier-save`;
const OLD_TOKEN = 'seed-earlier-attempt';
const OLD_OBJECT = `categories/category-media/${TARGET}/seed-earlier-save/image/${OLD_TOKEN}/old.png`;
const OLD_ASSET: Row = {
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: `${OLD_KEY}:image`,
  owner_attempt_token: OLD_TOKEN,
  url: `${MEDIA}/${OLD_OBJECT}`,
  bucket: 'synthetic-bucket',
  object_key: OLD_OBJECT,
  sha256: sha256('synthetic image bytes of old.png'),
  original_name: 'old.png',
  content_type: 'image/png',
  uploaded_at: SEEDED_AT,
  size_bytes: 32,
};
const OLD_COMMAND: Row = {
  _id: commandId(1),
  request_key: OLD_KEY,
  payload_hash: sha256('synthetic earlier save'),
  owner_type: 'category',
  owner_id: categoryId(2),
  operation: 'category-update',
  attempt_token: OLD_TOKEN,
  attempts: 1,
  status: 'committed',
  planned_assets: [
    {
      role: 'image',
      folder: 'categories',
      asset: OLD_ASSET,
      upload_state: 'confirmed',
    },
  ],
  response: { owner_id: TARGET },
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};
function registryRow(n: number, asset: Row): Row {
  return {
    _id: registryId(n),
    url_hash: policyMediaUrlHash(String(asset.url)),
    url: asset.url,
    state: 'active',
    revision: 2,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: asset.owner_key,
    owner_attempt_token: asset.owner_attempt_token,
    bucket: asset.bucket,
    object_key: asset.object_key,
    content_sha256: asset.sha256,
    original_name: asset.original_name,
    content_type: asset.content_type,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
  };
}
const OLD_REGISTRY = registryRow(1, OLD_ASSET);
const WITH_OLD_IMAGE = categoryRow(2, {
  image: OLD_ASSET.url,
  image_asset: OLD_ASSET,
});
const OLD_BANNER_OBJECT = `categories/category-media/${TARGET}/seed-earlier-save/banner/${OLD_TOKEN}/old-wide.png`;
const OLD_BANNER_ASSET: Row = {
  ...OLD_ASSET,
  owner_key: `${OLD_KEY}:banner`,
  url: `${MEDIA}/${OLD_BANNER_OBJECT}`,
  object_key: OLD_BANNER_OBJECT,
  sha256: sha256('synthetic image bytes of old-wide.png'),
  original_name: 'old-wide.png',
};
const OLD_BANNER_COMMAND: Row = {
  ...OLD_COMMAND,
  planned_assets: [
    {
      role: 'banner',
      folder: 'categories',
      asset: OLD_BANNER_ASSET,
      upload_state: 'confirmed',
    },
  ],
};

const REQUEST_KEY = `category-media:${TARGET}:${uuidOf(1)}`;
const payloadOf = (hasImage: boolean, hasBanner: boolean) =>
  policyMediaWritePayloadHash({
    request_key: REQUEST_KEY,
    owner_id: TARGET,
    operation: 'category-update',
    has_image: hasImage,
    has_banner: hasBanner,
  });
function commandUnderRequestKey(row: Row): Row {
  return {
    _id: commandId(2),
    request_key: REQUEST_KEY,
    payload_hash: payloadOf(true, false),
    owner_type: 'category',
    owner_id: categoryId(2),
    operation: 'category-update',
    attempt_token: 'seed-replayed-attempt',
    attempts: 1,
    status: 'committed',
    planned_assets: [],
    response: { owner_id: TARGET },
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const PLANNED_IMAGE_URL = `${MEDIA}/categories/category-media/${TARGET}/${uuidOf(1)}/image/${uuidOf(3)}/fresh.png`;

const IMAGE = { field: 'image', name: 'fresh.png' };
const BANNER = { field: 'banner', name: 'wide.png' };
const ENFORCED = { state: 'ready' as const };

describePg(
  'PATCH /admin/update-category/:id in the enforced world, recorded on real MongoDB',
  () => {
    const app = useAdminF7CategoryRoutesApp(
      'admin-categories-update-enforced',
      caller,
      () => ({
        categories: withTarget(categoryRow(2)),
        aliases: ALIASES,
        cleanups: [OTHER_CLEANUP],
      }),
    );
    const step = (
      name: string,
      req: Parameters<typeof app.step>[1],
      opts: Parameters<typeof app.step>[2] = {},
    ) => app.step(name, req, { ...ENFORCED, ...opts });

    describe('the metadata save', () => {
      step(
        '300-the-enforced-rename-saves-by-revision-and-reserves-the-new-key',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
      );
      step(
        '301-renaming-back-to-a-key-its-own-alias-holds-touches-that-alias',
        updateCategory(TARGET, { name: 'Synthetic Novels' }),
      );
      step(
        '302-renaming-to-its-own-name-in-another-case',
        updateCategory(TARGET, { name: 'SYNTHETIC CATEGORY 2' }),
      );
      step(
        '303-renaming-to-its-own-involve-key-adds-a-legacy-key-beside-it',
        updateCategory(TARGET, { name: 'Synthetic Partner' }),
      );
      step(
        '304-an-empty-body-raises-the-revision-and-adds-no-audit-row',
        updateCategory(TARGET, {}),
      );
      step(
        '305-another-categorys-normalized-name-is-refused',
        updateCategory(TARGET, { name: 'synthetic category 3' }),
      );
      step(
        '306-a-retired-categorys-normalized-name-is-refused',
        updateCategory(TARGET, { name: 'Synthetic Retired' }),
      );
      step(
        '307-a-tombstoned-key-is-refused',
        updateCategory(TARGET, { name: 'Synthetic Gone' }),
      );
      step(
        '308-an-inactive-key-is-refused',
        updateCategory(TARGET, { name: 'Synthetic Paused' }),
      );
      step(
        '309-a-key-another-categorys-alias-holds-is-refused',
        updateCategory(TARGET, { name: 'Synthetic Involve' }),
      );
      step(
        '310-a-legacy-rows-exact-name-fails-on-the-name-index',
        updateCategory(TARGET, { name: 'Synthetic Unkeyed' }),
      );
      step(
        '311-a-retired-category-answers-404',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          world: {
            categories: withTarget(
              categoryRow(2, { lifecycle_status: 'retired' }),
            ),
          },
        },
      );
      step(
        '312-an-unknown-category-answers-404',
        updateCategory(categoryId(99).toHexString(), {
          name: 'Synthetic Books',
        }),
      );
      step(
        '313-an-id-that-is-not-an-objectid-fails-on-the-audit-read',
        updateCategory('not-an-objectid', { name: 'Synthetic Books' }),
      );
      step(
        '314-a-text-revision-misses-the-save-and-answers-409',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          world: { categories: withTarget(categoryRow(2, { revision: '1' })) },
        },
      );
      step(
        '315-a-pending-cleanup-under-the-category-key-flags-the-answer',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          world: {
            cleanups: [
              OTHER_CLEANUP,
              pendingCleanup(2, `legacy-category-media:${TARGET}:v1`, 2),
            ],
          },
        },
      );
      step(
        '316-a-caller-with-no-subject-saves-with-no-audit-read-or-row',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        { as: CALLERS.noSubject },
      );
      step(
        '317-a-region-saves-and-the-audit-row-names-the-region-scope',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        { as: CALLERS.region },
      );
      step(
        '318-a-legacy-row-with-no-lifecycle-is-not-found-as-active',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          world: {
            categories: withTarget(
              without(categoryRow(2), 'lifecycle_status', 'revision'),
            ),
          },
        },
      );
    });

    describe('metadata save failures', () => {
      const save = updateCategory(TARGET, { name: 'Synthetic Books' });
      step('340-the-audit-read-fails', save, {
        around: withInstalled(
          app.failOnPort('adminCategory', 'storedCategory', 1),
        ),
      });
      step('341-the-enforced-read-fails', save, {
        around: withInstalled(
          app.failOnPort('adminCategory', 'categoryToEdit', 1),
        ),
      });
      step('342-the-active-read-fails-and-nothing-changes', save, {
        around: withInstalled(
          app.failOnPort('categoryIntegrity', 'activeCategory', 1),
        ),
      });
      step('343-the-save-fails-and-nothing-changes', save, {
        around: withInstalled(
          app.failOnPort('categoryIntegrity', 'updateCategoryMetadata', 1),
        ),
      });
      step('344-the-key-reservation-fails-and-the-save-rolls-back', save, {
        around: withInstalled(
          app.failOnPort('categoryIntegrity', 'reserveLegacyAlias', 1),
        ),
      });
      step('345-the-cleanup-read-fails-after-the-save-and-answers-503', save, {
        around: withInstalled(
          app.failOnPort('policyMediaCleanup', 'pendingForRequest', 1),
        ),
      });
      step('346-the-audit-row-fails-after-the-enforced-save', save, {
        around: withInstalled(
          app.failService(AdminActivityService.prototype, 'append'),
        ),
      });
    });

    describe('the media save', () => {
      step(
        '400-a-new-image-is-written-through-the-media-journal',
        updateCategoryForm(TARGET, {}, [IMAGE]),
      );
      step(
        '401-a-new-banner-is-written-through-the-media-journal',
        updateCategoryForm(TARGET, {}, [BANNER]),
      );
      step(
        '402-an-image-a-banner-and-a-rename-in-one-form',
        updateCategoryForm(TARGET, { name: 'Synthetic Books' }, [
          IMAGE,
          BANNER,
        ]),
      );
      step(
        '403-a-first-image-on-a-category-with-none-leaves-nothing-to-clean',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          world: {
            categories: withTarget(without(categoryRow(2), 'image', 'banner')),
          },
        },
      );
      step(
        '404-an-old-image-its-command-proves-is-deleted-after-the-save',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          world: {
            categories: withTarget(WITH_OLD_IMAGE),
            commands: [OLD_COMMAND],
            registry: [OLD_REGISTRY],
          },
        },
      );
      step(
        '405-an-old-image-no-command-proves-is-kept-and-flagged',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          world: {
            categories: withTarget(WITH_OLD_IMAGE),
            registry: [OLD_REGISTRY],
          },
        },
      );
      step(
        '406-an-old-image-an-offer-still-shows-is-kept-and-flagged',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          world: {
            categories: withTarget(WITH_OLD_IMAGE),
            commands: [OLD_COMMAND],
            registry: [OLD_REGISTRY],
            offers: [
              {
                _id: offerId(1),
                offer_name: 'Synthetic Programme 77',
                logo: OLD_ASSET.url,
                createdAt: SEEDED_AT,
                updatedAt: SEEDED_AT,
              },
            ],
          },
        },
      );
      step(
        '407-the-old-image-asset-is-journaled-and-its-differing-text-is-not',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          world: {
            categories: withTarget(categoryRow(2, { image_asset: OLD_ASSET })),
            commands: [OLD_COMMAND],
            registry: [OLD_REGISTRY],
          },
        },
      );
      step(
        '408-a-retired-category-answers-404-and-the-upload-is-deleted',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          world: {
            categories: withTarget(
              categoryRow(2, { lifecycle_status: 'retired' }),
            ),
          },
        },
      );
      step(
        '409-an-unknown-category-answers-404-before-any-upload',
        updateCategoryForm(categoryId(99).toHexString(), {}, [IMAGE]),
      );
      step(
        '410-an-id-that-is-not-an-objectid-fails-before-any-upload',
        updateCategoryForm('not-an-objectid', {}, [IMAGE]),
      );
      step(
        '411-a-text-revision-misses-the-save-and-the-upload-is-deleted',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          world: { categories: withTarget(categoryRow(2, { revision: '1' })) },
        },
      );
      step(
        '412-a-rename-to-a-tombstoned-key-is-refused-and-the-upload-is-deleted',
        updateCategoryForm(TARGET, { name: 'Synthetic Gone' }, [IMAGE]),
      );
      step(
        '413-a-rename-to-a-legacy-rows-exact-name-fails-on-the-name-index',
        updateCategoryForm(TARGET, { name: 'Synthetic Unkeyed' }, [IMAGE]),
      );
      step(
        '414-a-change-stored-after-the-save-began-runs-the-save-again',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          around: withInstalled(
            app.hookPort(
              'adminCategory',
              'activeCategoryInRun',
              'before',
              async (pgCtx) => {
                await pgCtx.pool.query(
                  `UPDATE ${pgCtx.schema}.categories SET name = 'Synthetic Elsewhere', name_normalized = 'synthetic elsewhere', revision = 2 WHERE id = $1`,
                  [TARGET],
                );
              },
            ),
          ),
        },
      );
      step(
        '415-a-failure-after-the-save-rolls-the-save-back',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          around: withInstalled(
            app.failOnPort('policyMediaCleanup', 'journalOnce', 1),
          ),
        },
      );
      step(
        '416-a-caller-with-no-subject-saves-the-image-with-no-audit-read-or-row',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        { as: CALLERS.noSubject },
      );
      step(
        '417-an-old-banner-its-command-proves-is-deleted-after-the-save',
        updateCategoryForm(TARGET, {}, [BANNER]),
        {
          world: {
            categories: withTarget(
              categoryRow(2, {
                banner: OLD_BANNER_ASSET.url,
                banner_asset: OLD_BANNER_ASSET,
              }),
            ),
            commands: [OLD_BANNER_COMMAND],
            registry: [registryRow(3, OLD_BANNER_ASSET)],
          },
        },
      );
      step(
        '418-a-failure-after-the-cleanup-journal-rolls-the-journal-back',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        {
          around: withInstalled(
            app.failOnPort('policyMediaWrite', 'committingCommand', 1),
          ),
        },
      );
      step(
        '419-a-number-banner-is-answered-as-stored-after-an-image-save',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        { world: { categories: withTarget(categoryRow(2, { banner: 7 })) } },
      );
      step(
        '420-a-number-image-it-replaces-is-not-journaled-for-cleanup',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        { world: { categories: withTarget(categoryRow(2, { image: 7 })) } },
      );
    });

    describe('media save failures', () => {
      const save = updateCategoryForm(TARGET, {}, [IMAGE]);
      step('440-the-image-plan-fails-before-anything-is-journaled', save, {
        around: withInstalled(app.failMedia('prepareCommandOwned', 1)),
      });
      step('441-the-journal-write-fails-before-any-upload', save, {
        around: withInstalled(
          app.failOnPort('policyMediaWrite', 'journalUploading', 1),
        ),
      });
      step('442-the-upload-fails-and-the-planned-object-is-deleted', save, {
        around: withInstalled(app.failMedia('putCommandOwned', 1)),
      });
      step(
        '443-the-upload-and-its-delete-fail-and-the-cleanup-stays-pending',
        save,
        {
          around: withInstalled(
            app.failMedia('putCommandOwned', 1),
            app.failMedia('deleteCommandOwnedStrict', 1),
          ),
        },
      );
      step('444-the-planned-url-registered-to-another-save-is-refused', save, {
        world: {
          registry: [
            registryRow(2, {
              url: PLANNED_IMAGE_URL,
              owner_key: `category-media:${TARGET}:seed-other-save:image`,
              owner_attempt_token: 'seed-other-attempt',
              bucket: 'synthetic-bucket',
              object_key: 'categories/seed-other-save/fresh.png',
              sha256: sha256('synthetic other save'),
              original_name: 'fresh.png',
              content_type: 'image/png',
            }),
          ],
        },
      });
      step(
        '445-the-request-key-taken-after-the-replay-read-fails-the-journal',
        save,
        {
          around: withInstalled(
            app.hookPort(
              'policyMediaWrite',
              'commandFor',
              'after',
              async (pgCtx) => {
                const row = commandUnderRequestKey({
                  _id: commandId(3),
                  payload_hash: sha256('synthetic competing save'),
                  status: 'uploading',
                });
                await pgCtx.pool.query(
                  `INSERT INTO ${pgCtx.schema}.policy_media_write_commands
                 (id, request_key, payload_hash, owner_type, owner_id, operation, status, attempt_token, attempts, planned_assets, response, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $12)`,
                  [
                    row._id,
                    row.request_key,
                    row.payload_hash,
                    row.owner_type,
                    (row.owner_id as { toHexString(): string }).toHexString(),
                    row.operation,
                    row.status,
                    row.attempt_token,
                    row.attempts,
                    JSON.stringify(row.planned_assets),
                    JSON.stringify(row.response),
                    SEEDED_AT,
                  ],
                );
              },
            ),
          ),
        },
      );
      step(
        '446-the-attempt-read-fails-after-a-failed-save-and-cleanup-is-refused',
        save,
        {
          world: { categories: withTarget(categoryRow(2, { revision: '1' })) },
          around: withInstalled(
            app.failOnPort('policyMediaWrite', 'attemptCommand', 1),
          ),
        },
      );
      step('447-the-cleanup-read-fails-after-the-save-and-answers-503', save, {
        around: withInstalled(
          app.failOnPort('policyMediaCleanup', 'pendingForRequest', 1),
        ),
      });
      step('448-the-audit-row-fails-after-the-media-save', save, {
        around: withInstalled(
          app.failService(AdminActivityService.prototype, 'append'),
        ),
      });
      step(
        '449-the-old-images-delete-fails-and-its-cleanup-stays-pending',
        save,
        {
          world: {
            categories: withTarget(WITH_OLD_IMAGE),
            commands: [OLD_COMMAND],
            registry: [OLD_REGISTRY],
          },
          around: withInstalled(app.failMedia('deleteCommandOwnedStrict', 1)),
        },
      );
    });

    describe('a request key already journaled', () => {
      const save = updateCategoryForm(TARGET, {}, [IMAGE]);
      step(
        '470-a-committed-request-key-answers-the-stored-category-and-writes-nothing',
        save,
        { world: { commands: [commandUnderRequestKey({})] } },
      );
      step(
        '471-a-committed-request-key-whose-category-is-gone-answers-409',
        save,
        {
          world: { commands: [commandUnderRequestKey({})] },
          around: withInstalled(
            app.hookPort(
              'adminCategory',
              'committedCategory',
              'before',
              async (pgCtx) => {
                await pgCtx.pool.query(
                  `DELETE FROM ${pgCtx.schema}.categories WHERE id = $1`,
                  [TARGET],
                );
              },
            ),
          ),
        },
      );
      step('472-a-request-key-taken-by-another-payload-answers-409', save, {
        world: {
          commands: [
            commandUnderRequestKey({ payload_hash: payloadOf(false, true) }),
          ],
        },
      });
      step('473-a-request-key-still-uploading-answers-409', save, {
        world: { commands: [commandUnderRequestKey({ status: 'uploading' })] },
      });
      step(
        '474-a-committed-request-key-answers-a-number-banner-as-stored',
        save,
        {
          world: {
            categories: withTarget(categoryRow(2, { banner: 7 })),
            commands: [commandUnderRequestKey({})],
          },
        },
      );
    });
  },
);
