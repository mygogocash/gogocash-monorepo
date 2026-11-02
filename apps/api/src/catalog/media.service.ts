import { BadRequestException, Injectable, Optional } from '@nestjs/common';

import { StoredMediaService } from 'src/media/stored-media.service';
import { MEDIA_FOLDER, type MediaFolder } from 'src/media/media-folders.config';

const CATALOG_UPLOAD_FOLDERS = {
  banner: MEDIA_FOLDER.BANNER_HOME,
  brand: MEDIA_FOLDER.BRANDS,
  shop: MEDIA_FOLDER.BRAND_BANNERS,
  product: MEDIA_FOLDER.BANNER_SPECIFIC_PAGE,
} as const;

type CatalogUploadFolder = keyof typeof CATALOG_UPLOAD_FOLDERS;

/**
 * Store catalog picture uploads (#4255). The previous signed-URL stub never
 * put bytes anywhere a client could read; admin pages now POST multipart
 * through the same R2 path as the rest of admin.
 */
@Injectable()
export class CatalogMediaService {
  constructor(@Optional() private readonly storedMedia?: StoredMediaService) {}

  async uploadCatalogMedia(
    file: Express.Multer.File | undefined,
    folderRaw?: string,
  ): Promise<{ url: string; folder: CatalogUploadFolder }> {
    if (!file?.buffer?.length && !file?.path) {
      throw new BadRequestException('Please choose a picture to upload.');
    }
    if (!this.storedMedia) {
      throw new BadRequestException(
        'Media uploads are temporarily unavailable. Please try again later or contact an administrator.',
      );
    }
    const folderKey = this.resolveFolder(folderRaw);
    const mediaFolder: MediaFolder = CATALOG_UPLOAD_FOLDERS[folderKey];
    const url = await this.storedMedia.upload(file, mediaFolder);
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
