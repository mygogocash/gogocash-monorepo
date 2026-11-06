// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { NotificationCampaign } from "@gogocash/contracts";
import userEvent from "@testing-library/user-event";
import toast from "react-hot-toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import NotificationCampaignComposer from "./NotificationCampaignComposer";

const state = vi.hoisted(() => ({
  mayManage: true,
  mayApprove: false,
  market: "TH",
  adminId: "admin-a",
}));

const api = vi.hoisted(() => ({
  fetchAdminNotificationCampaigns: vi.fn(),
  previewNotificationCampaignAudience: vi.fn(),
  createNotificationCampaign: vi.fn(),
  updateNotificationCampaign: vi.fn(),
  sendNotificationCampaign: vi.fn(),
  cancelNotificationCampaign: vi.fn(),
  approveNotificationCampaign: vi.fn(),
  retractNotificationCampaign: vi.fn(),
}));

vi.mock("@/lib/notificationCampaignApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/notificationCampaignApi")>();
  // The transport is stubbed; the pure error reader is the real one, so these
  // tests exercise the same code path as a real API rejection.
  return {
    ...api,
    readNotificationCampaignError: actual.readNotificationCampaignError,
  };
});

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: state.adminId } },
    status: "authenticated",
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "notification:manage"
        ? state.mayManage
        : permission === "notification:approve"
          ? state.mayApprove
          : true,
    canAny: () => true,
    ready: true,
    role: state.mayManage ? "editor" : "viewer",
    rolesLoaded: true,
  }),
}));

