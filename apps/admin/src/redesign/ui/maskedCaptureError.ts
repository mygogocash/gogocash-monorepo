/**
 * Why a masked screenshot could not be made (#5710 E4), in the words the admin
 * reads. One class, so the panel branches on `code` and shows `message`, and
 * never shows a browser's own wording: a failed capture is the admin's to
 * understand and to route around (the report goes without a screenshot).
 */
export type CaptureFailure =
  "unsupported" | "pageTooLarge" | "pictureTooLarge" | "maskFailed" | "failed";

const WORDS: Record<CaptureFailure, string> = {
  unsupported:
    "This browser cannot capture the page. Send the report without a screenshot.",
  pageTooLarge:
    "This page is too large to capture. Scroll to the part you want and try again, or send the report without a screenshot.",
  pictureTooLarge:
    "The screenshot is too large to send, even scaled down. Send the report without it.",
  maskFailed:
    "The screenshot could not be checked for personal data, so it was not kept. Send the report without it.",
  failed:
    "The screenshot could not be captured. Try again, or send the report without it.",
};

export class CaptureError extends Error {
  readonly code: CaptureFailure;

  constructor(code: CaptureFailure) {
    super(WORDS[code]);
    this.name = "CaptureError";
    this.code = code;
  }
}

/** The words for any failure: a capture error's own, else the plain fallback, never a browser's message. */
export function captureFailureWords(error: unknown): string {
  return error instanceof CaptureError ? error.message : WORDS.failed;
}
