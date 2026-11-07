// @vitest-environment happy-dom
/**
 * Campaigns and email (#4239), slice 2: board 1E Member emails. Super Admin
 * only, masked, no copy or export, and every opening is one read on the API
 * (one access-log entry), so it is never read on page load, never served
 * from a cache and never retried.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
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
  members: vi.fn(),
  apiRole: "superadmin" as string | undefined,
  search: "",
}));

vi.mock("@/lib/notificationCampaignApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notificationCampaignApi")>()),
  fetchAdminNotificationCampaigns: h.list,
}));

vi.mock("@/lib/adminEmailsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/adminEmailsApi")>()),
  fetchAdminEmailMembers: h.members,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { id: "admin-a" } },
    status: "authenticated",
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.apiRole,
    can: () => true,
    canMutateGlobal: true,
  }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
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
  expectOnCardFace,
  moreDetailsColumns,
  stubViewport,
} from "@/redesign/testing/stackedViewport";

import CampaignsPage from "./CampaignsPage";

const FULL = ["alice1@example.test", "bob2@example.test"];
const MEMBERS = {
  members: [
    {
      id: "u1",
      email: FULL[0],
      market: "TH",
      country: "TH",
      membership_tier: "Basic",
    },
    {
      id: "u2",
      email: FULL[1],
      market: "TH",
      country: "US",
      membership_tier: "GoGoPass Plus",
    },
  ],
  pagination: { page: 1, limit: 50, total: 2 },
};

function renderPage() {
  const client = makeQueryClient();
  // Retries come at once here, so a retry the page allowed would show in the call count.
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  const page = () => (
    <QueryClientProvider client={client}>
      <CampaignsPage />
    </QueryClientProvider>
  );
  const view = render(page());
  // Draws the page again, as a new URL (h.search) does.
  return { client, rerender: () => view.rerender(page()) };
}

/** Waits long enough for a second read to show in the call count. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

/** 120 member emails: page 1 of 3. */
const MANY = { ...MEMBERS, pagination: { page: 1, limit: 50, total: 120 } };

async function openMemberEmails(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText("No campaigns in Thailand yet");
  await user.click(screen.getByRole("radio", { name: "Member emails" }));
  return screen.getByRole("region", { name: "Member emails" });
}

