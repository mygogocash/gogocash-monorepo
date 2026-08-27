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
  try {
    const DocumentPicker = await import("expo-document-picker");
    const result = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
      multiple: false,
      type: [...PICKER_TYPES],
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
    return { ok: true, blob, filename: asset.name || "import.csv" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
