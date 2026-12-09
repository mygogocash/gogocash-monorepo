// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";

const h = vi.hoisted(() => ({
  listUnclaimedConversions: vi.fn(),
  previewClaimAttach: vi.fn(),
  claimAttach: vi.fn(),
  perms: {
    role: "super_admin",
    apiRole: "superadmin" as string | undefined,
    isHq: true,
  },
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);
vi.mock("@/lib/api/moneyOperationsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/moneyOperationsApi")>()),
  listUnclaimedConversions: h.listUnclaimedConversions,
  previewClaimAttach: h.previewClaimAttach,
  claimAttach: h.claimAttach,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: h.perms.role,
    apiRole: h.perms.apiRole,
    isHq: h.perms.isHq,
    can: (permission: Permission) =>
      (
        ROLE_PERMISSIONS[h.perms.role as keyof typeof ROLE_PERMISSIONS] ?? []
      ).includes(permission),
  }),
}));

import { address, startAt } from "../testing/addressHistory";
import { chooseShow, pagerNav } from "../testing/pagerControls";
import UnclaimedPage, {
  ATTACH_NEEDS_ROLE,
  CLAIMS_UNREAD,
} from "./UnclaimedPage";
import {
  MEMBER_A,
  attachablePreview,
  unclaimedList,
  unclaimedRow,
} from "./unclaimedFixtures";
import { NO_CLAIM_NEEDS_SUPER_ADMIN } from "./unclaimedModel";

function renderPage(client = makeTestQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <UnclaimedPage />
    </QueryClientProvider>,
  );
}

function signedInAs(role: string, apiRole: string | undefined, isHq = true) {
  h.perms.role = role;
  h.perms.apiRole = apiRole;
  h.perms.isHq = isHq;
}

beforeEach(() => {
  startAt("/conversion/unclaimed");
  signedInAs("super_admin", "superadmin");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("UnclaimedPage: the list", () => {
  it("reads page 1 at the kit's default size and shows each order with its own currency", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Unclaimed orders",
    });
    expect(h.listUnclaimedConversions).toHaveBeenCalledWith({
      page: 1,
      limit: 25,
    });
    // The figure and its own currency code sit in one cell, the code in its
    // own aligned slot (L, 3 Dec 2026).
    const thb = within(table).getByText("42.10");
    expect(thb.parentElement?.textContent).toBe("42.10THB");
    const usd = within(table).getByText("18.75");
    expect(usd.parentElement?.textContent).toBe("18.75USD");
    // The partner's status is a pill under "Status", the country a tag.
    expect(
      within(table).getByRole("columnheader", { name: "Status" }),
    ).toBeInTheDocument();
    expect(
      within(table).queryByRole("columnheader", { name: "Partner says" }),
    ).toBeNull();
    expect(within(table).getAllByText("Thailand").length).toBeGreaterThan(0);
    expect(screen.getByText("3 unclaimed orders")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Oldest first. Payout on this page: 49.40 THB · 18.75 USD.",
      ),
    ).toBeInTheDocument();
  });

  it("says why a blocked row cannot be attached, and offers View, not Attach", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    renderPage();
    expect(
      await screen.findByText("Cannot attach: Two or more members claimed it"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "View unclaimed order 90527" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Attach unclaimed order 90501" }),
    ).toBeInTheDocument();
  });

  it("reads the page in the address", async () => {
    startAt("/conversion/unclaimed?page=3");
    h.listUnclaimedConversions.mockResolvedValue(
      unclaimedList({ page: 3, total: 103, rows: [unclaimedRow()] }),
    );
    renderPage();
    await screen.findByRole("table", { name: "Unclaimed orders" });
    expect(h.listUnclaimedConversions).toHaveBeenCalledWith({
      page: 3,
      limit: 25,
    });
  });

  it("reads Show's size in the address, and a new size on page 1 reads again from page 1", async () => {
    startAt("/conversion/unclaimed?size=10");
    h.listUnclaimedConversions.mockImplementation(
      async ({ limit }: { limit: number }) =>
        unclaimedList({ limit, total: 60 }),
    );
    renderPage();
    await screen.findByRole("table", { name: "Unclaimed orders" });
    expect(h.listUnclaimedConversions).toHaveBeenLastCalledWith({
      page: 1,
      limit: 10,
    });
    chooseShow(pagerNav(), 50);
    await waitFor(() =>
      expect(h.listUnclaimedConversions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 50,
      }),
    );
    expect(address()).toContain("size=50");
    expect(address()).not.toContain("page=");
  });

  it("shows the empty state when nothing is unclaimed", async () => {
    h.listUnclaimedConversions.mockResolvedValue(
      unclaimedList({ rows: [], total: 0, payout_by_currency: {} }),
    );
    renderPage();
    expect(await screen.findByText("No unclaimed orders")).toBeInTheDocument();
  });

  it("shows a failed read as Could not load with Try again, never as empty", async () => {
    h.listUnclaimedConversions.mockRejectedValue({ status: 502, data: {} });
    renderPage();
    expect(
      await screen.findByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("No unclaimed orders")).toBeNull();
  });

  it("shows a 403 in the server's words, with no Try again", async () => {
    h.listUnclaimedConversions.mockRejectedValue({
      status: 403,
      data: { message: "Head office only." },
    });
    renderPage();
    expect(await screen.findByText("Head office only.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("reads the list again on every visit, not from the cache", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    const client = makeTestQueryClient();
    const first = renderPage(client);
    await screen.findByRole("table", { name: "Unclaimed orders" });
    expect(h.listUnclaimedConversions).toHaveBeenCalledTimes(1);
    first.unmount();
    renderPage(client);
    await screen.findByRole("table", { name: "Unclaimed orders" });
    await waitFor(() =>
      expect(h.listUnclaimedConversions).toHaveBeenCalledTimes(2),
    );
  });

  it("does not read the list for an admin outside head office", async () => {
    signedInAs("super_admin", "superadmin", false);
    renderPage();
    expect(
      screen.getByText(
        "Unclaimed orders are visible to head-office admins only.",
      ),
    ).toBeInTheDocument();
    expect(h.listUnclaimedConversions).not.toHaveBeenCalled();
  });
});

