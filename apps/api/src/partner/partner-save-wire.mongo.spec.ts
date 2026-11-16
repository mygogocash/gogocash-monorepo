import { writeFileSync } from 'node:fs';

import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { MongoPartnerCredentialAdapter } from './partner-credential.mongo.adapter';
import {
  PartnerApp,
  PartnerAppSchema,
  type PartnerAppDocument,
} from './schemas/partner-app.schema';
import {
  PartnerCredential,
  PartnerCredentialSchema,
  type PartnerCredentialDocument,
} from './schemas/partner-credential.schema';

/**
 * Throwaway measurement (#6557): the command the driver sends for a save and
 * for the intent method that replaces it, on a real replica set, by command
 * monitoring. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const OUT = process.env.WIRE_OUT ?? '/tmp/claude-501/out';

type Started = { name: string; command: Record<string, unknown> };

/** The command without the session and cluster-time fields that change on every call. */
function bare(command: Record<string, unknown>): Record<string, unknown> {
  const { lsid, $clusterTime, $db, txnNumber, ...rest } = command;
  void lsid;
  void txnNumber;
  void $clusterTime;
  void $db;
  return JSON.parse(
    JSON.stringify(rest, (_k, v) => (v instanceof Date ? '<date>' : v)),
  );
}

describeLocalMongo('save against its intent method, on the wire', () => {
  jest.setTimeout(60_000);
  const database = `data_access_partner_wire_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let credentials: Model<PartnerCredentialDocument>;
  let apps: Model<PartnerAppDocument>;
  let started: Started[] = [];

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    credentials = connection.model(
      PartnerCredential.name,
      PartnerCredentialSchema,
    ) as never;
    apps = connection.model(PartnerApp.name, PartnerAppSchema) as never;
    await credentials.createCollection();
    await apps.createCollection();
    connection.getClient().on('commandStarted', (event) => {
      if (event.commandName === 'update') {
        started.push({
          name: event.commandName,
          command: event.command as never,
        });
      }
    });
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  it('credential revoke: the save and markRevoked send the same update', async () => {
    const created = await credentials.create({
      partner_key: 'minipay',
      credential_id: 'c1',
      env: 'sandbox',
      secret_hash: 'h',
      secret_salt: 's',
      status: 'active',
      last_used_at: null,
    });
    // Old path: load, change, save (what PartnerCredentialService.revoke did).
    started = [];
    const doc = await credentials.findOne({
      partner_key: 'minipay',
      credential_id: 'c1',
    });
    doc!.status = 'revoked';
    await doc!.save();
    const saveCommands = started.map((s) => bare(s.command));
    await credentials.collection.updateOne(
      { _id: created._id },
      { $set: { status: 'active' } },
    );
    // New path: the intent method.
    started = [];
    await new MongoPartnerCredentialAdapter(credentials).markRevoked(
      created._id,
    );
    const methodCommands = started.map((s) => bare(s.command));
    writeFileSync(
      `${OUT}/wire-credential-revoke.json`,
      JSON.stringify(
        { save: saveCommands, markRevoked: methodCommands },
        null,
        2,
      ),
    );
    expect(saveCommands).toHaveLength(1);
    expect(methodCommands).toEqual(saveCommands);
  });

  it('registry update: the save sends a __v guard only when actions changed', async () => {
    const action = (key: string) => ({
      action_key: key,
      verification_mode: 'partner_attested' as const,
      rank_bearing: false,
      value_kind: 'count' as const,
      settlement_hold_hours: 0,
      per_user_cap: null,
      enabled: true,
    });
    await apps.create({
      partner_key: 'p',
      display_name: 'P',
      status: 'draft',
      identity: { primary: 'wallet_address' },
      auth_mode: 'hmac',
      actions: [action('a')],
      chain_config: null,
      ingest_limits: {
        max_batch: 100,
        max_body_bytes: 262144,
        replay_window_hours: 24,
      },
      deeplink_key: 'p',
      daily_point_cap: null,
      config_revision: 0,
    });
    // Same shape as PartnerRegistryService.update: assign the canonical fields, bump config_revision, save.
    const run = async (nextActions: ReturnType<typeof action>[]) => {
      started = [];
      const doc = (await apps.findOne({ partner_key: 'p' }))!;
      doc.status = 'draft';
      doc.identity = { primary: 'wallet_address' } as never;
      doc.auth_mode = 'hmac';
      doc.actions = nextActions as never;
      doc.deeplink_key = 'p';
      doc.daily_point_cap = null;
      doc.config_revision = (doc.config_revision ?? 0) + 1;
      doc.chain_config = null;
      await doc.save();
      return started.map((s) => bare(s.command));
    };
    const unchanged = await run([action('a')]);
    const changed = await run([action('a'), action('b')]);
    writeFileSync(
      `${OUT}/wire-registry-update.json`,
      JSON.stringify(
        { actionsUnchanged: unchanged, actionsChanged: changed },
        null,
        2,
      ),
    );
    const filterOf = (c: Record<string, unknown>[]) =>
      (c[0].updates as { q: Record<string, unknown> }[])[0].q;
    expect(filterOf(unchanged)).not.toHaveProperty('__v');
    expect(filterOf(changed)).toHaveProperty('__v');
  });
});
