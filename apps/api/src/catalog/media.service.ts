import { BadRequestException, Injectable, Optional } from '@nestjs/common';

import {
  assertCanMutateGlobal,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { readMulterUploadBuffer } from 'src/common/multer-upload-buffer';
import { StoredMediaService } from 'src/media/stored-media.service';
import { MEDIA_FOLDER, type MediaFolder } from 'src/media/media-folders.config';
import { publicObjectHttpMetadata } from 'src/media/public-media-type';

const CATALOG_UPLOAD_FOLDERS = {
  banner: MEDIA_FOLDER.BANNER_HOME,
  brand: MEDIA_FOLDER.BRANDS,
  shop: MEDIA_FOLDER.BRAND_BANNERS,
  product: MEDIA_FOLDER.BANNER_SPECIFIC_PAGE,
} as const;

type CatalogUploadFolder = keyof typeof CATALOG_UPLOAD_FOLDERS;

/**
 * #5862 P-L1: the picture types this route stores, keyed by the type the
 * file's bytes show, with the extension its stored name takes. The admin's
 * banner picker offers the same three (`STORE_BANNER_IMAGE_TYPES`), and the
 * old signed-URL stub allowed only these. SVG is never stored here.
 */
const CATALOG_PICTURE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

const NO_FILE = 'Please choose a picture to upload.';
const NOT_A_PICTURE =
  'Choose a PNG, JPEG or WebP picture. This file is not one, so nothing was uploaded.';

/** The upload's name with the extension of the type its bytes show. */
function nameForType(originalName: string | undefined, extension: string) {
  const trimmed = originalName?.trim() || 'upload';
  const dotIndex = trimmed.lastIndexOf('.');
  const base = dotIndex > 0 ? trimmed.slice(0, dotIndex) : trimmed;
  return `${base}.${extension}`;
}

/**
 * Store catalog picture uploads (#4255). The previous signed-URL stub never
 * put bytes anywhere a client could read; admin pages now POST multipart
 * through the same R2 path as the rest of admin.
 *
 * #5862 P-L1: catalog media is brand-wide, like the store banners it serves,
 * so a country team is refused before the file is checked or stored, as the
 * banner writes refuse it. Then only a PNG, JPEG or WebP is stored, judged by
 * its bytes; the declared type and the name are the client's word. The file
 * reaches the store under the type its bytes show.
 */
@Injectable()
export class CatalogMediaService {
  constructor(@Optional() private readonly storedMedia?: StoredMediaService) {}

  async uploadCatalogMedia(
    file: Express.Multer.File | undefined,
    folderRaw: string | undefined,
    access: AdminGeoAccess,
  ): Promise<{ url: string; folder: CatalogUploadFolder }> {
    assertCanMutateGlobal(access);
    if (!file?.buffer?.length && !file?.path) {
      throw new BadRequestException(NO_FILE);
    }
    let buffer: Buffer;
    try {
      buffer = await readMulterUploadBuffer(file);
    } catch {
      throw new BadRequestException(NO_FILE);
    }
    const detectedType = publicObjectHttpMetadata(buffer).contentType;
    const extension = CATALOG_PICTURE_EXTENSIONS[detectedType];
    if (!extension) {
      throw new BadRequestException(NOT_A_PICTURE);
    }
    if (!this.storedMedia) {
      throw new BadRequestException(
        'Media uploads are temporarily unavailable. Please try again later or contact an administrator.',
      );
    }
    const folderKey = this.resolveFolder(folderRaw);
    const mediaFolder: MediaFolder = CATALOG_UPLOAD_FOLDERS[folderKey];
    const url = await this.storedMedia.upload(
      {
        ...file,
        buffer,
        size: buffer.length,
        mimetype: detectedType,
        originalname: nameForType(file.originalname, extension),
      },
      mediaFolder,
    );
    return { url, folder: folderKey };
  }

  private resolveFolder(folderRaw?: string): CatalogUploadFolder {
    if (
      folderRaw === 'banner' ||
      folderRaw === 'brand' ||
      folderRaw === 'shop' ||
      folderRaw === 'product'
    ) {
      return folderRaw;
    }
    return 'banner';
  }
}
