/**
 * Tests for prod-facts.cjs (#6348).
 *
 * The static tests always run. The real-MongoDB test runs when MONGO_TEST_URI
 * names a replica set member (for example from `node scripts/mongo-test-replset.mjs`
 * or a local `mongod --replSet`); it plants duplicates under every declared key
 * and checks the counts and that no planted value is printed.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const require = createRequire(import.meta.url);
const {
  DECLARED_UNIQUE_KEYS,
  duplicatePipeline,
  indexFlags,
  errorCode,
  timestampSeconds,
  collectFacts,
} = require('./prod-facts.cjs');

const schemaText = (file) =>
  readFileSync(path.join(repo, 'apps/api/src/withdraw/schemas', file), 'utf8');

test('the key list matches the unique declarations in the schema files', () => {
  const conversion = schemaText('conversion.schema.ts');
  const withdraw = schemaText('withdraw.schema.ts');
  const count = (text) => (text.match(/unique: true/g) ?? []).length;
  const keys = (collection) => DECLARED_UNIQUE_KEYS.filter((k) => k.collection === collection);

  // conversion_id_1 is unique on production but not declared in the schema.
  assert.equal(keys('conversions').length - 1, count(conversion));
  assert.equal(keys('withdraws').length, count(withdraw));

  for (const key of DECLARED_UNIQUE_KEYS) {
    if (key.name === 'conversion_id_1') continue;
    const text = key.collection === 'conversions' ? conversion : withdraw;
    for (const field of key.fields) {
      assert.ok(text.includes(`${field}: 1`), `${key.name}: field ${field} is not an index key in the schema`);
    }
    if (key.name.startsWith('uniq_') && key.name !== 'uniq_referral_bonus_payout') {
      assert.ok(text.includes(`'${key.name}'`), `${key.name} is not named in the schema`);
    }
  }
  assert.ok(conversion.includes("REFERRAL_BONUS_PAYOUT_INDEX_NAME = 'uniq_referral_bonus_payout'"));
});

test('the source makes no write call and no write stage', () => {
  const source = readFileSync(path.join(here, 'prod-facts.cjs'), 'utf8');
  const writeCall =
    /\.(insert\w*|update\w*|delete\w*|replace\w*|drop\w*|create\w*|bulkWrite|findOneAnd\w*|rename\w*)\s*\(/;
  assert.equal(writeCall.test(source), false);
  assert.equal(/\$out\b|\$merge\b/.test(source), false);
  // Every aggregate, find, listIndexes, listCollections and command call sets a limit.
  for (const call of ['aggregate(', 'listIndexes(', 'listCollections(', '.find(']) {
    const at = [...source.matchAll(new RegExp(call.replace(/[\\.(]/g, '\\$&'), 'g'))];
    assert.ok(at.length > 0, `${call} is used`);
    for (const m of at) {
      const window = source.slice(m.index, m.index + 260);
      assert.ok(window.includes('maxTimeMS'), `${call} at ${m.index} has no time limit`);
    }
  }
  const commands = [...source.matchAll(/admin\.command\(/g)];
  assert.equal(commands.length, 2);
  for (const m of commands) {
    assert.ok(source.slice(m.index, m.index + 200).includes('maxTimeMS'));
  }
});

test('every duplicate pipeline ends in counts only', () => {
  for (const key of DECLARED_UNIQUE_KEYS) {
    const pipeline = duplicatePipeline(key);
    const last = pipeline.at(-1);
    assert.deepEqual(last, { $project: { _id: 0, keys: 1, docs: 1 } });
    const group = pipeline.at(-2);
    assert.equal(group.$group._id, null);
    assert.deepEqual(Object.keys(group.$group).sort(), ['_id', 'docs', 'keys']);
    if (key.filter) assert.deepEqual(pipeline[0], { $match: key.filter });
  }
});

test('index flags carry no key or filter values', () => {
  const flags = indexFlags({
    name: 'x_1',
    key: { secret_field: 1 },
    unique: true,
    partialFilterExpression: { secret_field: 'PLANTED' },
    expireAfterSeconds: 60,
  });
  assert.deepEqual(flags, { name: 'x_1', unique: true, partial: true, sparse: false, expiry: true });
});

test('errors print a code name, never a message', () => {
  assert.equal(errorCode({ codeName: 'Unauthorized', message: 'not authorized on PLANTED' }), 'Unauthorized');
  assert.equal(errorCode({ code: 13, message: 'PLANTED' }), 'code 13');
  assert.equal(errorCode(new TypeError('PLANTED')), 'TypeError');
  assert.equal(errorCode(undefined), 'error');
});

test('timestamps read seconds from either bson shape', () => {
  assert.equal(timestampSeconds({ t: 10, i: 1 }), 10);
  assert.equal(timestampSeconds({ getHighBits: () => 20 }), 20);
  assert.equal(timestampSeconds(undefined), null);
});

const uri = process.env.MONGO_TEST_URI;

test('on a real MongoDB: planted duplicates are counted, no value is printed', { skip: !uri && 'MONGO_TEST_URI is not set' }, async () => {
  const { MongoClient, ObjectId } = require('mongodb');
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(`prod_facts_test_${process.pid}`);
  const P = 'PLANTED7c2d';
  const u1 = new ObjectId();
  const u2 = new ObjectId();
  try {
    await db.collection('conversions').insertMany([
      // conversion_id: 7 twice (1 key, 2 docs); missing and null are one key (2 docs).
      { conversion_id: 7 },
      { conversion_id: 7 },
      { other: `${P}a` },
      { conversion_id: null },
      // provider identity: missing source equals null source.
      { conversion_id: 8, provider_account: `${P}acct`, provider_conversion_id: `${P}x` },
      { conversion_id: 9, source: null, provider_account: `${P}acct`, provider_conversion_id: `${P}x` },
      // excluded by the partial filter (a number, not a string)
      { conversion_id: 10, provider_account: `${P}acct`, provider_conversion_id: 5 },
      { conversion_id: 11, provider_account: `${P}acct`, provider_conversion_id: 5 },
      // quest payout key: three of one value; '' is excluded.
      { conversion_id: 12, quest_payout_key: `${P}q` },
      { conversion_id: 13, quest_payout_key: `${P}q` },
      { conversion_id: 14, quest_payout_key: `${P}q` },
      { conversion_id: 15, quest_payout_key: '' },
      { conversion_id: 16, quest_payout_key: '' },
      // referral key: '' IS included by this filter (string only), so two '' repeat.
      { conversion_id: 17, referral_bonus_payout_key: '' },
      { conversion_id: 18, referral_bonus_payout_key: '' },
      // reward key: unique values only.
      { conversion_id: 19, reward_idempotency_key: `${P}r1` },
      { conversion_id: 20, reward_idempotency_key: `${P}r2` },
    ]);
    await db.collection('withdraws').insertMany([
      { user_id: u1, authorization_slot_active: true },
      { user_id: u1, authorization_slot_active: true },
      { user_id: u2, authorization_slot_active: false },
      { user_id: u2, authorization_slot_active: false },
      { user_id: u1, authorization_request_hash: `${P}h` },
      { user_id: u1, authorization_request_hash: `${P}h` },
      { user_id: u2, authorization_request_hash: `${P}h` },
      { chain_record_chain_id: 56, chain_record_broadcast_hash: `${P}b` },
      { chain_record_chain_id: 56, chain_record_broadcast_hash: `${P}b` },
      { chain_record_chain_id: '56', chain_record_broadcast_hash: `${P}b` },
      // tx hash: case does not count.
      { tx_hash: `0x${P}AB` },
      { tx_hash: `0x${P.toLowerCase()}ab` },
      { tx_hash: '' },
      { tx_hash: '' },
      // Under the index collation full-width and ASCII letters are equal.
      { tx_hash: '\uFF21' + '1' },
      { tx_hash: 'a1' },
      // An empty broadcast hash is outside the partial filter.
      { chain_record_chain_id: 56, chain_record_broadcast_hash: '' },
      { chain_record_chain_id: 56, chain_record_broadcast_hash: '' },
      { user_id: u2, idempotency_key: `${P}k` },
      { user_id: u2, idempotency_key: `${P}k` },
      { user_id: u2, idempotency_key: `${P}k` },
      { user_id: u1, withdraw_mode: 'manual', status: 'pending' },
      { user_id: u1, withdraw_mode: 'manual', status: 'pending' },
      { user_id: u1, withdraw_mode: 'manual', status: 'paid' },
      { user_id: u1, withdraw_mode: 'manual', status: 'paid' },
    ]);
    await db.collection('conversions').createIndex({ conversion_id: 1 }, { name: 'plain_1' });
    await db.collection('withdraws').createIndex(
      { tx_hash: 1 },
      { name: 'ttl_like', expireAfterSeconds: 3600, partialFilterExpression: { tx_hash: { $type: 'string' } } },
    );

    const lines = [];
    await collectFacts(client, db, (line) => lines.push(line));
    const printed = JSON.stringify(lines);
    assert.ok(!printed.includes(P), 'a planted value was printed');
    assert.ok(!printed.includes(P.toLowerCase()), 'a planted value was printed');
    assert.ok(!printed.includes(u1.toHexString()), 'a member id was printed');

    assert.equal(lines[0].section, 'summary');
    assert.equal(lines[0].database, db.databaseName);
    assert.equal(lines[0].collections, 2);
    assert.equal(lines[0].unique_keys_checked, DECLARED_UNIQUE_KEYS.length);
    assert.equal(lines[0].unique_keys_unreadable, 0);
    assert.match(lines[0].version, /^\d+\.\d+/);

    const dup = Object.fromEntries(
      lines.filter((l) => l.section === 'duplicates').map((l) => [l.key, [l.repeated_keys, l.docs_in_repeats]]),
    );
    assert.deepEqual(dup, {
      conversion_id_1: [2, 4],
      uniq_conversion_provider_identity: [1, 2],
      uniq_conversion_quest_payout_key: [1, 3],
      uniq_referral_bonus_payout: [1, 2],
      uniq_conversion_reward_idempotency_key: [0, 0],
      uniq_active_withdraw_authorization_per_user: [1, 2],
      uniq_withdraw_authorization_request: [1, 2],
      uniq_withdraw_chain_broadcast_hash: [1, 2],
      uniq_withdraw_tx_hash_ci: [2, 4],
      uniq_withdraw_user_idempotency_key: [1, 3],
      user_id_1_withdraw_mode_1_status_1: [1, 2],
    });
    assert.equal(lines[0].unique_keys_with_repeats, 10);

    const coll = Object.fromEntries(
      lines.filter((l) => l.section === 'collection').map((l) => [l.collection, l]),
    );
    assert.equal(coll.conversions.count, 17);
    assert.equal(coll.withdraws.count, 25);
    assert.ok(coll.conversions.avg_size_bytes > 0);
    assert.deepEqual(
      coll.conversions.indexes.map((i) => i.name).sort(),
      ['_id_', 'plain_1'],
    );
    const ttl = coll.withdraws.indexes.find((i) => i.name === 'ttl_like');
    assert.deepEqual(ttl, { name: 'ttl_like', unique: false, partial: true, sparse: false, expiry: true });

    // A replica set member has an oplog; a standalone reports it is not available.
    assert.ok(
      typeof lines[0].oplog_window_hours === 'number' || lines[0].oplog_window === 'not available',
    );
  } finally {
    await db.dropDatabase().catch(() => {});
    await client.close();
  }
});

test('on a real MongoDB: every command the script sends carries a time limit', { skip: !uri && 'MONGO_TEST_URI is not set' }, async () => {
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(uri, { monitorCommands: true });
  const sent = [];
  client.on('commandStarted', (event) => sent.push(event));
  await client.connect();
  const db = client.db(`prod_facts_limits_${process.pid}`);
  try {
    await db.collection('conversions').insertOne({ conversion_id: 1 });
    await db.collection('withdraws').insertOne({ tx_hash: '0xab' });
    sent.length = 0;
    await collectFacts(client, db, () => {});
    const ours = sent.filter((e) =>
      ['buildInfo', 'connectionStatus', 'listCollections', 'aggregate', 'listIndexes', 'find'].includes(e.commandName),
    );
    const names = new Set(ours.map((e) => e.commandName));
    for (const name of ['buildInfo', 'connectionStatus', 'listCollections', 'aggregate', 'listIndexes', 'find']) {
      assert.ok(names.has(name), `${name} was sent`);
    }
    for (const e of ours) {
      assert.ok(e.command.maxTimeMS > 0, `${e.commandName} was sent without a time limit`);
    }
    // Nothing else but reads and the session bookkeeping went out.
    const others = sent.filter((e) => !names.has(e.commandName)).map((e) => e.commandName);
    for (const name of others) assert.ok(['endSessions', 'getMore', 'killCursors'].includes(name), name);
  } finally {
    await db.dropDatabase().catch(() => {});
    await client.close();
  }
});

test('on a real MongoDB: a missing collection is reported, not counted as no repeats', { skip: !uri && 'MONGO_TEST_URI is not set' }, async () => {
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(`prod_facts_missing_${process.pid}`);
  try {
    await db.collection('conversions').insertOne({ conversion_id: 1 });
    const lines = [];
    await collectFacts(client, db, (line) => lines.push(line));
    const withdrawKeys = lines.filter((l) => l.section === 'duplicates' && l.collection === 'withdraws');
    assert.equal(withdrawKeys.length, 6);
    for (const row of withdrawKeys) {
      assert.equal(row.repeated_keys, null);
      assert.equal(row.error, 'collection missing');
    }
    assert.equal(lines[0].unique_keys_unreadable, 6);
  } finally {
    await db.dropDatabase().catch(() => {});
    await client.close();
  }
});

test('run as a script, it refuses to start with driver logging on and prints no host', () => {
  const run = spawnSync(process.execPath, [path.join(here, 'prod-facts.cjs')], {
    env: { PATH: process.env.PATH, MONGO_URI: 'mongodb://planted-host.internal:27017/x', MONGODB_LOG_ALL: 'debug' },
    encoding: 'utf8',
  });
  assert.equal(run.status, 2);
  assert.ok(!`${run.stdout}${run.stderr}`.includes('planted-host'));
  const bad = spawnSync(process.execPath, [path.join(here, 'prod-facts.cjs')], {
    env: { PATH: process.env.PATH, MONGO_URI: 'mongodb://planted-host.internal:99999/x' },
    encoding: 'utf8',
  });
  assert.equal(bad.status, 1);
  assert.ok(!`${bad.stdout}${bad.stderr}`.includes('planted-host'), 'the host was printed');
  assert.match(bad.stdout, /"section":"fatal"/);
});
