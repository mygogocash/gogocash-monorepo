// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import toast from "react-hot-toast";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ApplyResult,
  ClaimAttachSummary,
  ClaimRef,
  Preview,
  UnclaimedList,
  UnclaimedRow,
} from "@/lib/api/moneyOperationsApi";

const api = vi.hoisted(() => ({
  listUnclaimedConversions: vi.fn(),
  previewClaimAttach: vi.fn(),
  claimAttach: vi.fn(),
}));
const permissions = vi.hoisted(() => ({ can: true, isHq: true }));

vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  ...api,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => permissions.can,
    isHq: permissions.isHq,
  }),
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import UnclaimedOrdersPanel from "./UnclaimedOrdersPanel";

const CONVERSION = "900003516";
const MEMBER_A = "6a1f0c2d9e8b7a6f5e4d3c2b";
const MEMBER_B = "0123456789abcdef01234567";
const NUMBER_A = "220801ABCDEFGH";
const NUMBER_B = "2208017777777";
const PREVIEW_TOKEN = "preview-token-000000000001";

function row(overrides: Partial<UnclaimedRow> = {}): UnclaimedRow {
  return {
    conversion_id: CONVERSION,
    source: "involve",
    offer_id: 10,
    offer_name: "Lazada Talent",
    market: "TH",
    payout: "30.5",
    sale_amount: "600",
    currency: "THB",
    partner_status: "approved",
    ordered_at: "2026-07-31T20:30:00.000Z",
    held_since: "2026-08-01T01:00:00.000Z",
    awaiting_fx: false,
    order_numbers: [NUMBER_A, NUMBER_B],
    claims: [],
    claimant_ids: [],
    attach_block: null,
    ...overrides,
  };
}

function claim(overrides: Partial<ClaimRef> = {}): ClaimRef {
  return {
    claim_id: "65a1b2c3d4e5f60718293a4b",
    user_id: MEMBER_A,
    order_number: NUMBER_B,
    status: "pending",
    programme: "Lazada Talent",
    provider_offer_id: 10,
    filed_at: "2026-08-02T03:00:00.000Z",
    ...overrides,
  };
}

function list(
  rows: UnclaimedRow[],
  overrides: Partial<UnclaimedList> = {},
): UnclaimedList {
  return {
    rows,
    page: 1,
    limit: 50,
    total: rows.length,
    claims_complete: true,
    payout_by_currency: { THB: "30.5" },
    ...overrides,
  };
}

function attachableSummary(
  evidenceKind: "member_claim" | "no_claim",
): ClaimAttachSummary {
  return {
    conversion_id: CONVERSION,
    user_id: MEMBER_A,
    order_id: evidenceKind === "member_claim" ? NUMBER_B : NUMBER_A,
    attachable: true,
    restored_status: "approved",
    evidence: {
      offer_id: 10,
      offer_name: "Lazada Talent",
      currency: "THB",
      sale_amount: 600,
      payout: 30.5,
      datetime_conversion: "2026-07-31T20:30:00.000Z",
      merchant_order_refs: [NUMBER_A],
    },
    before: {
      conversion_status: "quarantined",
      flag_reason: "unattributed_manual_link",
      flagged: true,
      user_id: null,
      attribution_source: null,
      market: "TH",
    },
    after: {
      conversion_status: "approved",
      flag_reason: null,
      flagged: false,
      user_id: MEMBER_A,
      attribution_source: "member_claim",
      market: "TH",
    },
    payout: "30.5",
    sale_amount: "600",
    order_numbers: [NUMBER_A, NUMBER_B],
    claims: [],
    evidence_kind: evidenceKind,
  };
}

