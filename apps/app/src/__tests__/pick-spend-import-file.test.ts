import { afterEach, describe, expect, it, vi } from "vitest";

import { pickSpendImportFile } from "@mobile/spend/pickSpendImportFile";

describe("pickSpendImportFile", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("returns canceled when the native picker dismisses", async () => {
    const picked = await pickSpendImportFile();
    expect(picked).toEqual({ ok: false, reason: "canceled" });
  });
});
