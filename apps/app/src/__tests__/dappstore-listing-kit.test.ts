import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The Solana dApp Store listing kit (#2998) carries its own dependency-free
// node:test: image sizes, copy limits, URLs, and no crypto or payout claims in
// public text or file names. Running it here puts it behind the app gate (CI
// app job and pre-push), which already runs on every apps/app/** change, the
// same way the Play and App Store declaration tests guard store/play and
// store/ios.
const listingTest = resolve(__dirname, "../../store/dappstore/listing.test.mjs");

describe("Solana dApp Store listing kit", () => {
  it("passes its node:test checks", () => {
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", listingTest], {
      encoding: "utf8",
      env,
    });
    expect(run.error).toBeUndefined();
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(run.stdout).toMatch(/^# fail 0$/m);
  });
});