/** A preview answer the test resolves itself, so it can land after the admin has moved on. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** #3108 slice 3. Conversion management › Unclaimed: read, then Attach member through a reviewed preview. */
describe("UnclaimedOrdersPanel", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    permissions.can = true;
    permissions.isHq = true;
  });

  function renderPanel() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={client}>
        <UnclaimedOrdersPanel />
      </QueryClientProvider>,
    );
  }

  it("lists each unclaimed order with its claim link and the exact payout", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row({ claims: [claim()], claimant_ids: [MEMBER_A] })]),
    );
    renderPanel();

    const link = await screen.findByRole("link", {
      name: "Claim by ...4d3c2b",
    });
    expect(link.getAttribute("href")).toBe(
      "/missing-orders?claim=65a1b2c3d4e5f60718293a4b",
    );
    expect(screen.getByRole("cell", { name: "30.5 THB" })).toBeTruthy();
    expect(screen.getByText(/payout on this page THB 30.5/)).toBeTruthy();
    expect(api.listUnclaimedConversions).toHaveBeenCalledWith({
      page: 1,
      limit: 50,
    });
  });

  it("offers no Attach member button when the admin cannot manage conversions", async () => {
    permissions.can = false;
    api.listUnclaimedConversions.mockResolvedValue(list([row()]));
    renderPanel();

    expect(await screen.findByText(CONVERSION)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Attach member" })).toBeNull();
  });

  it("says why a row cannot be attached, and offers no button for it", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([
        row({
          claims: [
            claim({ user_id: MEMBER_A }),
            claim({ claim_id: "65a1b2c3d4e5f60718293a4c", user_id: MEMBER_B }),
          ],
          claimant_ids: [MEMBER_A, MEMBER_B],
          attach_block: "claims_conflict",
        }),
      ]),
    );
    renderPanel();

    expect(
      await screen.findByText("Cannot attach: Two or more members claimed it"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Attach member" })).toBeNull();
  });

  it("with one claimant, fixes the member, names the claimed order number, and confirms only after a reason and the review tick", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row({ claims: [claim()], claimant_ids: [MEMBER_A] })]),
    );
    api.previewClaimAttach.mockResolvedValue({
      preview_token: PREVIEW_TOKEN,
      expires_at: "2026-10-29T10:00:00.000Z",
      summary: attachableSummary("member_claim"),
    });
    api.claimAttach.mockResolvedValue({
      operation_status: "completed",
      replayed: false,
      attached: true,
      conversion_id: CONVERSION,
      user_id: MEMBER_A,
      restored_status: "approved",
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    const member = within(region).getByLabelText(
      "Member id",
    ) as HTMLInputElement;
    expect(member.value).toBe(MEMBER_A);
    expect(member.readOnly).toBe(true);
    expect(
      (within(region).getByLabelText("Order number") as HTMLSelectElement)
        .value,
    ).toBe(NUMBER_B);

    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));
    await waitFor(() =>
      expect(api.previewClaimAttach).toHaveBeenCalledWith({
        conversion_id: CONVERSION,
        user_id: MEMBER_A,
        order_id: NUMBER_B,
      }),
    );

    const confirm = await within(region).findByRole("button", {
      name: "Attach member",
    });
    expect(within(region).getByText("1 Aug 2026, 03:30")).toBeTruthy();
    expect(confirm).toBeDisabled();
    fireEvent.change(within(region).getByLabelText(/Reason/), {
      target: { value: "The claim names this order number" },
    });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(region).getByLabelText(/I reviewed the preview/));
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(api.claimAttach).toHaveBeenCalledWith(
        expect.objectContaining({
          conversion_id: CONVERSION,
          user_id: MEMBER_A,
          order_id: NUMBER_B,
          confirm: true,
          preview_token: PREVIEW_TOKEN,
          reason: "The claim names this order number",
        }),
      ),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Attached. The change is in the activity log.",
      ),
    );
  });

  it("closes the attach after an apply, so a preview asked while it applied never reopens a confirm", async () => {
    api.listUnclaimedConversions.mockResolvedValue(list([row()]));
    const late = deferred<Preview<ClaimAttachSummary>>();
    api.previewClaimAttach
      .mockResolvedValueOnce({
        preview_token: PREVIEW_TOKEN,
        summary: attachableSummary("no_claim"),
      })
      .mockReturnValueOnce(late.promise);
    const applied = deferred<ApplyResult>();
    api.claimAttach.mockReturnValueOnce(applied.promise);
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.change(within(region).getByLabelText("Member id"), {
      target: { value: MEMBER_A },
    });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));
    const confirm = await within(region).findByRole("button", {
      name: "Attach member",
    });
    fireEvent.change(within(region).getByLabelText(/Reason/), {
      target: { value: "One click-log match for this member" },
    });
    fireEvent.click(within(region).getByLabelText(/I reviewed the preview/));
    fireEvent.click(confirm);
    await waitFor(() => expect(api.claimAttach).toHaveBeenCalledTimes(1));
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));

    await act(async () =>
      applied.resolve({
        operation_status: "completed",
        replayed: false,
        attached: true,
      }),
    );
    expect(
      screen.queryByRole("region", {
        name: `Attach a member to order ${CONVERSION}`,
      }),
    ).toBeNull();

    await act(async () =>
      late.resolve({
        preview_token: PREVIEW_TOKEN,
        summary: attachableSummary("no_claim"),
      }),
    );
    expect(screen.queryByText(/Credits order/)).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const again = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    expect(
      within(again).queryByRole("button", { name: "Attach member" }),
    ).toBeNull();
  });

  it("with no claim, takes the member id typed, waits for 24 hex, and sends it lower-case", async () => {
    api.listUnclaimedConversions.mockResolvedValue(list([row()]));
    api.previewClaimAttach.mockResolvedValue({
      preview_token: PREVIEW_TOKEN,
      summary: attachableSummary("no_claim"),
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    const member = within(region).getByLabelText(
      "Member id",
    ) as HTMLInputElement;
    const preview = within(region).getByRole("button", { name: "Preview" });
    expect(member.value).toBe("");
    expect(member.readOnly).toBe(false);
    expect(preview).toBeDisabled();
    expect(
      within(region).getByText(/No missing-order claim names this order/),
    ).toBeTruthy();
    expect(
      (within(region).getByLabelText("Order number") as HTMLSelectElement)
        .value,
    ).toBe(NUMBER_A);

    fireEvent.change(member, { target: { value: MEMBER_A.slice(0, 23) } });
    expect(preview).toBeDisabled();
    fireEvent.change(member, { target: { value: MEMBER_A.toUpperCase() } });
    expect(preview).toBeEnabled();
    fireEvent.click(preview);

    await waitFor(() =>
      expect(api.previewClaimAttach).toHaveBeenCalledWith({
        conversion_id: CONVERSION,
        user_id: MEMBER_A,
        order_id: NUMBER_A,
      }),
    );
  });

  it("names a refused preview and offers no confirm", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row({ claims: [claim()], claimant_ids: [MEMBER_A] })]),
    );
    api.previewClaimAttach.mockResolvedValue({
      summary: {
        conversion_id: CONVERSION,
        user_id: MEMBER_A,
        order_id: NUMBER_B,
        attachable: false,
        refusal: "order_compensated",
      },
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));

    const note = await within(region).findByRole("note");
    expect(note.textContent).toBe(
      "Cannot attach: The member was already compensated for this order",
    );
    expect(
      within(region).queryByRole("button", { name: "Attach member" }),
    ).toBeNull();
    expect(api.claimAttach).not.toHaveBeenCalled();
  });

  it("names a programme-hold preview and never shows the raw code (#3118)", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row({ claims: [claim()], claimant_ids: [MEMBER_A] })]),
    );
    api.previewClaimAttach.mockResolvedValue({
      summary: {
        conversion_id: CONVERSION,
        user_id: MEMBER_A,
        order_id: NUMBER_B,
        attachable: false,
        refusal: "programme_hold",
      },
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));

    const note = await within(region).findByRole("note");
    expect(note.textContent).toBe(
      "Cannot attach: Partner does not allow cashback",
    );
    expect(within(region).queryByText(/programme_hold/)).toBeNull();
    expect(
      within(region).queryByRole("button", { name: "Attach member" }),
    ).toBeNull();
    expect(api.claimAttach).not.toHaveBeenCalled();
  });

  it("says a refused programme-hold attach was not attached, never the raw code (#3118)", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row({ claims: [claim()], claimant_ids: [MEMBER_A] })]),
    );
    api.previewClaimAttach.mockResolvedValue({
      preview_token: PREVIEW_TOKEN,
      summary: attachableSummary("member_claim"),
    });
    api.claimAttach.mockResolvedValue({
      operation_status: "refused",
      replayed: false,
      attached: false,
      reason: "programme_hold",
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));
    const confirm = await within(region).findByRole("button", {
      name: "Attach member",
    });
    fireEvent.change(within(region).getByLabelText(/Reason/), {
      target: { value: "The claim names this order number" },
    });
    fireEvent.click(within(region).getByLabelText(/I reviewed the preview/));
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Not attached: Partner does not allow cashback",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalledWith(
      expect.stringMatching(/programme_hold/),
    );
  });

  it("says when the claims could not be read, and turns Attach member off", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row()], { claims_complete: false }),
    );
    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Missing-order claims could not be read, so Attach member is off. Try again later.",
    );
    expect(screen.queryByRole("button", { name: "Attach member" })).toBeNull();
  });

  it("shows the order time in Bangkok time, whatever the browser's zone", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row({ ordered_at: "2026-07-31T20:30:00.000Z" })]),
    );
    renderPanel();

    expect(await screen.findByText(/1 Aug 2026/)).toBeTruthy();
  });

  it("pages by 50, and moves to the next page on Next", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row()], { total: 51 }),
    );
    renderPanel();

    expect(await screen.findByText(CONVERSION)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.listUnclaimedConversions).toHaveBeenLastCalledWith({
        page: 2,
        limit: 50,
      }),
    );
  });

  it("drops a preview answer that lands after the member id was edited", async () => {
    api.listUnclaimedConversions.mockResolvedValue(list([row()]));
    const answer = deferred<Preview<ClaimAttachSummary>>();
    api.previewClaimAttach.mockReturnValueOnce(answer.promise);
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    const member = within(region).getByLabelText(
      "Member id",
    ) as HTMLInputElement;
    fireEvent.change(member, { target: { value: MEMBER_A } });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));
    fireEvent.change(member, { target: { value: MEMBER_B } });

    await act(async () =>
      answer.resolve({
        preview_token: PREVIEW_TOKEN,
        summary: attachableSummary("no_claim"),
      }),
    );

    expect(
      within(region).queryByRole("button", { name: "Attach member" }),
    ).toBeNull();
    expect(within(region).queryByText(/Credits order/)).toBeNull();
  });

  it("drops a preview answer for one row once Attach member is opened on another", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([
        row({ conversion_id: "900000001" }),
        row({ conversion_id: "900000002" }),
      ]),
    );
    const answer = deferred<Preview<ClaimAttachSummary>>();
    api.previewClaimAttach.mockReturnValueOnce(answer.promise);
    renderPanel();

    const [firstAttach, secondAttach] = await screen.findAllByRole("button", {
      name: "Attach member",
    });
    fireEvent.click(firstAttach);
    const first = screen.getByRole("region", {
      name: "Attach a member to order 900000001",
    });
    fireEvent.change(within(first).getByLabelText("Member id"), {
      target: { value: MEMBER_A },
    });
    fireEvent.click(within(first).getByRole("button", { name: "Preview" }));
    fireEvent.click(secondAttach);

    await act(async () =>
      answer.resolve({
        preview_token: PREVIEW_TOKEN,
        summary: attachableSummary("no_claim"),
      }),
    );

    const second = screen.getByRole("region", {
      name: "Attach a member to order 900000002",
    });
    expect(within(second).queryByText(/Credits order 900000001/)).toBeNull();
    expect(
      within(second).queryByRole("button", { name: "Attach member" }),
    ).toBeNull();
  });

  it("keeps the newer preview when Preview is pressed twice and the older answer lands last", async () => {
    api.listUnclaimedConversions.mockResolvedValue(list([row()]));
    const older = deferred<Preview<ClaimAttachSummary>>();
    const newer = deferred<Preview<ClaimAttachSummary>>();
    api.previewClaimAttach
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.change(within(region).getByLabelText("Member id"), {
      target: { value: MEMBER_A },
    });
    const preview = within(region).getByRole("button", { name: "Preview" });
    fireEvent.click(preview);
    fireEvent.click(preview);

    await act(async () =>
      newer.resolve({
        summary: {
          conversion_id: CONVERSION,
          user_id: MEMBER_A,
          order_id: NUMBER_A,
          attachable: false,
          refusal: "claimed_by_other_member",
        },
      }),
    );
    await act(async () =>
      older.resolve({
        preview_token: PREVIEW_TOKEN,
        summary: attachableSummary("no_claim"),
      }),
    );

    expect(within(region).getByRole("note").textContent).toBe(
      "Cannot attach: Another member claimed this order",
    );
    expect(
      within(region).queryByRole("button", { name: "Attach member" }),
    ).toBeNull();
  });

  it("removes the confirm when the order number changes after a preview", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row({ claims: [claim()], claimant_ids: [MEMBER_A] })]),
    );
    api.previewClaimAttach.mockResolvedValue({
      preview_token: PREVIEW_TOKEN,
      summary: attachableSummary("member_claim"),
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));
    await within(region).findByRole("button", { name: "Attach member" });

    fireEvent.change(within(region).getByLabelText("Order number"), {
      target: { value: NUMBER_A },
    });

    expect(
      within(region).queryByRole("button", { name: "Attach member" }),
    ).toBeNull();
    expect(within(region).queryByText(/Credits order/)).toBeNull();
  });

  it("#6358 Part 2 A1b review: a lifecycle_rejected attach says it did not go through, never that the network rejected it", async () => {
    // The attach answers lifecycle_rejected after a lost race (the update
    // guard's, or #5185's) as well as after a real lifecycle refusal, so the
    // words must be true for both.
    api.listUnclaimedConversions.mockResolvedValue(
      list([row({ claims: [claim()], claimant_ids: [MEMBER_A] })]),
    );
    api.previewClaimAttach.mockResolvedValue({
      preview_token: PREVIEW_TOKEN,
      summary: attachableSummary("member_claim"),
    });
    api.claimAttach.mockResolvedValue({
      operation_status: "refused",
      replayed: false,
      attached: false,
      reason: "lifecycle_rejected",
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));
    const confirm = await within(region).findByRole("button", {
      name: "Attach member",
    });
    fireEvent.change(within(region).getByLabelText(/Reason/), {
      target: { value: "The claim names this order number" },
    });
    fireEvent.click(within(region).getByLabelText(/I reviewed the preview/));
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Not attached: The claim did not go through. If the order is still listed, you can try again.",
      ),
    );
    expect(toast.error).not.toHaveBeenCalledWith(
      expect.stringMatching(/network rejected/i),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says a refused attach was not attached, never that it was", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([row({ claims: [claim()], claimant_ids: [MEMBER_A] })]),
    );
    api.previewClaimAttach.mockResolvedValue({
      preview_token: PREVIEW_TOKEN,
      summary: attachableSummary("member_claim"),
    });
    api.claimAttach.mockResolvedValue({
      operation_status: "refused",
      replayed: false,
      attached: false,
      reason: "claimed_by_other_member",
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));
    const confirm = await within(region).findByRole("button", {
      name: "Attach member",
    });
    fireEvent.change(within(region).getByLabelText(/Reason/), {
      target: { value: "The claim names this order number" },
    });
    fireEvent.click(within(region).getByLabelText(/I reviewed the preview/));
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Not attached: Another member claimed this order",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(api.listUnclaimedConversions).toHaveBeenCalledTimes(2),
    );
  });

  it("marks a claim filed under another programme, only when both programme ids are known", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([
        row({
          claims: [
            claim({ provider_offer_id: 99 }),
            claim({
              claim_id: "65a1b2c3d4e5f60718293a4c",
              order_number: NUMBER_A,
              provider_offer_id: null,
            }),
          ],
          claimant_ids: [MEMBER_A],
        }),
      ]),
    );
    renderPanel();

    expect(await screen.findByText(CONVERSION)).toBeTruthy();
    expect(screen.getAllByText(/\(another programme\)/)).toHaveLength(1);
  });

  it("offers no Attach member button to an admin who is not in head office", async () => {
    permissions.isHq = false;
    api.listUnclaimedConversions.mockResolvedValue(list([row()]));
    renderPanel();

    expect(await screen.findByText(CONVERSION)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Attach member" })).toBeNull();
  });

  it("shows why a preview failed, and offers no confirm", async () => {
    api.listUnclaimedConversions.mockResolvedValue(list([row()]));
    api.previewClaimAttach.mockRejectedValue({
      isAxiosError: true,
      response: { status: 404, data: { message: "That user does not exist." } },
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.change(within(region).getByLabelText("Member id"), {
      target: { value: MEMBER_A },
    });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));

    const alert = await within(region).findByRole("alert");
    expect(alert.textContent).toBe("That user does not exist.");
    expect(
      within(region).queryByRole("button", { name: "Attach member" }),
    ).toBeNull();
    expect(api.claimAttach).not.toHaveBeenCalled();
  });

  it("shows the server's own words when an order nobody claimed needs a Super Admin (#5862)", async () => {
    const refusal =
      "No missing-order claim names this order, so only a Super Admin can attach a member to it. Nothing was attached.";
    api.listUnclaimedConversions.mockResolvedValue(list([row()]));
    api.previewClaimAttach.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 403,
        data: {
          statusCode: 403,
          code: "CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN",
          message: refusal,
        },
      },
    });
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    fireEvent.change(within(region).getByLabelText("Member id"), {
      target: { value: MEMBER_A },
    });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));

    const alert = await within(region).findByRole("alert");
    expect(alert.textContent).toBe(refusal);
    expect(alert.textContent).not.toContain(
      "CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN",
    );
    expect(
      within(region).queryByRole("button", { name: "Attach member" }),
    ).toBeNull();
    expect(api.claimAttach).not.toHaveBeenCalled();
  });

  it("ignores a failed preview that lands after the member id was edited", async () => {
    api.listUnclaimedConversions.mockResolvedValue(list([row()]));
    const answer = deferred<Preview<ClaimAttachSummary>>();
    api.previewClaimAttach.mockReturnValueOnce(answer.promise);
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Attach member" }),
    );
    const region = screen.getByRole("region", {
      name: `Attach a member to order ${CONVERSION}`,
    });
    const member = within(region).getByLabelText(
      "Member id",
    ) as HTMLInputElement;
    fireEvent.change(member, { target: { value: MEMBER_A } });
    fireEvent.click(within(region).getByRole("button", { name: "Preview" }));
    fireEvent.change(member, { target: { value: MEMBER_B } });

    await act(async () =>
      answer.reject({
        isAxiosError: true,
        response: {
          status: 404,
          data: { message: "That user does not exist." },
        },
      }),
    );

    expect(within(region).queryByRole("alert")).toBeNull();
    expect(within(region).queryByText(/That user does not exist/)).toBeNull();
  });

  it("ignores a failed preview that lands after another row was opened", async () => {
    api.listUnclaimedConversions.mockResolvedValue(
      list([
        row({ conversion_id: "900000001" }),
        row({ conversion_id: "900000002" }),
      ]),
    );
    const answer = deferred<Preview<ClaimAttachSummary>>();
    api.previewClaimAttach.mockReturnValueOnce(answer.promise);
    renderPanel();

    const [firstAttach, secondAttach] = await screen.findAllByRole("button", {
      name: "Attach member",
    });
    fireEvent.click(firstAttach);
    const first = screen.getByRole("region", {
      name: "Attach a member to order 900000001",
    });
    fireEvent.change(within(first).getByLabelText("Member id"), {
      target: { value: MEMBER_A },
    });
    fireEvent.click(within(first).getByRole("button", { name: "Preview" }));
    fireEvent.click(secondAttach);

    await act(async () =>
      answer.reject({
        isAxiosError: true,
        response: {
          status: 404,
          data: { message: "That user does not exist." },
        },
      }),
    );

    const second = screen.getByRole("region", {
      name: "Attach a member to order 900000002",
    });
    expect(within(second).queryByRole("alert")).toBeNull();
    expect(within(second).queryByText(/That user does not exist/)).toBeNull();
  });
});
