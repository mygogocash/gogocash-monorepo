/** English copy keyed for overlay reverse-lookup. */
export function spendImportUserMessage(errorCode?: string | null): string {
  switch (errorCode) {
    case "TOO_LARGE":
      return "That file is over 12 MB. Split the export into 12-month chunks.";
    case "IN_FLIGHT":
      return "An import is already running. Wait a moment, then try again.";
    case "PERSIST_FAILED":
      return "Import failed on our side. Try the same file again.";
    case "BAD_DATE":
    case "BAD_AMOUNT":
    case "GOLDEN_SUM_MISMATCH":
    case "EMPTY":
      return "That file could not be read. Export again from MeowJot, Spendee, or Money Lover.";
    case "NOT_A_SLIP":
      return "That is not a slip photo. Take a picture of the slip.";
    case "SLIP_NO_QR":
      return "No PromptPay QR on that photo. Try a clearer slip.";
    case "SLIP_OCR_EMPTY":
      return "We could not read an amount from that slip photo. Try a clearer picture.";
    case "XLS_UNREADABLE":
      return "That spreadsheet could not be read. Export XLSX or CSV.";
    case "BANK_LINK_UNAVAILABLE":
      return "Bank Open API is not configured. Upload a CSV instead — we never ask for a bank login.";
    case "UNKNOWN_MAPPER":
    default:
      return "Import failed. Check it is a MeowJot, Spendee, or Money Lover file.";
  }
}

export const SPEND_IMPORT_STILL_RUNNING =
  "Import is still running. Stay here, or come back in a minute.";
