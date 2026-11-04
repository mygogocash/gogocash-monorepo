import type { S3Client } from '@aws-sdk/client-s3';

import {
  createPartnerArchiveStore,
  isPartnerArchiveUploadEnabled,
  resolvePartnerArchiveConfig,
  type PartnerArchiveConfig,
} from './partner-archive-storage';

/**
 * #3110 slice 2: the archive bucket's own settings and its storage calls.
 * Every value here is an obvious fake. The planted secret proves that a
 * value never reaches a result.
 */
const PLANTED = 'SECRET-DO-NOT-LOG';
const BUCKET = 'gogocash-partner-archive';
const ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const ENDPOINT = `https://${ACCOUNT_ID}.r2.cloudflarestorage.com`;
const SETTINGS = [
  'PARTNER_ARCHIVE_R2_ACCOUNT_ID',
  'PARTNER_ARCHIVE_R2_ACCESS_KEY_ID',
  'PARTNER_ARCHIVE_R2_SECRET_ACCESS_KEY',
  'PARTNER_ARCHIVE_R2_BUCKET',
];
const VALID_ENV: NodeJS.ProcessEnv = {
  PARTNER_ARCHIVE_R2_ACCOUNT_ID: ACCOUNT_ID,
  PARTNER_ARCHIVE_R2_ACCESS_KEY_ID: 'AKIA-FAKE-ACCESS-KEY',
  PARTNER_ARCHIVE_R2_SECRET_ACCESS_KEY: PLANTED,
  PARTNER_ARCHIVE_R2_BUCKET: BUCKET,
};

function envWithout(name: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...VALID_ENV };
  delete env[name];
  return env;
}

describe('isPartnerArchiveUploadEnabled (#3110 slice 2)', () => {
  it('is on only for the literal 1', () => {
    expect(
      isPartnerArchiveUploadEnabled({ PARTNER_ARCHIVE_UPLOAD_ENABLED: '1' }),
    ).toBe(true);
    for (const value of ['true', 'yes', ' 1']) {
      expect(
        isPartnerArchiveUploadEnabled({
          PARTNER_ARCHIVE_UPLOAD_ENABLED: value,
        }),
      ).toBe(false);
    }
    expect(isPartnerArchiveUploadEnabled({})).toBe(false);
  });
});

