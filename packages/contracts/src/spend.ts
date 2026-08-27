/**
 * GoGoSpend diary contracts. The cashback wallet is a different ledger —
 * spend writes never touch withdraw collections.
 *
 * Upload bytes live on the import-job document until the worker parses them.
 * Mongo's 16 MiB BSON cap means the file must stay well under that (no R2:
 * "private" objects still return public URLs).
 */

export const SPEND_CSV_MIME = [
  "text/csv",
  "application/vnd.ms-excel",
  "text/plain",
] as const;
export type SpendCsvMime = (typeof SPEND_CSV_MIME)[number];

export const SPEND_XLSX_MIME = [
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
] as const;

export const SPEND_SLIP_MIME = [
  "image/jpeg",
  "image/png",
  "image/heic",
  "image/webp",
] as const;

/** 12 MiB — under Mongo 16 MiB BSON so the queued job can hold the payload. */
export const SPEND_MAX_UPLOAD_BYTES = 12 * 1024 * 1024;

export const SPEND_MAPPERS = [
  "spendee",
  "meowjot",
  "moneylover",
  "slip_qr",
  "slip_ocr",
  "saltedge",
] as const;
export type SpendMapperId = (typeof SPEND_MAPPERS)[number];

export const SPEND_TX_TYPES = ["expense", "income", "transfer"] as const;
export type SpendTxType = (typeof SPEND_TX_TYPES)[number];

export const SPEND_TX_SOURCES = [
  "manual",
  "spendee",
  "meowjot",
  "moneylover",
  "slip_qr",
  "slip_ocr",
  "saltedge",
  "autolog",
] as const;
export type SpendTxSource = (typeof SPEND_TX_SOURCES)[number];

export const SPEND_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
] as const;
export type SpendJobStatus = (typeof SPEND_JOB_STATUSES)[number];

export const SPEND_PARSE_ERROR_CODES = [
  "UNKNOWN_MAPPER",
  "GOLDEN_SUM_MISMATCH",
  "EMPTY",
  "TOO_LARGE",
  "BAD_DATE",
  "BAD_AMOUNT",
  "SLIP_NO_QR",
  "SLIP_OCR_EMPTY",
  "XLS_UNREADABLE",
] as const;
export type SpendParseErrorCode = (typeof SPEND_PARSE_ERROR_CODES)[number];

export const SPEND_JOB_ERROR_CODES = [
  ...SPEND_PARSE_ERROR_CODES,
  "NOT_ALLOWLISTED",
  "IN_FLIGHT",
  "ACCOUNT_DELETED",
  "CRON_DISABLED",
  "PERSIST_FAILED",
  "BANK_LINK_UNAVAILABLE",
] as const;
export type SpendJobErrorCode = (typeof SPEND_JOB_ERROR_CODES)[number];