vi.mock("@/components/market/CmsMarketScopeBar", () => ({
  default: () => <div data-testid="market-scope-bar" />,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/notifications",
  useSearchParams: () =>
    new URLSearchParams(state.market === "TH" ? "" : `market=${state.market}`),
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

const DRAFT: NotificationCampaign = {
  id: "c1",
  name: "Songkran",
  status: "draft",
  copy: { en: { title: "Hi", body: "There" } },
  audience: {},
  scheduled_at: null,
  sent_at: null,
  recipient_count: 0,
  // The API sends every campaign's save time (timestamps on the schema).
  updated_at: "2026-09-27T01:00:00.000Z",
};

type Row = NotificationCampaign;

function listOf(
  campaigns: Row[],
  flags: {
    sending_enabled?: boolean;
    inbox_enabled?: boolean;
    promo_updates_enabled?: boolean;
  } = {},
) {
  return {
    campaigns,
    // Every other case models an environment that can send; the #2886 case
    // below turns it off.
    sendingEnabled: flags.sending_enabled !== false,
    inboxEnabled: flags.inbox_enabled === true,
    promoUpdatesEnabled: flags.promo_updates_enabled === true,
  };
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.mayManage = true;
  state.mayApprove = false;
  state.market = "TH";
  state.adminId = "admin-a";
  api.fetchAdminNotificationCampaigns.mockResolvedValue(listOf([DRAFT]));
  api.previewNotificationCampaignAudience.mockResolvedValue({
    recipient_count: 1420,
    reachable_count: 300,
    email_reachable_count: 12,
    emails: [],
  });
  api.sendNotificationCampaign.mockResolvedValue({
    ...DRAFT,
    status: "sending",
  });
  api.cancelNotificationCampaign.mockResolvedValue({
    ...DRAFT,
    status: "cancelled",
  });
  api.createNotificationCampaign.mockResolvedValue(DRAFT);
  api.updateNotificationCampaign.mockResolvedValue(DRAFT);
  api.approveNotificationCampaign.mockResolvedValue(DRAFT);
  api.retractNotificationCampaign.mockResolvedValue(DRAFT);
});

async function selectDraft() {
  const user = userEvent.setup();
  render(<NotificationCampaignComposer />);
  await user.click(await screen.findByRole("button", { name: "Songkran" }));
  return user;
}

describe("NotificationCampaignComposer", () => {
  it("will not offer a send until a recipient count has been resolved", async () => {
    await selectDraft();

    expect(
      screen.getByText(/Check the recipient count above before sending/i),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
  });

  it("lets the operator pick email, push, or both before a send", async () => {
    const user = await selectDraft();
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    await user.click(screen.getByRole("checkbox", { name: "Email" }));
    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );
    await waitFor(() =>
      expect(api.updateNotificationCampaign).toHaveBeenCalledWith(
        "c1",
        expect.objectContaining({ channels: ["email"] }),
        "TH",
      ),
    );
  });

  it("names the email channel in the send confirmation", async () => {
    const user = await selectDraft();
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    await user.click(screen.getByRole("checkbox", { name: "Email" }));
    api.updateNotificationCampaign.mockResolvedValue({
      ...DRAFT,
      channels: ["email"],
    });
    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );
    await waitFor(() =>
      expect(api.updateNotificationCampaign).toHaveBeenCalled(),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Check recipient count" }),
      ).toHaveProperty("disabled", false),
    );
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await user.click(
      await screen.findByRole("button", { name: /Send to 1420 member/ }),
    );
    expect(screen.getByText(/via email/i)).toBeTruthy();
    expect(api.sendNotificationCampaign).not.toHaveBeenCalled();
  });

  it("requires an explicit confirmation naming the resolved count", async () => {
    const user = await selectDraft();

    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await user.click(
      await screen.findByRole("button", { name: /Send to 1420 member/ }),
    );

    // Reaching the confirmation must not have sent anything yet.
    expect(api.sendNotificationCampaign).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    await waitFor(() =>
      expect(api.sendNotificationCampaign).toHaveBeenCalledTimes(1),
    );
    // The confirmed count travels to the API, which refuses on any drift,
    // and so does the version on screen, which it refuses once changed (#5265).
    expect(api.sendNotificationCampaign.mock.calls[0]).toEqual([
      "c1",
      1420,
      "TH",
      "2026-09-27T01:00:00.000Z",
    ]);
  });

  it("invalidates the dry run the moment the audience is edited", async () => {
    const user = await selectDraft();
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await screen.findByRole("button", { name: /Send to 1420 member/ });

    await user.type(screen.getByLabelText("Countries"), "TH");

    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
    expect(
      screen.getByText(/Save the visible edits.*before sending/i),
    ).toBeTruthy();
  });

  it("does not offer send or save to a read-only admin", async () => {
    state.mayManage = false;
    const user = await selectDraft();

    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    const send = await screen.findByRole("button", {
      name: /Send to 1420 member/,
    });
    expect(send.hasAttribute("disabled")).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Save draft without sending" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByText(/not create or send them/i)).toBeTruthy();
  });

  it("offers cancel while a fan-out is in progress", async () => {
    api.fetchAdminNotificationCampaigns.mockResolvedValue(
      listOf([{ ...DRAFT, status: "sending", recipient_count: 1420 }]),
    );
    const user = await selectDraft();

    await user.click(screen.getByRole("button", { name: "Cancel this send" }));
    expect(api.cancelNotificationCampaign).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        /Cancel "Songkran".*already delivered cannot be recalled/i,
      ),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", {
        name: "Yes, cancel remaining delivery",
      }),
    );
    await waitFor(() =>
      expect(api.cancelNotificationCampaign).toHaveBeenCalledWith("c1", "TH"),
    );
  });

  it("locks a sent campaign — it is the record of what members received", async () => {
    api.fetchAdminNotificationCampaigns.mockResolvedValue(
      listOf([{ ...DRAFT, status: "sent", recipient_count: 1420 }]),
    );
    await selectDraft();

    expect(screen.getByText(/cannot be sent again/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
  });

  it("will not offer schedule confirmation until its audience count has been previewed", async () => {
    const user = await selectDraft();
    // The schedule field is a flatpickr picker, not a native date input: a
    // typed value commits on blur or Enter. Without the blur this test would
    // still pass, but vacuously — the button would be disabled because the
    // schedule was empty, not because the audience had not been counted.
    const scheduleField = screen.getByLabelText(/Schedule/);
    fireEvent.change(scheduleField, { target: { value: "2026-09-01T09:00" } });
    fireEvent.blur(scheduleField);

    const schedule = screen.getByRole("button", { name: "Review schedule" });
    expect(schedule.hasAttribute("disabled")).toBe(true);
    await user.click(schedule);
    expect(api.updateNotificationCampaign).not.toHaveBeenCalled();
  });

  it("schedules only after explicit confirmation naming campaign, count, time, and timezone", async () => {
    const user = await selectDraft();
    // The schedule field is a flatpickr picker, not a native date input: a
    // typed value commits on blur or Enter. Without the blur this test would
    // still pass, but vacuously — the button would be disabled because the
    // schedule was empty, not because the audience had not been counted.
    const scheduleField = screen.getByLabelText(/Schedule/);
    fireEvent.change(scheduleField, { target: { value: "2026-09-01T09:00" } });
    fireEvent.blur(scheduleField);
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    api.updateNotificationCampaign.mockResolvedValue({
      ...DRAFT,
      status: "scheduled",
      scheduled_at: "2026-09-01T02:00:00.000Z",
      scheduled_recipient_count: 1420,
    });

    await user.click(
      await screen.findByRole("button", { name: "Review schedule" }),
    );
    expect(api.updateNotificationCampaign).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        /Schedule "Songkran" for 2026-09-01 09:00.*approved for 1420 member/i,
      ),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "Yes, schedule campaign" }),
    );

    await waitFor(() =>
      expect(api.updateNotificationCampaign).toHaveBeenCalledWith(
        "c1",
        expect.objectContaining({
          scheduled_at: expect.any(String),
          expected_recipient_count: 1420,
        }),
        "TH",
      ),
    );
  });

  it("shows a drift-blocked schedule as editable and requiring review", async () => {
    api.fetchAdminNotificationCampaigns.mockResolvedValue(
      listOf([
        {
          ...DRAFT,
          status: "review_required",
          scheduled_at: "2026-09-01T02:00:00.000Z",
          scheduled_recipient_count: 100,
          schedule_actual_recipient_count: 120,
          schedule_review_reason: "audience_drift",
        },
      ]),
    );
    await selectDraft();

    expect(screen.getByText("Review required")).toBeTruthy();
    expect(screen.getByText(/changed from 100 to 120/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Review schedule" }),
    ).toBeTruthy();
  });

  it("blocks stale sends after title and path edits until save plus a fresh preview", async () => {
    const user = await selectDraft();
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await screen.findByRole("button", { name: /Send to 1420 member/ });

    await user.clear(screen.getByLabelText("English (required) title"));
    await user.type(
      screen.getByLabelText("English (required) title"),
      "Fresh title",
    );
    await user.type(screen.getByLabelText("In-app path"), "/wallet");

    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Check recipient count" }),
    ).toHaveProperty("disabled", true);

    api.updateNotificationCampaign.mockResolvedValue({
      ...DRAFT,
      copy: { en: { title: "Fresh title", body: "There" } },
      path: "/wallet",
    });
    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );
    await waitFor(() =>
      expect(api.updateNotificationCampaign).toHaveBeenCalledTimes(1),
    );
    expect(api.sendNotificationCampaign).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    expect(
      await screen.findByRole("button", { name: /Send to 1420 member/ }),
    ).toBeTruthy();
  });

  it("ignores an out-of-order preview response after a visible edit", async () => {
    let resolvePreview:
      | ((value: { recipient_count: number; reachable_count: number }) => void)
      | undefined;
    api.previewNotificationCampaignAudience.mockReturnValue(
      new Promise((resolve) => {
        resolvePreview = resolve;
      }),
    );
    await selectDraft();

    fireEvent.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    fireEvent.change(screen.getByLabelText("English (required) title"), {
      target: { value: "Edited while previewing" },
    });
    resolvePreview?.({ recipient_count: 1420, reachable_count: 300 });

    await waitFor(() =>
      expect(api.previewNotificationCampaignAudience).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByText(/1420 member\(s\) match/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
  });

  it("keeps ordinary save draft-only even when a schedule time is visible", async () => {
    const user = await selectDraft();
    fireEvent.change(screen.getByLabelText("Schedule"), {
      target: { value: "2026-09-01T09:00" },
    });

    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );

    await waitFor(() =>
      expect(api.updateNotificationCampaign).toHaveBeenCalledWith(
        "c1",
        expect.objectContaining({
          scheduled_at: null,
        }),
        "TH",
      ),
    );
    expect(
      api.updateNotificationCampaign.mock.calls[0]?.[1],
    ).not.toHaveProperty("expected_recipient_count");
  });

  it("resets selection and draft immediately when the market changes", async () => {
    const user = userEvent.setup();
    const view = render(<NotificationCampaignComposer />);
    await user.click(await screen.findByRole("button", { name: "Songkran" }));
    expect(screen.getByDisplayValue("Hi")).toBeTruthy();

    state.market = "VN";
    view.rerender(<NotificationCampaignComposer />);

    await waitFor(() => expect(screen.queryByDisplayValue("Hi")).toBeNull());
    expect(screen.getByRole("heading", { name: "New campaign" })).toBeTruthy();
  });

  it("ignores a stale TH list response after the VN market wins the race", async () => {
    let resolveTh: ((value: ReturnType<typeof listOf>) => void) | undefined;
    let resolveVn: ((value: ReturnType<typeof listOf>) => void) | undefined;
    api.fetchAdminNotificationCampaigns.mockImplementation(
      (market: string) =>
        new Promise((resolve) => {
          if (market === "VN") resolveVn = resolve;
          else resolveTh = resolve;
        }),
    );
    const view = render(<NotificationCampaignComposer />);
    await waitFor(() => expect(resolveTh).toBeDefined());
    state.market = "VN";
    view.rerender(<NotificationCampaignComposer />);
    await waitFor(() => expect(resolveVn).toBeDefined());

    resolveVn?.(listOf([{ ...DRAFT, id: "vn1", name: "Tet" }]));
    expect(await screen.findByRole("button", { name: "Tet" })).toBeTruthy();
    resolveTh?.(listOf([DRAFT]));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Songkran" })).toBeNull(),
    );
  });

  it("gives every localized title and body a unique accessible name", async () => {
    await selectDraft();
    for (const locale of [
      "English (required)",
      "Thai (optional)",
      "Vietnamese (optional)",
    ]) {
      expect(screen.getByLabelText(`${locale} title`)).toBeTruthy();
      expect(screen.getByLabelText(`${locale} body`)).toBeTruthy();
    }
  });

  it("shows load failure with Retry instead of an empty campaign state", async () => {
    api.fetchAdminNotificationCampaigns
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(listOf([DRAFT]));
    const user = userEvent.setup();
    render(<NotificationCampaignComposer />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Could not load campaigns/i,
    );
    expect(screen.queryByText(/No campaigns/)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Retry loading campaigns" }),
    );
    expect(
      await screen.findByRole("button", { name: "Songkran" }),
    ).toBeTruthy();
  });

  it("clears send confirmation and preview when the API reports audience drift", async () => {
    api.sendNotificationCampaign.mockRejectedValue({
      response: { status: 409 },
      message: "Audience changed",
    });
    const user = await selectDraft();
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await user.click(
      await screen.findByRole("button", { name: /Send to 1420 member/ }),
    );
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Yes, send now" }),
      ).toBeNull(),
    );
    expect(screen.queryByText(/1420 member\(s\) match/)).toBeNull();
    expect(screen.getByText(/Check the recipient count above/i)).toBeTruthy();
  });

  it("pauses scheduling and sending while the editor shows an older version than the list", async () => {
    /*
     * A send refused with 409 CAMPAIGN_CHANGED reloads to re-open the
     * campaign; that load fails, and Retry brings in another admin's newer
     * save (v2) without re-opening it. The editor still shows v1: scheduling
     * would write v1 over v2, and sending would deliver v2 copy nobody on this
     * screen has seen.
     */
    const v1: Row = { ...DRAFT, updated_at: "2026-09-27T02:00:00.000Z" };
    const v2: Row = {
      ...v1,
      copy: { en: { title: "Hi", body: "Newer body" } },
      updated_at: "2026-09-27T02:05:00.000Z",
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([v1]))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(listOf([v2]));
    api.sendNotificationCampaign.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, code: "CAMPAIGN_CHANGED", message: "x" },
    });
    const user = await selectDraft();
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await user.click(
      await screen.findByRole("button", { name: /Send to 1420 member/ }),
    );
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    await user.click(
      await screen.findByRole("button", { name: "Retry loading campaigns" }),
    );
    await screen.findByRole("button", { name: "Songkran" });

    // The editor still shows v1 while the list now holds v2.
    expect(screen.getByDisplayValue("There")).toBeTruthy();
    expect(
      screen.getByText(/newer version of this campaign was saved/i),
    ).toHaveTextContent(/scheduling and sending are paused/i);

    // A fresh count of the copy on screen unlocks neither action.
    const scheduleField = screen.getByLabelText(/Schedule/);
    fireEvent.change(scheduleField, { target: { value: "2026-09-01T09:00" } });
    fireEvent.blur(scheduleField);
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await screen.findByText(/1420 member\(s\) match/);
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
    expect(
      screen.getByText(/Reload the latest version above.*before sending/i),
    ).toBeTruthy();
    const schedule = screen.getByRole("button", { name: "Review schedule" });
    expect(schedule).toHaveProperty("disabled", true);
    await user.click(schedule);
    expect(
      screen.queryByRole("button", { name: "Yes, schedule campaign" }),
    ).toBeNull();
    expect(api.updateNotificationCampaign).not.toHaveBeenCalled();
    expect(api.sendNotificationCampaign).toHaveBeenCalledTimes(1);

    // Reloading shows v2; a fresh count then offers the send again.
    await user.click(
      screen.getByRole("button", { name: "Reload the latest version" }),
    );
    expect(await screen.findByDisplayValue("Newer body")).toBeTruthy();
    expect(screen.queryByText(/newer version of this campaign/i)).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    expect(
      await screen.findByRole("button", { name: /Send to 1420 member/ }),
    ).toBeTruthy();
  });

  it("closes an open send confirmation when a newer version arrives", async () => {
    const v1: Row = { ...DRAFT, updated_at: "2026-09-27T02:00:00.000Z" };
    const v2: Row = {
      ...v1,
      copy: { en: { title: "Hi", body: "Newer body" } },
      updated_at: "2026-09-27T02:05:00.000Z",
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([v1]))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(listOf([v2]));
    api.sendNotificationCampaign.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, code: "CAMPAIGN_CHANGED", message: "x" },
    });
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    const retry = await screen.findByRole("button", {
      name: "Retry loading campaigns",
    });

    // The list still holds v1, so a fresh count reopens the confirmation...
    await reachConfirmation(user);
    // ...until Retry brings in v2 underneath it.
    await user.click(retry);
    await screen.findByRole("button", { name: "Songkran" });

    expect(screen.queryByRole("button", { name: "Yes, send now" })).toBeNull();
    expect(api.sendNotificationCampaign).toHaveBeenCalledTimes(1);
  });
});

