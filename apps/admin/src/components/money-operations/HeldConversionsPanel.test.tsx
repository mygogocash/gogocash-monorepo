// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listHeldConversions: vi.fn(),
  previewHeldConversion: vi.fn(),
  decideHeldConversion: vi.fn(),
}));

vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  ...api,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => permission === "conversion:manage",
    isHq: true,
  }),
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import HeldConversionsPanel from "./HeldConversionsPanel";

const row = {
  conversion_id: "4242",
  offer_id: 10,
  offer_name: "Lazada",
  member_ref: "...abcdef",
  market: "TH",
  payout: "12.3456",
  currency: "THB",
  held_since: null,
  evidence: "no_deeplink" as const,
  open_hold: true,
  flag_reason: "unmatched_attribution",
  original_conversion_status: "approved",
  release: { possible: true, restores_to: "approved", refusal: null },
  release_refused_reason: null,
  kept: null,
};

/** #2889 — the Held screen: evidence visible, nothing moves without preview + confirm. */
describe("HeldConversionsPanel", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  function renderPanel() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={client}>
        <HeldConversionsPanel />
      </QueryClientProvider>,
    );
  }

  it("lists held conversions with their evidence, hold reason and exact payout", async () => {
    api.listHeldConversions.mockResolvedValue({
      rows: [row],
      total: 1,
      truncated: false,
      evidence: {},
      payout_by_currency: { THB: "12.3456" },
    });
    renderPanel();
    expect(await screen.findByText("No recorded click")).toBeTruthy();
    expect(screen.getByText("No matching Shop Now click")).toBeTruthy();
    expect(screen.getByText(/payout THB 12.3456/)).toBeTruthy();
  });

  it("releases only after a preview, a reason and the review tick", async () => {
    api.listHeldConversions.mockResolvedValue({
      rows: [row],
      total: 1,
      truncated: false,
      evidence: {},
      payout_by_currency: { THB: "12.3456" },
    });
    api.previewHeldConversion.mockResolvedValue({
      preview_token: "preview-token-000000000001",
      summary: {
        ...row,
        keep: { possible: true, effect: "Stays held and unpaid." },
      },
    });
    api.decideHeldConversion.mockResolvedValue({
      operation_status: "completed",
      replayed: false,
      released: true,
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    expect(api.previewHeldConversion).toHaveBeenCalledWith("4242");
    fireEvent.click(await screen.findByLabelText("Release"));
    const confirm = screen.getByRole("button", { name: /^Release → Approved/ });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: "Matched the order in the partner export" },
    });
    fireEvent.click(screen.getByLabelText(/I reviewed the preview/));
    fireEvent.click(confirm);

    await waitFor(() => expect(api.decideHeldConversion).toHaveBeenCalled());
    expect(api.decideHeldConversion).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: "4242",
        decision: "release",
        confirm: true,
        preview_token: "preview-token-000000000001",
        reason: "Matched the order in the partner export",
      }),
    );
  });
});
