#!/usr/bin/env node
'use strict';
/**
 * Production facts for the Neon move, counts only (Stage 0, S0.10, #6348).
 *
 * Runs inside the production `gogocash-api` container, sent there through the
 * production hand-off (.claude/skills/gogocash-prod-ops-handoff/SKILL.md). It
 * prints, as JSON lines with the summary first:
 *   - the MongoDB version (buildInfo);
 *   - the role names of the user the API connects as (connectionStatus), never
 *     the user name;
 *   - per collection: the document count and average document size
 *     ($collStats), and the index names with their unique, partial, sparse and
 *     expiry flags (listIndexes);
 *   - per declared unique key on `conversions` and `withdraws`: how many key
 *     values occur more than once, and in how many documents, under the same
 *     partial filter as the declaration;
 *   - the oplog window in hours, or "not readable".
 *
 * Reads only. The calls are listCollections (names), listIndexes, aggregate
 * ($collStats and the duplicate counts, each ending in a count), find (the
 * first and last oplog entry, timestamp only) and the buildInfo and
 * connectionStatus commands. Every call has a time limit. No value from a
 * document leaves the server: each duplicate pipeline ends in a $group on null
 * that keeps two numbers. An error is printed as its code name only, because a
 * server message can quote a command or a host.
 *
 * Reads MONGO_URI from the environment and never prints it. CommonJS on
 * purpose: the hand-off runs it from /tmp with NODE_PATH pointing at the API's
 * node_modules, and NODE_PATH resolves `require` only.
 */

const TIME_LIMIT_MS = 60_000;
const SHORT_LIMIT_MS = 15_000;

/**
 * The unique keys declared in the schemas, field names copied from
 * apps/api/src/withdraw/schemas/conversion.schema.ts and withdraw.schema.ts.
 * `conversion_id_1` is not declared in the schema but is unique on production
 * (docs/mongo-index-baseline.md). The test checks this list against the schema
 * files so a new declaration is not missed.
 */
const DECLARED_UNIQUE_KEYS = Object.freeze([
  {
    collection: 'conversions',
    name: 'conversion_id_1',
    fields: ['conversion_id'],
    filter: null,
  },
  {
    collection: 'conversions',
    name: 'uniq_conversion_provider_identity',
    fields: ['source', 'provider_account', 'provider_conversion_id'],
    filter: {
      provider_account: { $type: 'string' },
      provider_conversion_id: { $type: 'string' },
    },
  },
  {
    collection: 'conversions',
    name: 'uniq_conversion_quest_payout_key',
    fields: ['quest_payout_key'],
    filter: { quest_payout_key: { $type: 'string', $gt: '' } },
  },
  {
    collection: 'conversions',
    name: 'uniq_referral_bonus_payout',
    fields: ['referral_bonus_payout_key'],
    filter: { referral_bonus_payout_key: { $type: 'string' } },
  },
  {
    collection: 'conversions',
    name: 'uniq_conversion_reward_idempotency_key',
    fields: ['reward_idempotency_key'],
    filter: { reward_idempotency_key: { $type: 'string', $gt: '' } },
  },
  {
    collection: 'withdraws',
    name: 'uniq_active_withdraw_authorization_per_user',
    fields: ['user_id'],
    filter: { authorization_slot_active: true },
  },
  {
    collection: 'withdraws',
    name: 'uniq_withdraw_authorization_request',
    fields: ['user_id', 'authorization_request_hash'],
    filter: {
      authorization_request_hash: { $exists: true, $type: 'string', $gt: '' },
    },
  },
  {
    collection: 'withdraws',
    name: 'uniq_withdraw_chain_broadcast_hash',
    fields: ['chain_record_chain_id', 'chain_record_broadcast_hash'],
    filter: {
      chain_record_chain_id: { $exists: true, $type: 'number' },
      chain_record_broadcast_hash: { $exists: true, $type: 'string', $gt: '' },
    },
  },
  {
    collection: 'withdraws',
    name: 'uniq_withdraw_tx_hash_ci',
    fields: ['tx_hash'],
    // The index has this collation, so the count groups under it too: case
    // (and width) do not count, exactly as the index compares.
    collation: { locale: 'en', strength: 2 },
    filter: { tx_hash: { $exists: true, $type: 'string', $gt: '' } },
  },
  {
    collection: 'withdraws',
    name: 'uniq_withdraw_user_idempotency_key',
    fields: ['user_id', 'idempotency_key'],
    filter: {
      idempotency_key: { $exists: true, $type: 'string', $gt: '' },
    },
  },
  {
    collection: 'withdraws',
    // Declared without a name; MongoDB's default name for this key.
    name: 'user_id_1_withdraw_mode_1_status_1',
    fields: ['user_id', 'withdraw_mode', 'status'],
    filter: { withdraw_mode: 'manual', status: 'pending' },
  },
]);