const INBOX_DRAFT: Row = {
  ...DRAFT,
  channels: ["inbox"],
  category: "service",
  created_by: "admin-a",
  updated_by: "admin-a",
  approval_required: false,
};

const CLAIM_DRAFT: Row = {
  ...INBOX_DRAFT,
  copy: { en: { title: "Hi", body: "Earn 5% back" } },
  approval_required: true,
};

async function openCampaign(
  row: Row,
  flags: {
    sending_enabled?: boolean;
    inbox_enabled?: boolean;
    promo_updates_enabled?: boolean;
  } = {},
) {
  api.fetchAdminNotificationCampaigns.mockResolvedValue(listOf([row], flags));
  return selectDraft();
}

async function reachConfirmation(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", { name: "Check recipient count" }),
  );
  await user.click(
    await screen.findByRole("button", { name: /Send to 1420 member/ }),
  );
}

describe("NotificationCampaignComposer — sending switched off (#2886)", () => {
  it("explains that sending is off instead of offering a send the API refuses", async () => {
    const user = await openCampaign(DRAFT, { sending_enabled: false });
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );

    expect(
      await screen.findByText(/Sending campaigns is switched off/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Send to 1420 member/ }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Save draft without sending" }),
    ).toBeTruthy();
  });
});

describe("NotificationCampaignComposer — GoGoCash updates (in-app)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers In-app as a third channel and saves its category", async () => {
    const user = await openCampaign(DRAFT, { inbox_enabled: true });
    await user.click(
      screen.getByRole("checkbox", { name: "In-app (GoGoCash updates)" }),
    );
    await user.click(screen.getByRole("radio", { name: "Service" }));
    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );
    await waitFor(() =>
      expect(api.updateNotificationCampaign).toHaveBeenCalledWith(
        "c1",
        expect.objectContaining({
          channels: ["push", "inbox"],
          category: "service",
        }),
        "TH",
      ),
    );
  });

  it("locks In-app when the API reports it switched off", async () => {
    await openCampaign(DRAFT);
    const inApp = screen.getByRole("checkbox", {
      name: "In-app (GoGoCash updates)",
    });
    expect(inApp).toHaveProperty("disabled", true);
    expect(
      screen.getByText(/In-app updates are switched off on this environment/),
    ).toBeTruthy();
  });

  it("an In-app box unticked while In-app is off stays on, with focus, and can be ticked back until another campaign opens (#5265)", async () => {
    const user = await openCampaign({
      ...INBOX_DRAFT,
      channels: ["push", "inbox"],
    });
    const box = screen.getByRole("checkbox", {
      name: "In-app (GoGoCash updates)",
    });
    expect(box).toBeChecked();
    expect(box).toBeEnabled();
    await user.click(box);
    expect(box).not.toBeChecked();
    // Still on: a box turned off while focused drops focus to the page body.
    expect(box).toBeEnabled();
    expect(box).toHaveFocus();
    expect(
      screen.getByText(
        /You unticked In-app here: you can tick it back until you save or open another campaign\./,
      ),
    ).toBeTruthy();
    await user.click(box);
    expect(box).toBeChecked();
    await user.click(box);
    expect(box).not.toBeChecked();
    expect(box).toBeEnabled();
    // A new opening starts locked: a new tick waits for the switch.
    await user.click(screen.getByRole("button", { name: "New campaign" }));
    const fresh = screen.getByRole("checkbox", {
      name: "In-app (GoGoCash updates)",
    });
    expect(fresh).not.toBeChecked();
    expect(fresh).toBeDisabled();
    expect(screen.queryByText(/You unticked In-app here/)).toBeNull();
  });

  it("a box unticked while In-app was on locks once a fresh read says In-app is off: only an untick made while it is off frees it (#5265)", async () => {
    api.sendNotificationCampaign.mockRejectedValueOnce({
      status: 503,
      data: {
        statusCode: 503,
        code: "CAMPAIGN_SENDING_DISABLED",
        message: "x",
      },
    });
    const user = await openCampaign(DRAFT, { inbox_enabled: true });
    const box = screen.getByRole("checkbox", {
      name: "In-app (GoGoCash updates)",
    });
    await user.click(box);
    await user.click(box);
    expect(box).not.toBeChecked();
    // The refused send reads the list again, which now says In-app is off.
    api.fetchAdminNotificationCampaigns.mockResolvedValue(
      listOf([DRAFT], { inbox_enabled: false }),
    );
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(box).toBeDisabled());
    expect(box).not.toBeChecked();
    expect(screen.queryByText(/You unticked In-app here/)).toBeNull();
  });

  it("keeps Promotional locked until the API reports promotional updates on", async () => {
    const user = await openCampaign(DRAFT, { inbox_enabled: true });
    await user.click(
      screen.getByRole("checkbox", { name: "In-app (GoGoCash updates)" }),
    );
    expect(screen.getByRole("radio", { name: /Promotional/ })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByText("Locked — legal review")).toBeTruthy();
  });

  it("lets Promotional be chosen once the API unlocks it", async () => {
    const user = await openCampaign(DRAFT, {
      inbox_enabled: true,
      promo_updates_enabled: true,
    });
    await user.click(
      screen.getByRole("checkbox", { name: "In-app (GoGoCash updates)" }),
    );
    const promotional = screen.getByRole("radio", { name: /Promotional/ });
    expect(promotional).toHaveProperty("disabled", false);
    expect(screen.queryByText("Locked — legal review")).toBeNull();
  });

  it("will not save with no channel, because the API would default to push", async () => {
    const user = await selectDraft();
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    expect(screen.getByText("Pick at least one channel.")).toBeTruthy();
    const save = screen.getByRole("button", {
      name: "Save draft without sending",
    });
    expect(save).toHaveProperty("disabled", true);
    await user.click(save);
    expect(api.updateNotificationCampaign).not.toHaveBeenCalled();
  });

  it("requires an end date for promotional and sends it as ICT", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-27T00:00:00.000Z"));
    const user = await openCampaign(DRAFT, {
      inbox_enabled: true,
      promo_updates_enabled: true,
    });
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    await user.click(
      screen.getByRole("checkbox", { name: "In-app (GoGoCash updates)" }),
    );
    await user.click(screen.getByRole("radio", { name: /Promotional/ }));

    expect(
      screen.getByText("A promotional update needs an end date."),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save draft without sending" }),
    ).toHaveProperty("disabled", true);

    const endDate = screen.getByLabelText("End date (ICT)");
    fireEvent.change(endDate, { target: { value: "2026-10-01T09:00" } });
    fireEvent.blur(endDate);
    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );
    await waitFor(() =>
      expect(api.updateNotificationCampaign).toHaveBeenCalledWith(
        "c1",
        expect.objectContaining({
          channels: ["inbox"],
          category: "promotional",
          expires_at: "2026-10-01T02:00:00.000Z",
        }),
        "TH",
      ),
    );
  });

  it("limits the button destination to the allowlist and needs a label", async () => {
    const user = await openCampaign(INBOX_DRAFT, { inbox_enabled: true });
    const destination = screen.getByRole("combobox", {
      name: "Button destination",
    });
    const values = Array.from(
      destination.querySelectorAll("option"),
      (option) => option.getAttribute("value"),
    );
    expect(values).toEqual([
      "",
      "/shop/",
      "/brand",
      "/quest",
      "/coupons",
      "/wallet",
      "/missing-orders",
    ]);
    // The free-text push path is replaced by the picker for in-app.
    expect(screen.queryByLabelText("In-app path")).toBeNull();

    await user.selectOptions(destination, "/shop/");
    await user.type(screen.getByLabelText("Rest of the path"), "lazada");
    expect(
      screen.getByText(
        "Add a button label in every language the update is written in.",
      ),
    ).toBeTruthy();
    await user.type(screen.getByLabelText("English button label"), "Shop now");
    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );
    await waitFor(() =>
      expect(api.updateNotificationCampaign).toHaveBeenCalledWith(
        "c1",
        expect.objectContaining({
          path: "/shop/lazada",
          copy: {
            en: { title: "Hi", body: "There", cta_label: "Shop now" },
          },
        }),
        "TH",
      ),
    );
  });

  it("flags a saved path that in-app updates may not open", async () => {
    await openCampaign(
      { ...INBOX_DRAFT, path: "/account" },
      { inbox_enabled: true },
    );
    expect(
      screen.getByText(/\/account is not an allowed in-app destination/),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save draft without sending" }),
    ).toHaveProperty("disabled", true);
  });

  it("shows a live preview of the in-app card", async () => {
    const user = await openCampaign(
      {
        ...INBOX_DRAFT,
        path: "/wallet/updates",
        copy: { en: { title: "Hi", body: "There", cta_label: "Open" } },
      },
      { inbox_enabled: true },
    );
    const preview = screen.getByRole("region", {
      name: "In-app card preview",
    });
    expect(preview).toHaveTextContent("Hi");
    expect(preview).toHaveTextContent("There");
    expect(preview).toHaveTextContent("Open");

    await user.clear(screen.getByLabelText("English (required) title"));
    await user.type(screen.getByLabelText("English (required) title"), "Fresh");
    expect(preview).toHaveTextContent("Fresh");
  });

  it("reports reach per channel and names in-app in the confirmation", async () => {
    api.previewNotificationCampaignAudience.mockResolvedValue({
      recipient_count: 1420,
      reachable_count: 300,
      email_reachable_count: 12,
      inbox_reachable_count: 1420,
      emails: [],
    });
    const user = await openCampaign(
      { ...INBOX_DRAFT, channels: ["push", "inbox"] },
      { inbox_enabled: true },
    );
    await reachConfirmation(user);

    expect(api.previewNotificationCampaignAudience).toHaveBeenCalledWith(
      { countries: [], membership_tiers: [] },
      "TH",
      expect.objectContaining({ category: "service" }),
    );
    expect(screen.getByText(/1420 would get the in-app update/)).toBeTruthy();
    expect(screen.getByText(/via push and in-app update/)).toBeTruthy();
    expect(
      screen.getByText(
        "In-app posts reach all 1420 members in the audience — no opt-in needed. Members see them in the app under Activity › Messages.",
      ),
    ).toBeTruthy();
  });

  it("holds the send until a second admin approves claim copy", async () => {
    const user = await openCampaign(CLAIM_DRAFT, { inbox_enabled: true });
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await screen.findByText(/1420 member\(s\) match/);
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
    expect(
      screen.getAllByText(/must approve (it|this campaign) before it/i).length,
    ).toBeGreaterThan(0);
  });

  it("lets a different admin approve after confirming", async () => {
    state.mayApprove = true;
    state.adminId = "admin-b";
    api.approveNotificationCampaign.mockResolvedValue({
      ...CLAIM_DRAFT,
      approved_by: "admin-b",
      approved_at: "2026-09-27T03:00:00.000Z",
    });
    const user = await openCampaign(CLAIM_DRAFT, { inbox_enabled: true });

    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    expect(api.approveNotificationCampaign).not.toHaveBeenCalled();
    expect(
      screen.getByRole("alertdialog", { name: /Confirm approving Songkran/ }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    await waitFor(() =>
      expect(api.approveNotificationCampaign).toHaveBeenCalledWith(
        "c1",
        "2026-09-27T01:00:00.000Z",
        "TH",
      ),
    );
  });

  it("pins the approval to the version on the approver's screen", async () => {
    /*
     * The approver's screen can be stale: the author may have saved new copy
     * since it loaded. Sending the version that was shown lets the API refuse
     * (409 CAMPAIGN_CHANGED) instead of approving copy nobody reviewed.
     */
    state.mayApprove = true;
    state.adminId = "admin-b";
    const user = await openCampaign(
      { ...CLAIM_DRAFT, updated_at: "2026-09-27T02:00:00.000Z" },
      { inbox_enabled: true },
    );

    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    await waitFor(() =>
      expect(api.approveNotificationCampaign).toHaveBeenCalledWith(
        "c1",
        "2026-09-27T02:00:00.000Z",
        "TH",
      ),
    );
  });

  it("does not let the author approve their own campaign", async () => {
    state.mayApprove = true;
    state.adminId = "admin-a";
    await openCampaign(CLAIM_DRAFT, { inbox_enabled: true });
    expect(
      screen.getByRole("button", { name: "Approve campaign" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByText(
        "You wrote or last edited this campaign, so another admin must approve it.",
      ),
    ).toBeTruthy();
  });

  it("tells an admin without approval rights who can approve", async () => {
    await openCampaign(CLAIM_DRAFT, { inbox_enabled: true });
    expect(
      screen.queryByRole("button", { name: "Approve campaign" }),
    ).toBeNull();
    expect(screen.getByText(/an admin with approval rights/i)).toBeTruthy();
  });

  it("shows the API's reason when an approval is refused", async () => {
    state.mayApprove = true;
    state.adminId = "admin-b";
    api.approveNotificationCampaign.mockRejectedValue({
      status: 403,
      data: {
        statusCode: 403,
        code: "SELF_APPROVAL_FORBIDDEN",
        message: "server text",
      },
    });
    const user = await openCampaign(CLAIM_DRAFT, { inbox_enabled: true });
    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You wrote or last edited this campaign, so another admin must approve it.",
    );
  });

  it("reloads the campaign when an approval races an edit", async () => {
    state.mayApprove = true;
    state.adminId = "admin-b";
    api.approveNotificationCampaign.mockRejectedValue({
      status: 409,
      data: { statusCode: 409, code: "CAMPAIGN_CHANGED", message: "x" },
    });
    const user = await openCampaign(CLAIM_DRAFT, { inbox_enabled: true });
    expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));

    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /changed since you opened it/,
    );
  });

  it("blocks approval when a list retry brings in a newer version than the copy on screen", async () => {
    /*
     * 409 CAMPAIGN_CHANGED, the reselecting reload fails, then Retry returns
     * the author's newer save (v2). The editor still shows v1, so approving
     * now would sign off copy the approver never saw.
     */
    state.mayApprove = true;
    state.adminId = "admin-b";
    const v1: Row = { ...CLAIM_DRAFT, updated_at: "2026-09-27T02:00:00.000Z" };
    const v2: Row = {
      ...v1,
      copy: { en: { title: "Hi", body: "Earn 50% back" } },
      updated_at: "2026-09-27T02:05:00.000Z",
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([v1], { inbox_enabled: true }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(listOf([v2], { inbox_enabled: true }));
    api.approveNotificationCampaign
      .mockRejectedValueOnce({
        status: 409,
        data: { statusCode: 409, code: "CAMPAIGN_CHANGED", message: "x" },
      })
      .mockResolvedValueOnce({ ...v2, approved_by: "admin-b" });
    const user = await selectDraft();
    expect(screen.getByDisplayValue("Earn 5% back")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    await user.click(
      await screen.findByRole("button", { name: "Retry loading campaigns" }),
    );
    await screen.findByRole("button", { name: "Songkran" });

    // The editor still shows v1 while the list now holds v2.
    expect(screen.getByDisplayValue("Earn 5% back")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Approve campaign" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByText(/newer version of this campaign was saved/i),
    ).toBeTruthy();
    expect(api.approveNotificationCampaign).toHaveBeenCalledTimes(1);

    // Reloading shows v2; approving then pins v2, the copy now on screen.
    await user.click(
      screen.getByRole("button", { name: "Reload the latest version" }),
    );
    expect(await screen.findByDisplayValue("Earn 50% back")).toBeTruthy();
    expect(screen.queryByText(/newer version of this campaign/i)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    await waitFor(() =>
      expect(api.approveNotificationCampaign).toHaveBeenLastCalledWith(
        "c1",
        v2.updated_at,
        "TH",
      ),
    );
  });

  it("does not mistake its own approval for a newer version", async () => {
    // Approving writes the campaign, so the reloaded row has a later
    // updated_at even though its copy is the one on screen.
    state.mayApprove = true;
    state.adminId = "admin-b";
    const v1: Row = { ...CLAIM_DRAFT, updated_at: "2026-09-27T02:00:00.000Z" };
    const approved: Row = {
      ...v1,
      approved_by: "admin-b",
      approved_at: "2026-09-27T02:10:00.000Z",
      updated_at: "2026-09-27T02:10:00.000Z",
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([v1], { inbox_enabled: true }))
      .mockResolvedValue(listOf([approved], { inbox_enabled: true }));
    api.approveNotificationCampaign.mockResolvedValue(approved);
    const user = await selectDraft();

    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));

    expect(await screen.findByText(/You approved/)).toBeTruthy();
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    expect(screen.queryByText(/newer version of this campaign/i)).toBeNull();
  });

  it("keeps the view stale when an approval comes back holding newer copy", async () => {
    /*
     * This admin already approved the author's newer save in another tab, so
     * the API treats this click as a retry and returns the stored row as is.
     * That row is not the copy on screen, so its version must not be adopted
     * as the one shown — or the stale guard would stop firing.
     */
    state.mayApprove = true;
    state.adminId = "admin-b";
    const v1: Row = { ...CLAIM_DRAFT, updated_at: "2026-09-27T02:00:00.000Z" };
    const approvedV2: Row = {
      ...v1,
      copy: { en: { title: "Hi", body: "Earn 50% back" } },
      approved_by: "admin-b",
      approved_at: "2026-09-27T02:10:00.000Z",
      updated_at: "2026-09-27T02:10:00.000Z",
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([v1], { inbox_enabled: true }))
      .mockResolvedValue(listOf([approvedV2], { inbox_enabled: true }));
    api.approveNotificationCampaign.mockResolvedValue(approvedV2);
    const user = await selectDraft();

    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );

    expect(screen.getByDisplayValue("Earn 5% back")).toBeTruthy();
    expect(
      await screen.findByText(/newer version of this campaign was saved/i),
    ).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalledWith(
      expect.stringMatching(/can now be sent/),
    );
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await screen.findByText(/1420 member\(s\) match/);
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
  });

  it("explains a promotional-lock refusal and locks Promotional", async () => {
    api.sendNotificationCampaign.mockRejectedValue({
      status: 409,
      data: { statusCode: 409, code: "PROMO_UPDATES_LOCKED", message: "x" },
    });
    const user = await openCampaign(
      {
        ...INBOX_DRAFT,
        category: "promotional",
        expires_at: "2026-10-20T02:00:00.000Z",
        approval_required: true,
        approved_by: "admin-b",
        approved_at: "2026-09-27T03:00:00.000Z",
      },
      { inbox_enabled: true, promo_updates_enabled: true },
    );
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Promotional updates are locked until the legal review is complete/,
    );
    expect(screen.queryByText(/1420 member\(s\) match/)).toBeNull();
    expect(screen.getByText("Locked — legal review")).toBeTruthy();
  });

  it("explains an in-app switched-off refusal on send", async () => {
    api.sendNotificationCampaign.mockRejectedValue({
      status: 503,
      data: { statusCode: 503, code: "CAMPAIGN_INBOX_DISABLED", message: "x" },
    });
    const user = await openCampaign(INBOX_DRAFT, { inbox_enabled: true });
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /In-app updates are switched off on this environment/,
    );
  });

  it("will not offer a send for an in-app campaign while In-app is off", async () => {
    const user = await openCampaign(INBOX_DRAFT);
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await screen.findByText(/1420 member\(s\) match/);
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
  });

  it("retracts a sent update only with a reason and a confirmation", async () => {
    const user = await openCampaign(
      { ...INBOX_DRAFT, status: "sent", recipient_count: 1420 },
      { inbox_enabled: true },
    );
    await user.click(
      screen.getByRole("button", { name: "Retract from members' feeds…" }),
    );
    const confirm = screen.getByRole("button", { name: "Yes, retract update" });
    expect(confirm).toHaveProperty("disabled", true);
    await user.type(screen.getByLabelText("Retract reason"), "Wrong shop list");
    await user.click(confirm);
    await waitFor(() =>
      expect(api.retractNotificationCampaign).toHaveBeenCalledWith(
        "c1",
        "Wrong shop list",
        "TH",
      ),
    );
  });

  it("shows the record of a retracted update instead of the action", async () => {
    await openCampaign(
      {
        ...INBOX_DRAFT,
        status: "sent",
        recipient_count: 1420,
        retracted_at: "2026-09-27T05:00:00.000Z",
        retract_reason: "Wrong shop list",
      },
      { inbox_enabled: true },
    );
    expect(
      screen.getByText(
        /Retracted from members' feeds on 27\/09\/2026, 12:00 ICT/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Wrong shop list/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Retract from members' feeds…" }),
    ).toBeNull();
  });

  it("does not offer retract to a read-only admin", async () => {
    state.mayManage = false;
    await openCampaign(
      { ...INBOX_DRAFT, status: "sent", recipient_count: 1420 },
      { inbox_enabled: true },
    );
    expect(
      screen.queryByRole("button", { name: "Retract from members' feeds…" }),
    ).toBeNull();
  });

  it("explains a schedule held because promotional updates are locked", async () => {
    await openCampaign(
      {
        ...INBOX_DRAFT,
        status: "review_required",
        schedule_review_reason: "promo_locked",
      },
      { inbox_enabled: true },
    );
    expect(screen.getByText(/Promotional updates are locked/)).toBeTruthy();
  });
});

