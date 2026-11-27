/**
 * GoGoSpend diary contracts. The cashback wallet is a different ledger —
 * spend writes never touch withdraw collections.
 *
 * #6834 step 2: the GoGoSpend routes are gone. What is left are the enums the
 * stored Spend schemas still declare (`apps/api/src/spend-data/schemas`):
 * the collections stay until the founder decides what happens to the data,
 * and their schemas must not change, so these values must not change either.
 */

export const SPEND_MAPPERS = [
  "spendee",
  "meowjot",
  "moneylover",
  "slip_qr",
  "slip_ocr",
  "saltedge",
] as const;

export const SPEND_TX_TYPES = ["expense", "income", "transfer"] as const;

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

export const SPEND_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
] as const;

/** The import parser's failures, kept only as part of the job error codes. */
const SPEND_PARSE_ERROR_CODES = [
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

export const SPEND_JOB_ERROR_CODES = [
  ...SPEND_PARSE_ERROR_CODES,
  "NOT_ALLOWLISTED",
  "IN_FLIGHT",
  "ACCOUNT_DELETED",
  "CRON_DISABLED",
  "PERSIST_FAILED",
  "BANK_LINK_UNAVAILABLE",
  "PARSE_ABORTED",
] as const;
