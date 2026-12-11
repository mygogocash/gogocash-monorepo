import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  CALLERS,
  aliasRow,
  categoryId,
  categoryRow,
  createCategory,
  createCategoryText,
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

const CATEGORIES: Row[] = [
  categoryRow(1),
  categoryRow(2, {
    name: 'Synthetic Retired',
    name_normalized: 'synthetic retired',
    lifecycle_status: 'retired',
    revision: 3,
  }),
  without(categoryRow(3, { name: 'Synthetic Unkeyed' }), 'name_normalized'),
];

const ALIASES: Row[] = [
  aliasRow(1),
  aliasRow(4, {
    category_id: categoryId(1),
    source: 'involve',
    source_key: 'synthetic involve',
    request_key: 'involve-category:seed-4',
  }),
  aliasRow(5, {
    category_id: categoryId(9),
    source_key: 'synthetic gone',
    request_key: 'legacy-category:seed-5',
    active: false,
    tombstoned: true,
  }),
];

const ENFORCED = { state: 'ready' as const };

describePg('POST /admin/create-category, recorded on real MongoDB', () => {
  const app = useAdminF7CategoryRoutesApp(
    'admin-categories-create',
    caller,
    () => ({ categories: CATEGORIES, aliases: ALIASES }),
  );

  describe('the body and the legacy create', () => {
    app.step(
      '100-head-office-creates-a-category-from-the-nested-body',
      createCategory({ data: { name: 'Synthetic Travel' } }),
    );
    app.step(
      '101-a-flat-body-creates-a-category',
      createCategory({ name: 'Synthetic Food' }),
    );
    app.step(
      '102-the-nested-name-wins-over-the-flat-one',
      createCategory({
        data: { name: 'Synthetic Nested' },
        name: 'Synthetic Flat',
      }),
    );
    app.step(
      '103-an-empty-nested-name-refuses-even-beside-a-flat-name',
      createCategory({ data: { name: '' }, name: 'Synthetic Flat' }),
    );
    app.step(
      '104-a-null-nested-name-falls-back-to-the-flat-name',
      createCategory({ data: { name: null }, name: 'Synthetic Fallback' }),
    );
    app.step(
      '105-the-legacy-create-trims-the-ends-and-keeps-the-inner-spaces',
      createCategory({ data: { name: '  Synthetic   Spa  ' } }),
    );
    app.step(
      '106-the-legacy-create-takes-another-case-of-a-stored-name',
      createCategory({ data: { name: 'SYNTHETIC CATEGORY 1' } }),
    );
    app.step(
      '107-a-stored-name-is-refused-as-a-duplicate',
      createCategory({ data: { name: 'Synthetic Category 1' } }),
    );
    app.step(
      '108-a-stored-name-with-spaces-around-it-is-a-duplicate',
      createCategory({ name: '  Synthetic Category 1 ' }),
    );
    app.step(
      '109-a-retired-categorys-name-is-a-duplicate',
      createCategory({ name: 'Synthetic Retired' }),
    );
    app.step('110-no-name-is-refused-before-any-read', createCategory({}));
    app.step(
      '111-a-blank-name-is-refused-before-any-read',
      createCategory({ data: { name: '   ' } }),
    );
    app.step(
      '112-a-number-name-is-refused-by-the-body-check',
      createCategory({ name: 7 }),
    );
    app.step(
      '113-a-nested-number-name-is-refused-by-the-body-check',
      createCategory({ data: { name: 7 } }),
    );
    app.step(
      '114-an-unknown-body-field-is-refused',
      createCategory({ name: 'Synthetic Iconic', icon_key: 'travel' }),
    );
    app.step(
      '115-a-text-data-field-is-refused',
      createCategory({ data: 'Synthetic Text' }),
    );
  });

  describe('who may create', () => {
    const save = createCategory({ data: { name: 'Synthetic Gated' } });
    const blank = createCategory({ data: { name: ' ' } });
    app.step('120-a-viewer-is-refused', save, { as: CALLERS.viewer });
    app.step('121-support-may-create', save, { as: CALLERS.support });
    app.step('122-a-custom-role-with-brands-manage-may-create', save, {
      as: CALLERS.custom(['brands:manage']),
    });
    app.step('123-a-custom-role-without-brands-manage-is-refused', save, {
      as: CALLERS.custom(['brands:view']),
    });
    app.step('124-a-country-team-is-refused', save, {
      as: CALLERS.thailand,
    });
    app.step(
      '125-a-region-may-create-and-the-audit-row-names-the-region-scope',
      save,
      { as: CALLERS.region },
    );
    app.step('126-a-region-with-no-countries-is-refused', save, {
      as: CALLERS.emptyRegion,
    });
    app.step(
      '127-a-caller-with-no-subject-is-refused-before-the-switch',
      save,
      { as: CALLERS.noSubject },
    );
    app.step(
      '128-a-country-team-with-a-blank-name-meets-the-name-check-first',
      blank,
      { as: CALLERS.thailand },
    );
    app.step(
      '129-a-caller-with-no-subject-and-a-blank-name-meets-the-name-check-first',
      blank,
      { as: CALLERS.noSubject },
    );
    app.step(
      '130-a-viewer-with-a-blank-name-meets-the-role-check-first',
      blank,
      { as: CALLERS.viewer },
    );
  });

  describe('legacy store failures', () => {
    const save = createCategory({ data: { name: 'Synthetic Failing' } });
    app.step('180-the-switch-read-fails', save, {
      around: withInstalled(
        app.failOnPort('categoryIntegrity', 'activationLatch', 1),
      ),
    });
    app.step('181-the-legacy-create-fails-and-is-not-a-duplicate', save, {
      around: withInstalled(
        app.failOnPort('categoryIntegrity', 'createLegacyCategory', 1),
      ),
    });
    app.step('182-the-audit-row-fails-after-the-category-is-stored', save, {
      around: withInstalled(
        app.failService(AdminActivityService.prototype, 'append'),
      ),
    });
  });

  describe('the enforced create', () => {
    app.step(
      '200-the-enforced-create-stores-the-normalized-name-and-reserves-it',
      createCategory({ data: { name: 'Synthetic Travel' } }),
      ENFORCED,
    );
    app.step(
      '201-the-enforced-create-folds-inner-spaces-and-keeps-the-case',
      createCategory({ data: { name: '  Synthetic \t  OUTDOOR  ' } }),
      ENFORCED,
    );
    app.step(
      '202-the-enforced-create-folds-full-width-letters',
      createCategoryText('{"data":{"name":"\\uff33ynthetic \\uff26ullwidth"}}'),
      ENFORCED,
    );
    app.step(
      '203-another-case-of-a-stored-normalized-name-is-refused',
      createCategory({ name: 'SYNTHETIC CATEGORY 1' }),
      ENFORCED,
    );
    app.step(
      '204-a-retired-categorys-normalized-name-is-refused',
      createCategory({ name: 'synthetic retired' }),
      ENFORCED,
    );
    app.step(
      '205-a-key-an-involve-alias-holds-is-refused',
      createCategory({ name: 'Synthetic Involve' }),
      ENFORCED,
    );
    app.step(
      '206-a-tombstoned-key-is-refused',
      createCategory({ name: 'Synthetic Gone' }),
      ENFORCED,
    );
    app.step(
      '207-a-legacy-row-with-that-name-and-no-normalized-name-fails-on-the-name-index',
      createCategory({ name: 'Synthetic Unkeyed' }),
      ENFORCED,
    );
    app.step(
      '208-a-region-creates-in-the-enforced-world',
      createCategory({ name: 'Synthetic Regional' }),
      { ...ENFORCED, as: CALLERS.region },
    );
  });

  describe('the switch and the readiness check', () => {
    const save = createCategory({ name: 'Synthetic Fenced' });
    app.step('230-a-marker-still-applying-answers-503', save, {
      state: 'applying',
    });
    app.step('231-a-failed-marker-answers-503', save, { state: 'failed' });
    app.step('232-a-version-1-marker-answers-503', save, {
      state: 'version-1',
    });
    app.step('233-a-missing-index-answers-503-with-its-name', save, {
      ...ENFORCED,
      around: async (go) => {
        const { pool, schema } = app.getCtx();
        await pool.query(
          `DROP INDEX IF EXISTS ${schema}.policy_category_name_normalized_v2`,
        );
        try {
          await go();
        } finally {
          await pool.query(
            `CREATE UNIQUE INDEX policy_category_name_normalized_v2 ON ${schema}.categories (name_normalized) WHERE name_normalized IS NOT NULL`,
          );
        }
      },
    });
    app.step('234-the-transaction-check-fails-and-answers-503', save, {
      ...ENFORCED,
      around: withInstalled(
        app.failOnPort('policyIntegrityFence', 'transactionCapability', 1, {
          returnValue: {
            supported: false,
            reason: 'mongo down',
          },
        }),
      ),
    });
    app.step('235-the-index-list-fails-and-answers-503', save, {
      ...ENFORCED,
      around: withInstalled(
        app.failOnPort('policyIntegrityFence', 'indexInventories', 1),
      ),
    });
    app.step('236-the-marker-changes-before-the-fence-and-answers-503', save, {
      ...ENFORCED,
      around: withInstalled(
        app.hookPort(
          'policyIntegrityFence',
          'incrementWriteEpoch',
          'before',
          async (pgCtx) => {
            await pgCtx.pool.query(
              `UPDATE ${pgCtx.schema}.policy_integrity_states SET status = 'applying' WHERE key = 'category-integrity'`,
            );
          },
        ),
      ),
    });
    app.step('237-the-readiness-marker-read-fails', save, {
      ...ENFORCED,
      around: withInstalled(
        app.failOnPort('policyIntegrityFence', 'readyMarker', 1),
      ),
    });
  });

  describe('enforced store failures', () => {
    const save = createCategory({ name: 'Synthetic Failing' });
    app.step('280-the-epoch-write-fails-and-nothing-is-stored', save, {
      ...ENFORCED,
      around: withInstalled(
        app.failOnPort('policyIntegrityFence', 'incrementWriteEpoch', 1),
      ),
    });
    app.step('281-the-normalized-name-read-fails', save, {
      ...ENFORCED,
      around: withInstalled(
        app.failOnPort('categoryIntegrity', 'categoryByNormalizedName', 1),
      ),
    });
    app.step('282-the-reserved-key-read-fails', save, {
      ...ENFORCED,
      around: withInstalled(
        app.failOnPort('categoryIntegrity', 'aliasByKey', 1),
      ),
    });
    app.step('283-the-insert-fails-and-nothing-is-stored', save, {
      ...ENFORCED,
      around: withInstalled(
        app.failOnPort('categoryIntegrity', 'insertCategory', 1),
      ),
    });
    app.step('284-the-key-reservation-fails-and-the-insert-rolls-back', save, {
      ...ENFORCED,
      around: withInstalled(
        app.failOnPort('categoryIntegrity', 'reserveLegacyAlias', 1),
      ),
    });
    app.step(
      '285-the-audit-row-fails-after-the-enforced-create-is-stored',
      save,
      {
        ...ENFORCED,
        around: withInstalled(
          app.failService(AdminActivityService.prototype, 'append'),
        ),
      },
    );
  });
});