describe("NotificationCampaignComposer — Send carries the version on screen (#5265)", () => {
  /** The API's words for a send whose campaign changed since the screen read it. */
  const CHANGED =
    "This campaign changed while you were reviewing it. Reload it and try again.";
  /** The composer's words once it has re-opened the newer save. */
  const REOPENED =
    "This campaign changed since you opened it. It has been reloaded; check it and try again.";
  const NO_VERSION =
    "The server sent no save time for this campaign, so it cannot be sent yet. Save it to give it one; a second admin then approves it again.";
  const V1: Row = { ...DRAFT, updated_at: "2026-09-27T02:00:00.000Z" };
  /** Another admin's newer save of the same campaign. */
  const V2: Row = {
    ...V1,
    copy: { en: { title: "Hi", body: "Newer body" } },
    updated_at: "2026-09-27T02:05:00.000Z",
  };
  const changed = {
    status: 409,
    data: { statusCode: 409, code: "CAMPAIGN_CHANGED", message: CHANGED },
  };

  /** A send that stays in flight until the test answers it. */
  function sendInFlight() {
    let refuse!: (error: unknown) => void;
    api.sendNotificationCampaign.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    return (error: unknown) =>
      act(async () => {
        refuse(error);
      });
  }

  it("sends the version the editor opened, as page 50 does", async () => {
    const user = await openCampaign(V1);
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    await waitFor(() =>
      expect(api.sendNotificationCampaign).toHaveBeenCalledTimes(1),
    );
    expect(api.sendNotificationCampaign).toHaveBeenCalledWith(
      "c1",
      1420,
      "TH",
      "2026-09-27T02:00:00.000Z",
    );
  });

  it("will not send a campaign the server sent without a save time, and says how to give it one", async () => {
    const { updated_at: _dropped, ...noVersion } = DRAFT;
    void _dropped;
    const user = await openCampaign(noVersion);
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await screen.findByText(/1420 member\(s\) match/);
    expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
    expect(screen.getByText(NO_VERSION)).toBeTruthy();
    expect(api.sendNotificationCampaign).not.toHaveBeenCalled();
  });

  it("re-opens the newer save after a refusal for a changed campaign, and says it was reloaded instead of asking for a reload", async () => {
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([V1]))
      .mockResolvedValue(listOf([V2]));
    api.sendNotificationCampaign.mockRejectedValueOnce(changed);
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    expect(await screen.findByDisplayValue("Newer body")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(REOPENED),
    );
    // The toast, before the reload, carries the server's words.
    expect(toast.error).toHaveBeenCalledWith(CHANGED);
    expect(screen.queryByRole("button", { name: "Yes, send now" })).toBeNull();
    expect(api.sendNotificationCampaign).toHaveBeenCalledTimes(1);
  });

  it("keeps edits typed while a refused send was in flight: the newer save is marked, not opened over them, and the server's words stay", async () => {
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([V1]))
      .mockResolvedValue(listOf([V2]));
    const refuse = sendInFlight();
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    await user.type(screen.getByLabelText("Internal name"), " (edited)");
    await refuse(changed);
    expect(
      await screen.findByText(/newer version of this campaign was saved/i),
    ).toBeTruthy();
    expect(screen.getByDisplayValue("Songkran (edited)")).toBeTruthy();
    expect(screen.getByDisplayValue("There")).toBeTruthy();
    expect(screen.queryByDisplayValue("Newer body")).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(CHANGED),
    );
  });

  it("keeps another campaign opened while a refused send was in flight, and shows nothing about the refused one under it", async () => {
    const other: Row = {
      ...DRAFT,
      id: "c2",
      name: "Payday",
      copy: { en: { title: "Payday", body: "Ready" } },
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([V1, other]))
      .mockResolvedValue(listOf([V2, other]));
    const refuse = sendInFlight();
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    await user.click(screen.getByRole("button", { name: "Payday" }));
    await refuse(changed);
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    await screen.findByRole("button", { name: "Songkran" });
    expect(screen.getByText('Edit "Payday"')).toBeTruthy();
    expect(screen.getByDisplayValue("Ready")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    [
      "CAMPAIGN_SENDING_DISABLED",
      "Campaign sending was switched off on this environment, so this send did not start. Engineering turns it back on; see Feature status for the current state.",
    ],
    [
      "CAMPAIGN_INDEXES_NOT_READY",
      "The campaign indexes are not ready on this environment, so this send did not start. Ask engineering to check them before you send again.",
    ],
  ])(
    "says plainly that this send did not start on the send's coded 503 %s",
    async (code, words) => {
      api.sendNotificationCampaign.mockRejectedValueOnce({
        status: 503,
        data: { statusCode: 503, code, message: "x" },
      });
      const user = await selectDraft();
      await reachConfirmation(user);
      await user.click(screen.getByRole("button", { name: "Yes, send now" }));
      expect((await screen.findByRole("alert")).textContent).toBe(words);
    },
  );

  it("turns Send off with the switched-off reason after a CAMPAIGN_SENDING_DISABLED refusal, even when the list cannot be read again", async () => {
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([DRAFT]))
      .mockRejectedValue(new Error("offline"));
    api.sendNotificationCampaign.mockRejectedValueOnce({
      status: 503,
      data: {
        statusCode: 503,
        code: "CAMPAIGN_SENDING_DISABLED",
        message: "x",
      },
    });
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    await screen.findByRole("button", { name: "Retry loading campaigns" });
    expect(screen.queryByRole("button", { name: "Yes, send now" })).toBeNull();
    expect(screen.getByText(/^Sending campaigns is switched off/)).toBeTruthy();
    expect(api.sendNotificationCampaign).toHaveBeenCalledTimes(1);
  });

  it("reads the list again after a CAMPAIGN_SENDING_DISABLED refusal, so the campaign shows its real state (#5265 review, L1)", async () => {
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([V1]))
      .mockResolvedValue(
        listOf(
          [
            {
              ...V1,
              status: "cancelled",
              updated_at: "2026-09-27T02:06:00.000Z",
            },
          ],
          { sending_enabled: false },
        ),
      );
    api.sendNotificationCampaign.mockRejectedValueOnce({
      status: 503,
      data: {
        statusCode: 503,
        code: "CAMPAIGN_SENDING_DISABLED",
        message: "x",
      },
    });
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    expect(
      await screen.findByText(
        /This campaign is cancelled\s+and cannot be sent again\./,
      ),
    ).toBeTruthy();
    expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2);
  });

  it("keeps Send on after an index refusal: the sending switch is not off, so nothing says it is", async () => {
    api.sendNotificationCampaign.mockRejectedValueOnce({
      status: 503,
      data: {
        statusCode: 503,
        code: "CAMPAIGN_INDEXES_NOT_READY",
        message: "x",
      },
    });
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    await screen.findByRole("alert");
    expect(screen.queryByText(/^Sending campaigns is switched off/)).toBeNull();
    expect(screen.getByRole("button", { name: "Yes, send now" })).toBeTruthy();
    expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(1);
  });

  it("says in plain words that an older API refused the version, so this send did not start (#5265 review, L3)", async () => {
    api.sendNotificationCampaign.mockRejectedValueOnce({
      status: 400,
      data: {
        statusCode: 400,
        message: "property expected_updated_at should not exist",
      },
    });
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The server is older than this page, so this send did not start. Try again after the update.",
    );
  });

  it("keeps the server's words for any other 400 on send", async () => {
    const words = "expected_recipient_count must not be less than 0";
    api.sendNotificationCampaign.mockRejectedValueOnce({
      status: 400,
      data: { statusCode: 400, message: words },
    });
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    expect((await screen.findByRole("alert")).textContent).toBe(words);
  });
});

