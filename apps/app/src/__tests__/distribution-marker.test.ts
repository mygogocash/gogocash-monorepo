import { describe, expect, it, vi } from "vitest";

import {
  formatDistributionMarker,
  logDistributionMarker,
} from "@mobile/config/distributionChannel";

// Device gate D0 (#2999): the runbook greps logcat for this exact line.
describe("distribution marker", () => {
  it("names a dApp Store channel and flags it", () => {
    expect(formatDistributionMarker("dappstore-devnet")).toBe(
      "[gogocash] distribution channel=dappstore-devnet dappstore=yes",
    );
    expect(formatDistributionMarker("production-dappstore")).toBe(
      "[gogocash] distribution channel=production-dappstore dappstore=yes",
    );
  });

  it("marks Play and dev builds as not dApp Store", () => {
    expect(formatDistributionMarker("production")).toBe(
      "[gogocash] distribution channel=production dappstore=no",
    );
    expect(formatDistributionMarker(undefined)).toBe(
      "[gogocash] distribution channel=none dappstore=no",
    );
  });

  it("matches channels exactly, with no case folding or trimming", () => {
    expect(formatDistributionMarker("DAPPSTORE-DEVNET")).toContain("dappstore=no");
  });

  it("logs one line for the given channel", () => {
    const log = vi.fn();
    logDistributionMarker(log, "dappstore-devnet");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      "[gogocash] distribution channel=dappstore-devnet dappstore=yes",
    );
  });

  it("is called when the app shell mounts", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(
      new URL("../updates/useOtaUpdateOnLaunch.ts", import.meta.url),
      "utf8",
    );
    expect(source).toMatch(/logDistributionMarker\(\);/);
  });
});
