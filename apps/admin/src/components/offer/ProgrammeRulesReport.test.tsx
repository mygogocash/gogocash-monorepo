// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { normaliseProgrammeRulesReport } from "@/lib/api/programmeRulesApi";
import ProgrammeRulesReport from "./ProgrammeRulesReport";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({ default: { get: mocks.get } }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: unknown }) => (
    <a href={href}>{children as never}</a>
  ),
}));

function row(patch: Record<string, unknown>) {
  return {
    offer_id: "o1",
    name: "Lazada TH",
    source: "involve",
    programme_id: "4648",
    countries: ["TH"],
    cashback_allowed: true,
    checked_on: null,
    rules_cashback: "unknown",
    partner_terms_cashback: "prohibited",
    partner_terms_from: "stored_text",
    prohibited_methods: ["cashback"],
    has_rules: false,
    go_live_block: "PROGRAMME_RULES_MISSING",
    terms_changed_since_check: false,
    recheck_due: false,
    prohibits_cashback: true,
    ...patch,
  };
}

const REPORT = {
  generated_at: "2026-10-21T05:00:00.000Z",
  truncated: false,
  counts: {
    live: 2,
    prohibits_cashback: 1,
    no_rules: 1,
    terms_changed: 0,
    recheck_due: 1,
  },
  rows: [
    row({}),
    row({
      offer_id: "o2",
      name: "Agoda",
      programme_id: "9001",
      has_rules: true,
      rules_cashback: "allowed",
      checked_on: "2026-08-01",
      partner_terms_cashback: null,
      partner_terms_from: null,
      prohibits_cashback: false,
      go_live_block: null,
      recheck_due: true,
    }),
  ],
};

function renderReport() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProgrammeRulesReport />
    </QueryClientProvider>,
  );
}

// #3130 slice D: the read-only list of live programmes and their rules.
describe("ProgrammeRulesReport", () => {
  afterEach(() => {
    cleanup();
    mocks.get.mockReset();
  });

  it("lists programmes whose rules or terms prohibit cashback first, with a link to each", async () => {
    mocks.get.mockResolvedValue({ data: REPORT });

    renderReport();

    expect(
      await screen.findByRole("tab", { name: "Prohibit cashback (1)" }),
    ).toBeTruthy();
    expect(mocks.get).toHaveBeenCalledWith("/admin/programme-rules/report");
    const link = screen.getByRole("link", { name: "Lazada TH" });
    expect(link.getAttribute("href")).toBe("/brands/o1");
    expect(screen.getByText("Prohibited (stored text)")).toBeTruthy();
    expect(screen.queryByText("Agoda")).toBeNull();
    expect(
      screen.getByText(/Nothing on this page switches a programme off/),
    ).toBeTruthy();
  });

  it("filters by re-check due", async () => {
    mocks.get.mockResolvedValue({ data: REPORT });
    renderReport();

    fireEvent.click(
      await screen.findByRole("tab", { name: "Re-check due (1)" }),
    );

    expect(screen.getByText("Agoda")).toBeTruthy();
    expect(screen.getByText("Allowed, checked 2026-08-01")).toBeTruthy();
    expect(screen.queryByText("Lazada TH")).toBeNull();
  });

  it("says the report is not available for a mock-mode answer", async () => {
    mocks.get.mockResolvedValue({ data: [] });
    renderReport();
    expect(
      await screen.findByText(
        "Programme rules are not available on this environment.",
      ),
    ).toBeTruthy();
  });
});

describe("normaliseProgrammeRulesReport", () => {
  it("keeps only known values", () => {
    const report = normaliseProgrammeRulesReport({
      ...REPORT,
      rows: [row({ go_live_block: "SOMETHING_ELSE", rules_cashback: "maybe" })],
    });
    expect(report?.rows[0]).toMatchObject({
      go_live_block: null,
      rules_cashback: "unknown",
    });
    expect(normaliseProgrammeRulesReport({ rows: [] })).toBeNull();
  });
});
