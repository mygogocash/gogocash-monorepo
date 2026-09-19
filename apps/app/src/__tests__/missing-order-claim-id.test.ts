import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { readMissingOrderClaimId } from "@mobile/account/missingOrderResource";

/**
 * UX-13-AC05 — the acknowledgment must show the actual claim reference.
 * The API returns a CustomerMissionOrderClaim with `id`; the client used to
 * drop the whole response.
 */
describe("readMissingOrderClaimId (UX-13-AC05)", () => {
  it("reads the claim id from the contract shape", () => {
    expect(readMissingOrderClaimId({ id: "64f1…" })).toBe("64f1…");
  });

  it("reads legacy _id spellings", () => {
    expect(readMissingOrderClaimId({ _id: "abc123" })).toBe("abc123");
  });

  it("returns null for anything without a usable id", () => {
    expect(readMissingOrderClaimId(null)).toBeNull();
    expect(readMissingOrderClaimId(undefined)).toBeNull();
    expect(readMissingOrderClaimId({})).toBeNull();
    expect(readMissingOrderClaimId({ id: 42 })).toBeNull();
    expect(readMissingOrderClaimId({ id: "   " })).toBeNull();
    expect(readMissingOrderClaimId("64f1")).toBeNull();
  });
});

describe("claim acknowledgment wiring (UX-13-AC05)", () => {
  it("the success modal renders the returned reference, never an invented one", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const source = fs.readFileSync(
      path.join(root, "screens/CustomerMissingOrdersScreen.tsx"),
      "utf8",
    );
    expect(source).toContain("setSubmittedClaimId(readMissingOrderClaimId(");
    expect(source).toContain("missing-order-claim-reference");
    expect(source).toContain('tc("Reference ID: {id}"');
  });
});
