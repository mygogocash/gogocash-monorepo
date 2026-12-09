import { pgSql, type PgConnection } from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  PolicyIntegrityFencePort,
  type FenceEpochOutcome,
  type FenceMarkerPresence,
  type PolicyIndexInventory,
} from './policy-integrity-fence.port';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from './policy-integrity-fence.service';
import {
  execOf,
  inspectPostgresTransactionCapability,
  policyTable,
} from './policy-postgres.helpers';
import type { PolicyTransactionCapability } from './policy-transaction-capability';

const FENCE_TABLES = [
  'categories',
  'offers',
  'policy_category_sources',
  'policy_integrity_states',
  'policies',
  'policy_lifecycle_commands',
  'policy_media_write_commands',
  'policy_media_cleanup',
  'policy_media_asset_registry',
] as const;

type PgIndexCatalogRow = {
  table_name: string;
  index_name: string;
  is_unique: boolean;
  columns: string[] | null;
};

/**
 * Projects PostgreSQL catalog rows (`pg_index`) for the nine integrity tables
 * into the slot-ordered index descriptors checked by
 * {@link PolicyIntegrityFenceService.assertReady}.
 */
function toSlotInventory(
  table: (typeof FENCE_TABLES)[number],
  rows: PgIndexCatalogRow[],
): PolicyIndexInventory {
  const byName = new Map(rows.map((row) => [row.index_name, row]));
  switch (table) {
    case 'categories':
      return byName.has('policy_category_name_normalized_v2')
        ? [
            {
              name: 'policy_category_name_normalized_v2',
              key: { name_normalized: 1 },
              unique: true,
              partialFilterExpression: {
                name_normalized: { $type: 'string' },
              },
            },
          ]
        : [];
    case 'offers': {
      const out: PolicyIndexInventory = [];
      if (byName.has('policy_category_id_1')) {
        out.push({
          name: 'policy_category_id_1',
          key: { policy_category_id: 1 },
        });
      }
      if (byName.has('categories_normalized_1')) {
        out.push({
          name: 'categories_normalized_1',
          key: { categories_normalized: 1 },
        });
      }
      return out;
    }
    case 'policy_category_sources': {
      const out: PolicyIndexInventory = [];
      for (const row of rows) {
        if (row.index_name === 'policy_category_source_identity_v2') {
          out.push({
            name: 'policy_category_source_identity_v2',
            key: { source: 1, source_key: 1 },
            unique: row.is_unique,
          });
        } else if (row.index_name === 'policy_category_source_category_id_v2') {
          out.push({
            name: 'policy_category_source_category_id_v2',
            key: { category_id: 1 },
            ...(row.is_unique ? { unique: true } : {}),
          });
        } else if (
          row.is_unique &&
          row.columns?.length === 1 &&
          row.columns[0] === 'category_id'
        ) {
          out.push({
            name: row.index_name,
            key: { category_id: 1 },
            unique: true,
          });
        }
      }
      return out;
    }
    case 'policy_integrity_states':
      return byName.has('policy_integrity_state_key_v2')
        ? [
            {
              name: 'policy_integrity_state_key_v2',
              key: { key: 1 },
              unique: true,
            },
          ]
        : [];
    case 'policies':
      return byName.has('policies_category_id_1')
        ? [{ name: 'category_id_1', key: { category_id: 1 }, unique: true }]
        : [];
    case 'policy_lifecycle_commands':
      return byName.has('policy_lifecycle_commands_request_key_1')
        ? [{ name: 'request_key_1', key: { request_key: 1 }, unique: true }]
        : [];
    case 'policy_media_write_commands': {
      const out: PolicyIndexInventory = [];
      if (byName.has('policy_media_write_commands_request_key_1')) {
        out.push({
          name: 'request_key_1',
          key: { request_key: 1 },
          unique: true,
        });
      }
      if (
        byName.has('policy_media_write_commands_owner_id_idx') &&
        byName.has('policy_media_write_commands_attempt_idx')
      ) {
        out.push({
          name: 'planned_asset_owner_1_attempt_1_object_1',
          key: {
            'planned_assets.asset.owner_key': 1,
            'planned_assets.asset.owner_attempt_token': 1,
            'planned_assets.asset.object_key': 1,
          },
          partialFilterExpression: {
            'planned_assets.asset.object_key': { $type: 'string' },
          },
        });
      }
      return out;
    }
    case 'policy_media_cleanup':
      return byName.has('policy_media_cleanup_dedup_key_v1')
        ? [
            {
              name: 'request_key_1_payload_hash_1_attempt_token_1_reason_1_asset.object_key_1',
              key: {
                request_key: 1,
                payload_hash: 1,
                attempt_token: 1,
                reason: 1,
                'asset.object_key': 1,
              },
              unique: true,
              partialFilterExpression: {
                'asset.object_key': { $type: 'string' },
              },
            },
          ]
        : [];
    case 'policy_media_asset_registry': {
      const out: PolicyIndexInventory = [];
      if (byName.has('policy_media_asset_registry_url_hash_v1')) {
        out.push({
          name: 'policy_media_asset_registry_url_hash_v1',
          key: { url_hash: 1 },
          unique: true,
        });
      }
      if (byName.has('policy_media_asset_registry_state_lease_v1')) {
        out.push({
          name: 'policy_media_asset_registry_state_lease_v1',
          key: { state: 1, delete_lease_expires_at: 1 },
        });
      }
      return out;
    }
  }
}

