/**
 * Re-encrypts stored `partner_credentials.hmac_secret_encrypted` envelopes from
 * `PARTNER_SIGNING_KEK_PREVIOUS` to `PARTNER_SIGNING_KEK` (#6758 item 3).
 *
 * Dry-run is the default and never modifies the database.
 *
 * Run:
 *   npm run rotate:partner-signing-kek -w gogocash-api
 *   npm run rotate:partner-signing-kek -w gogocash-api -- \
 *     --apply \
 *     --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';

import { pgSql, wrapPgExecutor } from '../src/data-access/postgres/pg-sql';
import {
  rotatePartnerSigningKek,
  type PartnerCredentialKekRow,
  type PartnerCredentialKekStore,
} from '../src/partner/partner-kek-rotation';
import { PARTNER_CREDENTIAL_COLLECTION } from '../src/partner/schemas/partner-credential.schema';
import {
  createScriptPgPool,
  describePgTarget,
  resolveScriptDataStore,
} from './pg-script-client';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

async function runMongo(apply: boolean): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  const configuredTarget = sanitizedMongoTarget(uri);
  if (apply && !configuredTarget.database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
    );
  }
  const expectedTarget = `${configuredTarget.hosts}/${configuredTarget.database ?? 'test'}`;
  if (apply && argument('confirm-target') !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const database = client.db();
    if (
      configuredTarget.database &&
      configuredTarget.database !== database.databaseName
    ) {
      throw new Error(
        'Connected database does not match the explicit MONGO_URI database.',
      );
    }
    const collection = database.collection(PARTNER_CREDENTIAL_COLLECTION);
    const store: PartnerCredentialKekStore = {
      async listEncryptedCredentials(): Promise<PartnerCredentialKekRow[]> {
        const docs = await collection
          .find(
            { hmac_secret_encrypted: { $type: 'string', $ne: '' } },
            {
              projection: {
                _id: 1,
                credential_id: 1,
                partner_key: 1,
                env: 1,
                hmac_secret_encrypted: 1,
              },
            },
          )
          .toArray();
        return docs.map((doc) => ({
          id: String(doc._id),
          credentialId: String(doc.credential_id ?? ''),
          partnerKey: String(doc.partner_key ?? ''),
          env: String(doc.env ?? ''),
          hmacSecretEncrypted: String(doc.hmac_secret_encrypted ?? ''),
        }));
      },
      async updateEncryptedSecret(id, previousEncrypted, nextEncrypted) {
        const filterId = ObjectId.isValid(id) ? new ObjectId(id) : id;
        const result = await collection.updateOne(
          {
            _id: filterId as unknown as ObjectId,
            hmac_secret_encrypted: previousEncrypted,
          },
          { $set: { hmac_secret_encrypted: nextEncrypted } },
        );
        return result.modifiedCount === 1;
      },
    };
    const report = await rotatePartnerSigningKek(store, { apply });
    console.log(
      JSON.stringify(
        {
          dataStore: 'mongo',
          target: expectedTarget,
          database: database.databaseName,
          ...report,
        },
        null,
        2,
      ),
    );
    if (report.failed > 0) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

async function runPostgres(apply: boolean): Promise<void> {
  const target = describePgTarget(process.env.POSTGRES_URL);
  if (apply && argument('confirm-target') !== target.target) {
    throw new Error(`Apply requires --confirm-target=${target.target}.`);
  }

  const pool = createScriptPgPool(process.env.POSTGRES_URL!, {
    applicationName: 'rotate-partner-signing-kek',
  });
  const exec = wrapPgExecutor(pool);
  try {
    const store: PartnerCredentialKekStore = {
      async listEncryptedCredentials(): Promise<PartnerCredentialKekRow[]> {
        const rows = await exec.query<{
          id: string;
          credential_id: string;
          partner_key: string;
          env: string;
          hmac_secret_encrypted: string;
        }>(pgSql`
          SELECT id, credential_id, partner_key, env, hmac_secret_encrypted
          FROM partner_credentials
          WHERE hmac_secret_encrypted IS NOT NULL
            AND hmac_secret_encrypted <> ''
          ORDER BY id COLLATE "C" ASC
        `);
        return rows.map((row) => ({
          id: row.id,
          credentialId: row.credential_id,
          partnerKey: row.partner_key,
          env: row.env,
          hmacSecretEncrypted: row.hmac_secret_encrypted,
        }));
      },
      async updateEncryptedSecret(id, previousEncrypted, nextEncrypted) {
        const updatedCount = await exec.execute(pgSql`
          UPDATE partner_credentials
          SET hmac_secret_encrypted = ${nextEncrypted}
          WHERE id = ${id}
            AND hmac_secret_encrypted = ${previousEncrypted}
        `);
        return updatedCount === 1;
      },
    };
    const report = await rotatePartnerSigningKek(store, { apply });
    console.log(
      JSON.stringify(
        {
          dataStore: 'postgres',
          target: target.target,
          database: target.database,
          ...report,
        },
        null,
        2,
      ),
    );
    if (report.failed > 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

async function main() {
  const apply = process.argv.includes('--apply');
  const dataStore = resolveScriptDataStore();
  if (dataStore === 'postgres') {
    await runPostgres(apply);
  } else {
    await runMongo(apply);
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
