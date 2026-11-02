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
  return render(
    <QueryClientProvider client={client}>
      <CampaignsPage />
    </QueryClientProvider>,
  );
}

async function openMemberEmails(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText("No campaigns in Thailand yet");
  await user.click(screen.getByRole("radio", { name: "Member emails" }));
  return screen.getByRole("region", { name: "Member emails" });
}

beforeEach(() => {
  h.apiRole = "superadmin";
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
    expect(h.members).toHaveBeenCalledWith("TH", 1, 50);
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

  it("is read only when a Super Admin opens it: never on page load", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("No campaigns in Thailand yet");
    expect(h.members).not.toHaveBeenCalled();
    await openMemberEmails(user);
    await waitFor(() => expect(h.members).toHaveBeenCalledTimes(1));
  });

  it("every opening is a new read: a second opening asks the server again", async () => {
    const user = userEvent.setup();
    renderPage();
    const section = await openMemberEmails(user);
    await within(section).findByRole("table", { name: "Member emails" });
    await user.click(screen.getByRole("radio", { name: "Campaigns" }));
    expect(screen.queryByRole("region", { name: "Member emails" })).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Member emails" }));
    await waitFor(() => expect(h.members).toHaveBeenCalledTimes(2));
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
    await new Promise((resolve) => setTimeout(resolve, 50));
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
      expect(h.members).toHaveBeenLastCalledWith("TH", 2, 50),
    );
  });
});
