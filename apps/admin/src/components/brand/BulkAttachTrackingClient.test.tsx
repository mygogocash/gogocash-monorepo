// @vitest-environment happy-dom
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  BulkAttachTrackingPreviewResponse,
  BulkAttachTrackingPreviewRow,
} from "@/lib/api";

const mocks = vi.hoisted(() => ({
  previewBulkAttachTracking: vi.fn(),
  commitBulkAttachTracking: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    previewBulkAttachTracking: mocks.previewBulkAttachTracking,
    commitBulkAttachTracking: mocks.commitBulkAttachTracking,
  },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "super_admin" }),
}));
vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: () => null,
}));
vi.mock("@/components/offer/OffersManagementTabs", () => ({
  default: () => null,
}));
vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

import BulkAttachTrackingClient from "./BulkAttachTrackingClient";

/*
 * #5466 (review round 2 of #5445): with PROGRAM_MANUAL_FEE_ENABLED=1 a Manual
 * program's rate row carries `member_rate_kept: true` and no member rate: the
 * import writes the partner rate only and keeps the rate the admin typed. The
 * screen said "store undefined%" for it.
 */

function rateRow(
  rowIndex: number,
  brandName: string,
  extra: Partial<BulkAttachTrackingPreviewRow>,
): BulkAttachTrackingPreviewRow {
  return {
    row_index: rowIndex,
    brand_name: brandName,
    campaign_id: 7000 + rowIndex,
    tracking_link: "",
    status: "commission-update",
    brand_id: `brand-${rowIndex}`,
    existing_integration_id: `integration-${rowIndex}`,
    will_attach_tracking: false,
    will_update_slug: false,
    will_update_commission: true,
    commission_type: "percent",
    proposed_commissions: [{ Commission: "7%" }],
    fee_percent: 30,
    ...extra,
  };
}

/** One Auto program (member rate after the fee) and one Manual one (kept). */
const PREVIEW: BulkAttachTrackingPreviewResponse = {
  matched: [],
  unmatched: [],
  already_has_link: [],
  commission_update: [
    rateRow(0, "Sephora TH", { proposed_commission_store: 4.9 }),
    rateRow(1, "Lush TH", { member_rate_kept: true }),
  ],
  invalid: [],
  slug_blocked_visible: [],
  slug_conflict: [],
  summary: {
    total: 2,
    matched: 0,
    unmatched: 0,
    already_has_link: 0,
    commission_update: 2,
    invalid: 0,
    slug_blocked_visible: 0,
    slug_conflict: 0,
    slug_updates: 0,
  },
};

const CSV = [
  "brand_name,campaign_id,commission_type,default_rate",
  "Sephora TH,7000,percent,7",
  "Lush TH,7001,percent,7",
].join("\n");

/** The Commission cell of a brand's row. */
function commissionCell(brandName: string): string {
  const row = screen.getByText(brandName).closest("tr");
  expect(row).toBeTruthy();
  return within(row as HTMLElement).getAllByRole("cell")[2]?.textContent ?? "";
}

describe("BulkAttachTrackingClient > a Manual program's kept member rate (#5466)", () => {
  beforeEach(() => {
    mocks.previewBulkAttachTracking.mockReset().mockResolvedValue(PREVIEW);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("given a dry run with one Auto row and one kept row > then the kept row says the member rate is kept, never undefined", async () => {
    const { container } = render(<BulkAttachTrackingClient />);

    const file = new File([CSV], "rates.csv", { type: "text/csv" });
    await userEvent.upload(screen.getByLabelText("CSV file"), file);
    await waitFor(() =>
      expect(screen.getByText("2 parseable data row(s) ready.")).toBeTruthy(),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Dry-run preview" }),
    );

    await waitFor(() => expect(screen.getByText("Lush TH")).toBeTruthy());
    expect(commissionCell("Lush TH")).toBe(
      "percent → member rate kept (Manual)",
    );
    expect(commissionCell("Sephora TH")).toBe("percent → store 4.9% (−30%)");
    expect(container.textContent).not.toContain("undefined");
  });
});
