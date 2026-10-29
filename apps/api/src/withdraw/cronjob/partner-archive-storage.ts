/**
 * #3110 slice 2: the private bucket that keeps the monthly orders archive
 * (owner decision 2 Oct 2026, D26: a new private R2 bucket; the 2-year limit
 * is the bucket's own lifecycle rule). Its own setting names only: never the
 * public media `R2_*` names or the backup `MONGO_BACKUP_R2_*` names, and a
 * bucket equal to either is refused. Results name settings, never values.
 */
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

const PARTNER_ARCHIVE_SETTING_NAMES = [
  'PARTNER_ARCHIVE_R2_ACCOUNT_ID',
  'PARTNER_ARCHIVE_R2_ACCESS_KEY_ID',
  'PARTNER_ARCHIVE_R2_SECRET_ACCESS_KEY',
  'PARTNER_ARCHIVE_R2_BUCKET',
] as const;

export type PartnerArchiveConfig = {
  bucket: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export type PartnerArchiveConfigResult =
  | { ok: true; config: PartnerArchiveConfig }
  | {
      ok: false;
      reason: 'missing' | 'invalid' | 'shared_bucket';
      names: string[];
    };

export type PartnerArchiveStore = {
  exists(key: string): Promise<boolean>;
  put(key: string, body: string, sha256: string): Promise<void>;
  getText(key: string): Promise<string>;
};

/** Every storage call gives up after this long. */
const STORAGE_TIMEOUT_MS = 120_000;
/** Letters and digits only, so the value cannot change the endpoint host. */
const ACCOUNT_ID = /^[a-z0-9]{8,64}$/i;
const BUCKET = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** #3110: the monthly archive upload is off unless exactly `1`. */
export function isPartnerArchiveUploadEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.PARTNER_ARCHIVE_UPLOAD_ENABLED === '1';
}

export function resolvePartnerArchiveConfig(
  env: NodeJS.ProcessEnv = process.env,
): PartnerArchiveConfigResult {
  const value = (name: string): string => env[name]?.trim() ?? '';
  const missing = PARTNER_ARCHIVE_SETTING_NAMES.filter((name) => !value(name));
  if (missing.length > 0) {
    return { ok: false, reason: 'missing', names: [...missing] };
  }
  const accountId = value('PARTNER_ARCHIVE_R2_ACCOUNT_ID');
  const bucket = value('PARTNER_ARCHIVE_R2_BUCKET');
  const invalid = [
    ...(ACCOUNT_ID.test(accountId) ? [] : ['PARTNER_ARCHIVE_R2_ACCOUNT_ID']),
    ...(BUCKET.test(bucket) ? [] : ['PARTNER_ARCHIVE_R2_BUCKET']),
  ];
  if (invalid.length > 0)
    return { ok: false, reason: 'invalid', names: invalid };
  if ([value('R2_BUCKET'), value('MONGO_BACKUP_R2_BUCKET')].includes(bucket)) {
    return {
      ok: false,
      reason: 'shared_bucket',
      names: ['PARTNER_ARCHIVE_R2_BUCKET'],
    };
  }
  return {
    ok: true,
    config: {
      bucket,
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      accessKeyId: value('PARTNER_ARCHIVE_R2_ACCESS_KEY_ID'),
      secretAccessKey: value('PARTNER_ARCHIVE_R2_SECRET_ACCESS_KEY'),
    },
  };
}

async function withTimeout<T>(
  run: (abortSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STORAGE_TIMEOUT_MS);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export function createPartnerArchiveStore(
  config: PartnerArchiveConfig,
  client: Pick<S3Client, 'send'> = new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  }),
): PartnerArchiveStore {
  return {
    async exists(key) {
      try {
        await withTimeout((abortSignal) =>
          client.send(
            new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
            { abortSignal },
          ),
        );
        return true;
      } catch (error) {
        const status = (error as { $metadata?: { httpStatusCode?: number } })
          ?.$metadata?.httpStatusCode;
        if (status === 404) return false;
        throw error;
      }
    },
    async put(key, body, sha256) {
      await withTimeout((abortSignal) =>
        client.send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: key,
            Body: body,
            ContentType: 'application/x-ndjson; charset=utf-8',
            Metadata: { sha256 },
          }),
          { abortSignal },
        ),
      );
    },
    async getText(key) {
      const response = await withTimeout((abortSignal) =>
        client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }), {
          abortSignal,
        }),
      );
      const text = await response.Body?.transformToString('utf-8');
      if (typeof text !== 'string') {
        throw new Error('archive object has no body');
      }
      return text;
    },
  };
}
