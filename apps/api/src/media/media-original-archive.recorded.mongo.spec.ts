import path from 'node:path';

import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { MEDIA_FOLDER } from './media-folders.config';
import { MongoMediaAdapter } from './media.mongo.adapter';
import { MediaOriginalArchiveService } from './media-original-archive.service';
import {
  MediaOriginalArchive,
  MediaOriginalArchiveSchema,
  type MediaOriginalArchiveDocument,
} from './schemas/media-original-archive.schema';

/**
 * #6396 Part 1. `media` has no route, so this records what
 * `MediaOriginalArchiveService.archiveOriginal` returns, warns, and writes
 * on today's code. The move behind the port must leave these files unchanged.
 *
 * 12:00 on 15 Nov 2026 in Bangkok, the recorded-response clock. A random
 * database name never appears: row ids are omitted and commands drop `$db`.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ARCHIVE = 'media_original_archive';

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

describeLocalMongo(
  'media original archive, recorded service output (#6396)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let archive: Model<MediaOriginalArchiveDocument>;
    let service: MediaOriginalArchiveService;
    let failing: MediaOriginalArchiveService;
    let nextUpload: () => Promise<Upload | null>;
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

    const conn = () => connection;
    // `_id` is generated. Drop it on an update as well as an insert, or the
    // recording changes on every run. `object_key` identifies the row.
    const archiveRows = (): EffectSource => {
      const inner = changedRowsIn(conn, ARCHIVE, { omitInsertedId: true });
      return {
        begin: () => inner.begin(),
        end: async () => {
          const changes = (await inner.end()) as Array<{
            op: string;
            row: Record<string, unknown>;
          }>;
          return changes.map((change) => {
            const row = { ...change.row };
            delete row._id;
            return { op: change.op, row };
          });
        },
      };
    };
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/media-original-archive'),
      {
        effects: {
          warnings: loggerWarningLog(),
          drive: driveLog(),
          rows: archiveRows(),
          commands: mongoCommandLog(conn, [ARCHIVE]),
        },
      },
    );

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
      const database = `recorded_media_archive_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      archive = connection.model(
        MediaOriginalArchive.name,
        MediaOriginalArchiveSchema,
      ) as never;
      await archive.createCollection();
      await archive.createIndexes();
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
        new MongoMediaAdapter(archive),
      );
      failing = new MediaOriginalArchiveService(
        drive as never,
        new MongoMediaAdapter({
          updateOne: () => Promise.reject(new Error('mongo down')),
        } as never),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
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
