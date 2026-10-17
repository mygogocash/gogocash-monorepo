import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'stream';
import { readMulterUploadBuffer } from 'src/common/multer-upload-buffer';

import { resolveMaxUploadBytes } from './media-folders.config';
import {
  buildMediaObjectKey,
  buildR2PublicUrl,
  parseR2PublicUrl,
} from './stored-media.util';
import { publicObjectHttpMetadata } from './public-media-type';

export type R2UploadAccess = 'public' | 'private';

export type R2UploadedObject = {
  publicUrl: string;
  objectKey: string;
  bucket: string;
  access: R2UploadAccess;
};

export type R2ExactUploadOptions = {
  /** Must stay shorter than the durable command lease that owns this Put. */
  timeoutMs?: number;
};

export type R2ExactDeleteOptions = {
  /** Must stay shorter than the compensation worker lease. */
  timeoutMs?: number;
};

export type R2ExactHeadOptions = {
  /** Must stay shorter than the compensation worker lease. */
  timeoutMs?: number;
};

/**
 * Cloudflare R2 object storage (S3-compatible). Public reads are served from a
 * public bucket domain (`R2_PUBLIC_BASE_URL`, e.g. an r2.dev or custom domain),
 * so uploads do NOT set per-object ACLs (R2 ignores them — public access is
 * bucket-scoped). Mirrors GcsObjectStorageService so StoredMediaService can use
 * either backend interchangeably.
 */
@Injectable()
export class R2ObjectStorageService {
  private readonly logger = new Logger(R2ObjectStorageService.name);
  private client: S3Client | null = null;

  getBucketName(): string {
    return process.env.R2_BUCKET?.trim() || '';
  }

  getEndpoint(): string {
    return process.env.R2_ENDPOINT?.trim() || '';
  }

  getPublicBaseUrl(): string {
    return process.env.R2_PUBLIC_BASE_URL?.trim() || '';
  }

  /** True when this URL is served by the configured R2 public domain. */
  ownsUrl(value: string): boolean {
    return parseR2PublicUrl(value, this.getPublicBaseUrl()) !== null;
  }

  private isConfigured(): boolean {
    return Boolean(
      this.getBucketName() &&
      this.getEndpoint() &&
      this.getPublicBaseUrl() &&
      process.env.R2_ACCESS_KEY_ID?.trim() &&
      process.env.R2_SECRET_ACCESS_KEY?.trim(),
    );
  }

  private getClient(): S3Client {
    if (!this.client) {
      this.client = new S3Client({
        region: process.env.R2_REGION?.trim() || 'auto',
        endpoint: this.getEndpoint(),
        credentials: {
          accessKeyId: process.env.R2_ACCESS_KEY_ID?.trim() || '',
          secretAccessKey: process.env.R2_SECRET_ACCESS_KEY?.trim() || '',
        },
      });
    }
    return this.client;
  }