describe("UnclaimedPage: who may attach", () => {
  it("gives a viewer View on every row and says why there is no attach", async () => {
    signedInAs("viewer", "viewer");
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "View unclaimed order 90501" }),
    );
    expect(await screen.findByText(ATTACH_NEEDS_ROLE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
  });

  // An order no claim names: only a Super Admin may attach it (the API's
  // CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN, #5862 R-L2).
  it.each([
    ["an HQ Super Admin", "super_admin", "superadmin", "Attach", null],
    ["an Approver", "admin", "approver", "View", NO_CLAIM_NEEDS_SUPER_ADMIN],
    [
      "a custom role with conversion:manage",
      "admin",
      "ops_custom",
      "View",
      NO_CLAIM_NEEDS_SUPER_ADMIN,
    ],
    ["a support admin", "editor", "support", "View", ATTACH_NEEDS_ROLE],
    ["a viewer", "viewer", "viewer", "View", ATTACH_NEEDS_ROLE],
  ])(
    "an order no claim names, for %s: %s",
    async (_who, role, apiRole, verb, why) => {
      signedInAs(role, apiRole);
      h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
      const user = userEvent.setup();
      renderPage();
      await user.click(
        await screen.findByRole("button", {
          name: `${verb} unclaimed order 90512`,
        }),
      );
      const panel = await screen.findByRole("dialog");
      if (why === null) {
        expect(
          within(panel).getByRole("button", { name: "Preview" }),
        ).toBeInTheDocument();
        expect(
          within(panel).queryByText(NO_CLAIM_NEEDS_SUPER_ADMIN),
        ).toBeNull();
      } else {
        expect(within(panel).getByText(why)).toBeInTheDocument();
        expect(
          within(panel).queryByRole("button", { name: "Preview" }),
        ).toBeNull();
      }
    },
  );

  it("still offers an Approver Attach on an order a member claimed", async () => {
    signedInAs("admin", "approver");
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    renderPage();
    expect(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "View unclaimed order 90512" }),
    ).toBeInTheDocument();
  });

  it("gives a country-scoped Super Admin no list at all", async () => {
    signedInAs("super_admin", "superadmin", false);
    renderPage();
    expect(
      screen.getByText(
        "Unclaimed orders are visible to head-office admins only.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /unclaimed order/ }),
    ).toBeNull();
  });

  it("turns Attach off for everyone when the claims could not be read", async () => {
    h.listUnclaimedConversions.mockResolvedValue(
      unclaimedList({ claims_complete: false }),
    );
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findAllByText(CLAIMS_UNREAD)).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: /^Attach unclaimed order/ }),
    ).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "View unclaimed order 90501" }),
    );
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
  });
});