/**
 * Direct `pg` PostgreSQL adapter for {@link PolicyIntegrityFencePort}
 * (`0046_policy_tables.sql`, `0024_categories.sql`, `0033_offers.sql`).
 */
export class PostgresPolicyIntegrityFenceAdapter extends PolicyIntegrityFencePort {
  constructor(
    private readonly pool: PgConnection,
    private readonly schema?: string,
  ) {
    super();
  }

  private t(name: string) {
    return policyTable(name, this.schema);
  }

  transactionCapability(): Promise<PolicyTransactionCapability> {
    return inspectPostgresTransactionCapability(this.pool);
  }

  async readyMarker(): Promise<FenceMarkerPresence> {
    const row = await execOf(this.pool).queryOne<{ ok: number }>(
      pgSql`SELECT 1 AS ok
              FROM ${this.t('policy_integrity_states')}
             WHERE key = ${CATEGORY_INTEGRITY_STATE_KEY}
               AND status = 'ready'
               AND migration_version = ${CATEGORY_INTEGRITY_MIGRATION_VERSION}
             LIMIT 1`,
    );
    return row ? 'present' : 'absent';
  }

  async indexInventories(): Promise<PolicyIndexInventory[]> {
    const exec = execOf(this.pool);
    // Probe the integrity state table first so broken/failing store views fail
    // closed instead of returning an empty index inventory.
    await exec.queryOne(
      pgSql`SELECT 1 AS ok FROM ${this.t('policy_integrity_states')} LIMIT 1`,
    );
    const targetSchema = this.schema;
    const rows = await exec.query<PgIndexCatalogRow>(
      targetSchema
        ? pgSql`SELECT tbl.relname AS table_name,
                       idx.relname AS index_name,
                       i.indisunique AS is_unique,
                       array_agg(att.attname ORDER BY ord.n)
                         FILTER (WHERE att.attname IS NOT NULL) AS columns
                  FROM pg_index i
                  JOIN pg_class idx ON idx.oid = i.indexrelid
                  JOIN pg_class tbl ON tbl.oid = i.indrelid
                  JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
                  LEFT JOIN unnest(i.indkey) WITH ORDINALITY AS ord(attnum, n) ON true
                  LEFT JOIN pg_attribute att
                    ON att.attrelid = tbl.oid AND att.attnum = ord.attnum
                 WHERE ns.nspname = ${targetSchema}
                   AND tbl.relname = ANY(${[...FENCE_TABLES]}::text[])
                 GROUP BY tbl.relname, idx.relname, i.indisunique`
        : pgSql`SELECT tbl.relname AS table_name,
                       idx.relname AS index_name,
                       i.indisunique AS is_unique,
                       array_agg(att.attname ORDER BY ord.n)
                         FILTER (WHERE att.attname IS NOT NULL) AS columns
                  FROM pg_index i
                  JOIN pg_class idx ON idx.oid = i.indexrelid
                  JOIN pg_class tbl ON tbl.oid = i.indrelid
                  JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
                  LEFT JOIN unnest(i.indkey) WITH ORDINALITY AS ord(attnum, n) ON true
                  LEFT JOIN pg_attribute att
                    ON att.attrelid = tbl.oid AND att.attnum = ord.attnum
                 WHERE ns.nspname = current_schema()
                   AND tbl.relname = ANY(${[...FENCE_TABLES]}::text[])
                 GROUP BY tbl.relname, idx.relname, i.indisunique`,
    );

    const grouped = new Map<string, PgIndexCatalogRow[]>();
    for (const row of rows) {
      const list = grouped.get(row.table_name) ?? [];
      list.push(row);
      grouped.set(row.table_name, list);
    }

    return FENCE_TABLES.map((table) =>
      toSlotInventory(table, grouped.get(table) ?? []),
    );
  }

  async incrementWriteEpoch(tx: TransactionToken): Promise<FenceEpochOutcome> {
    const row = await postgresExecutorOf(tx).queryOne<{ write_epoch: number }>(
      pgSql`UPDATE ${this.t('policy_integrity_states')}
               SET write_epoch = write_epoch + 1,
                   updated_at = now()
             WHERE key = ${CATEGORY_INTEGRITY_STATE_KEY}
               AND status = 'ready'
               AND migration_version = ${CATEGORY_INTEGRITY_MIGRATION_VERSION}
             RETURNING write_epoch`,
    );
    return row ? 'incremented' : 'absent';
  }
}
