import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

import { MEDIA_FOLDER, MediaFolder } from './media-folders.config';

const MIN_BRAND_LOGO_EDGE = 144;
const MIN_BRAND_BANNER_WIDTH = 1200;
const MIN_BRAND_BANNER_HEIGHT = 410;
const BRAND_BANNER_TARGET_RATIO = 1200 / 410;
const BRAND_BANNER_RATIO_TOLERANCE = 0.02;

/** Enforce the canonical square-logo and wide-banner contracts before upload. */
export async function assertBrandMediaShape(
  file: Express.Multer.File,
  folder: MediaFolder,
): Promise<void> {
  if (folder !== MEDIA_FOLDER.BRANDS && folder !== MEDIA_FOLDER.BRAND_BANNERS) {
    return;
  }
  if (!file?.buffer) {
    throw new BadRequestException('Brand media upload is missing image bytes');
  }

  let width: number;
  let height: number;
  try {
    const metadata = await sharp(file.buffer).metadata();
    width = metadata.width ?? 0;
    height = metadata.height ?? 0;
  } catch {
    throw new BadRequestException('Brand media must be a valid image');
  }
  if (width <= 0 || height <= 0) {
    throw new BadRequestException('Brand media has invalid image dimensions');
  }

  if (folder === MEDIA_FOLDER.BRANDS) {
    if (width !== height) {
      throw new BadRequestException(
        `Brand logo must be square (1:1); received ${width}x${height}`,
      );
    }
    if (width < MIN_BRAND_LOGO_EDGE) {
      throw new BadRequestException(
        `Brand logo must be at least ${MIN_BRAND_LOGO_EDGE}x${MIN_BRAND_LOGO_EDGE}; received ${width}x${height}`,
      );
    }
    return;
  }

  // Allow harmless export rounding, while rejecting square, 4:3, and 16:9 art.
  const ratioDelta =
    Math.abs(width / height - BRAND_BANNER_TARGET_RATIO) /
    BRAND_BANNER_TARGET_RATIO;
  if (ratioDelta > BRAND_BANNER_RATIO_TOLERANCE) {
    throw new BadRequestException(
      `Brand banner must use the 1200:410 wide aspect ratio; received ${width}x${height}`,
    );
  }
  if (width < MIN_BRAND_BANNER_WIDTH || height < MIN_BRAND_BANNER_HEIGHT) {
    throw new BadRequestException(
      `Brand banner must be at least ${MIN_BRAND_BANNER_WIDTH}x${MIN_BRAND_BANNER_HEIGHT}; received ${width}x${height}`,
    );
  }
}
