// @vitest-environment happy-dom
/**
 * Campaigns and email, redesign page 50 (#4239), slice 1: one render test per
 * Campaigns board (1A, 1B, 1C, 1D, 1F, 1G), the second admin (D5, the API's
 * answer per campaign), the roles, the server's words, accessible names and
 * Escape. The API module is mocked per test with a fresh query client, so
 * the page's real hooks run and each state really renders.
 */
import type { NotificationCampaign } from "@gogocash/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  list: vi.fn(),
  preview: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  send: vi.fn(),
  cancel: vi.fn(),
  approve: vi.fn(),
  adminId: "admin-a" as string | null,
  apiRole: "superadmin" as string | undefined,
  perms: new Set<string>([
    "notification:view",
    "notification:manage",
    "notification:approve",
  ]),
  global: true,
}));

vi.mock("@/lib/notificationCampaignApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notificationCampaignApi")>()),
  fetchAdminNotificationCampaigns: h.list,
  previewNotificationCampaignAudience: h.preview,
  createNotificationCampaign: h.create,
  updateNotificationCampaign: h.update,
  sendNotificationCampaign: h.send,
  cancelNotificationCampaign: h.cancel,
  approveNotificationCampaign: h.approve,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: h.adminId ? { user: { id: h.adminId } } : null,
    status: h.adminId ? "authenticated" : "unauthenticated",
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.apiRole,
    can: (permission: string) => h.perms.has(permission),
    canMutateGlobal: h.global,
  }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import { makeQueryClient } from "@/lib/query/queryClient";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";
import {
  expectOnCardFace,
  stubViewport,
} from "@/redesign/testing/stackedCards";

import CampaignsPage from "./CampaignsPage";

/** 15/11/2026 12:00 in Bangkok. */
const NOW = new Date("2026-11-15T05:00:00.000Z");
const SENDING_OFF =
  "Sending is switched off on this environment. You can still write, count, save, approve and cancel campaigns, but nothing is sent until it is switched on.";
const PREVIEW = {
  recipient_count: 1420,
  reachable_count: 300,
  email_reachable_count: 120,
};

function campaign(
  over: Partial<NotificationCampaign> = {},
): NotificationCampaign {
  return {
    id: "cmp-0001-aaaaaaaa",
    name: "Songkran cashback week",
    status: "draft",
    copy: {
      en: {
        title: "Cashback week is here",
        body: "Shop your favourite brands this week.",
      },
      th: {
        title: "สัปดาห์เงินคืนมาแล้ว",
        body: "ช้อปแบรนด์โปรดของคุณสัปดาห์นี้",
      },
    },
    audience: { markets: ["TH"], countries: ["TH"] },
    channels: ["push", "email"],
    scheduled_at: null,
    sent_at: null,
    recipient_count: 0,
    approval_required: true,
    created_by: "admin-b",
    updated_by: "admin-b",
    created_at: "2026-11-01T03:00:00.000Z",
    updated_at: "2026-11-01T03:00:00.000Z",
    ...over,
  };
}

const WAITING = campaign();
const OWN = campaign({
  id: "cmp-0002-bbbbbbbb",
  name: "Weekend shopping reminder",
  created_by: "admin-a",
  updated_by: "admin-a",
});
const EDITED_BY_ME = campaign({
  id: "cmp-0003-cccccccc",
  name: "Payday reminder",
  updated_by: "admin-a",
});
const SCHEDULED = campaign({
  id: "cmp-0004-dddddddd",
  name: "New brands this week",
  status: "scheduled",
  scheduled_at: "2026-11-20T03:00:00.000Z",
  approval_required: false,
});
const SENT = campaign({
  id: "cmp-0005-eeeeeeee",
  name: "Wallet update",
  copy: {
    en: { title: "Your wallet has a new look", body: "Open it to see." },
  },
  status: "sent",
  sent_at: "2026-11-10T02:00:00.000Z",
  recipient_count: 1420,
  approval_required: false,
});
const OLD_SENT = campaign({
  id: "cmp-0006-ffffffff",
  name: "October recap",
  copy: { en: { title: "Your October", body: "A look back." } },
  status: "sent",
  sent_at: "2026-10-20T05:00:00.000Z",
  recipient_count: 900,
  approval_required: false,
});
const PLAIN = campaign({
  id: "cmp-0007-gggggggg",
  name: "Bank holiday notice",
  channels: ["email"],
  approval_required: false,
  created_by: "admin-a",
  updated_by: "admin-a",
});
const CANCELLED = campaign({
  id: "cmp-0008-hhhhhhhh",
  name: "Old test message",
  status: "cancelled",
  approval_required: false,
});
const ALL = [
  WAITING,
  OWN,
  EDITED_BY_ME,
  SCHEDULED,
  SENT,
  OLD_SENT,
  PLAIN,
  CANCELLED,
];
/**
 * Bank holiday notice as the API answers a campaign it would send since D5
 * (#4232): it needs a second admin, and admin-c approved it, which moved its
 * save time. The Send tests of #5265 item 6 run on it (round 2, L3).
 */
const APPROVED_PLAIN: NotificationCampaign = {
  ...PLAIN,
  approval_required: true,
  approved_by: "admin-c",
  approved_at: "2026-11-01T04:00:00.000Z",
  updated_at: "2026-11-01T04:00:00.000Z",
};
const WITH_APPROVED_PLAIN = [...ALL.slice(0, 6), APPROVED_PLAIN, CANCELLED];

function listOf(
  campaigns: NotificationCampaign[],
  flags: { sending?: boolean; inbox?: boolean; promo?: boolean } = {},
) {
  return {
    campaigns,
    sendingEnabled: flags.sending ?? true,
    inboxEnabled: flags.inbox ?? false,
    promoUpdatesEnabled: flags.promo ?? false,
  };
}