  private assertStorageConfigured(): void {
    if (!this.isConfigured()) {
      // Log exactly which vars are missing so ops keeps diagnosability without
      // leaking configuration names to API clients.
      const missing = [
        ['R2_BUCKET', this.getBucketName()],
        ['R2_ENDPOINT', this.getEndpoint()],
        ['R2_PUBLIC_BASE_URL', this.getPublicBaseUrl()],
        ['R2_ACCESS_KEY_ID', process.env.R2_ACCESS_KEY_ID?.trim()],
        ['R2_SECRET_ACCESS_KEY', process.env.R2_SECRET_ACCESS_KEY?.trim()],
      ]
        .filter(([, value]) => !value)
        .map(([name]) => name);
      this.logger.error(
        `R2 media storage is not configured (missing: ${missing.join(', ')}).`,
      );
      throw new HttpException(
        'Media storage is temporarily unavailable. Please try again later or contact support.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  assertUploadConfigured(): void {
    if (
      process.env.MEDIA_UPLOAD_DISABLED?.trim() === 'true' ||
      process.env.GCS_MEDIA_UPLOAD_DISABLED?.trim() === 'true'
    ) {
      // Keep the operational reason in server logs; clients get generic copy.
      this.logger.warn(
        'Media upload blocked: MEDIA_UPLOAD_DISABLED/GCS_MEDIA_UPLOAD_DISABLED is set to "true".',
      );
      throw new HttpException(
        'Media uploads are currently disabled. Please try again later or contact an administrator.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    this.assertStorageConfigured();
  }

  buildObjectKey(folder: string, originalName: string): string {
    return buildMediaObjectKey(folder, originalName);
  }

  /**
   * Resolve immutable object metadata without performing network I/O. Durable
   * commands persist this plan before calling PutObject.
   */
  describeUploadAtKey(
    objectKey: string,
    access: R2UploadAccess = 'public',
  ): R2UploadedObject {
    this.assertUploadConfigured();
    return this.describeObjectAtKey(objectKey, access);
  }

  /** Resolve provenance for reads/deletes even when new uploads are disabled. */
  describeObjectAtKey(
    objectKey: string,
    access: R2UploadAccess = 'public',
  ): R2UploadedObject {
    this.assertStorageConfigured();
    const normalizedKey = objectKey.trim().replace(/^\/+/, '');
    if (!normalizedKey || normalizedKey.includes('..')) {
      throw new HttpException(
        'Invalid media object key',
        HttpStatus.BAD_REQUEST,
      );
    }
    return {
      publicUrl: buildR2PublicUrl(this.getPublicBaseUrl(), normalizedKey),
      objectKey: normalizedKey,
      bucket: this.getBucketName(),
      access,
    };
  }

  private async readUploadBuffer(file: Express.Multer.File): Promise<Buffer> {
    try {
      return await readMulterUploadBuffer(file);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Invalid upload file path'
      ) {
        throw new HttpException(
          'Invalid upload file path',
          HttpStatus.BAD_REQUEST,
        );
      }
      throw new HttpException('Upload file is empty', HttpStatus.BAD_REQUEST);
    }
  }

  async uploadFile(
    file: Express.Multer.File,
    folder: string,
    access: R2UploadAccess = 'public',
  ): Promise<R2UploadedObject> {
    this.assertUploadConfigured();

    const objectKey = this.buildObjectKey(
      folder,
      file.originalname || 'upload',
    );
    return this.uploadFileAtKey(file, objectKey, access);
  }

  /** Upload at an exact, caller-owned key for idempotent durable commands. */
  async uploadFileAtKey(
    file: Express.Multer.File,
    objectKey: string,
    access: R2UploadAccess = 'public',
    options: R2ExactUploadOptions = {},
  ): Promise<R2UploadedObject> {
    const planned = this.describeUploadAtKey(objectKey, access);
    const { bucket, objectKey: normalizedKey } = planned;
    const buffer = await this.readUploadBuffer(file);
    const maxBytes = resolveMaxUploadBytes();
    if (buffer.length > maxBytes) {
      const maxMb = Math.floor(maxBytes / (1024 * 1024));
      throw new HttpException(
        `This file is too large. Please upload a file under ${maxMb} MB.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const startedAt = Date.now();
    const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? 30_000));
    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), timeoutMs);
    // Public objects are typed by their bytes: the declared mimetype is the
    // client's word, and media.gogocash.co serves what we store here.
    const publicMetadata =
      access === 'public' ? publicObjectHttpMetadata(buffer) : null;
    try {
      await this.getClient().send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: normalizedKey,
          Body: buffer,
          ContentType:
            publicMetadata?.contentType ||
            file.mimetype ||
            'application/octet-stream',
          ...(publicMetadata?.contentDisposition
            ? { ContentDisposition: publicMetadata.contentDisposition }
            : {}),
          CacheControl:
            access === 'public'
              ? 'public, max-age=31536000'
              : 'private, max-age=0',
        }),
        { abortSignal: abortController.signal },
      );

      this.logger.log(
        `R2 upload ok key=${normalizedKey} access=${access} bytes=${buffer.length} ms=${Date.now() - startedAt}`,
      );
      return planned;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown R2 upload error';
      this.logger.error(
        `R2 upload failed key=${normalizedKey} ms=${Date.now() - startedAt}: ${message}`,
      );
      // Raw upstream error (`message`) is already captured by this.logger.error
      // above; clients only get generic, actionable copy.
      throw new HttpException(
        "We couldn't upload your file right now. Please try again in a moment or contact support if it keeps happening.",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Upload a generated buffer (e.g. PDPA zip) at an explicit object key.
   * Always stored private — callers must use getSignedDownloadUrl for access.
   */
  async uploadBuffer(
    objectKey: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<R2UploadedObject> {
    this.assertUploadConfigured();
    const bucket = this.getBucketName();
    const startedAt = Date.now();
    try {
      await this.getClient().send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: buffer,
          ContentType: contentType || 'application/octet-stream',
          CacheControl: 'private, max-age=0',
        }),
      );
      const publicUrl = buildR2PublicUrl(this.getPublicBaseUrl(), objectKey);
      this.logger.log(
        `R2 uploadBuffer ok key=${objectKey} bytes=${buffer.length} ms=${Date.now() - startedAt}`,
      );
      return { publicUrl, objectKey, bucket, access: 'private' };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown R2 upload error';
      this.logger.error(
        `R2 uploadBuffer failed key=${objectKey} ms=${Date.now() - startedAt}: ${message}`,
      );
      // Raw upstream error (`message`) is already captured by this.logger.error
      // above; clients only get generic, actionable copy.
      throw new HttpException(
        "We couldn't upload your file right now. Please try again in a moment or contact support if it keeps happening.",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  /** Presigned GET URL for a private object (default ~24h). */
  async getSignedDownloadUrl(
    objectKey: string,
    ttlSeconds: number,
  ): Promise<string> {
    this.assertUploadConfigured();
    return getSignedUrl(
      this.getClient(),
      new GetObjectCommand({
        Bucket: this.getBucketName(),
        Key: objectKey,
      }),
      { expiresIn: ttlSeconds },
    );
  }

  async deletePublicUrl(publicUrl: string): Promise<void> {
    const location = parseR2PublicUrl(publicUrl, this.getPublicBaseUrl());
    if (!location) {
      return;
    }
    try {
      await this.getClient().send(
        new DeleteObjectCommand({
          Bucket: this.getBucketName(),
          Key: location.objectKey,
        }),
      );
    } catch (error) {
      this.logger.error('Error deleting R2 object:', error);
    }
  }

  /** Exact deletion for durable cleanup. Provider failures intentionally escape. */
  async deleteObjectStrict(
    bucket: string,
    objectKey: string,
    options: R2ExactDeleteOptions = {},
  ): Promise<void> {
    const configuredBucket = this.getBucketName();
    const normalizedKey = objectKey.trim().replace(/^\/+/, '');
    if (
      !bucket ||
      bucket !== configuredBucket ||
      !normalizedKey ||
      normalizedKey.includes('..')
    ) {
      throw new HttpException(
        'Invalid command-owned media reference',
        HttpStatus.BAD_REQUEST,
      );
    }
    const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? 15_000));
    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), timeoutMs);
    try {
      await this.getClient().send(
        new DeleteObjectCommand({ Bucket: bucket, Key: normalizedKey }),
        { abortSignal: abortController.signal },
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Exact, fail-closed listing for durable cleanup (#2227). Same contract as
   * the other Strict methods: the bucket must be the configured one, provider
   * failures escape, and each page carries its own timeout. The prefix must be
   * non-trivial — an empty or root prefix would turn a cleanup into a bucket
   * walk, so it is refused rather than defaulted.
   */
  async listObjectKeysStrict(
    bucket: string,
    prefix: string,
    options: R2ExactHeadOptions = {},
  ): Promise<string[]> {
    const configuredBucket = this.getBucketName();
    const normalizedPrefix = prefix.trim().replace(/^\/+/, '');
    if (
      !bucket ||
      bucket !== configuredBucket ||
      !normalizedPrefix ||
      normalizedPrefix === '/' ||
      normalizedPrefix.includes('..')
    ) {
      throw new HttpException(
        'Invalid command-owned media reference',
        HttpStatus.BAD_REQUEST,
      );
    }
    const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? 15_000));
    const keys: string[] = [];
    let continuationToken: string | undefined;
    do {
      const abortController = new AbortController();
      const timeout = setTimeout(() => abortController.abort(), timeoutMs);
      try {
        const page = await this.getClient().send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: normalizedPrefix,
            ContinuationToken: continuationToken,
          }),
          { abortSignal: abortController.signal },
        );
        for (const object of page.Contents ?? []) {
          if (object.Key) keys.push(object.Key);
        }
        continuationToken = page.IsTruncated
          ? page.NextContinuationToken
          : undefined;
      } finally {
        clearTimeout(timeout);
      }
    } while (continuationToken);
    return keys;
  }

  /** Exact, fail-closed existence probe for durable command cleanup. */
  async objectExistsStrict(
    bucket: string,
    objectKey: string,
    options: R2ExactHeadOptions = {},
  ): Promise<boolean> {
    const configuredBucket = this.getBucketName();
    const normalizedKey = objectKey.trim().replace(/^\/+/, '');
    if (
      !bucket ||
      bucket !== configuredBucket ||
      !normalizedKey ||
      normalizedKey.includes('..')
    ) {
      throw new HttpException(
        'Invalid command-owned media reference',
        HttpStatus.BAD_REQUEST,
      );
    }
    const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? 15_000));
    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), timeoutMs);
    try {
      await this.getClient().send(
        new HeadObjectCommand({ Bucket: bucket, Key: normalizedKey }),
        { abortSignal: abortController.signal },
      );
      return true;
    } catch (error) {
      const statusCode = (error as { $metadata?: { httpStatusCode?: number } })
        ?.$metadata?.httpStatusCode;
      if (statusCode === 404) return false;
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async getFileStream(
    storedUrl: string,
  ): Promise<{ stream: Readable; contentType: string }> {
    const location = parseR2PublicUrl(storedUrl, this.getPublicBaseUrl());
    if (!location) {
      throw new HttpException(
        'Invalid R2 media reference',
        HttpStatus.BAD_REQUEST,
      );
    }
    const response = await this.getClient().send(
      new GetObjectCommand({
        Bucket: this.getBucketName(),
        Key: location.objectKey,
      }),
    );
    return {
      stream: response.Body as Readable,
      contentType:
        typeof response.ContentType === 'string'
          ? response.ContentType
          : 'application/octet-stream',
    };
  }
}
