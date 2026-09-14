// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import NotificationCampaignComposer from "./NotificationCampaignComposer";

const state = vi.hoisted(() => ({ mayManage: true, market: "TH" }));

const api = vi.hoisted(() => ({
  fetchAdminNotificationCampaigns: vi.fn(),
  previewNotificationCampaignAudience: vi.fn(),
  createNotificationCampaign: vi.fn(),
  updateNotificationCampaign: vi.fn(),
  sendNotificationCampaign: vi.fn(),
  cancelNotificationCampaign: vi.fn(),
}));

vi.mock("@/lib/notificationCampaignApi", () => api);

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "notification:manage" ? state.mayManage : true,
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

const DRAFT = {
  id: "c1",
  name: "Songkran",
  status: "draft" as const,
  copy: { en: { title: "Hi", body: "There" } },
  audience: {},
  scheduled_at: null,
  sent_at: null,
  recipient_count: 0,
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.mayManage = true;
  state.market = "TH";
  api.fetchAdminNotificationCampaigns.mockResolvedValue([DRAFT]);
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
    await user.click(screen.getByRole("radio", { name: "Email only" }));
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
    await user.click(screen.getByRole("radio", { name: "Email only" }));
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
    // The confirmed count travels to the API, which refuses on any drift.
    expect(api.sendNotificationCampaign.mock.calls[0]).toEqual([
      "c1",
      1420,
      "TH",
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
    api.fetchAdminNotificationCampaigns.mockResolvedValue([
      { ...DRAFT, status: "sending", recipient_count: 1420 },
    ]);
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
    api.fetchAdminNotificationCampaigns.mockResolvedValue([
      { ...DRAFT, status: "sent", recipient_count: 1420 },
    ]);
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
    api.fetchAdminNotificationCampaigns.mockResolvedValue([
      {
        ...DRAFT,
        status: "review_required",
        scheduled_at: "2026-09-01T02:00:00.000Z",
        scheduled_recipient_count: 100,
        schedule_actual_recipient_count: 120,
        schedule_review_reason: "audience_drift",
      },
    ]);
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
    let resolveTh: ((value: (typeof DRAFT)[]) => void) | undefined;
    let resolveVn: ((value: (typeof DRAFT)[]) => void) | undefined;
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

    resolveVn?.([{ ...DRAFT, id: "vn1", name: "Tet" }]);
    expect(await screen.findByRole("button", { name: "Tet" })).toBeTruthy();
    resolveTh?.([DRAFT]);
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
      .mockResolvedValueOnce([DRAFT]);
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
});