describe('resolvePartnerArchiveConfig (#3110 slice 2)', () => {
  it('names every missing setting, in order, when none is set', () => {
    expect(resolvePartnerArchiveConfig({})).toEqual({
      ok: false,
      reason: 'missing',
      names: SETTINGS,
    });
  });

  it('names the missing bucket and never returns the secret it was given', () => {
    const result = resolvePartnerArchiveConfig(
      envWithout('PARTNER_ARCHIVE_R2_BUCKET'),
    );

    expect(result).toEqual({
      ok: false,
      reason: 'missing',
      names: ['PARTNER_ARCHIVE_R2_BUCKET'],
    });
    expect(JSON.stringify(result)).not.toContain(PLANTED);
  });

  it('refuses a malformed account id or bucket, and names only that setting', () => {
    expect(
      resolvePartnerArchiveConfig({
        ...VALID_ENV,
        PARTNER_ARCHIVE_R2_ACCOUNT_ID: 'abc.def/x',
      }),
    ).toEqual({
      ok: false,
      reason: 'invalid',
      names: ['PARTNER_ARCHIVE_R2_ACCOUNT_ID'],
    });
    expect(
      resolvePartnerArchiveConfig({
        ...VALID_ENV,
        PARTNER_ARCHIVE_R2_BUCKET: 'Bad_Bucket',
      }),
    ).toEqual({
      ok: false,
      reason: 'invalid',
      names: ['PARTNER_ARCHIVE_R2_BUCKET'],
    });
  });

  it('refuses the public media bucket and the database backup bucket', () => {
    for (const name of ['R2_BUCKET', 'MONGO_BACKUP_R2_BUCKET']) {
      expect(
        resolvePartnerArchiveConfig({ ...VALID_ENV, [name]: BUCKET }),
      ).toEqual({
        ok: false,
        reason: 'shared_bucket',
        names: ['PARTNER_ARCHIVE_R2_BUCKET'],
      });
    }
  });

  it('refuses the documented database backup and media bucket names, even when their settings are unset', () => {
    for (const name of [
      'gogocash-mongo-backups',
      'gogocash-catalog-production',
      'gogocash-catalog-staging',
    ]) {
      expect(
        resolvePartnerArchiveConfig({
          ...VALID_ENV,
          PARTNER_ARCHIVE_R2_BUCKET: name,
        }),
      ).toEqual({
        ok: false,
        reason: 'shared_bucket',
        names: ['PARTNER_ARCHIVE_R2_BUCKET'],
      });
    }
  });

  it('refuses a shared bucket name in upper case, padded with spaces, or given with spaces in its env setting', () => {
    const refused = {
      ok: false,
      reason: 'shared_bucket',
      names: ['PARTNER_ARCHIVE_R2_BUCKET'],
    };
    expect(
      resolvePartnerArchiveConfig({
        ...VALID_ENV,
        PARTNER_ARCHIVE_R2_BUCKET: ' GOGOCASH-MONGO-BACKUPS ',
      }),
    ).toEqual(refused);
    expect(
      resolvePartnerArchiveConfig({
        ...VALID_ENV,
        PARTNER_ARCHIVE_R2_BUCKET: 'GoGoCash-Catalog-Production',
      }),
    ).toEqual(refused);
    expect(
      resolvePartnerArchiveConfig({
        ...VALID_ENV,
        R2_BUCKET: ' GOGOCASH-PARTNER-ARCHIVE ',
      }),
    ).toEqual(refused);
  });

  it('refuses an account id with a valid-looking run inside it, so the endpoint host cannot change', () => {
    expect(
      resolvePartnerArchiveConfig({
        ...VALID_ENV,
        PARTNER_ARCHIVE_R2_ACCOUNT_ID: 'evil.example/0123456789abcdef',
      }),
    ).toEqual({
      ok: false,
      reason: 'invalid',
      names: ['PARTNER_ARCHIVE_R2_ACCOUNT_ID'],
    });
  });

  it('accepts a complete setting and builds the endpoint from the account id', () => {
    expect(resolvePartnerArchiveConfig(VALID_ENV)).toEqual({
      ok: true,
      config: {
        bucket: BUCKET,
        endpoint: ENDPOINT,
        accessKeyId: 'AKIA-FAKE-ACCESS-KEY',
        secretAccessKey: PLANTED,
      },
    });
  });

  it('never reads the public media or the backup setting names', () => {
    expect(
      resolvePartnerArchiveConfig({
        R2_ACCESS_KEY_ID: 'media-key',
        R2_SECRET_ACCESS_KEY: 'media-secret',
        R2_BUCKET: 'media-bucket',
        MONGO_BACKUP_R2_BUCKET: 'backup-bucket',
      }),
    ).toEqual({ ok: false, reason: 'missing', names: SETTINGS });
  });
});

