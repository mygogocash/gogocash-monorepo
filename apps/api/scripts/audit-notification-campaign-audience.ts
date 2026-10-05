/**
 * Read-only audience receipt for one saved notification campaign.
 *
 * Run:
 *   npm run audit:notification-campaign-audience -w gogocash-api -- \
 *     --campaign-id=<campaign ObjectId>
 *
 * MONGO_URI must name an explicit database. This command has no apply/send mode.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';

import {
  auditNotificationCampaignAudience,
  type NotificationCampaignAudienceAuditDatabase,
} from '../src/notification-campaign/notification-campaign-audience-audit';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function sanitizedTarget(uri: string): {
  hosts: string;
  database: string;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)\/([^?]+)(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) {
    throw new Error(
      'MONGO_URI must include an explicit database name for this audit.',
    );
  }
  return {
    hosts: match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase(),
    database: decodeURIComponent(match[2]).trim(),
  };
}

async function main(): Promise<void> {
  if (process.argv.includes('--apply') || process.argv.includes('--send')) {
    throw new Error('This command is read-only and has no apply or send mode.');
  }
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const campaignId = argument('campaign-id');
  if (!campaignId) throw new Error('--campaign-id=<ObjectId> is required.');
  const target = sanitizedTarget(uri);

  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('audit-notification-campaign-audience'),
  );
  await client.connect();
  try {
    const database = client.db();
    if (database.databaseName !== target.database) {
      throw new Error('Connected database does not match MONGO_URI.');
    }
    const report = await auditNotificationCampaignAudience(
      database as unknown as NotificationCampaignAudienceAuditDatabase,
      campaignId,
    );
    console.log(
      JSON.stringify(
        {
          mode: 'read-only',
          target: `${target.hosts}/${target.database}`,
          ...report,
        },
        null,
        2,
      ),
    );
    if (!report.counts_match) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