describe("UnclaimedPage: the panel and the attach", () => {
  it("opens the order in the panel and puts it in the address", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    const panel = await screen.findByRole("dialog");
    expect(
      within(panel).getByText(`Claim by …${MEMBER_A.slice(-6)}`),
    ).toBeInTheDocument();
    expect(address()).toContain("open=90501");
  });

  it("after an attach: re-reads the list, closes the panel and says so", async () => {
    h.listUnclaimedConversions
      .mockResolvedValueOnce(unclaimedList())
      .mockResolvedValue(
        unclaimedList({
          rows: unclaimedList().rows.slice(1),
          total: 2,
        }),
      );
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockResolvedValue({
      operation_status: "completed",
      replayed: false,
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Member claim matches the order",
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    expect(
      await screen.findByText(
        `Order 90501 is attached to member ${MEMBER_A}. The change is in Platform activity.`,
      ),
    ).toBeInTheDocument();
    await waitFor(() => expect(address()).not.toContain("open="));
    await waitFor(() =>
      expect(h.listUnclaimedConversions).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(screen.getByText("2 unclaimed orders")).toBeInTheDocument(),
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it("closes the attached order's panel even when the re-read still lists it", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockResolvedValue({
      operation_status: "completed",
      replayed: false,
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Member claim matches the order",
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    await screen.findByText(/^Order 90501 is attached/);
    await waitFor(() => expect(address()).not.toContain("open="));
  });

  it("drops an open order that is not on the page from the address", async () => {
    startAt("/conversion/unclaimed?open=99999");
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    renderPage();
    await screen.findByRole("table", { name: "Unclaimed orders" });
    await waitFor(() => expect(address()).not.toContain("open="));
  });

  it("keeps an unclear attach's request across closing the panel, and sends it again on reopen", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockResolvedValueOnce({ operation_status: "completed", replayed: true });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Member claim matches the order",
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    await screen.findByText(/may have been attached\. Tick the box/);
    await user.click(
      screen.getByRole("button", { name: "Close unclaimed order" }),
    );
    await waitFor(() => expect(address()).not.toContain("open="));
    await user.click(
      screen.getByRole("button", { name: "Attach unclaimed order 90501" }),
    );
    expect(
      await screen.findByRole("textbox", { name: "Reason" }),
    ).toBeDisabled();
    // Closed, the page draws the warning itself.
    expect(
      screen.getByText(/^Order 90501: We could not confirm the result/),
    ).toBeInTheDocument();
    await user.click(await screen.findByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    await screen.findByText(/^Order 90501 is attached/);
    const [first, second] = h.claimAttach.mock.calls.map(([body]) => body);
    expect(second).toEqual(first);
    // The server answered that request: its warning and request are gone.
    expect(screen.queryByText(/We could not confirm the result/)).toBeNull();
  });

  it("drops an unclear attach's warning and request once a resend is refused", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach
      .mockRejectedValueOnce(new Error("Network Error"))
      .mockResolvedValueOnce({
        operation_status: "refused",
        replayed: true,
        reason: "already_has_member",
      });
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Member claim matches the order",
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    await screen.findByText(/may have been attached\. Tick the box/);
    await user.click(
      screen.getByRole("button", { name: "Close unclaimed order" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Attach unclaimed order 90501" }),
    );
    await user.click(await screen.findByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    expect(
      await screen.findByText("Not attached: The order already has a member."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/We could not confirm the result/)).toBeNull();
    // Still open, the panel is no longer locked on the old request: it drops
    // the request to send again and previews afresh (#7459 review round 2).
    expect(screen.queryByText("The attach to send again")).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Reason" })).toBeEnabled(),
    );
    // Closed and reopened, the form is no longer locked on the old request.
    await user.click(
      screen.getByRole("button", { name: "Close unclaimed order" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Attach unclaimed order 90501" }),
    );
    expect(
      await screen.findByRole("button", { name: "Preview" }),
    ).toBeEnabled();
    expect(screen.queryByText("The attach to send again")).toBeNull();
  });

  it("a late attach answer leaves an order opened since open", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    let resolve: (value: unknown) => void = () => {};
    h.claimAttach.mockReturnValue(new Promise((r) => (resolve = r)));
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Member claim matches the order",
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    await waitFor(() => expect(h.claimAttach).toHaveBeenCalledTimes(1));
    await user.click(
      screen.getByRole("button", { name: "Close unclaimed order" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Attach unclaimed order 90512" }),
    );
    await waitFor(() => expect(address()).toContain("open=90512"));
    resolve({ operation_status: "completed", replayed: false });
    await screen.findByText(/^Order 90501 is attached/);
    expect(address()).toContain("open=90512");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("keeps an unclear attach's line when another page of a longer list is read", async () => {
    h.listUnclaimedConversions.mockImplementation(
      async ({ page }: { page: number }) =>
        page === 1
          ? unclaimedList({ total: 30 })
          : unclaimedList({
              page,
              total: 30,
              rows: [unclaimedRow({ conversion_id: "90999" })],
            }),
    );
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockRejectedValue(new Error("Network Error"));
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Member claim matches the order",
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    await screen.findByText(/may have been attached\. Tick the box/);
    await user.click(
      screen.getByRole("button", { name: "Close unclaimed order" }),
    );
    await user.click(screen.getByRole("button", { name: /next/i }));
    await screen.findByRole("button", { name: "Attach unclaimed order 90999" });
    expect(
      screen.getByText(/^Order 90501: We could not confirm the result/),
    ).toBeInTheDocument();
  });

  it("draws an unclear attach's line on the page again when a re-read blocks the open order", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    h.claimAttach.mockRejectedValue(new Error("Network Error"));
    const user = userEvent.setup();
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <UnclaimedPage />
      </QueryClientProvider>,
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Member claim matches the order",
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    await screen.findByText(/may have been attached\. Tick the box/);
    expect(
      screen.queryByText(/^Order 90501: We could not confirm/),
    ).not.toBeInTheDocument();
    // The claims can no longer be read: the panel drops Attach member.
    h.listUnclaimedConversions.mockResolvedValue(
      unclaimedList({ claims_complete: false }),
    );
    await client.invalidateQueries({ queryKey: ["money-operations"] });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Attach member" }),
      ).not.toBeInTheDocument(),
    );
    expect(address()).toContain("open=90501");
    expect(
      screen.getByText(/^Order 90501: We could not confirm the result/),
    ).toBeInTheDocument();
  });

  it("keeps an OPERATION_FAILED_EARLIER line on the page after the form remounts", async () => {
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    h.previewClaimAttach.mockResolvedValue(attachablePreview());
    // The server sends this only to a resend of a request id it knows.
    h.claimAttach.mockRejectedValueOnce(new Error("Network Error"));
    h.claimAttach.mockRejectedValueOnce({
      status: 409,
      data: {
        code: "OPERATION_FAILED_EARLIER",
        message:
          "This attempt stopped before it finished, so it may have failed earlier or may already have been applied. Check the record, then preview it again.",
      },
    });
    const user = userEvent.setup();
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <UnclaimedPage />
      </QueryClientProvider>,
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Preview" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Reason" }),
      "Member claim matches the order",
    );
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    await screen.findByText(/may have been attached\. Tick the box/);
    await user.click(await screen.findByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Attach member" }));
    await screen.findByText(/^Order 90501: This attempt stopped/);
    const [first, second] = h.claimAttach.mock.calls.map(([body]) => body);
    expect(second).toEqual(first);
    // Claims go unread, then come back: the form unmounts and mounts fresh.
    h.listUnclaimedConversions.mockResolvedValue(
      unclaimedList({ claims_complete: false }),
    );
    await client.invalidateQueries({ queryKey: ["money-operations"] });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Preview" }),
      ).not.toBeInTheDocument(),
    );
    h.listUnclaimedConversions.mockResolvedValue(unclaimedList());
    await client.invalidateQueries({ queryKey: ["money-operations"] });
    await screen.findByRole("button", { name: "Preview" });
    expect(
      screen.getByText(/^Order 90501: This attempt stopped/),
    ).toBeInTheDocument();
  });

  it("puts focus on the list when a re-read drops the last order", async () => {
    h.listUnclaimedConversions
      .mockResolvedValueOnce(unclaimedList())
      .mockResolvedValue(unclaimedList({ rows: [], total: 0 }));
    const user = userEvent.setup();
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <UnclaimedPage />
      </QueryClientProvider>,
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await screen.findByRole("dialog");
    await client.invalidateQueries({ queryKey: ["money-operations"] });
    await screen.findByText("No unclaimed orders");
    await waitFor(() => expect(address()).not.toContain("open="));
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toContainElement(
        screen.getByText("No unclaimed orders"),
      );
    });
  });

  it("puts focus on the list heading when a re-read drops the open order", async () => {
    h.listUnclaimedConversions
      .mockResolvedValueOnce(unclaimedList())
      .mockResolvedValue(
        unclaimedList({ rows: unclaimedList().rows.slice(1), total: 2 }),
      );
    const user = userEvent.setup();
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <UnclaimedPage />
      </QueryClientProvider>,
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Attach unclaimed order 90501",
      }),
    );
    await screen.findByRole("dialog");
    // Another admin attached it: the next read no longer lists it.
    await client.invalidateQueries({ queryKey: ["money-operations"] });
    await waitFor(() => expect(address()).not.toContain("open="));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Orders" }),
      ),
    );
  });
});
