import {
  SPEND_CSV_MIME,
  SPEND_MAX_UPLOAD_BYTES,
  SPEND_SLIP_MIME,
  SPEND_XLSX_MIME,
} from "@gogocash/contracts";

const PICKER_TYPES = [
  ...SPEND_CSV_MIME,
  ...SPEND_XLSX_MIME,
  ...SPEND_SLIP_MIME,
] as const;

export type SpendPickedFile =
  | { ok: true; blob: Blob; filename: string }
  | { ok: false; reason: "canceled" | "too_large" | "unavailable" };

export async function pickSpendImportFile(): Promise<SpendPickedFile> {
  return pick([...PICKER_TYPES], "import.csv");
}

/**
 * The add panel's camera. Same picker, narrowed to images so a member reaching
 * for a slip is not offered their spreadsheet exports.
 */
export async function pickSpendSlipPhoto(): Promise<SpendPickedFile> {
  return pick([...SPEND_SLIP_MIME], "slip.jpg");
}

async function pick(
  types: string[],
  fallbackName: string,
): Promise<SpendPickedFile> {
  try {
    const DocumentPicker = await import("expo-document-picker");
    const result = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
      multiple: false,
      type: types,
    });
    if (result.canceled || !result.assets?.[0]) {
      return { ok: false, reason: "canceled" };
    }
    const asset = result.assets[0];
    if (asset.size != null && asset.size > SPEND_MAX_UPLOAD_BYTES) {
      return { ok: false, reason: "too_large" };
    }
    const blob = asset.file
      ? asset.file
      : await (await fetch(asset.uri)).blob();
    if (blob.size > SPEND_MAX_UPLOAD_BYTES) {
      return { ok: false, reason: "too_large" };
    }
    return { ok: true, blob, filename: asset.name || fallbackName };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
