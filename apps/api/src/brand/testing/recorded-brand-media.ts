import { createHash } from 'node:crypto';

import type { Connection } from 'mongoose';

import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import {
  mongoCommandLog,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

/**
 * #6464 Part 5 (PR A): what the brand create and media routes need to be
 * recorded with a file. The image host the stand-in answers; it cannot
 * resolve, and the spec pins `R2_PUBLIC_BASE_URL` to it for these steps so
 * the brand presentation trusts it.
 */
export const BRAND_MEDIA_ORIGIN = 'https://media.example.invalid';

/** Calls to the image store stand-in, one list per step. */
export const brandMediaCalls = callLog();

type UploadFile = {
  fieldname?: string;
  originalname?: string;
  mimetype?: string;
  size?: number;
  buffer?: Buffer;
};

const fileOf = (file: UploadFile) => ({
  field: file.fieldname ?? null,
  name: file.originalname ?? null,
  type: file.mimetype ?? null,
  size: file.size ?? null,
});

/**
 * A stand-in for `StoredMediaService`: the three calls a durable brand media
 * write makes. `prepareCommandOwned` plans the object from what it is given
 * (the folder, the owner key, the attempt token and the bytes' sha256, as
 * the real service does, in a key layout of its own); `putCommandOwned`
 * stores nothing; the compensation's `deleteCommandOwnedStrict` is recorded.
 * Each is `async`, as the real service's are.
 */
export const brandMediaStandIn = {
  prepareCommandOwned: async (
    file: UploadFile,
    folder: string,
    ownerKey: string,
    ownerAttemptToken: string,
    keyPath?: string,
  ) => {
    brandMediaCalls.record(
      'prepareCommandOwned',
      fileOf(file),
      folder,
      ownerKey,
      ownerAttemptToken,
      keyPath ?? null,
    );
    const bytes = file.buffer ?? Buffer.alloc(0);
    const name = file.originalname ?? 'image.png';
    const objectKey = `${folder}/${ownerKey.replace(/:/g, '/')}/${ownerAttemptToken}/${name}`;
    return {
      asset: {
        provider: 'r2',
        ownership: 'command-owned',
        owner_key: ownerKey,
        owner_attempt_token: ownerAttemptToken,
        url: `${BRAND_MEDIA_ORIGIN}/${objectKey}`,
        bucket: 'synthetic-bucket',
        object_key: objectKey,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        original_name: name,
        content_type: file.mimetype ?? 'image/png',
        uploaded_at: new Date(),
        size_bytes: bytes.length,
      },
      file,
      access: 'public',
    };
  },
  putCommandOwned: async (prepared: { asset: { object_key: string } }) => {
    brandMediaCalls.record('putCommandOwned', prepared.asset.object_key);
    return prepared.asset;
  },
  deleteCommandOwnedStrict: async (
    asset: { object_key?: string },
    folder: string,
  ) => {
    brandMediaCalls.record(
      'deleteCommandOwnedStrict',
      asset?.object_key ?? null,
      folder,
    );
  },
};

const BOUNDARY = 'SyntheticBrandMedia6464';

/** The bytes of a synthetic image file, as the form sends them. */
const syntheticImageBytes = (name: string) =>
  `synthetic image bytes of ${name}`;

/**
 * A multipart request with form fields and image files, as the admin page
 * sends a brand create or a media replacement.
 */
export function brandMediaForm(
  path: string,
  fields: Record<string, string>,
  files: Array<{ field: string; name: string }>,
  headers: Record<string, string> = {},
): RecordedRequest {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    parts.push(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
    );
  }
  for (const file of files) {
    parts.push(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: image/png\r\n\r\n${syntheticImageBytes(file.name)}\r\n`,
    );
  }
  return {
    method: 'POST',
    path,
    headers: {
      ...headers,
      'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
    },
    body: `${parts.join('')}--${BOUNDARY}--\r\n`,
  };
}

/** The `n`th uuid a step draws, as the pinned counter answers it. */
const uuidOf = (n: number) =>
  `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;

/**
 * Pins every `randomUUID()` the code under record draws (the request key,
 * the attempt and compensation tokens) to a counter that `reset` restarts.
 * The spy sits on the `node:crypto` module object itself: the code reads
 * `randomUUID` from it at each call.
 */
export function pinnedUuids() {
  let count = 0;
  let spy: jest.SpyInstance | undefined;
  return {
    install() {
      spy = jest
        .spyOn(
          jest.requireActual<typeof import('node:crypto')>('node:crypto'),
          'randomUUID',
        )
        .mockImplementation(() => {
          count += 1;
          return uuidOf(count) as ReturnType<
            typeof import('node:crypto').randomUUID
          >;
        });
    },
    reset() {
      count = 0;
    },
    restore() {
      spy?.mockRestore();
      spy = undefined;
    },
  };
}

const TRANSACTION = 'transaction';

/**
 * The driver commands of a brand create or media write: the brand row, the
 * media command journal, the asset registry, the cleanup journal, the
 * integrity marker and the audit log, with each command's session
 * membership, and each transaction's commit or abort. The effect sources'
 * own whole-collection reads (`changedRowsIn`) and the readiness check's
 * index and marker reads are left out.
 */
export function brandMediaCommands(connection: () => Connection) {
  return mongoCommandLog(
    connection,
    [
      'brands',
      'policy_media_write_commands',
      'policy_media_asset_registry',
      'policy_media_cleanup',
      'policy_integrity_states',
      'admin_activity_events',
      TRANSACTION,
    ],
    (name, command) => {
      if (name === 'abortTransaction' || name === 'commitTransaction') {
        return [{ op: name, collection: TRANSACTION }];
      }
      if (name === 'listIndexes') return [];
      if (name === 'find' && command.projection === undefined) {
        if (command.find === 'policy_integrity_states') return [];
        const sort =
          command.sort instanceof Map
            ? Object.fromEntries(command.sort)
            : command.sort;
        if (
          command.filter &&
          Object.keys(command.filter).length === 0 &&
          sort &&
          Object.keys(sort).length === 1 &&
          (sort as { _id?: unknown })._id === 1
        )
          return [];
      }
      return summarizeMongoCommand(name, command).map((row) => ({
        ...(row as Record<string, unknown>),
        inTransaction: command.autocommit === false,
      }));
    },
  );
}
