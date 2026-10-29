/**
 * #3110 slice 2: the private bucket that keeps the monthly orders archive
 * (owner decision 2 Oct 2026, D26: a new private R2 bucket; the 2-year limit
 * is the bucket's own lifecycle rule). Its own setting names only: never the
 * public media `R2_*` names or the backup `MONGO_BACKUP_R2_*` names. A bucket
 * named like those values, or like a documented media or backup bucket, is
 * refused, ignoring case and surrounding spaces. Results name settings, never
 * values.
 */
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { MEDIA_BUCKETS } from 'src/media/media-buckets';

const PARTNER_ARCHIVE_SETTING_NAMES = [
  'PARTNER_ARCHIVE_R2_ACCOUNT_ID',
  'PARTNER_ARCHIVE_R2_ACCESS_KEY_ID',
  'PARTNER_ARCHIVE_R2_SECRET_ACCESS_KEY',
  'PARTNER_ARCHIVE_R2_BUCKET',
] as const;

/**
 * Bucket names the archive never uses, whatever its env says (#3110 review):
 * every public media bucket (the shared MEDIA_BUCKETS list, which the preview
 * isolation gate reads too) and the database backup bucket
 * (scripts/backup/README.md).
 */
const DOCUMENTED_BUCKETS = [
  ...Object.values(MEDIA_BUCKETS),
  'gogocash-mongo-backups',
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
  /** `already_stored` when another run stored the key first (412): nothing is written. */
  put(
    key: string,
    body: string,
    sha256: string,
  ): Promise<'written' | 'already_stored'>;
  getText(key: string): Promise<string>;
  /** The stored text, and the SHA-256 recorded when it was put (absent for a copy made by hand). */
  getStored(key: string): Promise<{ text: string; sha256?: string }>;
};

/** Every storage call gives up after this long, and is aborted then. */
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

/** Case and surrounding spaces do not make a different bucket. */
function normalizeBucket(name: string): string {
  return name.trim().toLowerCase();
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
  const refused = [
    ...DOCUMENTED_BUCKETS,
    value('R2_BUCKET'),
    value('MONGO_BACKUP_R2_BUCKET'),
  ].map(normalizeBucket);
  if (refused.includes(normalizeBucket(bucket))) {
    return {
      ok: false,
      reason: 'shared_bucket',
      names: ['PARTNER_ARCHIVE_R2_BUCKET'],
    };
  }
  const invalid = [
    ...(ACCOUNT_ID.test(accountId) ? [] : ['PARTNER_ARCHIVE_R2_ACCOUNT_ID']),
    ...(BUCKET.test(bucket) ? [] : ['PARTNER_ARCHIVE_R2_BUCKET']),
  ];
  if (invalid.length > 0)
    return { ok: false, reason: 'invalid', names: invalid };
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

/** The HTTP status an SDK error carries, if it carries one. */
function httpStatus(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata
    ?.httpStatusCode;
}

/**
 * Runs one storage call, or one call with its body read, under the limit. At
 * the limit the call is aborted and rejected even if the SDK never answers the
 * abort, so a stalled transfer is reported instead of hanging the run.
 */
async function withTimeout<T>(
  run: (abortSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('storage call timed out'));
    }, STORAGE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([run(controller.signal), limit]);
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
  /** One GetObject, with the body read inside the same limit. */
  const read = (key: string) =>
    withTimeout(async (abortSignal) => {
      const response = await client.send(
        new GetObjectCommand({ Bucket: config.bucket, Key: key }),
        { abortSignal },
      );
      const text = await response.Body?.transformToString('utf-8');
      if (typeof text !== 'string') {
        throw new Error('archive object has no body');
      }
      return { text, sha256: response.Metadata?.sha256 };
    });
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
        if (httpStatus(error) === 404) return false;
        throw error;
      }
    },
    async put(key, body, sha256) {
      try {
        await withTimeout((abortSignal) =>
          client.send(
            new PutObjectCommand({
              Bucket: config.bucket,
              Key: key,
              Body: body,
              ContentType: 'application/x-ndjson; charset=utf-8',
              Metadata: { sha256 },
              // Write only when the key is free: a stored month is never overwritten.
              IfNoneMatch: '*',
            }),
            { abortSignal },
          ),
        );
        return 'written';
      } catch (error) {
        // 412 Precondition Failed: another run stored this month first.
        if (httpStatus(error) === 412) return 'already_stored';
        throw error;
      }
    },
    async getText(key) {
      return (await read(key)).text;
    },
    async getStored(key) {
      return read(key);
    },
  };
}