describe('createPartnerArchiveStore (#3110 slice 2)', () => {
  const config: PartnerArchiveConfig = {
    bucket: BUCKET,
    endpoint: ENDPOINT,
    accessKeyId: 'AKIA-FAKE-ACCESS-KEY',
    secretAccessKey: PLANTED,
  };

  type SentCommand = {
    name: string;
    input: Record<string, unknown>;
    abortSignal: AbortSignal | undefined;
  };

  /** Records each command the store sends, and answers it with `respond`. */
  function fakeS3(respond: (sent: SentCommand) => unknown = () => ({})) {
    const sent: SentCommand[] = [];
    const client = {
      async send(
        command: {
          constructor: { name: string };
          input: Record<string, unknown>;
        },
        options?: { abortSignal?: AbortSignal },
      ) {
        const entry: SentCommand = {
          name: command.constructor.name,
          input: command.input,
          abortSignal: options?.abortSignal,
        };
        sent.push(entry);
        return respond(entry);
      },
    };
    return { sent, client: client as unknown as Pick<S3Client, 'send'> };
  }

  it('checks one object with a HEAD request under an abort signal, reads 404 as absent, and rethrows any other failure', async () => {
    const key = 'partner-reread-archive/2026-10.ndjson';
    const found = fakeS3();

    await expect(
      createPartnerArchiveStore(config, found.client).exists(key),
    ).resolves.toBe(true);
    expect(found.sent).toEqual([
      {
        name: 'HeadObjectCommand',
        input: { Bucket: BUCKET, Key: key },
        abortSignal: expect.any(AbortSignal),
      },
    ]);

    const notFound = { $metadata: { httpStatusCode: 404 } };
    const absent = fakeS3(() => Promise.reject(notFound));
    await expect(
      createPartnerArchiveStore(config, absent.client).exists(key),
    ).resolves.toBe(false);

    const serverError = { $metadata: { httpStatusCode: 500 } };
    const broken = fakeS3(() => Promise.reject(serverError));
    await expect(
      createPartnerArchiveStore(config, broken.client).exists(key),
    ).rejects.toBe(serverError);
  });

  it('puts one object as NDJSON, with the SHA-256 in its metadata, only if the key is free', async () => {
    const put = fakeS3();

    await expect(
      createPartnerArchiveStore(config, put.client).put('k', 'body', 'sha'),
    ).resolves.toBe('written');

    expect(put.sent).toEqual([
      {
        name: 'PutObjectCommand',
        input: {
          Bucket: BUCKET,
          Key: 'k',
          Body: 'body',
          ContentType: 'application/x-ndjson; charset=utf-8',
          Metadata: { sha256: 'sha' },
          IfNoneMatch: '*',
        },
        abortSignal: expect.any(AbortSignal),
      },
    ]);
  });

  it('reports a PUT refused with 412 Precondition Failed as already stored, and rethrows any other failure', async () => {
    const taken = fakeS3(() =>
      Promise.reject({ $metadata: { httpStatusCode: 412 } }),
    );
    await expect(
      createPartnerArchiveStore(config, taken.client).put('k', 'body', 'sha'),
    ).resolves.toBe('already_stored');

    const serverError = { $metadata: { httpStatusCode: 500 } };
    const broken = fakeS3(() => Promise.reject(serverError));
    await expect(
      createPartnerArchiveStore(config, broken.client).put('k', 'body', 'sha'),
    ).rejects.toBe(serverError);
  });

  it('gets one object and returns its text, and fails when the reply has no body', async () => {
    const got = fakeS3(() => ({
      Body: {
        transformToString: async (encoding: string) =>
          encoding === 'utf-8' ? 'the text' : '',
      },
    }));

    await expect(
      createPartnerArchiveStore(config, got.client).getText('k'),
    ).resolves.toBe('the text');
    expect(got.sent[0]).toMatchObject({
      name: 'GetObjectCommand',
      input: { Bucket: BUCKET, Key: 'k' },
    });

    const empty = fakeS3(() => ({}));
    await expect(
      createPartnerArchiveStore(config, empty.client).getText('k'),
    ).rejects.toThrow('archive object has no body');
  });

  it('reads one object with its text and the SHA-256 recorded when it was put', async () => {
    const got = fakeS3(() => ({
      Body: { transformToString: async () => 'the text' },
      Metadata: { sha256: 'recorded' },
    }));

    await expect(
      createPartnerArchiveStore(config, got.client).getStored('k'),
    ).resolves.toEqual({ text: 'the text', sha256: 'recorded' });
    expect(got.sent[0]).toMatchObject({
      name: 'GetObjectCommand',
      input: { Bucket: BUCKET, Key: 'k' },
    });
  });

  it('cuts off a body that never finishes at the 120 s limit, and reports it', async () => {
    jest.useFakeTimers();
    try {
      const stalled = fakeS3(() => ({
        Body: {
          transformToString: () => new Promise<string>(() => undefined),
        },
      }));
      const outcome = createPartnerArchiveStore(config, stalled.client)
        .getText('k')
        .then(
          () => 'resolved',
          (error: Error) => error.message,
        );

      await jest.advanceTimersByTimeAsync(120_000);

      await expect(
        Promise.race([outcome, Promise.resolve('still running')]),
      ).resolves.toBe('storage call timed out');
      expect(stalled.sent[0].abortSignal?.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('aborts a storage call that never answers exactly at the 120 s limit, and reports it', async () => {
    jest.useFakeTimers();
    try {
      const silent = fakeS3(() => new Promise<unknown>(() => undefined));
      const outcome = createPartnerArchiveStore(config, silent.client)
        .exists('k')
        .then(
          () => 'resolved',
          (error: Error) => error.message,
        );

      await jest.advanceTimersByTimeAsync(119_999);
      expect(silent.sent[0].abortSignal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);

      expect(silent.sent[0].abortSignal?.aborted).toBe(true);
      await expect(
        Promise.race([outcome, Promise.resolve('still running')]),
      ).resolves.toBe('storage call timed out');
    } finally {
      jest.useRealTimers();
    }
  });
});
