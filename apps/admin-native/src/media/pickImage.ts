/**
 * Photo-library picker for admin media.
 *
 * expo-image-picker is this app's first NATIVE module beyond secure-store:
 * adding it ends OTA-only delivery for this change and puts a photo-library
 * permission prompt on an operator's device. That was a founder decision
 * (2026-08-09), not a porting default.
 *
 * Library only — no camera. Brand logos and quest banners are prepared assets,
 * not photos taken in the moment, and the camera permission is a bigger ask
 * for zero workflow.
 */
import type { AdminPickedImage } from "./adminMediaTypes";

/** Minimal surface of expo-image-picker, so tests inject a fake. */
export type ImagePickerLike = {
  requestMediaLibraryPermissionsAsync(): Promise<{ granted: boolean }>;
  launchImageLibraryAsync(options: {
    mediaTypes: "images";
    quality: number;
    allowsEditing: boolean;
  }): Promise<{
    canceled: boolean;
    // The real module types assets as `ImagePickerAsset[] | null`; null and
    // undefined both mean "nothing picked" here.
    assets?: Array<{
      uri: string;
      fileName?: string | null;
      mimeType?: string | null;
      fileSize?: number | null;
    }> | null;
  }>;
};

export class MediaPermissionDeniedError extends Error {
  constructor() {
    super(
      "Photo library access was denied. Allow it in system settings to upload media.",
    );
    this.name = "MediaPermissionDeniedError";
  }
}

/** Matches the API's MEDIA_MAX_UPLOAD_BYTES default (media-folders.config.ts). */
export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

export class MediaTooLargeError extends Error {
  constructor(bytes: number) {
    super(
      `That image is ${(bytes / 1024 / 1024).toFixed(1)} MB — the server caps ` +
        `uploads at ${MAX_MEDIA_BYTES / 1024 / 1024} MB. Nothing was uploaded.`,
    );
    this.name = "MediaTooLargeError";
  }
}

/**
 * Returns null when the operator cancels — cancel is a choice, not an error.
 * Throws on denied permission and on oversize, BEFORE any upload: the server
 * would reject both anyway, and a local refusal names the actual problem
 * instead of a 413.
 */
export async function pickImage(
  picker: ImagePickerLike,
): Promise<AdminPickedImage | null> {
  const permission = await picker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) throw new MediaPermissionDeniedError();

  const result = await picker.launchImageLibraryAsync({
    mediaTypes: "images",
    // Full quality: brand logos and quest banners are display assets — a
    // recompressed logo is visibly worse on every customer screen.
    quality: 1,
    allowsEditing: false,
  });
  if (result.canceled || !result.assets?.[0]) return null;

  const asset = result.assets[0];
  if (typeof asset.fileSize === "number" && asset.fileSize > MAX_MEDIA_BYTES) {
    throw new MediaTooLargeError(asset.fileSize);
  }

  return {
    uri: asset.uri,
    name: asset.fileName?.trim() || "upload.jpg",
    type: asset.mimeType?.trim() || "image/jpeg",
  };
}
