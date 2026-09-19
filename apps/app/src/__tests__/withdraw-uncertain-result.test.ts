import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * UX-14-AC04 — accept-then-timeout: when the request may have reached the
 * server, the screen must say "uncertain — check before retrying", never a
 * flat failure. Retry reuses the effect-bound idempotency key, so the copy
 * can promise no double charge honestly.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const screen = () =>
  fs.readFileSync(
    path.join(root, "screens/CustomerMoneyActionScreen.tsx"),
    "utf8",
  );

describe("withdrawal uncertain result (UX-14-AC04)", () => {
  it("distinguishes network/timeout failures from refusals", () => {
    const source = screen();
    expect(source).toContain("WITHDRAW_CLIENT_FAILURE_REASON.NETWORK");
    expect(source).toContain("withdrawUncertainCopy");
  });

  it("announces the uncertain state through the catalog", () => {
    const source = screen();
    expect(source).toContain(
      '"Connection interrupted. Your withdrawal may have been received — check your wallet before trying again."',
    );
    // The ternary selects the copy, tc() wraps the selection.
    expect(source).toMatch(/\?\s*withdrawUncertainCopy\s*:/);
    expect(source).toMatch(/setErrors\(\[\s*tc\(/);
  });
});
