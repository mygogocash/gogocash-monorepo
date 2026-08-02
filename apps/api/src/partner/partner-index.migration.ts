import { PARTNER_APP_COLLECTION } from './schemas/partner-app.schema';
import { PARTNER_CHAIN_CLAIM_COLLECTION } from './schemas/partner-chain-claim.schema';
import { PARTNER_CIRCUIT_BREAKER_EVENT_COLLECTION } from './schemas/partner-circuit-breaker-event.schema';
import { PARTNER_CREDENTIAL_COLLECTION } from './schemas/partner-credential.schema';
import { PARTNER_EVENT_RECEIPT_COLLECTION } from './schemas/partner-event-receipt.schema';

/**
 * Partner-program indexes (#1060). Schemas set `autoIndex: false` and promise
 * an out-of-band migration — this is that migration. Unique money-path pins
 * (`uniq_partner_chain_claim`, `uniq_partner_event`, credential_id) must exist
 * before live ingest; without them a compromised partner can double-claim.
 *
 * Does not touch `user_identities` — run `migrate:user-identity-index` for that.
 */
export const PARTNER_INDEX_DEFINITIONS = [
  {
    collection: PARTNER_APP_COLLECTION,
    name: 'uniq_partner_app_key',
    key: { partner_key: 1 },
    unique: true,
  },
  {
    collection: PARTNER_APP_COLLECTION,
    name: 'partner_app_status_key',
    key: { status: 1, partner_key: 1 },
  },
  {
    collection: PARTNER_CREDENTIAL_COLLECTION,
    name: 'uniq_partner_credential_id',
    key: { credential_id: 1 },
    unique: true,
  },
  {
    collection: PARTNER_CREDENTIAL_COLLECTION,
    name: 'partner_credential_partner_env_status',
    key: { partner_key: 1, env: 1, status: 1 },
  },
  {
    collection: PARTNER_CHAIN_CLAIM_COLLECTION,
    name: 'uniq_partner_chain_claim',
    key: { chain_id: 1, tx_hash: 1, log_index: 1 },
    unique: true,
  },
  {
    collection: PARTNER_CHAIN_CLAIM_COLLECTION,
    name: 'partner_chain_claim_partner_recent',
    key: { partner_key: 1, createdAt: -1 },
  },
  {
    collection: PARTNER_EVENT_RECEIPT_COLLECTION,
    name: 'uniq_partner_event',
    key: { partner_key: 1, event_id: 1 },
    unique: true,
  },
  {
    collection: PARTNER_EVENT_RECEIPT_COLLECTION,
    name: 'partner_event_identity_scan',
    key: { identity_provider: 1, external_user_id: 1, outcome: 1 },
  },
  {
    collection: PARTNER_EVENT_RECEIPT_COLLECTION,
    name: 'partner_event_partner_env_recent',
    key: { partner_key: 1, credential_env: 1, createdAt: -1 },
  },
  {
    collection: PARTNER_CIRCUIT_BREAKER_EVENT_COLLECTION,
    name: 'partner_circuit_breaker_partner_recent',
    key: { partner_key: 1, created_at: -1 },
  },
  {
    collection: PARTNER_CIRCUIT_BREAKER_EVENT_COLLECTION,
    name: 'partner_circuit_breaker_partner_action_day',
    key: { partner_key: 1, action_key: 1, day_utc: 1 },
  },
] as const;

type PartnerIndexOptions = {
  name: string;
  unique?: true;
};

type PartnerIndexRow = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  hidden?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

type PartnerIndexCollection = {
  indexes(): Promise<PartnerIndexRow[]>;
  createIndex(
    key: Record<string, number>,
    options: PartnerIndexOptions,
  ): Promise<string>;
};

export type PartnerIndexDatabase = {
  collection(name: string): PartnerIndexCollection;
};

type PartnerIndexAction = 'ready' | 'missing' | 'created' | 'conflict';

export type PartnerIndexReportRow = {
  collection: string;
  name: string;
  ready: boolean;
  action: PartnerIndexAction;
};

function sameKey(
  actual: Record<string, number> | undefined,
  expected: Record<string, number>,
): boolean {
  return JSON.stringify(actual ?? {}) === JSON.stringify(expected);
}

function matchesDefinition(
  index: PartnerIndexRow,
  definition: (typeof PARTNER_INDEX_DEFINITIONS)[number],
): boolean {
  const expectsUnique = 'unique' in definition && definition.unique === true;
  const simpleCollation =
    index.collation === undefined || index.collation.locale === 'simple';
  return (
    sameKey(index.key, definition.key as Record<string, number>) &&
    index.hidden !== true &&
    index.sparse !== true &&
    index.partialFilterExpression === undefined &&
    index.expireAfterSeconds === undefined &&
    simpleCollation &&
    (expectsUnique ? index.unique === true : index.unique !== true)
  );
}

async function collectionIndexes(
  collection: PartnerIndexCollection,
): Promise<PartnerIndexRow[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    const mongoError = error as { code?: number; codeName?: string };
    if (mongoError.code === 26 || mongoError.codeName === 'NamespaceNotFound') {
      return [];
    }
    throw error;
  }
}

/**
 * Idempotent partner-index rollout. Dry-run reports missing/conflict without
 * writing. Apply creates only indexes that are absent and compatible.
 */
export async function migratePartnerIndexes(
  database: PartnerIndexDatabase,
  options: { apply: boolean },
): Promise<{ indexes: PartnerIndexReportRow[]; ready: boolean }> {
  const reports: PartnerIndexReportRow[] = [];

  for (const definition of PARTNER_INDEX_DEFINITIONS) {
    const collection = database.collection(definition.collection);
    const indexes = await collectionIndexes(collection);
    const equivalent = indexes.find((index) =>
      matchesDefinition(index, definition),
    );
    if (equivalent) {
      reports.push({
        collection: definition.collection,
        name: definition.name,
        ready: true,
        action: 'ready',
      });
      continue;
    }

    const named = indexes.find((index) => index.name === definition.name);
    if (named) {
      reports.push({
        collection: definition.collection,
        name: definition.name,
        ready: false,
        action: 'conflict',
      });
      continue;
    }

    if (!options.apply) {
      reports.push({
        collection: definition.collection,
        name: definition.name,
        ready: false,
        action: 'missing',
      });
      continue;
    }

    const createOptions: PartnerIndexOptions = { name: definition.name };
    if ('unique' in definition && definition.unique === true) {
      createOptions.unique = true;
    }
    await collection.createIndex(
      definition.key as Record<string, number>,
      createOptions,
    );
    reports.push({
      collection: definition.collection,
      name: definition.name,
      ready: true,
      action: 'created',
    });
  }

  return {
    indexes: reports,
    ready: reports.every((row) => row.ready),
  };
}
