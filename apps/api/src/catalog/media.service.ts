import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHmac } from 'crypto';

import { normalizeSlugSegment } from 'src/common/mongo-query';
import { buildR2PublicUrl } from 'src/media/stored-media.util';

import { CreateMediaUploadDto } from './dto/catalog.dto';

/**
 * Last-resort signing key for local development. Public by definition — it is
 * committed here — so reaching it in production means upload signatures can be
 * forged. `signUpload` says so loudly rather than letting that happen quietly.
 */
const CATALOG_MEDIA_DEV_SIGNING_KEY = 'local-catalog-media';

@Injectable()
export class CatalogMediaService {
  private readonly logger = new Logger(CatalogMediaService.name);

  /** Warn-once, so a per-upload path cannot flood production logs. */
  private devSigningKeyWarned = false;

  createSignedUpload(dto: CreateMediaUploadDto) {
    const safeName = normalizeSlugSegment(dto.filename, 120);
    if (!safeName) {
      throw new BadRequestException('Invalid media filename');
    }

    const bucket = process.env.R2_BUCKET?.trim();
    const publicBaseUrl = process.env.R2_PUBLIC_BASE_URL?.trim();
    if (!bucket || !publicBaseUrl) {
      const missing = [
        ['R2_BUCKET', bucket],
        ['R2_PUBLIC_BASE_URL', publicBaseUrl],
      ]
        .filter(([, value]) => !value)
        .map(([name]) => name);
      this.logger.error(
        `Catalog media uploads are not configured (missing: ${missing.join(', ')}).`,
      );
      throw new BadRequestException(
        'Media uploads are temporarily unavailable. Please try again later or contact an administrator.',
      );
    }

    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    const key = `catalog/${dto.folder}/${Date.now()}-${safeName}`;
    const signature = this.signUpload(
      key,
      dto.content_type,
      dto.size_bytes,
      expiresAt,
    );

    return {
      bucket,
      key,
      method: 'PUT',
      upload_url: `${buildR2PublicUrl(publicBaseUrl, key)}?signature=${signature}`,
      public_url: buildR2PublicUrl(publicBaseUrl, key),
      headers: {
        'content-type': dto.content_type,
      },
      expires_at: expiresAt.toISOString(),
    };
  }

  private signUpload(
    key: string,
    contentType: string,
    sizeBytes: number,
    expiresAt: Date,
  ): string {
    const secret =
      process.env.MEDIA_UPLOAD_SIGNING_SECRET?.trim() ||
      process.env.GCS_CATALOG_UPLOAD_SIGNING_SECRET?.trim() ||
      // `.trim()` like its neighbours: a whitespace-only JWT_SECRET is truthy
      // and would otherwise silently become the signing key.
      process.env.JWT_SECRET?.trim() ||
      CATALOG_MEDIA_DEV_SIGNING_KEY;
    if (
      secret === CATALOG_MEDIA_DEV_SIGNING_KEY &&
      process.env.NODE_ENV === 'production' &&
      !this.devSigningKeyWarned
    ) {
      this.devSigningKeyWarned = true;
      // #1707 — the analytics actor key warns when it falls back to a derived
      // secret; this chain warned about nothing, so its LAST resort could be
      // reached in silence. That resort is a literal committed to this repo,
      // which makes upload signatures forgeable by anyone who reads the source.
      //
      // Audited 2026-08-15: a dedicated secret is set on both the production
      // and the preview API stacks, so this guards a future stack provisioned
      // without one rather than a live exposure.
      this.logger.error(
        'MEDIA_UPLOAD_SIGNING_SECRET, GCS_CATALOG_UPLOAD_SIGNING_SECRET and JWT_SECRET are all unset: catalog media uploads are being signed with a PUBLIC repository constant, so their signatures are forgeable. Set MEDIA_UPLOAD_SIGNING_SECRET.',
      );
    }
    return createHmac('sha256', secret)
      .update(`${key}:${contentType}:${sizeBytes}:${expiresAt.toISOString()}`)
      .digest('hex');
  }
}
