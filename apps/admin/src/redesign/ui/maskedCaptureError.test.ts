/**
 * Why a masked screenshot could not be made (#5710 E4), in the admin's words.
 * The panel shows `captureFailureWords`, so a browser's own message (which can
 * name a path or a driver) never reaches the screen.
 */
import { describe, expect, it } from "vitest";

import {
  CaptureError,
  captureFailureWords,
  type CaptureFailure,
} from "./maskedCaptureError";

const CODES: CaptureFailure[] = [
  "unsupported",
  "pageTooLarge",
  "pictureTooLarge",
  "maskFailed",
  "failed",
];

describe("CaptureError", () => {
  it("carries its code and plain words, and every one says the report can go without it", () => {
    for (const code of CODES) {
      const error = new CaptureError(code);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe("CaptureError");
      expect(error.code).toBe(code);
      expect(error.message).toMatch(/without (a screenshot|it)\.$/);
    }
  });

  it("says a check for personal data failed, never which value it found", () => {
    expect(new CaptureError("maskFailed").message).toBe(
      "The screenshot could not be checked for personal data, so it was not kept. Send the report without it.",
    );
  });
});

describe("captureFailureWords", () => {
  it("shows a capture error's own words, and the plain fallback for anything else", () => {
    expect(captureFailureWords(new CaptureError("pageTooLarge"))).toBe(
      new CaptureError("pageTooLarge").message,
    );
    const fallback = new CaptureError("failed").message;
    for (const other of [
      new Error(
        "SecurityError: tainted canvas at C:\\Users\\somchai\\shot.png",
      ),
      new TypeError("canvas.toBlob is not a function"),
      "a string",
      undefined,
    ]) {
      expect(captureFailureWords(other)).toBe(fallback);
    }
  });
});