/**
 * The pipeline that counts repeated key values. A unique index treats a
 * missing field as null, so every field is wrapped in $ifNull: without it a
 * document missing the field and one holding null would land in two groups.
 * The last stage keeps two numbers and nothing else.
 */
function duplicatePipeline(key) {
  const id = {};
  for (const field of key.fields) {
    const value = { $ifNull: [`$${field}`, null] };
    id[field] = value;
  }
  return [
    ...(key.filter ? [{ $match: key.filter }] : []),
    { $group: { _id: id, n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
    { $group: { _id: null, keys: { $sum: 1 }, docs: { $sum: '$n' } } },
    { $project: { _id: 0, keys: 1, docs: 1 } },
  ];
}

/** Index name and flags only: no key pattern values, no filter values. */
function indexFlags(index) {
  return {
    name: String(index.name),
    unique: index.unique === true,
    partial: index.partialFilterExpression !== undefined,
    sparse: index.sparse === true,
    expiry: typeof index.expireAfterSeconds === 'number',
  };
}

/** A failure as a code name only. */
function errorCode(error) {
  if (error && typeof error.codeName === 'string') return error.codeName;
  if (error && typeof error.code === 'number') return `code ${error.code}`;
  if (error && typeof error.name === 'string') return error.name;
  return 'error';
}

function timestampSeconds(ts) {
  if (ts && typeof ts.t === 'number') return ts.t;
  if (ts && typeof ts.getHighBits === 'function') return ts.getHighBits();
  return null;
}

async function readCollectionStats(db, name) {
  try {
    const [stats] = await db
      .collection(name)
      .aggregate([{ $collStats: { storageStats: {} } }], {
        maxTimeMS: SHORT_LIMIT_MS,
      })
      .toArray();
    const storage = (stats && stats.storageStats) || {};
    return {
      count: typeof storage.count === 'number' ? storage.count : null,
      avg_size_bytes:
        typeof storage.avgObjSize === 'number'
          ? Math.round(storage.avgObjSize)
          : null,
    };
  } catch (error) {
    return { count: null, avg_size_bytes: null, stats_error: errorCode(error) };
  }
}

async function readIndexes(db, name) {
  try {
    const indexes = await db
      .collection(name)
      .listIndexes({ maxTimeMS: SHORT_LIMIT_MS })
      .toArray();
    return { indexes: indexes.map(indexFlags) };
  } catch (error) {
    return { indexes: null, indexes_error: errorCode(error) };
  }
}

async function countDuplicates(db, key, collectionNames) {
  // A missing collection is not "no repeats": say it is missing.
  if (!collectionNames.includes(key.collection)) {
    return { repeated_keys: null, docs_in_repeats: null, error: 'collection missing' };
  }
  try {
    const [row] = await db
      .collection(key.collection)
      .aggregate(duplicatePipeline(key), {
        maxTimeMS: TIME_LIMIT_MS,
        allowDiskUse: true,
        ...(key.collation ? { collation: key.collation } : {}),
      })
      .toArray();
    return {
      repeated_keys: row ? row.keys : 0,
      docs_in_repeats: row ? row.docs : 0,
    };
  } catch (error) {
    return { repeated_keys: null, docs_in_repeats: null, error: errorCode(error) };
  }
}

async function readOplogWindow(client) {
  try {
    const oplog = client.db('local').collection('oplog.rs');
    const read = (direction) =>
      oplog
        .find({}, { projection: { _id: 0, ts: 1 }, maxTimeMS: SHORT_LIMIT_MS })
        .sort({ $natural: direction })
        .limit(1)
        .toArray();
    const [[first], [last]] = await Promise.all([read(1), read(-1)]);
    const start = timestampSeconds(first && first.ts);
    const end = timestampSeconds(last && last.ts);
    if (start === null || end === null) return { oplog_window: 'not available' };
    return { oplog_window_hours: Math.round(((end - start) / 3600) * 10) / 10 };
  } catch (error) {
    return { oplog_window: 'not readable', error: errorCode(error) };
  }
}

async function readServer(db) {
  const admin = db.admin();
  const out = {};
  try {
    // The limit goes in the command itself: the driver does not add a
    // maxTimeMS option to a raw command.
    const info = await admin.command({ buildInfo: 1, maxTimeMS: SHORT_LIMIT_MS });
    out.version = typeof info.version === 'string' ? info.version : null;
  } catch (error) {
    out.version = null;
    out.version_error = errorCode(error);
  }
  try {
    const status = await admin.command({ connectionStatus: 1, maxTimeMS: SHORT_LIMIT_MS });
    const roles = (status.authInfo && status.authInfo.authenticatedUserRoles) || [];
    out.roles = roles.map((r) => `${r.role}@${r.db}`).sort();
  } catch (error) {
    out.roles = null;
    out.roles_error = errorCode(error);
  }
  return out;
}

/**
 * Collect every fact. `print` receives one plain object per line. Exported for
 * the test, which runs it against a local MongoDB with planted duplicates.
 */
async function collectFacts(client, db, print) {
  const server = await readServer(db);

  let names = [];
  let listError = null;
  try {
    const list = await db
      .listCollections({ type: 'collection' }, { nameOnly: true, maxTimeMS: SHORT_LIMIT_MS })
      .toArray();
    names = list
      .map((c) => String(c.name))
      .filter((n) => !n.startsWith('system.'))
      .sort();
  } catch (error) {
    listError = errorCode(error);
  }

  const collections = [];
  for (const name of names) {
    collections.push({
      collection: name,
      ...(await readCollectionStats(db, name)),
      ...(await readIndexes(db, name)),
    });
  }

  const duplicates = [];
  for (const key of DECLARED_UNIQUE_KEYS) {
    duplicates.push({
      collection: key.collection,
      key: key.name,
      ...(await countDuplicates(db, key, names)),
    });
  }

  const oplog = await readOplogWindow(client);

  const keysWithRepeats = duplicates.filter((d) => d.repeated_keys > 0).length;
  const keysUnreadable = duplicates.filter((d) => d.repeated_keys === null).length;
  print({
    section: 'summary',
    // The database the API uses: the one named in MONGO_URI, as Mongoose does.
    database: db.databaseName,
    version: server.version,
    roles: server.roles,
    collections: names.length,
    ...(listError ? { collections_error: listError } : {}),
    unique_keys_checked: duplicates.length,
    unique_keys_with_repeats: keysWithRepeats,
    unique_keys_unreadable: keysUnreadable,
    ...oplog,
  });
  for (const d of duplicates) print({ section: 'duplicates', ...d });
  for (const c of collections) print({ section: 'collection', ...c });
  if (server.version_error || server.roles_error) {
    print({
      section: 'server_errors',
      ...(server.version_error ? { version: server.version_error } : {}),
      ...(server.roles_error ? { roles: server.roles_error } : {}),
    });
  }
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set');
    return 2;
  }
  // Driver logging would print the host and index filter values: refuse to
  // start while any MONGODB_LOG_* variable is set (as the repo's other
  // production readers do).
  if (Object.keys(process.env).some((name) => name.startsWith('MONGODB_LOG_'))) {
    console.log(JSON.stringify({ section: 'fatal', error: 'driver logging is on' }));
    return 2;
  }
  let client = null;
  try {
    // Required lazily so the test can load the pure functions without a driver.
    // Built inside the try: a URI the driver cannot parse is reported as a
    // code name, never as the driver's message (which quotes the host).
    const { MongoClient } = require('mongodb');
    client = new MongoClient(uri, {
      readPreference: 'secondaryPreferred',
      serverSelectionTimeoutMS: SHORT_LIMIT_MS,
      appName: 'neon-stage0-facts',
    });
    await client.connect();
    await collectFacts(client, client.db(), (line) => console.log(JSON.stringify(line)));
    return 0;
  } catch (error) {
    console.log(JSON.stringify({ section: 'fatal', error: errorCode(error) }));
    return 1;
  } finally {
    if (client) await client.close().catch(() => {});
  }
}

module.exports = {
  DECLARED_UNIQUE_KEYS,
  duplicatePipeline,
  indexFlags,
  errorCode,
  timestampSeconds,
  collectFacts,
};

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.log(JSON.stringify({ section: 'fatal', error: errorCode(error) }));
      process.exitCode = 1;
    },
  );
}
