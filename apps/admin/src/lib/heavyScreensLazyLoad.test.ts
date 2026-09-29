import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Guards the lazy-loading of the admin's heaviest client modules. A static
 * import puts the module in the route's first-load JS; `next/dynamic` moves it
 * to a chunk fetched only when the component renders.
 *
 * - FormOffer (~5.4k lines) renders only once an offer is opened.
 * - recharts renders only below the fold or after data arrives, and never on
 *   the server (`ssr: false`).
 */
const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(resolve(srcDir, rel), "utf8");

const STATIC_FORM_OFFER =
  /^import\s+\w+\s+from\s+["'](?:\.\/|@\/components\/offer\/)FormOffer["'];?$/m;
const STATIC_RECHARTS = /^import[\s\S]*?from\s+["']recharts["'];?$/m;

describe("FormOffer loads on demand", () => {
  it.each([
    "components/offer/OffersTable.tsx",
    "components/offer/BrandDetailRouteClient.tsx",
  ])("%s does not import FormOffer statically", (file) => {
    const source = read(file);
    expect(source).not.toMatch(STATIC_FORM_OFFER);
    expect(source).toMatch(
      /dynamic\(\s*\(\)\s*=>\s*import\(["'](?:\.\/|@\/components\/offer\/)FormOffer["']\)/,
    );
  });
});

describe("recharts loads on demand, client-only", () => {
  it.each([
    [
      "components/customer-inbox/ChannelUsageCard.tsx",
      "./ChannelUsageTrendPlot",
    ],
    ["components/credit-score/UserScoringPanel.tsx", "./ScoreHistoryPlot"],
    ["components/executive/ExecutiveBarChart.tsx", "./ExecutiveBarChartPlot"],
    ["components/executive/ExecutiveLineChart.tsx", "./ExecutiveLineChartPlot"],
  ])("%s loads its plot with dynamic(..., { ssr: false })", (file, plot) => {
    const source = read(file);
    expect(source).not.toMatch(STATIC_RECHARTS);
    const escaped = plot.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    expect(source).toMatch(
      new RegExp(
        `dynamic\\(\\s*\\(\\)\\s*=>\\s*import\\(["']${escaped}["']\\)[\\s\\S]*?ssr:\\s*false`,
      ),
    );
  });
});
