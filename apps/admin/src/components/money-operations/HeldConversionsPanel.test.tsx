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

import toast from "react-hot-toast";

import HeldConversionsPanel from "./HeldConversionsPanel";

const row = {
  conversion_id: "4242",
  offer_id: 10,
  offer_name: "Lazada",
  member_ref: "...abcdef",
  market: "TH",
  payout: "12.3456",
  currency: "THB",
  flag_reason: "unmatched_attribution",
  awaiting_fx: false,
  held_since: null,
  evidence: "no_deeplink",
  open_hold: true,
  original_conversion_status: "approved",
  release: { possible: true, restores_to: "approved", refusal: null },
  release_refused_reason: null,
  kept: null,
};

const KEPT_NOTE = "Asked the partner for the order export";

/** The list and a preview for one kept row, as the API answers since founder option B (#5218 round 3). */
function mockKeptRow(kept: Record<string, unknown>) {
  api.listHeldConversions.mockResolvedValue({
    rows: [kept],
    total: 1,
    truncated: false,
    evidence: {},
    by_reason: { unmatched_attribution: 1 },
    payout_by_currency: { THB: "12.3456" },
  });
  api.previewHeldConversion.mockResolvedValue({
    preview_token: "preview-token-000000000001",
    summary: {
      ...kept,
      keep: {
        possible: true,
        effect:
          "Changes the note only. The hold, its status and the money stay as they are.",
        refusal: null,
        note_only: true,
        current_note: KEPT_NOTE,
      },
    },
  });
}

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

  it("lists held conversions with their evidence and exact payout", async () => {
    api.listHeldConversions.mockResolvedValue({
      rows: [row],
      total: 1,
      truncated: false,
      evidence: {},
      by_reason: { unmatched_attribution: 1 },
      payout_by_currency: { THB: "12.3456" },
    });
    renderPanel();
    expect(await screen.findByText("No recorded click")).toBeTruthy();
    expect(screen.getByText(/payout THB 12.3456/)).toBeTruthy();
  });

  it("names each hold reason, the SEC-9 holds included", async () => {
    api.listHeldConversions.mockResolvedValue({
      rows: [
        row,
        { ...row, conversion_id: "4243", flag_reason: "predates_mint" },
        {
          ...row,
          conversion_id: "4244",
          flag_reason: "unconfirmed_first_approval",
        },
      ],
      total: 3,
      truncated: false,
      evidence: {},
      by_reason: {
        unmatched_attribution: 1,
        predates_mint: 1,
        unconfirmed_first_approval: 1,
      },
      payout_by_currency: { THB: "37.0368" },
    });
    renderPanel();
    expect(
      await screen.findByRole("cell", {
        name: "Order dated before the member's first link",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("cell", {
        name: "Approved on first sight, not yet confirmed",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("cell", { name: "No recorded click for the member" }),
    ).toBeTruthy();
  });

  it("never offers Release on a row waiting for an exchange rate", async () => {
    const waiting = {
      ...row,
      awaiting_fx: true,
      release: { possible: false, restores_to: null, refusal: "fx_pending" },
    };
    api.listHeldConversions.mockResolvedValue({
      rows: [waiting],
      total: 1,
      truncated: false,
      evidence: {},
      by_reason: { unmatched_attribution: 1 },
      payout_by_currency: { THB: "12.3456" },
    });
    api.previewHeldConversion.mockResolvedValue({
      preview_token: "preview-token-000000000001",
      summary: {
        ...waiting,
        keep: { possible: true, effect: "Stays held and unpaid." },
      },
    });
    renderPanel();

    expect(
      await screen.findByText("Cannot release: Waiting for an exchange rate"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    const release = await screen.findByLabelText("Release");
    expect(release).toBeDisabled();
    expect(
      screen.getByText("Not possible: Waiting for an exchange rate"),
    ).toBeTruthy();
    expect(api.decideHeldConversion).not.toHaveBeenCalled();
  });

  it("never offers Release on a row that failed the integrity check", async () => {
    const forged = {
      ...row,
      release: {
        possible: false,
        restores_to: null,
        refusal: "integrity_hold",
      },
    };
    api.listHeldConversions.mockResolvedValue({
      rows: [forged],
      total: 1,
      truncated: false,
      evidence: {},
      by_reason: { unmatched_attribution: 1 },
      payout_by_currency: { THB: "12.3456" },
    });
    renderPanel();

    expect(
      await screen.findByText("Cannot release: Failed the integrity check"),
    ).toBeTruthy();
    expect(screen.queryByText(/integrity_hold/)).toBeNull();
    expect(api.decideHeldConversion).not.toHaveBeenCalled();
  });

  it("never offers Release, and never shows the raw code, when the programme does not allow cashback (#3118)", async () => {
    const held = {
      ...row,
      release: {
        possible: false,
        restores_to: null,
        refusal: "programme_hold",
      },
    };
    api.listHeldConversions.mockResolvedValue({
      rows: [held],
      total: 1,
      truncated: false,
      evidence: {},
      by_reason: { unmatched_attribution: 1 },
      payout_by_currency: { THB: "12.3456" },
    });
    api.previewHeldConversion.mockResolvedValue({
      preview_token: "preview-token-000000000001",
      summary: {
        ...held,
        keep: { possible: true, effect: "Stays held and unpaid." },
      },
    });
    renderPanel();

    expect(
      await screen.findByText(
        "Cannot release: Partner does not allow cashback",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/programme_hold/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    const release = await screen.findByLabelText("Release");
    expect(release).toBeDisabled();
    expect(
      screen.getByText("Not possible: Partner does not allow cashback"),
    ).toBeTruthy();
    expect(screen.queryByText(/programme_hold/)).toBeNull();
    expect(api.decideHeldConversion).not.toHaveBeenCalled();
  });

  /*
   * #5185 (founder decision, 7 Nov 2026): the server's preview could not read
   * the click proof, so Release stays off until a re-read works, and Keep
   * stays available. The classic panel says so in the founder's words, with
   * a Try again that previews again.
   */
  describe("Release waits for a click-proof re-read (#5185, founder decision 7 Nov 2026)", () => {
    const UNREAD = "Click proof could not be read. Try again before releasing";
    const unreadSummary = {
      ...row,
      release: {
        possible: false,
        restores_to: null,
        refusal: "click_proof_unread",
      },
      keep: { possible: true, effect: "Stays held and unpaid." },
    };
    const readSummary = {
      ...row,
      keep: { possible: true, effect: "Stays held and unpaid." },
    };

    function listOne() {
      api.listHeldConversions.mockResolvedValue({
        rows: [row],
        total: 1,
        truncated: false,
        evidence: {},
        by_reason: { unmatched_attribution: 1 },
        payout_by_currency: { THB: "12.3456" },
      });
    }

    it("Release is off with the founder's words and Keep stays on; Try again previews again, and Release opens once the re-read works", async () => {
      listOne();
      api.previewHeldConversion
        .mockResolvedValueOnce({
          preview_token: "preview-token-000000000001",
          summary: unreadSummary,
        })
        .mockResolvedValueOnce({
          preview_token: "preview-token-000000000002",
          summary: readSummary,
        });
      renderPanel();

      fireEvent.click(await screen.findByRole("button", { name: "Review" }));
      expect(await screen.findByLabelText("Release")).toBeDisabled();
      expect(screen.getByLabelText("Keep on hold")).toBeEnabled();
      expect(screen.getByLabelText("Keep on hold")).toBeChecked();
      expect(screen.getByText(`Not possible: ${UNREAD}`)).toBeTruthy();
      expect(screen.queryByText(/click_proof_unread/)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() =>
        expect(api.previewHeldConversion).toHaveBeenCalledTimes(2),
      );
      expect(api.previewHeldConversion).toHaveBeenLastCalledWith("4242");
      await waitFor(() =>
        expect(screen.getByLabelText("Release")).toBeEnabled(),
      );
      expect(screen.queryByText(`Not possible: ${UNREAD}`)).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(api.decideHeldConversion).not.toHaveBeenCalled();
    });

    it("a Release the server refuses as click_proof_unread says so in words, never the raw code", async () => {
      listOne();
      api.previewHeldConversion.mockResolvedValue({
        preview_token: "preview-token-000000000001",
        summary: readSummary,
      });
      api.decideHeldConversion.mockResolvedValue({
        operation_status: "refused",
        replayed: false,
        released: false,
        reason: "click_proof_unread",
      });
      renderPanel();

      fireEvent.click(await screen.findByRole("button", { name: "Review" }));
      fireEvent.click(await screen.findByLabelText("Release"));
      fireEvent.change(screen.getByLabelText(/Reason/), {
        target: { value: "Matched the order in the partner export" },
      });
      fireEvent.click(screen.getByLabelText(/I reviewed the preview/));
      fireEvent.click(
        screen.getByRole("button", { name: /^Release → Approved/ }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(`Not applied: ${UNREAD}`),
      );
      expect(toast.success).not.toHaveBeenCalled();
    });
  });

  it("says a refused programme-hold apply was not applied, never the raw code (#3118)", async () => {
    api.listHeldConversions.mockResolvedValue({
      rows: [row],
      total: 1,
      truncated: false,
      evidence: {},
      by_reason: { unmatched_attribution: 1 },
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
      operation_status: "refused",
      replayed: false,
      released: false,
      reason: "programme_hold",
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByLabelText("Release"));
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: "Matched the order in the partner export" },
    });
    fireEvent.click(screen.getByLabelText(/I reviewed the preview/));
    fireEvent.click(
      screen.getByRole("button", { name: /^Release → Approved/ }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Not applied: Partner does not allow cashback",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalledWith(
      expect.stringMatching(/programme_hold/),
    );
  });

  it("a row already kept: Keep becomes Update note, nothing is preselected, and Release is only the admin's pick (#5218 r2 L5, round 3 option B)", async () => {
    const kept = {
      ...row,
      kept: {
        at: "2026-10-30T04:10:00.000Z",
        by: "ploy.k",
        note: KEPT_NOTE,
      },
    };
    mockKeptRow(kept);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    const update = await screen.findByLabelText("Update note");
    expect(update).toBeEnabled();
    expect(update).not.toBeChecked();
    expect(screen.queryByLabelText("Keep on hold")).toBeNull();
    const release = screen.getByLabelText("Release");
    expect(release).not.toBeChecked();
    expect(screen.getByText(KEPT_NOTE)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose a decision" }),
    ).toBeDisabled();
    fireEvent.click(release);
    expect(release).toBeChecked();
    expect(
      screen.getByRole("button", { name: /^Release → Approved/ }),
    ).toBeInTheDocument();
  });

  it("Update note goes on only for a different note, and says the note was updated (#5218 round 3, option B)", async () => {
    const kept = {
      ...row,
      kept: {
        at: "2026-10-30T04:10:00.000Z",
        by: "ploy.k",
        note: KEPT_NOTE,
      },
    };
    mockKeptRow(kept);
    api.decideHeldConversion.mockResolvedValue({
      operation_status: "completed",
      replayed: false,
      kept: true,
      note_updated: true,
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByLabelText("Update note"));
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: `  ${KEPT_NOTE}  ` },
    });
    fireEvent.click(screen.getByLabelText(/I reviewed the preview/));
    const button = screen.getByRole("button", { name: "Update note" });
    expect(button).toBeDisabled();
    expect(
      screen.getByText("Type a note that differs from the current one."),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: "Partner called back, the export arrives Monday" },
    });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Note updated. The hold and the money did not change. The change is in the activity log.",
      ),
    );
    expect(api.decideHeldConversion).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_id: "4242",
        decision: "keep",
        reason: "Partner called back, the export arrives Monday",
      }),
    );
  });

  it("changing the decision starts the confirm again: the note typed for Update note never goes out with a Release (#5218 round 3)", async () => {
    const kept = {
      ...row,
      kept: {
        at: "2026-10-30T04:10:00.000Z",
        by: "ploy.k",
        note: KEPT_NOTE,
      },
    };
    mockKeptRow(kept);
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    fireEvent.click(await screen.findByLabelText("Update note"));
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: "Partner called back, the export arrives Monday" },
    });
    fireEvent.click(screen.getByLabelText(/I reviewed the preview/));
    fireEvent.click(screen.getByLabelText("Release"));
    expect(screen.getByLabelText(/Reason/)).toHaveValue("");
    expect(screen.getByLabelText(/I reviewed the preview/)).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: /^Release → Approved/ }),
    ).toBeDisabled();
  });

  it.each([
    [
      "kept_since_preview",
      "Not applied: Another admin kept it after you opened it. Open it again",
    ],
    [
      "note_changed",
      "Not applied: The note changed after you opened it. Open it again",
    ],
  ])(
    "a Keep refused as %s says why in words (#5218 round 3 delta, Low 2)",
    async (code, words) => {
      api.listHeldConversions.mockResolvedValue({
        rows: [row],
        total: 1,
        truncated: false,
        evidence: {},
        by_reason: { unmatched_attribution: 1 },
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
        operation_status: "refused",
        replayed: false,
        kept: false,
        reason: code,
      });
      renderPanel();

      fireEvent.click(await screen.findByRole("button", { name: "Review" }));
      await screen.findByLabelText("Keep on hold");
      fireEvent.change(screen.getByLabelText(/Reason/), {
        target: { value: "Matched the order in the partner export" },
      });
      fireEvent.click(screen.getByLabelText(/I reviewed the preview/));
      fireEvent.click(screen.getByRole("button", { name: "Keep on hold" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(words));
    },
  );

  it("says a refused repeat Keep was not applied in words, never the raw code (#5218)", async () => {
    api.listHeldConversions.mockResolvedValue({
      rows: [row],
      total: 1,
      truncated: false,
      evidence: {},
      by_reason: { unmatched_attribution: 1 },
      payout_by_currency: { THB: "12.3456" },
    });
    api.previewHeldConversion.mockResolvedValue({
      preview_token: "preview-token-000000000001",
      summary: {
        ...row,
        keep: { possible: true, effect: "Stays held and unpaid." },
      },
    });
    // Another admin kept it after this preview.
    api.decideHeldConversion.mockResolvedValue({
      operation_status: "refused",
      replayed: false,
      kept: false,
      reason: "already_kept",
    });
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Review" }));
    await screen.findByLabelText("Keep on hold");
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: "Matched the order in the partner export" },
    });
    fireEvent.click(screen.getByLabelText(/I reviewed the preview/));
    fireEvent.click(screen.getByRole("button", { name: "Keep on hold" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Not applied: The note is the same as the one already saved",
      ),
    );
    expect(toast.error).not.toHaveBeenCalledWith(
      expect.stringMatching(/already_kept/),
    );
  });

  it("releases only after a preview, a reason and the review tick", async () => {
    api.listHeldConversions.mockResolvedValue({
      rows: [row],
      total: 1,
      truncated: false,
      evidence: {},
      by_reason: { unmatched_attribution: 1 },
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
