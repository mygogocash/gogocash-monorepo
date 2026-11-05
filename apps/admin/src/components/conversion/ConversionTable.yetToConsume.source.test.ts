import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(resolve(here, path), "utf8");

/**
 * #5503: the classic conversion View dialog and the classic dashboard's
 * Conversion status list name `yet to consume` as Waiting for the stay.
 */
describe("classic displays name yet to consume in words", () => {
  it("the conversion View dialog", () => {
    expect(read("ConversionTable.tsx")).toContain(
      "conversionStatusWords(viewConversion.conversion_status)",
    );
  });

  it("the dashboard's Conversion status list", () => {
    expect(read("../ecommerce/DashboardInsightDetails.tsx")).toContain(
      "label: conversionStatusWords(status)",
    );
  });
});
