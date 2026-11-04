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
    expect(formSource).toMatch(/apiClient\.updateFee\(body\)/);
  });

  it("builds the request body through feeSaveBody, which keeps the fields only when the loaded fee had them", () => {
    expect(formSource).toMatch(
      /const body = feeSaveBody\(payload, processingDaysKnown\);/,
    );
  });

  it("imports withdrawProcessingDaysError from the shared module and calls it", () => {
    expect(formSource).toMatch(
      /import\s*\{[^}]*\bwithdrawProcessingDaysError\b[^}]*\}\s*from\s*"\.\/withdrawProcessingDays";/,
    );
    expect(formSource).toMatch(
      /withdrawProcessingDaysError\(\s*forms\.withdraw_processing_days_min/,
    );
  });

  it("runs the range check only when the loaded fee had both fields", () => {
    expect(formSource).toMatch(
      /if \(processingDaysKnown\) \{\s*const processingDaysError = withdrawProcessingDaysError\(/,
    );
  });

  it("returns before the save when the range check refuses", () => {
    expect(formSource).toMatch(
      /if \(processingDaysError\) \{\s*toast\.error\(processingDaysError\);\s*return;/,
    );
    const guard = formSource.search(/if \(processingDaysError\) \{/);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(formSource.indexOf("apiClient.updateFee("));
  });

  it("shows the inputs only when the loaded fee had both fields", () => {
    expect(formSource).toMatch(/\{processingDaysKnown \? \(/);
  });

  it("remembers at hydration whether the loaded fee had both fields", () => {
    expect(formSource).toMatch(
      /setProcessingDaysKnown\(hasProcessingDays\(res\)\);/,
    );
  });
});
