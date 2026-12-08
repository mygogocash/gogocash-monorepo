import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  CALLERS,
  MEDIA,
  SEEDED_AT,
  categoryId,
  categoryRow,
  updateCategory,
  updateCategoryForm,
  useAdminF7CategoryRoutesApp,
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

const TARGET = categoryId(2).toHexString();
const FIRST = categoryRow(1);
const OTHER = categoryRow(3);
const withTarget = (target: Row): Row[] => [FIRST, target, OTHER];

const IMAGE = { field: 'image', name: 'fresh.png' };
const BANNER = { field: 'banner', name: 'wide.png' };

const duplicateKey = () =>
  Object.assign(new Error('E11000 duplicate key error (synthetic)'), {
    code: 11000,
  });

const timeLimit = () =>
  Object.assign(new Error('operation exceeded time limit'), {
    code: 50,
    codeName: 'MaxTimeMSExpired',
  });

describePg(
  'PATCH /admin/update-category/:id in the legacy world, recorded on real MongoDB',
  () => {
    const app = useAdminF7CategoryRoutesApp(
      'admin-categories-update-legacy',
      caller,
      () => ({ categories: withTarget(categoryRow(2)) }),
    );

    describe('the legacy save', () => {
      app.step(
        '100-head-office-renames-a-category',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
      );
      app.step(
        '101-the-rename-is-trimmed-and-keeps-its-inner-spaces',
        updateCategory(TARGET, { name: '  Synthetic   Books  ' }),
      );
      app.step(
        '102-renaming-to-its-own-name-saves-and-adds-no-audit-row',
        updateCategory(TARGET, { name: 'Synthetic Category 2' }),
      );
      app.step(
        '103-an-empty-body-writes-the-images-back-and-adds-no-audit-row',
        updateCategory(TARGET, {}),
      );
      app.step(
        '104-the-undefined-sentinel-keeps-the-name',
        updateCategory(TARGET, { name: 'undefined' }),
      );
      app.step(
        '105-a-blank-name-keeps-the-name',
        updateCategory(TARGET, { name: '   ' }),
      );
      app.step(
        '106-another-categorys-name-is-refused-as-a-duplicate',
        updateCategory(TARGET, { name: 'Synthetic Category 3' }),
      );
      app.step(
        '107-a-new-image-replaces-the-stored-one',
        updateCategoryForm(TARGET, {}, [IMAGE]),
      );
      app.step(
        '108-a-new-banner-replaces-the-stored-one',
        updateCategoryForm(TARGET, {}, [BANNER]),
      );
      app.step(
        '109-an-image-a-banner-and-a-rename-in-one-form',
        updateCategoryForm(TARGET, { name: 'Synthetic Books' }, [
          IMAGE,
          BANNER,
        ]),
      );
      app.step(
        '110-a-form-with-a-rename-only',
        updateCategoryForm(TARGET, { name: 'Synthetic Books' }, []),
      );
      app.step(
        '111-a-form-with-an-unknown-field-is-refused',
        updateCategoryForm(TARGET, { icon_key: 'travel' }, [IMAGE]),
      );
      app.step(
        '112-an-unknown-body-field-is-refused',
        updateCategory(TARGET, { name: 'Synthetic Books', icon_key: 'travel' }),
      );
      app.step(
        '113-a-number-name-is-refused-by-the-body-check',
        updateCategory(TARGET, { name: 7 }),
      );
      app.step(
        '114-an-unknown-category-answers-404',
        updateCategory(categoryId(99).toHexString(), {
          name: 'Synthetic Books',
        }),
      );
      app.step(
        '115-an-id-that-is-not-an-objectid-fails-on-the-audit-read',
        updateCategory('not-an-objectid', { name: 'Synthetic Books' }),
      );
      app.step(
        '116-a-caller-with-no-subject-saves-with-no-audit-read-or-row',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        { as: CALLERS.noSubject },
      );
      app.step(
        '117-with-no-subject-an-id-that-is-not-an-objectid-fails-on-the-save-read',
        updateCategory('not-an-objectid', { name: 'Synthetic Books' }),
        { as: CALLERS.noSubject },
      );
      app.step(
        '118-a-legacy-row-answers-the-schema-defaults-it-does-not-store',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          world: {
            categories: withTarget(
              without(
                categoryRow(2),
                'lifecycle_status',
                'revision',
                'name_normalized',
              ),
            ),
          },
        },
      );
      app.step(
        '119-a-number-image-is-written-back-as-text',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        { world: { categories: withTarget(categoryRow(2, { image: 7 })) } },
      );
      app.step(
        '120-a-row-with-no-images-saves-a-rename',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          world: {
            categories: withTarget(without(categoryRow(2), 'image', 'banner')),
          },
        },
      );
      app.step(
        '121-a-retired-category-is-saved-in-the-legacy-world',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          world: {
            categories: withTarget(
              categoryRow(2, { lifecycle_status: 'retired' }),
            ),
          },
        },
      );
      app.step(
        '122-the-save-writes-back-the-images-it-read-over-a-later-change',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          around: withInstalled(
            app.hookPort(
              'adminCategory',
              'categoryToEdit',
              'after',
              async (pgCtx) => {
                await pgCtx.pool.query(
                  `UPDATE ${pgCtx.schema}.categories SET image = $1::jsonb, banner = $2::jsonb WHERE id = $3`,
                  [
                    JSON.stringify(`${MEDIA}/categories/competitor.png`),
                    JSON.stringify(`${MEDIA}/categories/competitor-banner.png`),
                    TARGET,
                  ],
                );
              },
            ),
          ),
        },
      );
      app.step(
        '123-a-row-removed-after-the-save-read-answers-an-empty-200',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          around: withInstalled(
            app.hookPort(
              'adminCategory',
              'categoryToEdit',
              'after',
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
      app.step(
        '124-a-category-stored-after-the-audit-read-saves-with-no-audit-row',
        updateCategory(TARGET, { name: 'Synthetic Books' }),
        {
          world: { categories: [FIRST, OTHER] },
          around: withInstalled(
            app.hookPort(
              'adminCategory',
              'storedCategory',
              'after',
              async (pgCtx) => {
                const row = categoryRow(2);
                await pgCtx.pool.query(
                  `INSERT INTO ${pgCtx.schema}.categories (id, name, name_normalized, name_normalized_kind, lifecycle_status, lifecycle_status_kind, revision, revision_kind, image, banner, created_at, updated_at)
                 VALUES ($1, $2, $3, 'string', 'active', 'enum', 1, 'number', $4::jsonb, $5::jsonb, $6, $6)`,
                  [
                    TARGET,
                    row.name,
                    row.name_normalized,
                    JSON.stringify(row.image),
                    JSON.stringify(row.banner),
                    SEEDED_AT,
                  ],
                );
              },
            ),
          ),
        },
      );
      app.step(
        '125-two-image-files-in-one-form-are-refused',
        updateCategoryForm(TARGET, {}, [
          IMAGE,
          { field: 'image', name: 'second.png' },
        ]),
      );
      app.step(
        '126-a-file-under-another-field-is-refused',
        updateCategoryForm(TARGET, {}, [{ field: 'icon', name: 'icon.png' }]),
      );
      app.step(
        '127-a-number-image-reaches-the-image-store-as-text',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        { world: { categories: withTarget(categoryRow(2, { image: 7 })) } },
      );
    });

    describe('who may save', () => {
      const save = updateCategory(TARGET, { name: 'Synthetic Books' });
      app.step('130-a-viewer-is-refused', save, { as: CALLERS.viewer });
      app.step('131-support-may-save', save, { as: CALLERS.support });
      app.step('132-a-custom-role-with-brands-manage-may-save', save, {
        as: CALLERS.custom(['brands:manage']),
      });
      app.step('133-a-custom-role-without-brands-manage-is-refused', save, {
        as: CALLERS.custom(['brands:view']),
      });
      app.step('134-a-country-team-is-refused', save, {
        as: CALLERS.thailand,
      });
      app.step(
        '135-a-region-may-save-and-the-audit-row-names-the-region-scope',
        save,
        { as: CALLERS.region },
      );
      app.step('136-a-region-with-no-countries-is-refused', save, {
        as: CALLERS.emptyRegion,
      });
    });

    describe('store and image store failures', () => {
      const save = updateCategory(TARGET, { name: 'Synthetic Books' });
      app.step('180-the-audit-read-fails', save, {
        around: withInstalled(
          app.failOnPort('adminCategory', 'storedCategory', 1),
        ),
      });
      app.step('181-the-switch-read-fails', save, {
        around: withInstalled(
          app.failOnPort('categoryIntegrity', 'activationLatch', 1),
        ),
      });
      app.step('182-the-save-read-fails', save, {
        around: withInstalled(
          app.failOnPort('adminCategory', 'categoryToEdit', 1),
        ),
      });
      app.step('183-the-save-fails-and-nothing-changes', save, {
        around: withInstalled(
          app.failOnPort('adminCategory', 'saveLegacyCategory', 1),
        ),
      });
      app.step(
        '184-a-duplicate-key-on-a-save-with-no-rename-is-rethrown',
        updateCategory(TARGET, {}),
        {
          around: withInstalled(
            app.failOnPort('adminCategory', 'saveLegacyCategory', 1, {
              reason: duplicateKey,
            }),
          ),
        },
      );
      app.step(
        '185-the-image-store-fails-and-nothing-is-saved',
        updateCategoryForm(TARGET, {}, [IMAGE]),
        { around: withInstalled(app.failMedia('replace', 1)) },
      );
      app.step(
        '186-the-banner-upload-fails-after-the-image-upload-and-nothing-is-saved',
        updateCategoryForm(TARGET, {}, [IMAGE, BANNER]),
        { around: withInstalled(app.failMedia('replace', 2)) },
      );
      app.step('187-the-audit-row-fails-after-the-save', save, {
        around: withInstalled(
          app.failService(AdminActivityService.prototype, 'append'),
        ),
      });
      app.step('188-a-coded-store-error-on-a-rename-is-not-a-duplicate', save, {
        around: withInstalled(
          app.failOnPort('adminCategory', 'saveLegacyCategory', 1, {
            reason: timeLimit,
          }),
        ),
      });
    });
  },
);