beforeEach(() => {
  h.apiRole = "superadmin";
  h.search = "";
  h.list.mockResolvedValue({
    campaigns: [],
    sendingEnabled: true,
    inboxEnabled: false,
    promoUpdatesEnabled: false,
  });
  h.members.mockResolvedValue(MEMBERS);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Member emails (#4239, slice 2)", () => {
  it("1E Member emails: masked addresses with market, country and tier, the access-log line, and no copy or export", async () => {
    const user = userEvent.setup();
    renderPage();
    const section = await openMemberEmails(user);
    const table = await within(section).findByRole("table", {
      name: "Member emails",
    });
    expect(h.members).toHaveBeenCalledWith("TH", 1, 25);
    expect(within(table).getByText("a***@example.test")).toBeInTheDocument();
    expect(within(table).getByText("b***@example.test")).toBeInTheDocument();
    expect(within(table).getByText("GoGoPass Plus")).toBeInTheDocument();
    expect(
      within(section).getByText(
        "Verified addresses with email turned on in Thailand. Super Admin only. Each opening is written to the access log; addresses are masked and there is no export.",
      ),
    ).toBeInTheDocument();
    for (const address of FULL) {
      expect(document.body.innerHTML.includes(address)).toBe(false);
    }
    expect(within(section).queryByRole("button", { name: /copy/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /export/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /export/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "New campaign" })).toBeNull();
  });

  it("is read only when a Super Admin opens it: never on page load, and once per opening", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("No campaigns in Thailand yet");
    expect(h.members).not.toHaveBeenCalled();
    const section = await openMemberEmails(user);
    await within(section).findByRole("table", { name: "Member emails" });
    await settle();
    expect(h.members).toHaveBeenCalledTimes(1);
  });

  it("every opening is a new read: a second opening asks the server again", async () => {
    const user = userEvent.setup();
    renderPage();
    const section = await openMemberEmails(user);
    await within(section).findByRole("table", { name: "Member emails" });
    await user.click(screen.getByRole("radio", { name: "Campaigns" }));
    expect(screen.queryByRole("region", { name: "Member emails" })).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Member emails" }));
    await within(
      screen.getByRole("region", { name: "Member emails" }),
    ).findByRole("table", { name: "Member emails" });
    await settle();
    expect(h.members).toHaveBeenCalledTimes(2);
  });

  it("a failed read is not retried, because every read is written to the access log", async () => {
    const user = userEvent.setup();
    h.members.mockRejectedValue({
      status: 500,
      data: { statusCode: 500, message: "Internal server error" },
    });
    renderPage();
    const section = await openMemberEmails(user);
    expect(
      await within(section).findByText("Could not load member emails"),
    ).toBeInTheDocument();
    expect(
      within(section).getByText("Internal server error"),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(h.members).toHaveBeenCalledTimes(1);
  });

  it("an Admin, an editor and a viewer see no Member emails and fire no member-email request", async () => {
    for (const role of ["approver", "support", "viewer"]) {
      h.apiRole = role;
      renderPage();
      await screen.findByText("No campaigns in Thailand yet");
      expect(screen.queryByRole("radio", { name: "Member emails" })).toBeNull();
      expect(
        screen.queryByRole("region", { name: "Member emails" }),
      ).toBeNull();
      cleanup();
    }
    expect(h.members).not.toHaveBeenCalled();
  });

  it("1E empty, and a second page asks the server for that page", async () => {
    const user = userEvent.setup();
    h.members.mockResolvedValueOnce({
      members: [],
      pagination: { page: 1, limit: 50, total: 0 },
    });
    renderPage();
    let section = await openMemberEmails(user);
    expect(
      await within(section).findByText(
        "No member emails we can send to in Thailand",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Campaigns" }));
    h.members.mockResolvedValue({
      ...MEMBERS,
      pagination: { page: 1, limit: 50, total: 120 },
    });
    await user.click(screen.getByRole("radio", { name: "Member emails" }));
    section = screen.getByRole("region", { name: "Member emails" });
    await within(section).findByRole("table", { name: "Member emails" });
    await user.click(within(section).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(h.members).toHaveBeenLastCalledWith("TH", 2, 25),
    );
  });
});

describe("Member emails: the cache, the classic tab and the pager (#5265)", () => {
  it("keeps no member email in the cache once the board closes", async () => {
    const user = userEvent.setup();
    const { client } = renderPage();
    const section = await openMemberEmails(user);
    await within(section).findByRole("table", { name: "Member emails" });
    const cached = () =>
      client
        .getQueryCache()
        .findAll({ queryKey: ["admin", "campaigns", "member-emails"] });
    expect(cached()).toHaveLength(1);
    await user.click(screen.getByRole("radio", { name: "Campaigns" }));
    await waitFor(() => expect(cached()).toHaveLength(0));
  });

  it("?tab=members, the classic page's tab, opens on Campaigns and reads no member emails", async () => {
    h.search = "tab=members";
    renderPage();
    expect(
      await screen.findByText("No campaigns in Thailand yet"),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Campaigns" })).toBeChecked();
    expect(screen.queryByRole("region", { name: "Member emails" })).toBeNull();
    await settle();
    expect(h.members).not.toHaveBeenCalled();
  });

  it("Show on page 1 reads page 1 again at the size picked, and from page 2 goes back to page 1 (#5812 review M2)", async () => {
    const user = userEvent.setup();
    h.members.mockResolvedValue(MANY);
    renderPage();
    const section = await openMemberEmails(user);
    await within(section).findByRole("table", { name: "Member emails" });
    expect(h.members).toHaveBeenLastCalledWith("TH", 1, 25);
    await user.selectOptions(within(section).getByLabelText("Show"), "50");
    await waitFor(() =>
      expect(h.members).toHaveBeenLastCalledWith("TH", 1, 50),
    );
    await within(section).findByRole("table", { name: "Member emails" });
    await user.click(within(section).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(h.members).toHaveBeenLastCalledWith("TH", 2, 50),
    );
    await within(section).findByRole("table", { name: "Member emails" });
    await user.selectOptions(within(section).getByLabelText("Show"), "10");
    await waitFor(() =>
      expect(h.members).toHaveBeenLastCalledWith("TH", 1, 10),
    );
  });

  it("a page change moves focus to the board's heading, as the pager leaves with the table", async () => {
    const user = userEvent.setup();
    h.members.mockResolvedValue(MANY);
    renderPage();
    const section = await openMemberEmails(user);
    await within(section).findByRole("table", { name: "Member emails" });
    await user.click(within(section).getByRole("button", { name: "Next" }));
    expect(
      within(section).getByRole("heading", { name: "Member emails" }),
    ).toHaveFocus();
    await waitFor(() =>
      expect(h.members).toHaveBeenLastCalledWith("TH", 2, 25),
    );
  });

  it("an empty later page offers Back to the first page, which reads page 1 again", async () => {
    const user = userEvent.setup();
    // Page 2 came back empty: the list shrank after page 1 was read.
    h.members.mockImplementation(async (_market: string, page: number) =>
      page === 2
        ? { members: [], pagination: { page: 2, limit: 50, total: 120 } }
        : MANY,
    );
    renderPage();
    const section = await openMemberEmails(user);
    await within(section).findByRole("table", { name: "Member emails" });
    await user.click(within(section).getByRole("button", { name: "Next" }));
    await user.click(
      await within(section).findByRole("button", {
        name: "Back to the first page",
      }),
    );
    expect(
      await within(section).findByRole("table", { name: "Member emails" }),
    ).toBeInTheDocument();
    expect(h.members).toHaveBeenLastCalledWith("TH", 1, 25);
    expect(
      within(section).getByRole("heading", { name: "Member emails" }),
    ).toHaveFocus();
  });

  it("a failed later page offers Back to the first page too", async () => {
    const user = userEvent.setup();
    h.members.mockImplementation(async (_market: string, page: number) => {
      if (page === 2) {
        throw {
          status: 500,
          data: { statusCode: 500, message: "Internal server error" },
        };
      }
      return MANY;
    });
    renderPage();
    const section = await openMemberEmails(user);
    await within(section).findByRole("table", { name: "Member emails" });
    await user.click(within(section).getByRole("button", { name: "Next" }));
    expect(
      await within(section).findByText("Could not load member emails"),
    ).toBeInTheDocument();
    await user.click(
      within(section).getByRole("button", { name: "Back to the first page" }),
    );
    expect(
      await within(section).findByRole("table", { name: "Member emails" }),
    ).toBeInTheDocument();
    expect(h.members).toHaveBeenLastCalledWith("TH", 1, 25);
  });

  it("a market change starts the board again on page 1, read for the new market", async () => {
    const user = userEvent.setup();
    h.members.mockResolvedValue(MANY);
    const { rerender } = renderPage();
    const section = await openMemberEmails(user);
    await within(section).findByRole("table", { name: "Member emails" });
    await user.click(within(section).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(h.members).toHaveBeenLastCalledWith("TH", 2, 25),
    );
    h.search = "market=VN";
    rerender();
    await waitFor(() =>
      expect(h.members).toHaveBeenLastCalledWith("VN", 1, 25),
    );
  });
});

describe("Member emails on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("each member is a card with market, country and tier, the address still masked, and no table", async () => {
    stubViewport(390);
    const user = userEvent.setup();
    renderPage();
    const section = await openMemberEmails(user);
    const list = await within(section).findByRole("list", {
      name: "Member emails",
    });
    expect(within(section).queryByRole("table")).toBeNull();
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    // An h3 under the section's h2 "Member emails".
    expect(
      within(items[1]).getByRole("heading", {
        level: 3,
        name: "Member 2, b***@example.test",
      }),
    ).toBeInTheDocument();
    expect(within(items[1]).getByText("US")).toBeInTheDocument();
    expect(
      within(items[1]).getByText("GoGoPass Plus").closest("details"),
    ).toBeNull();
    // Every column on the face, the masked address too, so there is no More
    // details that only repeats the heading (#5707 review round 1, L1, L5).
    expectOnCardFace(items[1], {
      email: "b***@example.test",
      market: "TH",
      country: "US",
      tier: "GoGoPass Plus",
    });
    expect(moreDetailsColumns(items[1])).toEqual([]);
    for (const address of FULL) {
      expect(document.body.innerHTML.includes(address)).toBe(false);
    }
    expect(within(section).queryByRole("button", { name: /copy/i })).toBeNull();
  });

  it("two members whose masked addresses match get headings that read apart, numbered across pages (#5707 review round 1, L4)", async () => {
    stubViewport(390);
    h.members.mockResolvedValue({
      members: [
        { ...MEMBERS.members[1], id: "u51", email: "bob2@example.test" },
        { ...MEMBERS.members[1], id: "u52", email: "bart@example.test" },
      ],
      pagination: { page: 2, limit: 50, total: 52 },
    });
    const user = userEvent.setup();
    renderPage();
    const section = await openMemberEmails(user);
    const list = await within(section).findByRole("list", {
      name: "Member emails",
    });
    // Page 1 of the server's list: the first two of 52.
    const headings = within(list)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(headings).toEqual([
      "Member 1, b***@example.test",
      "Member 2, b***@example.test",
    ]);
    await user.click(within(section).getByRole("button", { name: "Next" }));
    const next = await within(section).findByRole("heading", {
      level: 3,
      name: "Member 26, b***@example.test",
    });
    expect(next).toBeInTheDocument();
    expect(document.body.innerHTML.includes("bart@example.test")).toBe(false);
  });
});
