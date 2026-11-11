import { afterEach, describe, expect, it, vi } from "vitest";

import { isMaskedCaptureEnabled } from "./maskedCaptureFlag";

describe("isMaskedCaptureEnabled", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is on only for the literal 1", () => {
    expect(isMaskedCaptureEnabled("1")).toBe(true);
    for (const value of [undefined, "", "0", "true", "yes", "on", " 1", "1 "]) {
      expect(isMaskedCaptureEnabled(value)).toBe(false);
    }
  });

  it("reads NEXT_PUBLIC_ENABLE_MASKED_CAPTURE, and is off while it is unset", () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_MASKED_CAPTURE", "");
    expect(isMaskedCaptureEnabled()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_ENABLE_MASKED_CAPTURE", "1");
    expect(isMaskedCaptureEnabled()).toBe(true);
  });
});
