import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { MEDIA_FOLDER } from './media-folders.config';
import { MediaOriginalArchiveService } from './media-original-archive.service';
import { PostgresMediaAdapter } from './media.postgres.adapter';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[media-original-archive recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/media-original-archive',
);

type Upload = { id?: string; publicUrl?: string };

function uploadFile(
  over: Partial<Express.Multer.File> = {},
): Express.Multer.File {
  return {
    fieldname: 'logo_desktop',
    originalname: 'logo.png',
    encoding: '7bit',
    mimetype: 'image/png',
    size: 4,
    buffer: Buffer.from('orig'),
    stream: undefined as never,
    destination: '',
    filename: '',
    path: '',
    ...over,
  };
}

describePostgres(
  'media original archive on PostgreSQL 19 (#6424 parity)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let service: MediaOriginalArchiveService;
    let failing: MediaOriginalArchiveService;
    let nextUpload: () => Promise<Upload | null>;
    const replayed = new Set<string>();
    const driveCalls: Array<{
      mimetype: string;
      originalname: string;
      bytes: number;
    }> = [];

    const driveLog = (): EffectSource => ({
      begin() {
        driveCalls.length = 0;
      },
      end: () => driveCalls.splice(0),
    });

    async function snapshotRows(): Promise<
      Map<string, Record<string, unknown>>
    > {
      const res = await pool.query<{
        id: string;
        object_key: string;
        served_url: string;
        folder: string;
        drive_file_id: string;
        drive_url: string;
        content_type: string | null;
        sha256: string | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `SELECT id, object_key, served_url, folder, drive_file_id, drive_url,
                content_type, sha256, created_at, updated_at
         FROM "${schema}".media_original_archive
         ORDER BY object_key ASC`,
      );
      return new Map(
        res.rows.map((r) => [
          r.id,
          {
            object_key: r.object_key,
            content_type: r.content_type,
            createdAt: { $date: new Date(r.created_at).toISOString() },
            drive_file_id: r.drive_file_id,
            drive_url: r.drive_url,
            folder: r.folder,
            served_url: r.served_url,
            sha256: r.sha256,
            updatedAt: { $date: new Date(r.updated_at).toISOString() },
          },
        ]),
      );
    }

    function diffRows(
      before: Map<string, Record<string, unknown>>,
      after: Map<string, Record<string, unknown>>,
    ): Array<{
      op: 'inserted' | 'updated' | 'deleted';
      row: Record<string, unknown>;
    }> {
      const out: Array<{
        op: 'inserted' | 'updated' | 'deleted';
        row: Record<string, unknown>;
      }> = [];
      for (const [id, row] of after) {
        const prev = before.get(id);
        if (prev === undefined) out.push({ op: 'inserted', row });
        else if (JSON.stringify(prev) !== JSON.stringify(row)) {
          out.push({ op: 'updated', row });
        }
      }
      for (const [id, row] of before) {
        if (!after.has(id)) out.push({ op: 'deleted', row });
      }
      return out;
    }

    async function replay(
      name: string,
      callValue: unknown,
      run: () => Promise<unknown>,
    ): Promise<void> {
      replayed.add(`${name}.json`);
      const warnSrc = loggerWarningLog();
      const driveSrc = driveLog();
      warnSrc.begin();
      driveSrc.begin();
      const beforeRows = await snapshotRows();

      const output = await run();

      const afterRows = await snapshotRows();
      const encode = (v: unknown) =>
        v === undefined ? { $undefined: true } : JSON.parse(JSON.stringify(v));
      const live = {
        call: encode(callValue),
        output: encode(output),
        effects: {
          warnings: encode(await warnSrc.end()),
          drive: encode(await driveSrc.end()),
          rows: encode(diffRows(beforeRows, afterRows)),
        },
      };

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: {
          warnings: unknown;
          drive: unknown;
          rows: unknown;
        };
      };

      expect(live.call).toStrictEqual(recorded.call);
      expect(live.output).toStrictEqual(recorded.output);
      expect(live.effects.warnings).toStrictEqual(recorded.effects.warnings);
      expect(live.effects.drive).toStrictEqual(recorded.effects.drive);
      expect(live.effects.rows).toStrictEqual(recorded.effects.rows);
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      server = await startTestPostgres();
      schema = await server.createSchema('mediaarch');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);

      nextUpload = async () => ({
        id: 'drive-ok',
        publicUrl: 'https://drive.google.com/uc?id=drive-ok',
      });
      const drive = {
        uploadFile: async (file: Express.Multer.File) => {
          driveCalls.push({
            mimetype: file.mimetype,
            originalname: file.originalname,
            bytes: file.buffer?.length ?? 0,
          });
          return nextUpload();
        },
      };
      service = new MediaOriginalArchiveService(
        drive as never,
        new PostgresMediaAdapter(pool, schema),
      );
      const failingPool = {
        query: () => Promise.reject(new Error('mongo down')),
      } as unknown as Pool;
      failing = new MediaOriginalArchiveService(
        drive as never,
        new PostgresMediaAdapter(failingPool, schema),
      );
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        const files = existsSync(RECORDED_DIR)
          ? readdirSync(RECORDED_DIR)
              .filter((file) => file.endsWith('.json'))
              .sort()
          : [];
        const orphans = files.filter((file) => !replayed.has(file));
        checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
      } finally {
        await server?.stop();
      }
    });

    const input = (
      folder: string,
      objectKey: string,
      servedUrl: string,
      file: string,
    ) => ({
      service: 'MediaOriginalArchiveService',
      method: 'archiveOriginal',
      folder,
      objectKey,
      servedUrl,
      file,
    });

    it('01 skips a private evidence folder', () =>
      replay(
        '01-skip-private-folder',
        input(
          MEDIA_FOLDER.WITHDRAW_SLIPS,
          'withdraw-slips/x.webp',
          'https://media.gogocash.co/withdraw-slips/x.webp',
          'image/png',
        ),
        () =>
          service.archiveOriginal({
            original: uploadFile(),
            folder: MEDIA_FOLDER.WITHDRAW_SLIPS,
            objectKey: 'withdraw-slips/x.webp',
            servedUrl: 'https://media.gogocash.co/withdraw-slips/x.webp',
          }),
      ));

    it('02 skips a non-image', () =>
      replay(
        '02-skip-non-image',
        input(
          MEDIA_FOLDER.BRANDS,
          'brands/x.webp',
          'https://media.gogocash.co/brands/x.webp',
          'application/pdf',
        ),
        () =>
          service.archiveOriginal({
            original: uploadFile({
              mimetype: 'application/pdf',
              buffer: Buffer.from('pdf'),
            }),
            folder: MEDIA_FOLDER.BRANDS,
            objectKey: 'brands/x.webp',
            servedUrl: 'https://media.gogocash.co/brands/x.webp',
          }),
      ));

    it('03 warns and writes nothing when Drive returns no file id', () =>
      replay(
        '03-drive-no-file-id',
        input(
          MEDIA_FOLDER.BRANDS,
          'brands/no-id.webp',
          'https://media.gogocash.co/brands/no-id.webp',
          'image/png',
        ),
        () => {
          nextUpload = async () => ({});
          return service.archiveOriginal({
            original: uploadFile(),
            folder: MEDIA_FOLDER.BRANDS,
            objectKey: 'brands/no-id.webp',
            servedUrl: 'https://media.gogocash.co/brands/no-id.webp',
          });
        },
      ));

    it('04 warns and writes nothing when Drive throws', () =>
      replay(
        '04-drive-throws',
        input(
          MEDIA_FOLDER.BRAND_BANNERS,
          'brand-banners/x.webp',
          'https://media.gogocash.co/brand-banners/x.webp',
          'image/png',
        ),
        () => {
          nextUpload = async () => {
            throw new Error('Drive rate limited');
          };
          return service.archiveOriginal({
            original: uploadFile(),
            folder: MEDIA_FOLDER.BRAND_BANNERS,
            objectKey: 'brand-banners/x.webp',
            servedUrl: 'https://media.gogocash.co/brand-banners/x.webp',
          });
        },
      ));

    it('05 warns and writes nothing when the upload is empty', () =>
      replay(
        '05-empty-upload',
        input(
          MEDIA_FOLDER.BRANDS,
          'brands/empty.webp',
          'https://media.gogocash.co/brands/empty.webp',
          'image/png empty',
        ),
        () =>
          service.archiveOriginal({
            original: uploadFile({ buffer: Buffer.alloc(0), path: '' }),
            folder: MEDIA_FOLDER.BRANDS,
            objectKey: 'brands/empty.webp',
            servedUrl: 'https://media.gogocash.co/brands/empty.webp',
          }),
      ));

    it('06 archives a public image and records the mapping', () =>
      replay(
        '06-archive-insert',
        input(
          MEDIA_FOLDER.BRANDS,
          'brands/xyz.webp',
          'https://media.gogocash.co/brands/xyz.webp',
          'image/png orig',
        ),
        () => {
          nextUpload = async () => ({
            id: 'drive-ok',
            publicUrl: 'https://drive.google.com/uc?id=drive-ok',
          });
          return service.archiveOriginal({
            original: uploadFile(),
            folder: MEDIA_FOLDER.BRANDS,
            objectKey: 'brands/xyz.webp',
            servedUrl: 'https://media.gogocash.co/brands/xyz.webp',
          });
        },
      ));

    it('07 a second archive of the same key updates the row and fills a missing Drive url', () =>
      replay(
        '07-archive-update',
        input(
          MEDIA_FOLDER.BRANDS,
          'brands/xyz.webp',
          'https://media.gogocash.co/brands/xyz-2.webp',
          'image/png orig',
        ),
        () => {
          nextUpload = async () => ({ id: 'drive-2' });
          return service.archiveOriginal({
            original: uploadFile({
              mimetype: 'image/jpeg',
              buffer: Buffer.from('orig'),
            }),
            folder: MEDIA_FOLDER.BRANDS,
            objectKey: 'brands/xyz.webp',
            servedUrl: 'https://media.gogocash.co/brands/xyz-2.webp',
          });
        },
      ));

    it('08 a store failure warns and does not throw', () =>
      replay(
        '08-store-throws',
        input(
          MEDIA_FOLDER.CATEGORIES,
          'categories/x.webp',
          'https://media.gogocash.co/categories/x.webp',
          'image/png orig',
        ),
        () => {
          nextUpload = async () => ({
            id: 'drive-fail',
            publicUrl: 'https://drive.google.com/uc?id=drive-fail',
          });
          return failing.archiveOriginal({
            original: uploadFile(),
            folder: MEDIA_FOLDER.CATEGORIES,
            objectKey: 'categories/x.webp',
            servedUrl: 'https://media.gogocash.co/categories/x.webp',
          });
        },
      ));
  },
);
