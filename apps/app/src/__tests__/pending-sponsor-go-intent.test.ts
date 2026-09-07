import { describe, expect, it, beforeEach } from "vitest";

import {
  consumePendingSponsorGoIntent,
  peekPendingSponsorGoIntent,
  resetPendingSponsorGoIntentForTests,
  setPendingSponsorGoIntent,
} from "@mobile/auth/pendingSponsorGoIntent";

describe("pendingSponsorGoIntent", () => {
  beforeEach(() => {
    resetPendingSponsorGoIntentForTests();
  });

  it("stores and peeks a sponsor code", () => {
    setPendingSponsorGoIntent("abc123");
    expect(peekPendingSponsorGoIntent()).toBe("abc123");
  });

  it("consumes once for matching code", () => {
    setPendingSponsorGoIntent("abc123");
    expect(consumePendingSponsorGoIntent("abc123")).toBe(true);
    expect(consumePendingSponsorGoIntent("abc123")).toBe(false);
    expect(peekPendingSponsorGoIntent()).toBeNull();
  });

  it("refuses consume for a different code", () => {
    setPendingSponsorGoIntent("abc123");
    expect(consumePendingSponsorGoIntent("other")).toBe(false);
    expect(peekPendingSponsorGoIntent()).toBe("abc123");
  });
});
