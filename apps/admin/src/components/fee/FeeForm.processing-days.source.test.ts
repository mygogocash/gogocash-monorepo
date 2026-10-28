import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const formSource = readFileSync(resolve(here, "FeeForm.tsx"), "utf8");
const apiTypes = readFileSync(
  resolve(here, "..", "..", "types", "api.ts"),
  "utf8",
);

describe("FeeForm — withdrawal processing time (business days)", () => {
  it("labels From and To and binds both inputs to the form fields through parseNum", () => {
    expect(formSource).toContain("Withdrawal processing time (business days)");
    expect(formSource).toMatch(/<Label[^>]*>From<\/Label>/);
    expect(formSource).toMatch(/<Label[^>]*>To<\/Label>/);
    // Prettier wraps the long call across lines, so allow whitespace inside it.
    expect(formSource).toMatch(
      /value=\{forms\.withdraw_processing_days_min\}[\s\S]*?withdraw_processing_days_min: parseNum\(\s*event\.target\.value,?\s*\)/,
    );
    expect(formSource).toMatch(
      /value=\{forms\.withdraw_processing_days_max\}[\s\S]*?withdraw_processing_days_max: parseNum\(\s*event\.target\.value,?\s*\)/,
    );
  });

  it("starts the form at 3 and 5", () => {
    expect(formSource).toMatch(/withdraw_processing_days_min: 3,/);
    expect(formSource).toMatch(/withdraw_processing_days_max: 5,/);
  });

  it("hydrates both fields from the API response, falling back to 3 and 5", () => {
    expect(formSource).toMatch(
      /withdraw_processing_days_min: res\.withdraw_processing_days_min \?\? 3,/,
    );
    expect(formSource).toMatch(
      /withdraw_processing_days_max: res\.withdraw_processing_days_max \?\? 5,/,
    );
  });

  it("declares both fields in types/api.ts", () => {
    expect(apiTypes).toMatch(/withdraw_processing_days_min\?: number;/);
    expect(apiTypes).toMatch(/withdraw_processing_days_max\?: number;/);
  });

  it("saves the whole form, so both fields ride along in the PATCH body", () => {
    expect(formSource).toMatch(
      /const payload: FeeSettingsForm = \{\s*\.\.\.forms,/,
    );
    expect(formSource).toMatch(/apiClient\.updateFee\(payload\)/);
  });

  it("refuses the same bad values the API refuses, before it sends", () => {
    const messages = [
      "withdrawal processing days need both from and to",
      "withdrawal processing days must be whole numbers",
      "withdrawal processing days from must be between 1 and 30",
      "withdrawal processing days to must be between 2 and 30",
      "withdrawal processing days from cannot be more than to",
    ];
    const sendIndex = formSource.indexOf("apiClient.updateFee(payload)");
    for (const message of messages) {
      expect(formSource).toContain(message);
      expect(formSource.indexOf(message)).toBeLessThan(sendIndex);
    }
  });
});