describe("NotificationCampaignComposer — a save with no clear answer (#5265)", () => {
  /** An edge page: no answer from the API itself. */
  const EDGE = {
    status: 502,
    data: "<html><body>502 Bad Gateway</body></html>",
  };
  /** What the shared axios client rejects with when no answer came back. */
  const NO_ANSWER = new Error(
    "Couldn't reach the server. Check your connection and try again.",
  );
  const EDIT_UNCLEAR =
    "We could not confirm the result, so your changes to Songkran may have been saved. The list is read again: open it to check them before you save again.";

  it("a new campaign's save that gets an edge page says it may have been saved, perhaps twice, and reads the list again", async () => {
    api.createNotificationCampaign.mockRejectedValueOnce(EDGE);
    const user = userEvent.setup();
    render(<NotificationCampaignComposer />);
    await screen.findByRole("button", { name: "Songkran" });
    await user.type(screen.getByLabelText("Internal name"), "Payday push");
    await user.type(
      screen.getByLabelText("English (required) title"),
      "Payday is here",
    );
    await user.type(
      screen.getByLabelText("English (required) body"),
      "Your cashback is ready.",
    );
    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );
    const words =
      "We could not confirm the result, so Payday push may have been saved. The list is read again: check it for Payday push before you save again, or it may be saved twice.";
    expect((await screen.findByRole("alert")).textContent).toBe(words);
    expect(toast.error).toHaveBeenCalledWith(words);
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    expect(api.createNotificationCampaign).toHaveBeenCalledTimes(1);
  });

  it("an edit's save with no answer says the changes may have been saved, and reads the list again", async () => {
    api.updateNotificationCampaign.mockRejectedValueOnce(NO_ANSWER);
    const user = await selectDraft();
    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(EDIT_UNCLEAR);
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
  });

  it("an unclear schedule says the changes may have been saved, and reads the list again", async () => {
    api.updateNotificationCampaign.mockRejectedValueOnce({
      status: 503,
      data: { statusCode: 503, message: "Service Unavailable" },
    });
    const user = await selectDraft();
    const scheduleField = screen.getByLabelText(/Schedule/);
    fireEvent.change(scheduleField, { target: { value: "2026-09-01T09:00" } });
    fireEvent.blur(scheduleField);
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Review schedule" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Yes, schedule campaign" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(EDIT_UNCLEAR);
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
  });

  it("a refused save keeps the server's words and reads nothing again: it saved nothing", async () => {
    const words = "name must be shorter than or equal to 120 characters";
    api.updateNotificationCampaign.mockRejectedValueOnce({
      status: 400,
      data: { statusCode: 400, message: words },
    });
    const user = await selectDraft();
    await user.click(
      screen.getByRole("button", { name: "Save draft without sending" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(words);
    expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(1);
  });
});

describe("NotificationCampaignComposer — every write with no clear answer (#5265 follow-ups to #5683)", () => {
  /** An edge page: no answer from the API itself. */
  const EDGE = {
    status: 502,
    data: "<html><body>502 Bad Gateway</body></html>",
  };
  /** What the shared axios client rejects with when no answer came back. */
  const NO_ANSWER = new Error(
    "Couldn't reach the server. Check your connection and try again.",
  );
  /** A 5xx with no contract code: it can come after the write. */
  const UNCODED_503 = {
    status: 503,
    data: { statusCode: 503, message: "Service Unavailable" },
  };
  const NEW_UNCLEAR =
    "We could not confirm the result, so Payday push may have been saved. The list is read again: check it for Payday push before you save again, or it may be saved twice.";
  const EDIT_UNCLEAR =
    "We could not confirm the result, so your changes to Songkran may have been saved. The list is read again: open it to check them before you save again.";
  const SEND_UNCLEAR =
    "We could not confirm the result, so Songkran may have started sending. The list is read again: check its status before you send it again.";
  const APPROVE_UNCLEAR =
    "We could not confirm the result, so your approval of Songkran may have been saved. The list is read again: check its Second-admin approval before you approve it again.";
  const CANCEL_UNCLEAR =
    "We could not confirm the result, so Songkran may have been cancelled. The list is read again: check its status before you cancel it again.";
  const RETRACT_UNCLEAR =
    "We could not confirm the result, so Songkran may have been retracted from members' feeds. The list is read again: check whether it shows as retracted before you retract it again.";
  const STALE = /newer version of this campaign was saved/i;
  const SAVE = "Save draft without sending";
  /** The save after DRAFT's, five minutes later. */
  const LATER = "2026-09-27T01:05:00.000Z";

  // A one-time answer a failing case never used (a held read, a rejection)
  // must not carry into the next case: `vi.clearAllMocks` keeps them.
  afterEach(() => {
    vi.resetAllMocks();
  });

  /** The next list read stays open until the test answers it. */
  function holdNextRead() {
    let answer!: (value: ReturnType<typeof listOf>) => void;
    api.fetchAdminNotificationCampaigns.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    return (value: ReturnType<typeof listOf>) =>
      act(async () => {
        answer(value);
      });
  }

  async function reachSchedule(user: ReturnType<typeof userEvent.setup>) {
    const scheduleField = screen.getByLabelText(/Schedule/);
    fireEvent.change(scheduleField, { target: { value: "2026-09-01T09:00" } });
    fireEvent.blur(scheduleField);
    await user.click(
      screen.getByRole("button", { name: "Check recipient count" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Review schedule" }),
    );
  }

  it("keeps Save off while the list is read again after an unclear save, so a second press cannot create the campaign twice (#5265, L1)", async () => {
    api.createNotificationCampaign.mockRejectedValueOnce(EDGE);
    const user = userEvent.setup();
    render(<NotificationCampaignComposer />);
    await screen.findByRole("button", { name: "Songkran" });
    await user.type(screen.getByLabelText("Internal name"), "Payday push");
    await user.type(
      screen.getByLabelText("English (required) title"),
      "Payday is here",
    );
    await user.type(
      screen.getByLabelText("English (required) body"),
      "Your cashback is ready.",
    );
    const answer = holdNextRead();
    const save = screen.getByRole("button", { name: SAVE });
    await user.click(save);
    expect((await screen.findByRole("alert")).textContent).toBe(NEW_UNCLEAR);
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    expect(save).toBeDisabled();
    await user.click(save);
    expect(api.createNotificationCampaign).toHaveBeenCalledTimes(1);
    await answer(listOf([DRAFT]));
    await waitFor(() => expect(save).toBeEnabled());
    expect(api.createNotificationCampaign).toHaveBeenCalledTimes(1);
  });

  it("closes the schedule question after an unclear schedule, and keeps Review schedule off until the list read again answers (#5265, L1)", async () => {
    api.updateNotificationCampaign.mockRejectedValueOnce(UNCODED_503);
    const user = await selectDraft();
    await reachSchedule(user);
    const answer = holdNextRead();
    await user.click(
      screen.getByRole("button", { name: "Yes, schedule campaign" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(EDIT_UNCLEAR);
    expect(
      screen.queryByRole("button", { name: "Yes, schedule campaign" }),
    ).toBeNull();
    const review = screen.getByRole("button", { name: "Review schedule" });
    expect(review).toBeDisabled();
    expect(screen.getByRole("button", { name: SAVE })).toBeDisabled();
    await answer(listOf([DRAFT]));
    await waitFor(() => expect(review).toBeEnabled());
    expect(api.updateNotificationCampaign).toHaveBeenCalledTimes(1);
  });

  it("re-opens an edit save that the list read again shows landed, so no stale notice contradicts the 'may have been saved' line (#5265, L2)", async () => {
    const landed: Row = {
      ...DRAFT,
      copy: { en: { title: "Hi", body: "There again" } },
      updated_at: LATER,
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([DRAFT]))
      .mockResolvedValue(listOf([landed]));
    api.updateNotificationCampaign.mockRejectedValueOnce(NO_ANSWER);
    const user = await selectDraft();
    await user.type(screen.getByLabelText("English (required) body"), " again");
    await user.click(screen.getByRole("button", { name: SAVE }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'The list read again shows your changes to "Songkran" saved. Nothing has been sent.',
      ),
    );
    expect(toast.error).toHaveBeenCalledWith(EDIT_UNCLEAR);
    expect(screen.queryByText(STALE)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Unsaved edits are visible/)).toBeNull();
    expect(screen.getByDisplayValue("There again")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Check recipient count" }),
    ).toBeEnabled();
    expect(api.updateNotificationCampaign).toHaveBeenCalledTimes(1);
  });

  it("re-opens an unclear schedule that the list read again shows landed (#5265, L2)", async () => {
    const landed: Row = {
      ...DRAFT,
      status: "scheduled",
      // The instant the picker's 09:00 is in this run's time zone.
      scheduled_at: new Date("2026-09-01T09:00").toISOString(),
      updated_at: LATER,
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([DRAFT]))
      .mockResolvedValue(listOf([landed]));
    api.updateNotificationCampaign.mockRejectedValueOnce(EDGE);
    const user = await selectDraft();
    await reachSchedule(user);
    await user.click(
      screen.getByRole("button", { name: "Yes, schedule campaign" }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'The list read again shows "Songkran" scheduled.',
      ),
    );
    expect(screen.queryByText(STALE)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText('Edit "Songkran"')).toBeTruthy();
  });

  it("keeps the 'may have been saved' line and marks the editor behind when the list read again holds other copy (#5265, L2)", async () => {
    const other: Row = {
      ...DRAFT,
      copy: { en: { title: "Hi", body: "Another admin's body" } },
      updated_at: LATER,
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([DRAFT]))
      .mockResolvedValue(listOf([other]));
    api.updateNotificationCampaign.mockRejectedValueOnce(NO_ANSWER);
    const user = await selectDraft();
    await user.type(screen.getByLabelText("English (required) body"), " again");
    await user.click(screen.getByRole("button", { name: SAVE }));
    expect(await screen.findByText(STALE)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(EDIT_UNCLEAR);
    expect(screen.getByDisplayValue("There again")).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the 'may have been saved' line when the list read again shows the campaign at the version the editor opened: nothing says it landed", async () => {
    api.updateNotificationCampaign.mockRejectedValueOnce(NO_ANSWER);
    const user = await selectDraft();
    // The copy on screen is the saved copy, so only a newer version can say
    // the save landed.
    await user.click(screen.getByRole("button", { name: SAVE }));
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    await screen.findByRole("button", { name: "Songkran" });
    expect(screen.getByRole("alert").textContent).toBe(EDIT_UNCLEAR);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("marks the editor behind after an unclear schedule when the list read again holds the same copy with no send time (another admin's save)", async () => {
    const unscheduled: Row = { ...DRAFT, updated_at: LATER };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([DRAFT]))
      .mockResolvedValue(listOf([unscheduled]));
    api.updateNotificationCampaign.mockRejectedValueOnce(EDGE);
    const user = await selectDraft();
    await reachSchedule(user);
    await user.click(
      screen.getByRole("button", { name: "Yes, schedule campaign" }),
    );
    expect(await screen.findByText(STALE)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(EDIT_UNCLEAR);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps edits typed while an unclear save was in flight, even when the list read again shows the save landed (#5265, L2)", async () => {
    const landed: Row = {
      ...DRAFT,
      copy: { en: { title: "Hi", body: "There again" } },
      updated_at: LATER,
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([DRAFT]))
      .mockResolvedValue(listOf([landed]));
    let fail!: (error: unknown) => void;
    api.updateNotificationCampaign.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const user = await selectDraft();
    await user.type(screen.getByLabelText("English (required) body"), " again");
    await user.click(screen.getByRole("button", { name: SAVE }));
    await user.type(screen.getByLabelText("Internal name"), " (edited)");
    await act(async () => {
      fail(NO_ANSWER);
    });
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    await screen.findByRole("button", { name: "Songkran" });
    expect(screen.getByDisplayValue("Songkran (edited)")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(EDIT_UNCLEAR);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("re-opens the newer save after a schedule refused for a changed campaign, and reads the list only once more: a refusal saved nothing (#5265, L3)", async () => {
    const v2: Row = {
      ...DRAFT,
      copy: { en: { title: "Hi", body: "Newer body" } },
      updated_at: LATER,
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([DRAFT]))
      .mockResolvedValue(listOf([v2]));
    api.updateNotificationCampaign.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, code: "CAMPAIGN_CHANGED", message: "x" },
    });
    const user = await selectDraft();
    await reachSchedule(user);
    await user.click(
      screen.getByRole("button", { name: "Yes, schedule campaign" }),
    );
    expect(await screen.findByDisplayValue("Newer body")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "This campaign changed since you opened it. It has been reloaded; check it and try again.",
      ),
    );
    expect(screen.queryByText(STALE)).toBeNull();
    expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an edge page", EDGE],
    ["no answer", NO_ANSWER],
    ["an uncoded 503", UNCODED_503],
  ])(
    "a send that gets %s says it may have started sending, drops its count and reads the list again",
    async (_label, failure) => {
      api.sendNotificationCampaign.mockRejectedValueOnce(failure);
      const user = await selectDraft();
      await reachConfirmation(user);
      await user.click(screen.getByRole("button", { name: "Yes, send now" }));
      expect((await screen.findByRole("alert")).textContent).toBe(SEND_UNCLEAR);
      expect(toast.error).toHaveBeenCalledWith(SEND_UNCLEAR);
      await waitFor(() =>
        expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
      );
      await screen.findByRole("button", { name: "Songkran" });
      expect(
        screen.queryByRole("button", { name: "Yes, send now" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: /^Send to/ })).toBeNull();
      expect(
        screen.getByText(/Check the recipient count above before sending/),
      ).toBeTruthy();
      expect(api.sendNotificationCampaign).toHaveBeenCalledTimes(1);
    },
  );

  it("shows a send that the list read again finds running as running, with no stale notice", async () => {
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([DRAFT]))
      .mockResolvedValue(
        listOf([
          {
            ...DRAFT,
            status: "sending",
            recipient_count: 1420,
            updated_at: LATER,
          },
        ]),
      );
    api.sendNotificationCampaign.mockRejectedValueOnce(NO_ANSWER);
    const user = await selectDraft();
    await reachConfirmation(user);
    await user.click(screen.getByRole("button", { name: "Yes, send now" }));
    expect(await screen.findByText(/^Sending to 1420 member/)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(SEND_UNCLEAR);
    expect(screen.queryByText(STALE)).toBeNull();
  });

  it("an approval with no answer says it may have been saved, and keeps Approve off while the list is read again", async () => {
    state.mayApprove = true;
    state.adminId = "admin-b";
    api.approveNotificationCampaign.mockRejectedValueOnce(NO_ANSWER);
    const user = await openCampaign(CLAIM_DRAFT, { inbox_enabled: true });
    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    const answer = holdNextRead();
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      APPROVE_UNCLEAR,
    );
    expect(toast.error).toHaveBeenCalledWith(APPROVE_UNCLEAR);
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    const approve = screen.getByRole("button", { name: "Approve campaign" });
    expect(approve).toBeDisabled();
    await answer(listOf([CLAIM_DRAFT], { inbox_enabled: true }));
    await waitFor(() => expect(approve).toBeEnabled());
    expect(api.approveNotificationCampaign).toHaveBeenCalledTimes(1);
  });

  it("a refused approval keeps its words and reads the list only for a changed campaign: a refusal wrote nothing", async () => {
    state.mayApprove = true;
    state.adminId = "admin-b";
    api.approveNotificationCampaign.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, code: "APPROVAL_NOT_ALLOWED", message: "x" },
    });
    const user = await openCampaign(CLAIM_DRAFT, { inbox_enabled: true });
    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Only a draft, scheduled or review-required campaign can be approved.",
    );
    expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(1);
  });

  it("takes the version of an approval that the list read again shows landed, so the editor is not marked as behind its own approval", async () => {
    state.mayApprove = true;
    state.adminId = "admin-b";
    const approved: Row = {
      ...CLAIM_DRAFT,
      approved_by: "admin-b",
      approved_at: LATER,
      updated_at: LATER,
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([CLAIM_DRAFT], { inbox_enabled: true }))
      .mockResolvedValue(listOf([approved], { inbox_enabled: true }));
    api.approveNotificationCampaign.mockRejectedValueOnce(EDGE);
    const user = await selectDraft();
    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'The list read again shows your approval of "Songkran" saved.',
      ),
    );
    expect(screen.getByText(/You approved/)).toBeTruthy();
    expect(screen.queryByText(STALE)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the editor behind when the list read again holds an approval of other copy", async () => {
    state.mayApprove = true;
    state.adminId = "admin-b";
    const approvedOther: Row = {
      ...CLAIM_DRAFT,
      copy: { en: { title: "Hi", body: "Earn 50% back" } },
      approved_by: "admin-b",
      approved_at: LATER,
      updated_at: LATER,
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([CLAIM_DRAFT], { inbox_enabled: true }))
      .mockResolvedValue(listOf([approvedOther], { inbox_enabled: true }));
    api.approveNotificationCampaign.mockRejectedValueOnce(EDGE);
    const user = await selectDraft();
    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    expect(await screen.findByText(STALE)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(APPROVE_UNCLEAR);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the editor behind when the list read again holds the copy on screen approved by another admin: this admin's approval is not shown as saved", async () => {
    state.mayApprove = true;
    state.adminId = "admin-b";
    const approvedByOther: Row = {
      ...CLAIM_DRAFT,
      approved_by: "admin-c",
      approved_at: LATER,
      updated_at: LATER,
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(listOf([CLAIM_DRAFT], { inbox_enabled: true }))
      .mockResolvedValue(listOf([approvedByOther], { inbox_enabled: true }));
    api.approveNotificationCampaign.mockRejectedValueOnce(EDGE);
    const user = await selectDraft();
    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    await screen.findByRole("button", { name: "Songkran" });
    expect(screen.getByText(/Another admin approved/)).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(APPROVE_UNCLEAR);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("leaves another campaign opened during an unclear approval as it is: it does not take the approved campaign's version", async () => {
    state.mayApprove = true;
    state.adminId = "admin-b";
    const other: Row = {
      ...DRAFT,
      id: "c2",
      name: "Payday",
      copy: { en: { title: "Payday", body: "Ready" } },
    };
    const approved: Row = {
      ...CLAIM_DRAFT,
      approved_by: "admin-b",
      approved_at: LATER,
      updated_at: LATER,
    };
    api.fetchAdminNotificationCampaigns
      .mockResolvedValueOnce(
        listOf([CLAIM_DRAFT, other], { inbox_enabled: true }),
      )
      .mockResolvedValue(listOf([approved, other], { inbox_enabled: true }));
    let fail!: (error: unknown) => void;
    api.approveNotificationCampaign.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const user = await selectDraft();
    await user.click(screen.getByRole("button", { name: "Approve campaign" }));
    await user.click(screen.getByRole("button", { name: "Yes, approve" }));
    await user.click(screen.getByRole("button", { name: "Payday" }));
    await act(async () => {
      fail(EDGE);
    });
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    await screen.findByRole("button", { name: "Songkran" });
    expect(screen.getByText('Edit "Payday"')).toBeTruthy();
    expect(screen.queryByText(STALE)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows nothing about an unclear cancel under another campaign opened while it ran (the toast said it)", async () => {
    const sending: Row = { ...DRAFT, status: "sending", recipient_count: 1420 };
    const other: Row = {
      ...DRAFT,
      id: "c2",
      name: "Payday",
      copy: { en: { title: "Payday", body: "Ready" } },
    };
    api.fetchAdminNotificationCampaigns.mockResolvedValue(
      listOf([sending, other]),
    );
    let fail!: (error: unknown) => void;
    api.cancelNotificationCampaign.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const user = await selectDraft();
    await user.click(screen.getByRole("button", { name: "Cancel this send" }));
    await user.click(
      screen.getByRole("button", { name: "Yes, cancel remaining delivery" }),
    );
    await user.click(screen.getByRole("button", { name: "Payday" }));
    await act(async () => {
      fail(EDGE);
    });
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    await screen.findByRole("button", { name: "Songkran" });
    expect(screen.getByText('Edit "Payday"')).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(toast.error).toHaveBeenCalledWith(CANCEL_UNCLEAR);
  });

  it("a cancel with no clear answer says it may have been cancelled, closes its question and reads the list again", async () => {
    api.fetchAdminNotificationCampaigns.mockResolvedValue(
      listOf([{ ...DRAFT, status: "sending", recipient_count: 1420 }]),
    );
    api.cancelNotificationCampaign.mockRejectedValueOnce(EDGE);
    const user = await selectDraft();
    await user.click(screen.getByRole("button", { name: "Cancel this send" }));
    await user.click(
      screen.getByRole("button", { name: "Yes, cancel remaining delivery" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(CANCEL_UNCLEAR);
    expect(toast.error).toHaveBeenCalledWith(CANCEL_UNCLEAR);
    expect(
      screen.queryByRole("button", { name: "Yes, cancel remaining delivery" }),
    ).toBeNull();
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    expect(api.cancelNotificationCampaign).toHaveBeenCalledTimes(1);
  });

  it("keeps Cancel this send off while the list is read again after an unclear cancel", async () => {
    const sending: Row = { ...DRAFT, status: "sending", recipient_count: 1420 };
    api.fetchAdminNotificationCampaigns.mockResolvedValue(listOf([sending]));
    api.cancelNotificationCampaign.mockRejectedValueOnce(NO_ANSWER);
    const user = await selectDraft();
    await user.click(screen.getByRole("button", { name: "Cancel this send" }));
    const answer = holdNextRead();
    await user.click(
      screen.getByRole("button", { name: "Yes, cancel remaining delivery" }),
    );
    await screen.findByRole("alert");
    const cancel = screen.getByRole("button", { name: "Cancel this send" });
    expect(cancel).toBeDisabled();
    await answer(listOf([sending]));
    await waitFor(() => expect(cancel).toBeEnabled());
  });

  it("a retract with no answer says it may have been retracted, and keeps Retract off while the list is read again", async () => {
    const sent: Row = { ...INBOX_DRAFT, status: "sent", recipient_count: 1420 };
    api.retractNotificationCampaign.mockRejectedValueOnce(NO_ANSWER);
    const user = await openCampaign(sent, { inbox_enabled: true });
    await user.click(
      screen.getByRole("button", { name: "Retract from members' feeds…" }),
    );
    await user.type(screen.getByLabelText("Retract reason"), "Wrong shop list");
    const answer = holdNextRead();
    await user.click(
      screen.getByRole("button", { name: "Yes, retract update" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      RETRACT_UNCLEAR,
    );
    expect(toast.error).toHaveBeenCalledWith(RETRACT_UNCLEAR);
    await waitFor(() =>
      expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(2),
    );
    const retract = screen.getByRole("button", {
      name: "Retract from members' feeds…",
    });
    expect(retract).toBeDisabled();
    await answer(listOf([sent], { inbox_enabled: true }));
    await waitFor(() => expect(retract).toBeEnabled());
    expect(api.retractNotificationCampaign).toHaveBeenCalledTimes(1);
  });

  it("a refused cancel keeps the server's words and reads nothing again: it wrote nothing", async () => {
    const words = "This campaign is not sending any more.";
    api.fetchAdminNotificationCampaigns.mockResolvedValue(
      listOf([{ ...DRAFT, status: "sending", recipient_count: 1420 }]),
    );
    api.cancelNotificationCampaign.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, message: words },
    });
    const user = await selectDraft();
    await user.click(screen.getByRole("button", { name: "Cancel this send" }));
    await user.click(
      screen.getByRole("button", { name: "Yes, cancel remaining delivery" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(words);
    expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(1);
  });

  it("a refused retract keeps its words and reads nothing again: it wrote nothing", async () => {
    api.retractNotificationCampaign.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, code: "RETRACT_NOT_ALLOWED", message: "x" },
    });
    const user = await openCampaign(
      { ...INBOX_DRAFT, status: "sent", recipient_count: 1420 },
      { inbox_enabled: true },
    );
    await user.click(
      screen.getByRole("button", { name: "Retract from members' feeds…" }),
    );
    await user.type(screen.getByLabelText("Retract reason"), "Wrong shop list");
    await user.click(
      screen.getByRole("button", { name: "Yes, retract update" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Only a sent campaign can be retracted. A campaign still sending is stopped with Cancel, which also hides it from members.",
    );
    expect(api.fetchAdminNotificationCampaigns).toHaveBeenCalledTimes(1);
  });
});