/** What the shared axios client rejects with: the response, `{ status, data }`. */
function refusal(status: number, message: string, code?: string) {
  return {
    status,
    data: { statusCode: status, message, ...(code ? { code } : {}) },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function renderPage() {
  const client = makeQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <CampaignsPage />
    </QueryClientProvider>,
  );
  return { client, ...view };
}

type User = ReturnType<typeof userEvent.setup>;

async function openCampaign(user: User, name: string) {
  await user.click(await screen.findByRole("button", { name: `Open ${name}` }));
  return screen.getByRole("dialog", { name });
}

async function openNewCampaign(user: User) {
  await screen.findByRole("table", { name: "Campaigns" });
  await user.click(screen.getByRole("button", { name: "New campaign" }));
  return screen.getByRole("dialog", { name: "New campaign" });
}

async function fillRequired(user: User, panel: HTMLElement) {
  await user.type(
    within(panel).getByRole("textbox", { name: "Internal name" }),
    "Payday push",
  );
  await user.type(
    within(within(panel).getByRole("group", { name: "Title" })).getByRole(
      "textbox",
      {
        name: "English",
      },
    ),
    "Payday is here",
  );
  await user.type(
    within(within(panel).getByRole("group", { name: "Message" })).getByRole(
      "textbox",
      { name: "English" },
    ),
    "Your cashback is ready.",
  );
}

function rowOf(name: string): HTMLElement {
  const row = screen
    .getByRole("button", { name: `Open ${name}` })
    .closest('[role="row"]');
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${name}`);
  return row;
}

function frame(label: string): HTMLElement {
  return screen.getByRole("button", { name: new RegExp(`^${label}`) });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.adminId = "admin-a";
  h.apiRole = "superadmin";
  h.perms = new Set([
    "notification:view",
    "notification:manage",
    "notification:approve",
  ]);
  h.global = true;
  h.list.mockResolvedValue(listOf(ALL));
  h.preview.mockResolvedValue(PREVIEW);
  // clearAllMocks keeps a mock's answer, so no test's write answers reach
  // the next test (#5265 round 2, L3).
  for (const write of [h.create, h.update, h.send, h.cancel, h.approve]) {
    write.mockReset();
  }
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("CampaignsPage (#4239, slice 1)", () => {
  it("1A Campaigns and email: the header, four frames that filter, the status filter, search and the list", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Campaigns and email" }),
    ).toBeInTheDocument();
    const table = await screen.findByRole("table", { name: "Campaigns" });
    expect(within(table).getAllByRole("row")).toHaveLength(1 + 8);
    expect(
      within(table).getByRole("columnheader", { name: "Date" }),
    ).toBeInTheDocument();

    expect(within(frame("Drafts")).getByText("4")).toBeInTheDocument();
    expect(within(frame("Scheduled")).getByText("1")).toBeInTheDocument();
    expect(
      within(frame("Needs a second admin")).getByText("3"),
    ).toBeInTheDocument();
    expect(within(frame("Sent this month")).getByText("1")).toBeInTheDocument();

    const waiting = rowOf("Songkran cashback week");
    expect(
      within(waiting).getByText("Cashback week is here"),
    ).toBeInTheDocument();
    expect(
      within(waiting).getByRole("button", {
        name: "Copy campaign ID cmp-0001-aaaaaaaa",
      }),
    ).toBeInTheDocument();
    expect(within(waiting).getByText("Push · Email")).toBeInTheDocument();
    expect(within(waiting).getByText("Thailand")).toBeInTheDocument();
    expect(within(waiting).getByText("Not scheduled")).toBeInTheDocument();
    expect(
      within(waiting).getByText("Waiting for a second admin"),
    ).toBeInTheDocument();
    const scheduled = rowOf("New brands this week");
    expect(within(scheduled).getByText("20/11/2026")).toBeInTheDocument();
    expect(within(scheduled).getByText("10:00")).toBeInTheDocument();
    expect(
      within(rowOf("Wallet update")).getByText("Sent to 1,420 members"),
    ).toBeInTheDocument();

    await user.click(frame("Needs a second admin"));
    expect(frame("Needs a second admin")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(table).getAllByRole("row")).toHaveLength(1 + 3);
    await user.click(frame("Needs a second admin"));
    expect(within(table).getAllByRole("row")).toHaveLength(1 + 8);

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "sent",
    );
    expect(
      within(screen.getByRole("table", { name: "Campaigns" })).getAllByRole(
        "row",
      ),
    ).toHaveLength(1 + 2);
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "all",
    );
    await user.type(
      screen.getByRole("searchbox", { name: "Search campaigns" }),
      "wallet",
    );
    expect(
      within(screen.getByRole("table", { name: "Campaigns" })).getAllByRole(
        "row",
      ),
    ).toHaveLength(1 + 1);
    await user.type(
      screen.getByRole("searchbox", { name: "Search campaigns" }),
      "zz",
    );
    expect(
      screen.getByText("No campaigns match these filters"),
    ).toBeInTheDocument();
  });

  it("1A with no campaigns: the empty state names the market", async () => {
    h.list.mockResolvedValue(listOf([]));
    renderPage();
    expect(
      await screen.findByText("No campaigns in Thailand yet"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
  });

  it("1F Loading: grey blocks shaped like the frames and the list, and New campaign waits", () => {
    h.list.mockReturnValue(new Promise(() => {}));
    renderPage();
    const labels = screen
      .getAllByRole("status")
      .map((node) => node.textContent);
    expect(labels).toEqual(
      expect.arrayContaining(["Loading campaign counts", "Loading campaigns"]),
    );
    expect(screen.getByRole("button", { name: "New campaign" })).toBeDisabled();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("1G Could not load: the server's words and Try again", async () => {
    const user = userEvent.setup();
    h.list
      .mockRejectedValueOnce(refusal(500, "Internal server error"))
      .mockResolvedValueOnce(listOf(ALL));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load campaigns"),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText("Internal server error"),
    ).toBeInTheDocument();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("table", { name: "Campaigns" }),
    ).toBeInTheDocument();
    expect(h.list).toHaveBeenCalledTimes(2);
  });

  it("1B New campaign: a 440px side panel with the drawn fields; Save draft saves a draft with no time and never sends", async () => {
    const user = userEvent.setup();
    const saved = deferred<NotificationCampaign>();
    h.create.mockReturnValue(saved.promise);
    renderPage();
    const panel = await openNewCampaign(user);
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByRole("checkbox", { name: "Push" })).toBeChecked();
    expect(
      within(panel).getByRole("checkbox", { name: "Email" }),
    ).not.toBeChecked();
    expect(
      within(panel).getByRole("textbox", { name: "Countries" }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("textbox", { name: "Membership tiers" }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("textbox", {
        name: "Opens in the app (optional)",
      }),
    ).toBeInTheDocument();
    expect(within(panel).getByText("Saving never sends.")).toBeInTheDocument();

    await fillRequired(user, panel);
    await user.type(
      within(within(panel).getByRole("group", { name: "Title" })).getByRole(
        "textbox",
        {
          name: "Thai (optional)",
        },
      ),
      "ถึงวันเงินเดือนแล้ว",
    );
    await user.type(
      within(within(panel).getByRole("group", { name: "Message" })).getByRole(
        "textbox",
        { name: "Thai (optional)" },
      ),
      "เงินคืนของคุณพร้อมแล้ว",
    );
    await user.type(
      within(panel).getByRole("textbox", { name: "Countries" }),
      "TH{Enter}",
    );
    fireEvent.change(within(panel).getByLabelText("Send at (optional)"), {
      target: { value: "2026-11-20T10:00" },
    });
    await user.click(within(panel).getByRole("button", { name: "Save draft" }));

    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    expect(h.create).toHaveBeenCalledWith(
      {
        name: "Payday push",
        copy: {
          en: { title: "Payday is here", body: "Your cashback is ready." },
          th: { title: "ถึงวันเงินเดือนแล้ว", body: "เงินคืนของคุณพร้อมแล้ว" },
        },
        audience: { countries: ["TH"], membership_tiers: [] },
        channels: ["push"],
        scheduled_at: null,
      },
      "TH",
    );
    expect(screen.queryByText(/You saved/)).toBeNull();
    await act(async () => {
      saved.resolve(
        campaign({
          id: "cmp-0009-iiiiiiii",
          name: "Payday push",
          approval_required: false,
          created_by: "admin-a",
          updated_by: "admin-a",
        }),
      );
    });
    expect(
      await screen.findByText(
        "You saved Payday push as a draft. Nothing was sent.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "New campaign" })).toBeNull();
    expect(h.send).not.toHaveBeenCalled();
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2));
  });

  it("1B Count who gets it asks for the number only, and the count goes stale when the audience changes", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openNewCampaign(user);
    await fillRequired(user, panel);
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await waitFor(() =>
      expect(h.preview).toHaveBeenCalledWith(
        { countries: [], membership_tiers: [] },
        "TH",
      ),
    );
    expect(
      await within(panel).findByText("1,420 members get it."),
    ).toBeInTheDocument();
    await user.type(
      within(panel).getByRole("textbox", { name: "Membership tiers" }),
      "gogopass{Enter}",
    );
    expect(within(panel).queryByText("1,420 members get it.")).toBeNull();
    expect(
      within(panel).getByText("The audience changed. Count again."),
    ).toBeInTheDocument();
    fireEvent.change(within(panel).getByLabelText("Send at (optional)"), {
      target: { value: "2026-11-20T10:00" },
    });
    expect(
      within(panel).getByRole("button", { name: "Send for approval" }),
    ).toBeDisabled();
    expect(
      within(panel).getByText(
        "Count who gets it first: the count is saved with the send time.",
      ),
    ).toBeInTheDocument();
  });

  it("1B Send for approval with a send time asks first, saves the Bangkok time with the count shown, and follows the API's answer", async () => {
    const user = userEvent.setup();
    h.create.mockResolvedValue(
      campaign({
        id: "cmp-0009-iiiiiiii",
        name: "Payday push",
        status: "scheduled",
        scheduled_at: "2026-11-20T03:00:00.000Z",
        created_by: "admin-a",
        updated_by: "admin-a",
      }),
    );
    renderPage();
    const panel = await openNewCampaign(user);
    await fillRequired(user, panel);
    fireEvent.change(within(panel).getByLabelText("Send at (optional)"), {
      target: { value: "2026-11-20T10:00" },
    });
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it.");
    await user.click(
      within(panel).getByRole("button", { name: "Send for approval" }),
    );
    expect(h.create).not.toHaveBeenCalled();
    const ask = screen.getByRole("dialog", { name: "Schedule Payday push?" });
    expect(ask).toHaveTextContent("20/11/2026 · 10:00");
    await user.click(
      within(ask).getByRole("button", { name: "Send for approval" }),
    );
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        scheduled_at: "2026-11-20T03:00:00.000Z",
        expected_recipient_count: 1420,
      }),
      "TH",
    );
    expect(
      await screen.findByText(
        "You sent Payday push for approval. A second admin must approve it before it goes.",
      ),
    ).toBeInTheDocument();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("1B In-app is locked while the API says it is off, and can be ticked when it says on", async () => {
    const user = userEvent.setup();
    renderPage();
    let panel = await openNewCampaign(user);
    const locked = within(panel).getByRole("checkbox", { name: "In-app" });
    expect(locked).toBeDisabled();
    expect(locked).toHaveAccessibleDescription("Locked until the legal review");
    cleanup();
    h.list.mockResolvedValue(listOf(ALL, { inbox: true }));
    renderPage();
    panel = await openNewCampaign(user);
    expect(
      within(panel).getByRole("checkbox", { name: "In-app" }),
    ).toBeEnabled();
    expect(
      within(panel).queryByText("Locked until the legal review"),
    ).toBeNull();
  });

  it("1C Waiting for a second admin: what members read, Send back greyed with Waiting on the server, and Approve that asks first and pins the version on screen", async () => {
    const user = userEvent.setup();
    const answer = deferred<NotificationCampaign>();
    h.approve.mockReturnValue(answer.promise);
    renderPage();
    const panel = await openCampaign(user, "Songkran cashback week");
    expect(panel.className).toContain("w-[440px]");
    expect(
      within(panel).getByText("Cashback week is here"),
    ).toBeInTheDocument();
    expect(within(panel).getByText("สัปดาห์เงินคืนมาแล้ว")).toHaveAttribute(
      "lang",
      "th",
    );
    expect(
      within(panel).getByText("Send back with a note"),
    ).toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: "Send back with a note" }),
    ).toBeNull();
    expect(
      within(panel).getByText("Waiting on the server"),
    ).toBeInTheDocument();

    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    const ask = screen.getByRole("dialog", {
      name: "Approve Songkran cashback week?",
    });
    await user.click(within(ask).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.approve).toHaveBeenCalledTimes(1));
    expect(h.approve).toHaveBeenCalledWith(
      "cmp-0001-aaaaaaaa",
      "2026-11-01T03:00:00.000Z",
      "TH",
    );
    expect(screen.queryByText(/You approved/)).toBeNull();
    await act(async () => {
      answer.resolve({
        ...WAITING,
        approved_by: "admin-a",
        approved_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
      });
    });
    expect(
      await screen.findByText(
        "You approved Songkran cashback week. It can now be sent.",
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2));
  });

  it("the writer never sees Approve on their own campaign, nor its last editor, nor an admin the page cannot name", async () => {
    const user = userEvent.setup();
    renderPage();
    for (const name of ["Weekend shopping reminder", "Payday reminder"]) {
      const panel = await openCampaign(user, name);
      expect(
        within(panel).queryByRole("button", { name: "Approve" }),
      ).toBeNull();
      expect(within(panel).queryByText("Send back with a note")).toBeNull();
      expect(
        within(panel).getByText(
          "You wrote or last edited this campaign, so another admin must approve it.",
        ),
      ).toBeInTheDocument();
      await user.keyboard("{Escape}");
    }
    cleanup();
    h.adminId = null;
    renderPage();
    const unknown = await openCampaign(user, "Songkran cashback week");
    expect(
      within(unknown).queryByRole("button", { name: "Approve" }),
    ).toBeNull();
  });

  it("1C a refused approval closes the question and keeps the server's words; a newer save waits for Show it before Approve signs it", async () => {
    const user = userEvent.setup();
    const words =
      "This campaign changed while you were reviewing it. Reload it and approve again.";
    const NEWER = {
      ...WAITING,
      copy: {
        en: {
          title: "Cashback week, now longer",
          body: "Two more days to shop.",
        },
      },
      updated_at: "2026-11-15T04:00:00.000Z",
    };
    h.approve.mockRejectedValueOnce(refusal(409, words, "CAMPAIGN_CHANGED"));
    renderPage();
    const panel = await openCampaign(user, "Songkran cashback week");
    // Every read after this one returns the writer's newer save.
    h.list.mockResolvedValue(listOf([NEWER, ...ALL.slice(1)]));
    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    const ask = screen.getByRole("dialog", {
      name: "Approve Songkran cashback week?",
    });
    await user.click(within(ask).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "Approve Songkran cashback week?",
        }),
      ).toBeNull(),
    );
    expect(within(panel).getByRole("alert")).toHaveTextContent(words);
    expect(screen.queryByText(/It has been reloaded/)).toBeNull();
    expect(screen.queryByText(/You approved/)).toBeNull();
    expect(
      await within(panel).findByText("A newer version was saved."),
    ).toBeInTheDocument();
    expect(
      within(panel).getByText(
        "Show the newer version first: an approval covers the version on screen.",
      ),
    ).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(
      within(panel).getByText("Cashback week is here"),
    ).toBeInTheDocument();
    expect(within(panel).queryByText("Cashback week, now longer")).toBeNull();
    expect(h.approve).toHaveBeenCalledTimes(1);
    expect(h.approve).toHaveBeenLastCalledWith(
      "cmp-0001-aaaaaaaa",
      "2026-11-01T03:00:00.000Z",
      "TH",
    );

    h.approve.mockResolvedValueOnce({
      ...NEWER,
      approved_by: "admin-a",
      approved_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
    });
    await user.click(within(panel).getByRole("button", { name: "Show it" }));
    expect(
      within(panel).getByText("Cashback week, now longer"),
    ).toBeInTheDocument();
    expect(within(panel).queryByText(words)).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    const again = screen.getByRole("dialog", {
      name: "Approve Songkran cashback week?",
    });
    await user.click(within(again).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.approve).toHaveBeenCalledTimes(2));
    expect(h.approve).toHaveBeenLastCalledWith(
      "cmp-0001-aaaaaaaa",
      "2026-11-15T04:00:00.000Z",
      "TH",
    );
    expect(
      await screen.findByText(
        "You approved Songkran cashback week. It can now be sent.",
      ),
    ).toBeInTheDocument();
  });

  it("1D Sending is switched off: the rule, Send now off with the reason, and writing and counting still work", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(ALL, { sending: false }));
    renderPage();
    expect(await screen.findByText(SENDING_OFF)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New campaign" })).toBeEnabled();
    const panel = await openCampaign(user, "Bank holiday notice");
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    expect(
      await within(panel).findByText("1,420 members get it now."),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeDisabled();
    expect(
      within(panel).getByText("Sending is switched off on this environment."),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toHaveAccessibleDescription(
      "Sending is switched off on this environment.",
    );
  });

  it("Send asks first, with the count the server just gave, and sends exactly that count", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(WITH_APPROVED_PLAIN));
    h.send.mockResolvedValueOnce({
      ...APPROVED_PLAIN,
      status: "sending",
      recipient_count: 1420,
    });
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeDisabled();
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await waitFor(() =>
      expect(h.preview).toHaveBeenCalledWith(PLAIN.audience, "TH"),
    );
    await within(panel).findByText("1,420 members get it now.");
    await user.click(within(panel).getByRole("button", { name: "Send now" }));
    expect(h.send).not.toHaveBeenCalled();
    const ask = screen.getByRole("dialog", {
      name: "Send Bank holiday notice now?",
    });
    const go = within(ask).getByRole("button", {
      name: "Send to 1,420 members",
    });
    expect(go).toBeDisabled();
    await user.click(
      within(ask).getByRole("checkbox", {
        name: "I checked what members read and who gets it.",
      }),
    );
    await user.click(go);
    await waitFor(() =>
      expect(h.send).toHaveBeenCalledWith(
        "cmp-0007-gggggggg",
        1420,
        "TH",
        "2026-11-01T04:00:00.000Z",
      ),
    );
    expect(
      await screen.findByText(
        "You started sending Bank holiday notice to 1,420 members.",
      ),
    ).toBeInTheDocument();
  });

  it("a refusal that changes nothing still closes the question and keeps the server's words in the panel", async () => {
    const user = userEvent.setup();
    const words = "You cannot approve this campaign.";
    h.approve.mockRejectedValueOnce(refusal(403, words));
    renderPage();
    const panel = await openCampaign(user, "Songkran cashback week");
    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    const ask = screen.getByRole("dialog", {
      name: "Approve Songkran cashback week?",
    });
    await user.click(within(ask).getByRole("button", { name: "Approve" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "Approve Songkran cashback week?",
        }),
      ).toBeNull(),
    );
    expect(h.approve).toHaveBeenCalledTimes(1);
    expect(h.approve).toHaveBeenCalledWith(
      "cmp-0001-aaaaaaaa",
      "2026-11-01T03:00:00.000Z",
      "TH",
    );
    expect(within(panel).getByRole("alert")).toHaveTextContent(words);
    expect(screen.queryByText(/You approved/)).toBeNull();
  });

  it("Send now follows the version on screen: a newer save hides it until Show it, and the count goes stale with the version", async () => {
    const user = userEvent.setup();
    const { client } = renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it now.");
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeEnabled();
    h.list.mockResolvedValue(
      listOf([
        ...ALL.slice(0, 6),
        { ...PLAIN, updated_at: "2026-11-15T04:00:00.000Z" },
        CANCELLED,
      ]),
    );
    await act(async () => {
      void client.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    });
    expect(
      await within(panel).findByText("A newer version was saved."),
    ).toBeInTheDocument();
    expect(
      within(panel).queryByRole("button", { name: "Send now" }),
    ).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Show it" }));
    expect(
      within(panel).getByText("The campaign changed. Count again."),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeDisabled();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("a refused send closes the question and keeps the server's words; it never asks again with a stale count", async () => {
    const user = userEvent.setup();
    const words =
      "The audience now resolves to 1388 member(s), not the 1420 you confirmed. Review the audience and try again.";
    h.send.mockRejectedValue(refusal(409, words));
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it now.");
    await user.click(within(panel).getByRole("button", { name: "Send now" }));
    const ask = screen.getByRole("dialog", {
      name: "Send Bank holiday notice now?",
    });
    await user.click(
      within(ask).getByRole("checkbox", {
        name: "I checked what members read and who gets it.",
      }),
    );
    await user.click(
      within(ask).getByRole("button", { name: "Send to 1,420 members" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "Send Bank holiday notice now?",
        }),
      ).toBeNull(),
    );
    expect(within(panel).getByRole("alert")).toHaveTextContent(words);
    expect(
      within(panel).getByText("Count who gets it before you send it."),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeDisabled();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("an approver gets no Approve on a waiting campaign the server sent without a save time", async () => {
    const user = userEvent.setup();
    const { updated_at: _dropped, ...noVersion } = WAITING;
    h.list.mockResolvedValue(listOf([noVersion, ...ALL.slice(1)]));
    renderPage();
    const panel = await openCampaign(user, "Songkran cashback week");
    expect(within(panel).queryByRole("button", { name: "Approve" })).toBeNull();
    expect(
      within(panel).getByText(
        "The server sent no save time for this campaign, so it cannot be approved here.",
      ),
    ).toBeInTheDocument();
  });

  it("two presses of Save draft before the page re-renders create the campaign once", async () => {
    const user = userEvent.setup();
    h.create.mockResolvedValue(
      campaign({
        id: "cmp-0009-iiiiiiii",
        name: "Payday push",
        approval_required: false,
        created_by: "admin-a",
        updated_by: "admin-a",
      }),
    );
    renderPage();
    const panel = await openNewCampaign(user);
    await fillRequired(user, panel);
    const saveDraft = within(panel).getByRole("button", { name: "Save draft" });
    // One act: both clicks land before React re-renders the button as off.
    act(() => {
      fireEvent.click(saveDraft);
      fireEvent.click(saveDraft);
    });
    expect(
      await screen.findByText(
        "You saved Payday push as a draft. Nothing was sent.",
      ),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("Cancel asks first and shows the result only after the server answers", async () => {
    const user = userEvent.setup();
    h.cancel.mockResolvedValue({ ...SCHEDULED, status: "cancelled" });
    renderPage();
    const panel = await openCampaign(user, "New brands this week");
    await user.click(
      within(panel).getByRole("button", { name: "Cancel campaign" }),
    );
    expect(h.cancel).not.toHaveBeenCalled();
    const ask = screen.getByRole("dialog", {
      name: "Cancel New brands this week?",
    });
    await user.click(
      within(ask).getByRole("button", { name: "Cancel campaign" }),
    );
    await waitFor(() =>
      expect(h.cancel).toHaveBeenCalledWith("cmp-0004-dddddddd", "TH"),
    );
    expect(
      await screen.findByText("You cancelled New brands this week."),
    ).toBeInTheDocument();
  });

  it("while the list is read again, New campaign, Approve and Cancel campaign wait", async () => {
    const user = userEvent.setup();
    const { client } = renderPage();
    const panel = await openCampaign(user, "Songkran cashback week");
    expect(
      within(panel).getByRole("button", { name: "Approve" }),
    ).toBeEnabled();
    h.list.mockReturnValueOnce(new Promise(() => {}));
    await act(async () => {
      void client.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    });
    await waitFor(() =>
      expect(
        within(panel).getByRole("button", { name: "Approve" }),
      ).toBeDisabled(),
    );
    expect(
      within(panel).getByRole("button", { name: "Cancel campaign" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "New campaign" })).toBeDisabled();
  });

  it("a viewer (analyst@gogocash.co) sees no edit, send or decision control, and the page still loads", async () => {
    const user = userEvent.setup();
    h.apiRole = "viewer";
    h.perms = new Set(["notification:view"]);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Campaigns" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New campaign" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Member emails" })).toBeNull();
    expect(
      screen.getByText(
        "You can read campaigns here. Writing, approving and sending them needs more access.",
      ),
    ).toBeInTheDocument();
    for (const name of [
      "Songkran cashback week",
      "Bank holiday notice",
      "New brands this week",
    ]) {
      const panel = await openCampaign(user, name);
      for (const control of [
        "Approve",
        "Edit",
        "Cancel campaign",
        "Count who gets it",
        "Send now",
      ]) {
        expect(
          within(panel).queryByRole("button", { name: control }),
        ).toBeNull();
      }
      expect(within(panel).queryByText("Send back with a note")).toBeNull();
      await user.keyboard("{Escape}");
    }
  });

  it("the Member emails switch is a Super Admin's only, and no link leads to today's tab", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Campaigns" });
    expect(
      screen.getByRole("radio", { name: "Member emails" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Member emails" })).toBeNull();
    cleanup();
    h.apiRole = "approver";
    renderPage();
    await screen.findByRole("table", { name: "Campaigns" });
    expect(screen.queryByRole("radio", { name: "Member emails" })).toBeNull();
  });

  it("every control has an accessible name: the list, a campaign, a question and New campaign", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Campaigns" });
    const allNamed = () => {
      for (const role of [
        "button",
        "checkbox",
        "combobox",
        "link",
        "radio",
        "searchbox",
        "textbox",
      ] as const) {
        for (const element of screen.queryAllByRole(role)) {
          expect(element).toHaveAccessibleName();
        }
      }
    };
    allNamed();
    const panel = await openCampaign(user, "Songkran cashback week");
    allNamed();
    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    allNamed();
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "New campaign" }));
    allNamed();
  });

  it("Escape closes a question, then the campaign panel, then New campaign, and focus returns to each opener", async () => {
    const user = userEvent.setup();
    renderPage();
    const open = await screen.findByRole("button", {
      name: "Open Songkran cashback week",
    });
    await user.click(open);
    const panel = screen.getByRole("dialog", {
      name: "Songkran cashback week",
    });
    const approve = within(panel).getByRole("button", { name: "Approve" });
    await user.click(approve);
    expect(
      screen.getByRole("dialog", { name: "Approve Songkran cashback week?" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Approve Songkran cashback week?" }),
    ).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Songkran cashback week" }),
    ).toBeInTheDocument();
    expect(approve).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(
      screen.queryByRole("dialog", { name: "Songkran cashback week" }),
    ).toBeNull();
    expect(open).toHaveFocus();
    const create = screen.getByRole("button", { name: "New campaign" });
    await user.click(create);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "New campaign" })).toBeNull();
    expect(create).toHaveFocus();
    expect(h.approve).not.toHaveBeenCalled();
  });
});

describe("CampaignsPage: a question after a refusal or a newer save (#5265)", () => {
  /** The writer's newer save of the waiting campaign. */
  const NEWER = {
    ...WAITING,
    copy: {
      en: {
        title: "Cashback week, now longer",
        body: "Two more days to shop.",
      },
    },
    updated_at: "2026-11-15T04:00:00.000Z",
  };

  /** The list is read again, as after any write, and returns `campaigns`. */
  async function readAgain(
    client: ReturnType<typeof makeQueryClient>,
    campaigns: NotificationCampaign[],
  ) {
    h.list.mockResolvedValue(listOf(campaigns));
    await act(async () => {
      void client.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    });
  }

  it("while a newer version waits, Cancel campaign still asks first and cancels, as cancel carries no version", async () => {
    const user = userEvent.setup();
    const words =
      "This campaign changed while you were reviewing it. Reload it and approve again.";
    h.approve.mockRejectedValueOnce(refusal(409, words, "CAMPAIGN_CHANGED"));
    h.cancel.mockResolvedValue({ ...NEWER, status: "cancelled" });
    renderPage();
    const panel = await openCampaign(user, "Songkran cashback week");
    h.list.mockResolvedValue(listOf([NEWER, ...ALL.slice(1)]));
    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Approve Songkran cashback week?" }),
      ).getByRole("button", { name: "Approve" }),
    );
    expect(
      await within(panel).findByText("A newer version was saved."),
    ).toBeInTheDocument();
    expect(within(panel).getByRole("alert")).toHaveTextContent(words);
    await user.click(
      within(panel).getByRole("button", { name: "Cancel campaign" }),
    );
    const ask = screen.getByRole("dialog", {
      name: "Cancel Songkran cashback week?",
    });
    await user.click(
      within(ask).getByRole("button", { name: "Cancel campaign" }),
    );
    await waitFor(() =>
      expect(h.cancel).toHaveBeenCalledWith("cmp-0001-aaaaaaaa", "TH"),
    );
    expect(
      await screen.findByText("You cancelled Songkran cashback week."),
    ).toBeInTheDocument();
  });

  it("Send now is off while a recount runs", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    const countNow = within(panel).getByRole("button", {
      name: "Count who gets it",
    });
    await user.click(countNow);
    await within(panel).findByText("1,420 members get it now.");
    const sendNow = within(panel).getByRole("button", { name: "Send now" });
    expect(sendNow).toBeEnabled();
    const recount = deferred<typeof PREVIEW>();
    h.preview.mockReturnValueOnce(recount.promise);
    await user.click(countNow);
    expect(sendNow).toBeDisabled();
    await act(async () => {
      recount.resolve(PREVIEW);
    });
    expect(sendNow).toBeEnabled();
  });

  it("an open Send question that meets a newer save closes, and nothing is sent", async () => {
    const user = userEvent.setup();
    const { client } = renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it now.");
    await user.click(within(panel).getByRole("button", { name: "Send now" }));
    const ask = screen.getByRole("dialog", {
      name: "Send Bank holiday notice now?",
    });
    await user.click(
      within(ask).getByRole("checkbox", {
        name: "I checked what members read and who gets it.",
      }),
    );
    await readAgain(client, [
      ...ALL.slice(0, 6),
      { ...PLAIN, updated_at: "2026-11-15T04:00:00.000Z" },
      CANCELLED,
    ]);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Send Bank holiday notice now?" }),
      ).toBeNull(),
    );
    expect(
      within(panel).getByText("A newer version was saved."),
    ).toBeInTheDocument();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("a refusal that closes a question moves focus to the server's words in the panel", async () => {
    const user = userEvent.setup();
    const words = "You cannot approve this campaign.";
    h.approve.mockRejectedValueOnce(refusal(403, words));
    renderPage();
    const panel = await openCampaign(user, "Songkran cashback week");
    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Approve Songkran cashback week?" }),
      ).getByRole("button", { name: "Approve" }),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent(words);
    expect(alert).toHaveFocus();
  });

  it("a newer save that closes a question moves focus to Show it", async () => {
    const user = userEvent.setup();
    const { client } = renderPage();
    const panel = await openCampaign(user, "Songkran cashback week");
    await user.click(within(panel).getByRole("button", { name: "Approve" }));
    expect(
      screen.getByRole("dialog", { name: "Approve Songkran cashback week?" }),
    ).toBeInTheDocument();
    await readAgain(client, [NEWER, ...ALL.slice(1)]);
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "Approve Songkran cashback week?",
        }),
      ).toBeNull(),
    );
    expect(
      within(panel).getByRole("button", { name: "Show it" }),
    ).toHaveFocus();
    expect(h.approve).not.toHaveBeenCalled();
  });
});

describe("CampaignsPage: Send carries the version on screen (#5265 item 6)", () => {
  /** The API's words for a send whose campaign changed since the page read it. */
  const CHANGED =
    "This campaign changed while you were reviewing it. Reload it and try again.";
  /** Another admin's newer save of Bank holiday notice, approved again by admin-c. */
  const NEWER_APPROVED: NotificationCampaign = {
    ...APPROVED_PLAIN,
    copy: {
      en: {
        title: "Bank holiday: shops open late",
        body: "Shop until 22:00.",
      },
    },
    updated_by: "admin-b",
    approved_at: "2026-11-15T04:00:00.000Z",
    updated_at: "2026-11-15T04:00:00.000Z",
  };
  const WITH_NEWER_APPROVED = [...ALL.slice(0, 6), NEWER_APPROVED, CANCELLED];
  /** What the shared axios client rejects with when no answer came back. */
  const NO_ANSWER = new Error(
    "Couldn't reach the server. Check your connection and try again.",
  );

  beforeEach(() => {
    h.list.mockResolvedValue(listOf(WITH_APPROVED_PLAIN));
  });

  /** Count, press Send now, tick the check, and press Send in the question. */
  async function sendNow(user: User, panel: HTMLElement) {
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it now.");
    await user.click(within(panel).getByRole("button", { name: "Send now" }));
    const ask = screen.getByRole("dialog", {
      name: "Send Bank holiday notice now?",
    });
    await user.click(
      within(ask).getByRole("checkbox", {
        name: "I checked what members read and who gets it.",
      }),
    );
    await user.click(
      within(ask).getByRole("button", { name: "Send to 1,420 members" }),
    );
  }

  it("Send carries the version on screen; a 409 for a newer save shows the server's words with focus on them, closes the question and offers Show it", async () => {
    const user = userEvent.setup();
    h.send.mockRejectedValueOnce(refusal(409, CHANGED, "CAMPAIGN_CHANGED"));
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    // Every read after this one returns the other admin's newer save.
    h.list.mockResolvedValue(listOf(WITH_NEWER_APPROVED));
    await sendNow(user, panel);
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    expect(h.send).toHaveBeenCalledWith(
      "cmp-0007-gggggggg",
      1420,
      "TH",
      "2026-11-01T04:00:00.000Z",
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Send Bank holiday notice now?" }),
      ).toBeNull(),
    );
    const alert = within(panel).getByRole("alert");
    expect(alert).toHaveTextContent(CHANGED);
    expect(alert).toHaveFocus();
    expect(
      await within(panel).findByText("A newer version was saved."),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Show it" }),
    ).toBeInTheDocument();
    expect(alert).toHaveFocus();
    expect(screen.queryByText(/You started sending/)).toBeNull();
  });

  it("Show it moves focus to the panel, which the campaign's title names, never the page body", async () => {
    const user = userEvent.setup();
    h.send.mockRejectedValueOnce(refusal(409, CHANGED, "CAMPAIGN_CHANGED"));
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    h.list.mockResolvedValue(listOf(WITH_NEWER_APPROVED));
    await sendNow(user, panel);
    await user.click(
      await within(panel).findByRole("button", { name: "Show it" }),
    );
    expect(
      within(panel).getByText("Bank holiday: shops open late"),
    ).toBeInTheDocument();
    expect(panel).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a Send after Show it carries the newer version", async () => {
    const user = userEvent.setup();
    h.send.mockResolvedValueOnce({
      ...NEWER_APPROVED,
      status: "sending",
      recipient_count: 1420,
    });
    const { client } = renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    h.list.mockResolvedValue(listOf(WITH_NEWER_APPROVED));
    await act(async () => {
      void client.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    });
    await user.click(
      await within(panel).findByRole("button", { name: "Show it" }),
    );
    expect(
      within(panel).getByText("Bank holiday: shops open late"),
    ).toBeInTheDocument();
    await sendNow(user, panel);
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    expect(h.send).toHaveBeenCalledWith(
      "cmp-0007-gggggggg",
      1420,
      "TH",
      "2026-11-15T04:00:00.000Z",
    );
    expect(
      await screen.findByText(
        "You started sending Bank holiday notice to 1,420 members.",
      ),
    ).toBeInTheDocument();
  });

  it.each([
    ["a 500 in the API's own shape", refusal(500, "Internal server error")],
    ["no answer", NO_ANSWER],
  ])(
    "a Send with %s says it may have started sending, with focus on the words, and Send now waits for the list and a fresh count",
    async (_name, failure) => {
      const user = userEvent.setup();
      h.send.mockRejectedValueOnce(failure);
      renderPage();
      const panel = await openCampaign(user, "Bank holiday notice");
      await sendNow(user, panel);
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", {
            name: "Send Bank holiday notice now?",
          }),
        ).toBeNull(),
      );
      const alert = within(panel).getByRole("alert");
      expect(alert.textContent).toBe(
        "We could not confirm the result, so Bank holiday notice may have started sending. The list is read again: check its status before you send it again.",
      );
      expect(alert).toHaveFocus();
      await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2));
      expect(
        within(panel).getByText("Count who gets it before you send it."),
      ).toBeInTheDocument();
      expect(
        within(panel).getByRole("button", { name: "Send now" }),
      ).toBeDisabled();
      expect(screen.queryByText(/You started sending/)).toBeNull();
    },
  );

  it("a coded 503 is the server's answer: In-app switched off shows its words with focus, and Send now goes off until a fresh count, as before (round 2, M1)", async () => {
    const user = userEvent.setup();
    const words = "In-app updates are switched off on this environment.";
    // Approved, with In-app. The list said In-app was on when the page read
    // it; the API switched it off before the send (#5265).
    h.list.mockResolvedValue(
      listOf(
        [
          ...ALL.slice(0, 6),
          {
            ...APPROVED_PLAIN,
            channels: ["push", "inbox"],
            category: "service",
          },
          CANCELLED,
        ],
        { inbox: true },
      ),
    );
    h.send.mockRejectedValueOnce(
      refusal(503, words, "CAMPAIGN_INBOX_DISABLED"),
    );
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await sendNow(user, panel);
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(words);
    expect(alert).toHaveFocus();
    expect(
      within(panel).getByText("Count who gets it before you send it."),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeDisabled();
  });

  it("an older API's 400 for the version field says in plain words that this send did not start, with focus, never may have started sending (the deploy order, #5265)", async () => {
    const user = userEvent.setup();
    h.send.mockRejectedValueOnce(
      refusal(400, "property expected_updated_at should not exist"),
    );
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await sendNow(user, panel);
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(
      "The server is older than this page, so this send did not start. Try again after the update.",
    );
    expect(alert).toHaveFocus();
  });

  it("any other 400 on Send keeps the server's words (#5265)", async () => {
    const user = userEvent.setup();
    const words = "expected_recipient_count must be an integer number";
    h.send.mockRejectedValueOnce(refusal(400, words));
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await sendNow(user, panel);
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(words);
    expect(alert).toHaveFocus();
  });

  it.each([
    [
      "an approval that gets a 502 page from the edge",
      "Approve",
      "Approve Songkran cashback week?",
      () =>
        h.approve.mockRejectedValueOnce({
          status: 502,
          data: "<html><body>502 Bad Gateway</body></html>",
        }),
      "We could not confirm the result, so your approval of Songkran cashback week may have been saved. The list is read again: check the Second admin section before you approve it again.",
    ],
    [
      "a cancel that gets no answer",
      "Cancel campaign",
      "Cancel Songkran cashback week?",
      () => h.cancel.mockRejectedValueOnce(NO_ANSWER),
      "We could not confirm the result, so Songkran cashback week may have been cancelled. The list is read again: check its status before you cancel it again.",
    ],
  ])(
    "%s says it may have landed, with focus on the words",
    async (_name, press, question, fail, words) => {
      const user = userEvent.setup();
      fail();
      renderPage();
      const panel = await openCampaign(user, "Songkran cashback week");
      await user.click(within(panel).getByRole("button", { name: press }));
      await user.click(
        within(screen.getByRole("dialog", { name: question })).getByRole(
          "button",
          { name: press },
        ),
      );
      const alert = await within(panel).findByRole("alert");
      expect(alert.textContent).toBe(words);
      expect(alert).toHaveFocus();
    },
  );

  it("Send now is off for a campaign the server sent without a save time, and says why", async () => {
    const user = userEvent.setup();
    const { updated_at: _dropped, ...noVersion } = APPROVED_PLAIN;
    h.list.mockResolvedValue(
      listOf([...ALL.slice(0, 6), noVersion, CANCELLED]),
    );
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it now.");
    const sendNowButton = within(panel).getByRole("button", {
      name: "Send now",
    });
    // Pressing it opens no question.
    fireEvent.click(sendNowButton);
    expect(
      screen.queryByRole("dialog", { name: "Send Bank holiday notice now?" }),
    ).toBeNull();
    expect(sendNowButton).toBeDisabled();
    expect(
      within(panel).getByText(
        "The server sent no save time for this campaign, so it cannot be sent yet. Save it to give it one; a second admin then approves it again.",
      ),
    ).toBeInTheDocument();
    expect(sendNowButton).toHaveAccessibleDescription(
      "The server sent no save time for this campaign, so it cannot be sent yet. Save it to give it one; a second admin then approves it again.",
    );
  });

  it.each([
    [
      "sending switched off",
      "CAMPAIGN_SENDING_DISABLED",
      "Campaign sending is switched off on this environment, so this send did not start.",
    ],
    [
      "the indexes not ready",
      "CAMPAIGN_INDEXES_NOT_READY",
      "Campaign indexes are not ready, so this send did not start.",
    ],
  ])(
    "a Send refused with %s says in the server's words that this send did not start, with focus, never may have started sending (#5265)",
    async (_name, code, words) => {
      const user = userEvent.setup();
      h.send.mockRejectedValueOnce(refusal(503, words, code));
      renderPage();
      const panel = await openCampaign(user, "Bank holiday notice");
      await sendNow(user, panel);
      const alert = await within(panel).findByRole("alert");
      expect(alert.textContent).toBe(words);
      expect(alert).toHaveFocus();
      expect(screen.queryByText(/may have started sending/)).toBeNull();
      await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2));
      expect(
        within(panel).getByRole("button", { name: "Send now" }),
      ).toBeDisabled();
      expect(h.send).toHaveBeenCalledTimes(1);
    },
  );

  it("an uncoded 503 still says it may have started sending: only a coded answer is a refusal (#5265)", async () => {
    const user = userEvent.setup();
    h.send.mockRejectedValueOnce(refusal(503, "Service Unavailable"));
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await sendNow(user, panel);
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(
      "We could not confirm the result, so Bank holiday notice may have started sending. The list is read again: check its status before you send it again.",
    );
  });

  it("a 403 on Send shows the server's words with focus on them, and no Try again", async () => {
    const user = userEvent.setup();
    const words =
      "You don't have permission for this action. Ask an administrator if you need access.";
    h.send.mockRejectedValueOnce(refusal(403, words));
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await sendNow(user, panel);
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(words);
    expect(alert).toHaveFocus();
    expect(
      within(panel).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });
});

describe("CampaignsPage: Send now waits for In-app (#5265)", () => {
  const IN_APP_OFF =
    "In-app is switched off on this environment, so this campaign cannot be sent until it is on.";
  /** Bank holiday notice, approved, sent by push and In-app. */
  const IN_APP: NotificationCampaign = {
    ...APPROVED_PLAIN,
    channels: ["push", "inbox"],
    category: "service",
  };
  const WITH_IN_APP = [...ALL.slice(0, 6), IN_APP, CANCELLED];

  async function count(user: User, panel: HTMLElement) {
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it now.");
  }

  it("Send now is off before the first press for an In-app campaign while the API says In-app is off, says why, and opens no question", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(WITH_IN_APP, { inbox: false }));
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await count(user, panel);
    const sendNowButton = within(panel).getByRole("button", {
      name: "Send now",
    });
    expect(sendNowButton).toBeDisabled();
    expect(within(panel).getByText(IN_APP_OFF)).toBeInTheDocument();
    expect(sendNowButton).toHaveAccessibleDescription(IN_APP_OFF);
    fireEvent.click(sendNowButton);
    expect(
      screen.queryByRole("dialog", { name: "Send Bank holiday notice now?" }),
    ).toBeNull();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("Send now comes on once the list says In-app is on, and the reason goes", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(WITH_IN_APP, { inbox: false }));
    const { client } = renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await count(user, panel);
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeDisabled();
    h.list.mockResolvedValue(listOf(WITH_IN_APP, { inbox: true }));
    await act(async () => {
      void client.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    });
    await waitFor(() =>
      expect(
        within(panel).getByRole("button", { name: "Send now" }),
      ).toBeEnabled(),
    );
    expect(within(panel).queryByText(IN_APP_OFF)).toBeNull();
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).not.toHaveAccessibleDescription(IN_APP_OFF);
  });

  it("Send now's description names every reason it is off for: sending switched off and In-app off (#5265 review, L2)", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(
      listOf(WITH_IN_APP, { sending: false, inbox: false }),
    );
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await count(user, panel);
    const sendNowButton = within(panel).getByRole("button", {
      name: "Send now",
    });
    expect(sendNowButton).toBeDisabled();
    expect(sendNowButton).toHaveAccessibleDescription(
      `Sending is switched off on this environment. ${IN_APP_OFF}`,
    );
  });

  it("a campaign without In-app still sends while In-app is off", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(WITH_APPROVED_PLAIN, { inbox: false }));
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await count(user, panel);
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeEnabled();
    expect(within(panel).queryByText(IN_APP_OFF)).toBeNull();
  });
});

describe("CampaignsPage: Send now waits for the Promotional lock (#5265)", () => {
  const PROMO_LOCKED =
    "Promotional updates are locked until the legal review is complete, so this campaign cannot be sent until they are unlocked.";
  const IN_APP_OFF =
    "In-app is switched off on this environment, so this campaign cannot be sent until it is on.";
  /** Bank holiday notice, approved, a promotional In-app update. */
  const PROMO: NotificationCampaign = {
    ...APPROVED_PLAIN,
    channels: ["push", "inbox"],
    category: "promotional",
    expires_at: "2026-11-25T05:00:00.000Z",
  };
  const WITH_PROMO = [...ALL.slice(0, 6), PROMO, CANCELLED];

  async function count(user: User, panel: HTMLElement) {
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it now.");
  }

  it("Send now is off before the first press for a promotional campaign while the API says Promotional is locked, says why, and opens no question", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(WITH_PROMO, { inbox: true, promo: false }));
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await count(user, panel);
    const sendNowButton = within(panel).getByRole("button", {
      name: "Send now",
    });
    expect(sendNowButton).toBeDisabled();
    expect(within(panel).getByText(PROMO_LOCKED)).toBeInTheDocument();
    expect(sendNowButton).toHaveAccessibleDescription(PROMO_LOCKED);
    fireEvent.click(sendNowButton);
    expect(
      screen.queryByRole("dialog", { name: "Send Bank holiday notice now?" }),
    ).toBeNull();
    expect(h.send).not.toHaveBeenCalled();
  });

  it("Send now comes on once the list says Promotional is unlocked, and the reason goes", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(WITH_PROMO, { inbox: true, promo: false }));
    const { client } = renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await count(user, panel);
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeDisabled();
    h.list.mockResolvedValue(listOf(WITH_PROMO, { inbox: true, promo: true }));
    await act(async () => {
      void client.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    });
    await waitFor(() =>
      expect(
        within(panel).getByRole("button", { name: "Send now" }),
      ).toBeEnabled(),
    );
    expect(within(panel).queryByText(PROMO_LOCKED)).toBeNull();
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).not.toHaveAccessibleDescription(PROMO_LOCKED);
  });

  it("a service In-app campaign still sends while Promotional is locked", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(
      listOf(
        [...ALL.slice(0, 6), { ...PROMO, category: "service" }, CANCELLED],
        { inbox: true, promo: false },
      ),
    );
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await count(user, panel);
    expect(
      within(panel).getByRole("button", { name: "Send now" }),
    ).toBeEnabled();
    expect(within(panel).queryByText(PROMO_LOCKED)).toBeNull();
  });

  it("Send now's description names both holds of a promotional In-app campaign while In-app is off and Promotional is locked", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(
      listOf(WITH_PROMO, { inbox: false, promo: false }),
    );
    renderPage();
    const panel = await openCampaign(user, "Bank holiday notice");
    await count(user, panel);
    const sendNowButton = within(panel).getByRole("button", {
      name: "Send now",
    });
    expect(sendNowButton).toBeDisabled();
    expect(sendNowButton).toHaveAccessibleDescription(
      `${IN_APP_OFF} ${PROMO_LOCKED}`,
    );
  });
});

describe("CampaignsPage: the Edit panel frees a ticked In-app box while In-app is off (#5265)", () => {
  const LOCKED = "Locked until the legal review";
  const UNTICK =
    "Locked until the legal review. This campaign was saved with In-app: you can untick it to send by push or email only.";
  const TICKED_HERE =
    "Locked until the legal review. In-app was ticked here before it was switched off: you can untick it, and tick it back while this panel is open.";
  /** Weekend shopping reminder, the signed-in admin's own draft, by push and In-app. */
  const OWN_IN_APP: NotificationCampaign = {
    ...OWN,
    channels: ["push", "inbox"],
    category: "service",
  };
  const WITH_OWN_IN_APP = [WAITING, OWN_IN_APP, ...ALL.slice(2)];

  async function openEdit(user: User, name: string) {
    const panel = await openCampaign(user, name);
    await user.click(within(panel).getByRole("button", { name: "Edit" }));
    return screen.getByRole("dialog", { name: "Edit campaign" });
  }

  it("a campaign saved with In-app can untick it while In-app is off, and tick it back, so the box never turns off under the pointer; the save goes by push alone with no in-app category", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(WITH_OWN_IN_APP, { inbox: false }));
    h.update.mockResolvedValue({
      ...OWN,
      channels: ["push"],
      updated_at: "2026-11-15T04:30:00.000Z",
    });
    renderPage();
    const panel = await openEdit(user, "Weekend shopping reminder");
    const box = within(panel).getByRole("checkbox", { name: "In-app" });
    expect(box).toBeChecked();
    expect(box).toBeEnabled();
    expect(box).toHaveAccessibleDescription(UNTICK);
    await user.click(box);
    expect(box).not.toBeChecked();
    // Still on: a box turned off while focused drops focus to the page body.
    expect(box).toBeEnabled();
    expect(box).toHaveFocus();
    expect(box).toHaveAccessibleDescription(UNTICK);
    await user.click(box);
    expect(box).toBeChecked();
    await user.click(box);
    expect(box).not.toBeChecked();
    await user.click(within(panel).getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    const [id, input, market] = h.update.mock.calls[0] as [
      string,
      Record<string, unknown>,
      string,
    ];
    expect(id).toBe("cmp-0002-bbbbbbbb");
    expect(input.channels).toEqual(["push"]);
    expect(input).not.toHaveProperty("category");
    expect(market).toBe("TH");
  });

  it("a box that is not ticked stays locked in the Edit panel while In-app is off", async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openEdit(user, "Weekend shopping reminder");
    const box = within(panel).getByRole("checkbox", { name: "In-app" });
    expect(box).not.toBeChecked();
    expect(box).toBeDisabled();
    expect(box).toHaveAccessibleDescription(LOCKED);
  });

  it("a box ticked here before In-app was switched off can be unticked and ticked back, and never turns off under the pointer (#5265 review, L1)", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(ALL, { inbox: true }));
    const { client } = renderPage();
    const panel = await openEdit(user, "Weekend shopping reminder");
    const box = within(panel).getByRole("checkbox", { name: "In-app" });
    await user.click(box);
    expect(box).toBeChecked();
    h.list.mockResolvedValue(listOf(ALL, { inbox: false }));
    await act(async () => {
      void client.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    });
    await waitFor(() => expect(box).toHaveAccessibleDescription(TICKED_HERE));
    expect(box).toBeEnabled();
    await user.click(box);
    expect(box).not.toBeChecked();
    // Still on: a box turned off while focused drops focus to the page body.
    expect(box).toBeEnabled();
    expect(box).toHaveFocus();
    expect(box).toHaveAccessibleDescription(TICKED_HERE);
    await user.click(box);
    expect(box).toBeChecked();
    await user.click(box);
    expect(box).not.toBeChecked();
    expect(box).toBeEnabled();
    expect(box).toHaveFocus();
  });

  it("a box unticked while In-app was on stays locked once In-app is switched off: only a box ticked when the switch went off stays free (#5265 review, L1)", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(ALL, { inbox: true }));
    const { client } = renderPage();
    const panel = await openEdit(user, "Weekend shopping reminder");
    const box = within(panel).getByRole("checkbox", { name: "In-app" });
    await user.click(box);
    await user.click(box);
    expect(box).not.toBeChecked();
    h.list.mockResolvedValue(listOf(ALL, { inbox: false }));
    await act(async () => {
      void client.invalidateQueries({ queryKey: ["admin", "campaigns"] });
    });
    await waitFor(() => expect(box).toHaveAccessibleDescription(LOCKED));
    expect(box).toBeDisabled();
    expect(box).not.toBeChecked();
  });

  it("with In-app on, a ticked box is free and nothing is described as locked", async () => {
    const user = userEvent.setup();
    h.list.mockResolvedValue(listOf(WITH_OWN_IN_APP, { inbox: true }));
    renderPage();
    const panel = await openEdit(user, "Weekend shopping reminder");
    const box = within(panel).getByRole("checkbox", { name: "In-app" });
    expect(box).toBeEnabled();
    expect(box).not.toHaveAccessibleDescription(UNTICK);
    expect(within(panel).queryByText(LOCKED, { exact: false })).toBeNull();
  });
});

describe("CampaignsPage: a save with no clear answer says it may have been saved (#5265)", () => {
  /** An edge page: no answer from the API itself. */
  const EDGE = {
    status: 502,
    data: "<html><body>502 Bad Gateway</body></html>",
  };
  /** What the shared axios client rejects with when no answer came back. */
  const NO_ANSWER = new Error(
    "Couldn't reach the server. Check your connection and try again.",
  );
  const NEW_UNCLEAR =
    "We could not confirm the result, so Payday push may have been saved. The list is read again: check it for Payday push before you save again, or it may be saved twice.";

  it("a new campaign's Save draft that gets an edge page says it may have been saved, perhaps twice, with focus on the words, and the list is read again", async () => {
    const user = userEvent.setup();
    h.create.mockRejectedValueOnce(EDGE);
    renderPage();
    const panel = await openNewCampaign(user);
    await fillRequired(user, panel);
    await user.click(within(panel).getByRole("button", { name: "Save draft" }));
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(NEW_UNCLEAR);
    expect(alert).toHaveFocus();
    // happy-dom focuses any element; a browser focuses a paragraph only with
    // a tabindex, so the words carry one.
    expect(alert).toHaveAttribute("tabindex", "-1");
    await waitFor(() => expect(h.list).toHaveBeenCalledTimes(2));
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("an edit's Save draft with no answer says the changes may have been saved, with focus on the words", async () => {
    const user = userEvent.setup();
    h.update.mockRejectedValueOnce(NO_ANSWER);
    renderPage();
    const opened = await openCampaign(user, "Weekend shopping reminder");
    await user.click(within(opened).getByRole("button", { name: "Edit" }));
    const panel = screen.getByRole("dialog", { name: "Edit campaign" });
    await user.click(within(panel).getByRole("button", { name: "Save draft" }));
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(
      "We could not confirm the result, so your changes to Weekend shopping reminder may have been saved. The list is read again: open it to check them before you save again.",
    );
    expect(alert).toHaveFocus();
  });

  it("a dated Send for approval with an uncoded 503 closes the question and says in the panel it may have been saved, with focus on the words", async () => {
    const user = userEvent.setup();
    h.create.mockRejectedValueOnce({
      status: 503,
      data: { statusCode: 503, message: "Service Unavailable" },
    });
    renderPage();
    const panel = await openNewCampaign(user);
    await fillRequired(user, panel);
    fireEvent.change(within(panel).getByLabelText("Send at (optional)"), {
      target: { value: "2026-11-20T10:00" },
    });
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it.");
    await user.click(
      within(panel).getByRole("button", { name: "Send for approval" }),
    );
    const ask = screen.getByRole("dialog", { name: "Schedule Payday push?" });
    await user.click(
      within(ask).getByRole("button", { name: "Send for approval" }),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(NEW_UNCLEAR);
    expect(
      screen.queryByRole("dialog", { name: "Schedule Payday push?" }),
    ).toBeNull();
    expect(alert).toHaveFocus();
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("a retry that fails with the same words shows them afresh, so they are read out again and take focus (#5265 review, L2)", async () => {
    const user = userEvent.setup();
    h.create.mockRejectedValueOnce(EDGE).mockRejectedValueOnce(EDGE);
    renderPage();
    const panel = await openNewCampaign(user);
    await fillRequired(user, panel);
    const save = within(panel).getByRole("button", { name: "Save draft" });
    await user.click(save);
    const first = await within(panel).findByRole("alert");
    expect(first.textContent).toBe(NEW_UNCLEAR);
    expect(first).toHaveFocus();
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(2));
    // A new alert is read out; the same node with the same words is not.
    await waitFor(() =>
      expect(within(panel).getByRole("alert")).not.toBe(first),
    );
    const second = within(panel).getByRole("alert");
    expect(second.textContent).toBe(NEW_UNCLEAR);
    expect(second).toHaveFocus();
  });

  it("a dated save refused twice with the same words shows them afresh in the question (#5265 review, L2)", async () => {
    const user = userEvent.setup();
    const words = "Try a later send time.";
    h.create
      .mockRejectedValueOnce(refusal(409, words))
      .mockRejectedValueOnce(refusal(409, words));
    renderPage();
    const panel = await openNewCampaign(user);
    await fillRequired(user, panel);
    fireEvent.change(within(panel).getByLabelText("Send at (optional)"), {
      target: { value: "2026-11-20T10:00" },
    });
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it.");
    await user.click(
      within(panel).getByRole("button", { name: "Send for approval" }),
    );
    const ask = screen.getByRole("dialog", { name: "Schedule Payday push?" });
    const confirm = within(ask).getByRole("button", {
      name: "Send for approval",
    });
    await user.click(confirm);
    const first = await within(ask).findByRole("alert");
    expect(first.textContent).toBe(words);
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(ask).getByRole("alert")).not.toBe(first));
    expect(within(ask).getByRole("alert").textContent).toBe(words);
  });

  it("a problem found as the question is confirmed shows afresh on every press, so a repeated one is read out again (#5265, L4)", async () => {
    const user = userEvent.setup();
    const late = "Pick a send time after now.";
    renderPage();
    const panel = await openNewCampaign(user);
    await fillRequired(user, panel);
    // 12:30 in Bangkok: half an hour after NOW, so the question opens.
    fireEvent.change(within(panel).getByLabelText("Send at (optional)"), {
      target: { value: "2026-11-15T12:30" },
    });
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it.");
    await user.click(
      within(panel).getByRole("button", { name: "Send for approval" }),
    );
    const ask = screen.getByRole("dialog", { name: "Schedule Payday push?" });
    const confirm = within(ask).getByRole("button", {
      name: "Send for approval",
    });
    // The question stays open past the send time: 13:00 in Bangkok.
    vi.setSystemTime(new Date("2026-11-15T06:00:00.000Z"));
    await user.click(confirm);
    const first = await within(ask).findByRole("alert");
    expect(first.textContent).toBe(late);
    await user.click(confirm);
    // A new alert is read out; the same node with the same words is not.
    await waitFor(() => expect(within(ask).getByRole("alert")).not.toBe(first));
    expect(within(ask).getByRole("alert").textContent).toBe(late);
    expect(h.create).not.toHaveBeenCalled();
  });

  it("a refused save keeps the server's words: in the panel, with focus, for Save draft, and in the question for a dated save", async () => {
    const user = userEvent.setup();
    const words = "A name and the English title and body are required.";
    h.create.mockRejectedValueOnce(refusal(400, words));
    renderPage();
    const panel = await openNewCampaign(user);
    await fillRequired(user, panel);
    await user.click(within(panel).getByRole("button", { name: "Save draft" }));
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(words);
    expect(alert).toHaveFocus();

    h.create.mockRejectedValueOnce(refusal(409, "Try a later send time."));
    fireEvent.change(within(panel).getByLabelText("Send at (optional)"), {
      target: { value: "2026-11-20T10:00" },
    });
    await user.click(
      within(panel).getByRole("button", { name: "Count who gets it" }),
    );
    await within(panel).findByText("1,420 members get it.");
    await user.click(
      within(panel).getByRole("button", { name: "Send for approval" }),
    );
    const ask = screen.getByRole("dialog", { name: "Schedule Payday push?" });
    await user.click(
      within(ask).getByRole("button", { name: "Send for approval" }),
    );
    expect(
      await within(ask).findByText("Try a later send time."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Schedule Payday push?" }),
    ).toBeInTheDocument();
    expect(h.create).toHaveBeenCalledTimes(2);
  });
});

describe("CampaignsPage: on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("each campaign is a card with its status, channels, audience, when, and an Open that opens the panel", async () => {
    stubViewport(390);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Campaigns" });
    expect(screen.queryByRole("table", { name: "Campaigns" })).toBeNull();
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(8);
    // The heading adds when the campaign was made, so two campaigns with one
    // name read apart (#5707 review round 1, L4); an h3 under the h2.
    const waiting = items.find((item) =>
      within(item).queryByRole("heading", {
        level: 3,
        name: /^Campaign Songkran cashback week, created \d{2}\/\d{2}\/\d{4} · \d{2}:\d{2}$/,
      }),
    ) as HTMLElement;
    expect(waiting).toBeTruthy();
    // The status pill and the three facts are on the card's face (L1).
    for (const text of [
      "Waiting for a second admin",
      "Push · Email",
      "Thailand",
    ]) {
      const part = within(waiting).getByText(text);
      expect(part).toBeInTheDocument();
      expect(part.closest("details")).toBeNull();
    }
    expectOnCardFace(waiting, {
      status: "Waiting for a second admin",
      channels: "Push · Email",
      audience: "Thailand",
      when: "Not scheduled",
    });
    // The campaign's ID copy button is under More details, not dropped.
    expect(
      within(waiting).getByRole("button", {
        name: "Copy campaign ID cmp-0001-aaaaaaaa",
      }),
    ).toBeInTheDocument();
    const open = within(waiting).getByRole("button", {
      name: "Open Songkran cashback week",
    });
    // The primary action sits on the card's face, not under More details.
    expect(open.closest("details")).toBeNull();
    await user.click(open);
    expect(
      screen.getByRole("dialog", { name: "Songkran cashback week" }),
    ).toBeInTheDocument();
  });

  it("from 768px it is the table", async () => {
    stubViewport(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Campaigns" }),
    ).toBeInTheDocument();
  });
});

// The list is paged on the page: Show must change how many rows are drawn
// (#5812 review r3, L5).
describe("CampaignsPage: the kit pager (#5812 review r3, L5)", () => {
  it("Show on page 1, where the list opens, draws as many rows as picked", async () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      campaign({
        id: `cmp-${String(index).padStart(4, "0")}-bbbbbbbb`,
        name: `Campaign ${index + 1}`,
      }),
    );
    h.list.mockResolvedValue(listOf(many));
    renderPage();
    const table = await screen.findByRole("table", { name: "Campaigns" });
    expect(
      within(table).getAllByRole("button", { name: /^Open Campaign / }),
    ).toHaveLength(25);
    expect(pagerRange(pagerNav("Campaigns pages"))).toBe(
      "Showing 1 to 25 of 30 results",
    );
    chooseShow(pagerNav("Campaigns pages"), 10);
    await waitFor(() =>
      expect(pagerRange(pagerNav("Campaigns pages"))).toBe(
        "Showing 1 to 10 of 30 results",
      ),
    );
    expect(
      within(screen.getByRole("table", { name: "Campaigns" })).getAllByRole(
        "button",
        { name: /^Open Campaign / },
      ),
    ).toHaveLength(10);
  });
});
