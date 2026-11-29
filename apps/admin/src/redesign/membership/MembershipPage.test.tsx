// @vitest-environment happy-dom
/**
 * Membership, redesign page 26 (#4212): one render test per drawn board, 1A
 * to 1G, the Super Admin rule for every change, the server's words for a
 * refusal, the parts with no server yet drawn greyed, accessible names and
 * Escape.
 *
 * The HTTP layer is faked at the admin client, so the classic reads
 * (stats, members), the #4361 summary, the member billing read and this
 * page's own tier calls all run as they do in the app.
 */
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
import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
} from "@gogocash/contracts";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { httpFailure, kitActions } from "@/redesign/testing/errorKit";

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  perms: {
    apiRole: "superadmin" as string | undefined,
    isHq: true,
    canMutateGlobal: true,
    canMutateThbList: true,
  },
}));

vi.mock("@/lib/axios/client", () => ({
  default: { get: h.get, post: h.post, put: h.put, delete: h.delete },
  fetcherPost: vi.fn(),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.perms.apiRole,
    isHq: h.perms.isHq,
    canMutateGlobal: h.perms.canMutateGlobal,
    canMutateThbList: h.perms.canMutateThbList,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import MembershipPage from "./MembershipPage";

import {
  address,
  lagAddress,
  startAt,
} from "@/redesign/testing/addressHistory";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";

const PLUS_ID = "64f2a1c9e3b07d5a1c2e9f99";
const MAX_ID = "64f2a1c9e3b07d5a1c2e9f98";
const SOMCHAI = "64a8d27f1b9c03e5d6a7f812";
const PLOY = "6498f03c2d7e5a1b9c40e6d3";
const IN_USE =
  "3 members are on this tier. Move them to another tier before you delete it.";
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const REVENUECAT =
  "This membership is managed by RevenueCat and must be changed through the billing provider.";
const TURN_OFF_RULE =
  "Turn the tier Off instead: nobody new can buy it, and members already on it keep it until their period ends. While it is Off, store renewals are not applied. Delete opens once no member is on it.";
/** #4367 OD1: what the server does with the tier RevenueCat maps. */
const REVENUECAT_RULE =
  "Delete opens only after an engineer sets GoGoPass to another tier on the server. Turning this tier Off is refused too: every GoGoPass member would lose their benefits.";
/** The API's OD1 refusal, as the admin client rejects with it. */
const REVENUECAT_REFUSAL = {
  status: 409,
  data: {
    statusCode: 409,
    message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
    code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
    timestamp: "2026-11-03T05:00:00.000Z",
    path: "/admin/membership/tiers/64f2a1c9e3b07d5a1c2e9f99",
  },
};
const OFF_OPTION =
  "Off: nobody new can buy it, and store renewals are not applied";
const OUTSIDE_THAILAND_TIERS =
  "Only admins whose markets include Thailand can change tiers: one THB tier list serves every country.";

/** GET /admin/membership/tiers as the API answers: raw documents, no count. */
const TIERS = [
  {
    _id: PLUS_ID,
    name: "GoGoPass Plus",
    price: 49,
    currency: "THB",
    benefits: ["More cashback on every order"],
    cashback_bonus_percent: 20,
    is_active: true,
    sort_order: 0,
  },
  {
    _id: MAX_ID,
    name: "GoGoPass Max",
    price: 99,
    currency: "THB",
    benefits: [],
    cashback_bonus_percent: 30,
    is_active: true,
    sort_order: 1,
  },
];

/** GET /admin/membership/users rows as the API answers: populated refs. */
function apiMember(over: Record<string, unknown> = {}) {
  return {
    _id: `m-${String(over.userKey ?? SOMCHAI)}`,
    user_id: {
      _id: SOMCHAI,
      username: "somchai.j",
      email: "somchai@example.com",
    },
    tier_id: {
      _id: PLUS_ID,
      name: "GoGoPass Plus",
      price: 49,
      currency: "THB",
    },
    status: "active",
    // 12:12 UTC is the same calendar day in Bangkok, UTC and Los Angeles; the
    // kit draws an instant in the viewer's own zone (`npm run test:redesign:tz`).
    start_date: "2026-10-14T12:12:00.000Z",
    end_date: "2099-11-14T12:12:00.000Z",
    will_renew: true,
    source: "admin",
    ...over,
  };
}

const PLOY_ROW = apiMember({
  userKey: PLOY,
  user_id: { _id: PLOY, username: "ploy.k", email: "ploy@example.com" },
  status: "cancelled",
  will_renew: false,
  end_date: "2026-11-01T12:00:00.000Z",
});

type Route = { status?: number; body: unknown } | "pending";

type Routes = {
  stats: Route;
  tiers: Route;
  members: Route;
  summary: Route;
  billing: Route;
};

let routes: Routes;

function ok(body: unknown): Route {
  return { body };
}

function fail(status: number, message: string): Route {
  return { status, body: { statusCode: status, message } };
}

function answer(route: Route) {
  if (route === "pending") return new Promise(() => {});
  if (route.status && route.status >= 400) {
    return Promise.reject({ status: route.status, data: route.body });
  }
  return Promise.resolve({ data: route.body });
}

function membersPage(rows: unknown[], total = rows.length) {
  return { data: rows, meta: { total, page: 1, limit: 20, totalPages: 1 } };
}

function summary(paid: number | null = 41) {
  return {
    summary: {
      counts: { left_this_month: 31, paid_this_month: paid },
      totals: {},
      items: {},
      asOf: "2026-11-02T05:00:00.000Z",
    },
  };
}

const BILLING = {
  data: [
    {
      id: "b1",
      user_id: SOMCHAI,
      event_type: "renewal",
      occurred_at: "2026-10-14T12:12:00.000Z",
      price_minor: 4900,
      currency: "THB",
      store: "app_store",
      product_id: "gogopass_plus_monthly",
      environment: "production",
    },
  ],
  recording: true,
};

function route(url: string): Route {
  if (url === "/admin/membership/stats") return routes.stats;
  if (url === "/admin/membership/tiers") return routes.tiers;
  if (url === "/admin/membership/users/summary") return routes.summary;
  if (url === "/admin/membership/users") return routes.members;
  if (url.startsWith("/admin/members/")) return routes.billing;
  return fail(404, `Cannot GET ${url}`);
}

function paramsOf(config: unknown): Record<string, string> {
  const params = (config as { params?: unknown } | undefined)?.params;
  if (params instanceof URLSearchParams) return Object.fromEntries(params);
  return Object.fromEntries(
    Object.entries((params ?? {}) as Record<string, unknown>).map(
      ([key, value]) => [key, String(value)],
    ),
  );
}

function callsTo(url: string) {
  return h.get.mock.calls.filter(([called]) => called === url);
}

function newClient() {
  return makeTestQueryClient();
}

function renderPage(client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MembershipPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  startAt("/membership");
  h.get.mockReset();
  h.post.mockReset();
  h.put.mockReset();
  h.delete.mockReset();
  h.perms.apiRole = "superadmin";
  h.perms.isHq = true;
  h.perms.canMutateGlobal = true;
  h.perms.canMutateThbList = true;
  routes = {
    stats: ok({ active_memberships: 1284, new_this_month: 96 }),
    tiers: ok(TIERS),
    members: ok(membersPage([apiMember(), PLOY_ROW], 2)),
    summary: ok(summary()),
    billing: ok(BILLING),
  };
  h.get.mockImplementation((url: string) => answer(route(url)));
  h.post.mockResolvedValue({ data: {} });
  h.put.mockResolvedValue({ data: {} });
  h.delete.mockResolvedValue({ data: { deleted: true } });
});

afterEach(() => {
  cleanup();
});

async function tiersTable() {
  return screen.findByRole("table", { name: "Tiers" });
}

async function membersTable() {
  return screen.findByRole("table", { name: "Members on a paid tier" });
}

function frame(label: string): HTMLElement {
  const node = screen.getByText(label).parentElement;
  if (!node) throw new Error(`no frame ${label}`);
  return node;
}

describe("1A Membership", () => {
  it("draws the four frames, the tiers and the members on a paid tier", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Membership" }),
    ).toBeTruthy();
    const tiers = await tiersTable();
    await membersTable();

    expect(frame("Active members").textContent).toContain("1,284");
    expect(frame("Active members").textContent).toContain(
      "On a paid tier today",
    );
    expect(frame("New this month").textContent).toContain("96");
    // The stats count from the server's month start, not the Bangkok 1st.
    expect(frame("New this month").textContent).toContain(
      "Joined this month, still active",
    );
    expect(frame("Left this month").textContent).toContain("31");
    expect(frame("Left this month").textContent).toContain(
      "Cancelled or expired",
    );
    expect(frame("Paid this month").textContent).toContain("41");
    expect(frame("Paid this month").textContent).toContain(
      "Charged since 01/11/2026",
    );

    const plus = within(tiers).getAllByRole("row")[1];
    expect(within(plus).getByText("GoGoPass Plus")).toBeTruthy();
    expect(within(plus).getByText("On")).toBeTruthy();
    expect(within(plus).getByText("More cashback on every order")).toBeTruthy();
    expect(within(plus).getByText("49.00 THB a month")).toBeTruthy();
    expect(within(plus).getByText("+20%")).toBeTruthy();
    expect(
      within(plus).getByRole("button", { name: "Edit GoGoPass Plus" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a tier" })).toBeTruthy();

    const members = await membersTable();
    const somchai = within(members).getAllByRole("row")[1];
    expect(within(somchai).getByText("somchai.j")).toBeTruthy();
    expect(within(somchai).getByText(SOMCHAI)).toBeTruthy();
    expect(within(somchai).getByText("GoGoPass Plus")).toBeTruthy();
    expect(within(somchai).getByText("14/10/2026")).toBeTruthy();
    expect(within(somchai).getByText("Renews 14/11/2099")).toBeTruthy();
    expect(within(somchai).getByText("Active")).toBeTruthy();
    expect(within(somchai).getByText("Auto-renew on")).toBeTruthy();
    const ploy = within(members).getAllByRole("row")[2];
    expect(within(ploy).getByText("Cancelled")).toBeTruthy();
    expect(within(ploy).getByText("Ended 01/11/2026")).toBeTruthy();
    expect(within(ploy).getByText("Auto-renew off")).toBeTruthy();
  });

  it("shows the user ID alone for a member with no username (D3), never the email", async () => {
    routes.members = ok(
      membersPage([
        apiMember({
          user_id: { _id: SOMCHAI, username: "", email: "somchai@example.com" },
        }),
      ]),
    );
    renderPage();
    const members = await membersTable();
    const row = within(members).getAllByRole("row")[1];
    expect(within(row).getByText(SOMCHAI)).toBeTruthy();
    expect(
      within(row).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    expect(
      within(row).getByRole("button", { name: `View ${SOMCHAI}` }),
    ).toBeTruthy();
    expect(within(row).queryByText("somchai@example.com")).toBeNull();
  });

  it("greys a year price, a monthly cap and a member count the server does not send", async () => {
    renderPage();
    const tiers = await tiersTable();
    const plus = within(tiers).getAllByRole("row")[1];
    const waiting = within(plus).getAllByText("Waiting on the server");
    // A year, Monthly cap, Members: never 0, never hidden.
    expect(waiting).toHaveLength(3);
    expect(within(plus).queryByText("0")).toBeNull();
  });

  it("shows a tier's member count when the read carries one (the admin mock)", async () => {
    routes.tiers = ok({
      data: [
        {
          id: "tier_plus",
          name: "GoGoPass Plus",
          monthlyPrice: 149,
          cashbackRate: 8,
          isActive: true,
          memberCount: 1284,
        },
      ],
    });
    renderPage();
    const tiers = await tiersTable();
    const plus = within(tiers).getAllByRole("row")[1];
    expect(within(plus).getByText("1,284")).toBeTruthy();
    expect(within(plus).getAllByText("Waiting on the server")).toHaveLength(2);
  });

  it("says Not recorded yet for Paid this month while the billing record is off (R114)", async () => {
    routes.summary = ok(summary(null));
    renderPage();
    await membersTable();
    await waitFor(() =>
      expect(frame("Paid this month").textContent).toContain(
        "Not recorded yet",
      ),
    );
    expect(frame("Paid this month").textContent).not.toMatch(/\b0\b/);
  });

  it("greys Left and Paid this month with Waiting on the server while the summary route is not live", async () => {
    routes.summary = fail(404, "Cannot GET /admin/membership/users/summary");
    renderPage();
    await membersTable();
    await waitFor(() =>
      expect(
        screen.getByText("Left this month").closest("[inert]"),
      ).not.toBeNull(),
    );
    expect(
      screen.getByText("Paid this month").closest("[inert]"),
    ).not.toBeNull();
    expect(screen.getByText("Active members").closest("[inert]")).toBeNull();
    expect(screen.getAllByText("Waiting on the server").length).toBeGreaterThan(
      0,
    );
  });

  it("shows any other summary failure as an error with the server's words, never as Waiting", async () => {
    routes.summary = fail(500, "Internal server error");
    renderPage();
    await membersTable();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText("Could not load this month's counts."),
    ).toBeTruthy();
    expect(
      within(alert).getByText("Could not load. The server had a problem."),
    ).toBeTruthy();
    // Not drawn greyed as if the route were only not live yet.
    expect(screen.queryByText("Left this month")).toBeNull();
    expect(screen.queryByText("Paid this month")).toBeNull();
  });

  it("greys Active members and New this month for a country-scoped admin: the stats count every country", async () => {
    h.perms.isHq = false;
    renderPage();
    await membersTable();
    // Left and Paid follow the admin's country scope, as the list does.
    await waitFor(() =>
      expect(frame("Left this month").textContent).toContain("31"),
    );
    expect(screen.getByText("Left this month").closest("[inert]")).toBeNull();
    for (const label of ["Active members", "New this month"]) {
      expect(screen.getByText(label).closest("[inert]")).not.toBeNull();
    }
    expect(screen.queryByText("1,284")).toBeNull();
    expect(screen.queryByText("96")).toBeNull();
    // Another country's counts are never read for this admin.
    expect(callsTo("/admin/membership/stats")).toHaveLength(0);
  });

  it("Show on page 1 reads page 1 again at the size picked, and from page 2 goes back to page 1 (#5812 review M2)", async () => {
    routes.members = ok(membersPage([apiMember(), PLOY_ROW], 60));
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const lastRead = () =>
      paramsOf(callsTo("/admin/membership/users").at(-1)?.[1]);
    expect(lastRead()).toMatchObject({ page: "1", limit: "25" });
    await user.selectOptions(screen.getByLabelText("Show"), "50");
    await waitFor(() =>
      expect(lastRead()).toMatchObject({ page: "1", limit: "50" }),
    );
    await membersTable();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(lastRead()).toMatchObject({ page: "2", limit: "50" }),
    );
    await membersTable();
    await user.selectOptions(screen.getByLabelText("Show"), "10");
    await waitFor(() =>
      expect(lastRead()).toMatchObject({ page: "1", limit: "10" }),
    );
  });

  it("goes back to page 1 when the status changes", async () => {
    routes.members = ok(membersPage([apiMember(), PLOY_ROW], 60));
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(
        callsTo("/admin/membership/users").some(
          ([, config]) => paramsOf(config).page === "2",
        ),
      ).toBe(true),
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "cancelled",
    );
    await waitFor(() =>
      expect(
        callsTo("/admin/membership/users").some(
          ([, config]) => paramsOf(config).status === "cancelled",
        ),
      ).toBe(true),
    );
    const cancelledReads = callsTo("/admin/membership/users").filter(
      ([, config]) => paramsOf(config).status === "cancelled",
    );
    expect(
      cancelledReads.every(([, config]) => paramsOf(config).page === "1"),
    ).toBe(true);
  });

  it("filters the list and the summary by status and search", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "cancelled",
    );
    await waitFor(() =>
      expect(
        callsTo("/admin/membership/users").some(
          ([, config]) => paramsOf(config).status === "cancelled",
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        callsTo("/admin/membership/users/summary").some(
          ([, config]) => paramsOf(config).status === "cancelled",
        ),
      ).toBe(true),
    );
    await user.type(
      screen.getByRole("searchbox", { name: "Search members" }),
      "ploy",
    );
    await waitFor(() =>
      expect(
        callsTo("/admin/membership/users").some(
          ([, config]) => paramsOf(config).search === "ploy",
        ),
      ).toBe(true),
    );
  });
});

describe("1A Membership, round 2", () => {
  it("never shows every country's counts to a scoped admin, even from the cache", async () => {
    h.perms.isHq = false;
    const client = newClient();
    client.setQueryData(["admin", "membership", "stats"], {
      totalActiveMembers: 1284,
      newThisMonth: 96,
    });
    renderPage(client);
    await membersTable();
    for (const label of ["Active members", "New this month"]) {
      expect(screen.getByText(label).closest("[inert]")).not.toBeNull();
    }
    expect(screen.queryByText("1,284")).toBeNull();
    expect(screen.queryByText("96")).toBeNull();
  });

  it("greys a member's billing period in the list: the server sends none", async () => {
    renderPage();
    const members = await membersTable();
    const tierCell = within(
      within(members).getAllByRole("row")[1],
    ).getAllByRole("cell")[1];
    expect(within(tierCell).getByText("GoGoPass Plus")).toBeTruthy();
    expect(within(tierCell).getByText("Waiting on the server")).toBeTruthy();
    expect(tierCell.querySelector("[inert]")?.textContent).toBe(
      "Billing period —",
    );
  });

  it("greys the share that left this month: the server sends a count only", async () => {
    renderPage();
    await membersTable();
    await waitFor(() =>
      expect(frame("Left this month").textContent).toContain("31"),
    );
    const greyed = frame("Left this month").querySelector("[inert]");
    expect(greyed?.textContent).toBe("—% of members");
    expect(
      within(frame("Left this month")).getByText("Waiting on the server"),
    ).toBeTruthy();
  });

  it("draws a dash and offers no View for a membership whose account is gone", async () => {
    routes.members = ok(
      membersPage([
        apiMember({ _id: "m-gone-1", user_id: null }),
        apiMember({ _id: "m-gone-2", user_id: null }),
        apiMember(),
      ]),
    );
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      renderPage();
      const members = await membersTable();
      const rows = within(members).getAllByRole("row");
      expect(rows).toHaveLength(4);
      for (const row of rows.slice(1, 3)) {
        expect(within(row).getAllByRole("cell")[0].textContent).toBe("—");
        expect(within(row).queryByRole("button", { name: /^View/ })).toBeNull();
      }
      expect(
        within(rows[3]).getByRole("button", { name: "View somchai.j" }),
      ).toBeTruthy();
      // Two rows with no account still get their own keys.
      expect(consoleError.mock.calls.flat().join(" ")).not.toContain(
        "same key",
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});

describe("1B A tier on edit mode", () => {
  it("edits a tier and sends only the field it changed (#5547)", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    const edit = within(tiers).getByRole("button", {
      name: "Edit GoGoPass Plus",
    });
    await user.click(edit);
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    expect(
      (
        within(dialog).getByRole("textbox", {
          name: "Tier name",
        }) as HTMLInputElement
      ).value,
    ).toBe("GoGoPass Plus");
    // The price notice says what the server does (founder, 2 Nov 2026): it
    // keeps one price per tier, changed in place, and no price per member;
    // nothing it charges reads that price (billing comes from the provider).
    expect(
      within(dialog).getByText(
        "A saved price shows at once for everyone on this tier, current members included: the server keeps no price per member. It changes no charge; what members pay is set with the billing provider.",
      ),
    ).toBeTruthy();
    // No renewal rule the server does not apply (#4212 round-1 L2).
    expect(dialog.textContent).not.toMatch(/next renewal|mid-period/);
    // Drawn, greyed: the API has no yearly price, cap or colour.
    for (const label of ["Price a year", "Monthly cap", "Colour"]) {
      expect(within(dialog).getByText(label).closest("[inert]")).not.toBeNull();
    }

    const price = within(dialog).getByRole("textbox", {
      name: "Price a month",
    });
    await user.clear(price);
    await user.type(price, "59");
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));

    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    // House rule 2: an edit sends only what changed, so it never puts back
    // a field another admin saved since the pop-up opened.
    expect(h.put).toHaveBeenCalledWith(`/admin/membership/tiers/${PLUS_ID}`, {
      price: 59,
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /Edit tier/ })).toBeNull(),
    );
    expect(await screen.findByText("You saved GoGoPass Plus.")).toBeTruthy();
    await waitFor(() =>
      expect(callsTo("/admin/membership/tiers").length).toBeGreaterThan(1),
    );
  });

  it("keeps Save from sending a blank name or a price that is not money", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    await user.clear(
      within(dialog).getByRole("textbox", { name: "Tier name" }),
    );
    const price = within(dialog).getByRole("textbox", {
      name: "Price a month",
    });
    await user.clear(price);
    await user.type(price, "49.999");
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));
    expect(within(dialog).getByText("Enter the tier name.")).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Enter a price like 49 or 49.50, or 0 for free.",
      ),
    ).toBeTruthy();
    expect(h.put).not.toHaveBeenCalled();
  });

  it("shows the server's refusal in the pop-up and keeps it open", async () => {
    h.put.mockRejectedValueOnce({
      status: 400,
      data: {
        statusCode: 400,
        message: "property monthlyPrice should not exist",
      },
    });
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    const price = within(dialog).getByRole("textbox", {
      name: "Price a month",
    });
    await user.clear(price);
    await user.type(price, "59");
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));
    expect(
      await within(dialog).findByText("property monthlyPrice should not exist"),
    ).toBeTruthy();
    expect(
      screen.getByRole("dialog", { name: "Edit tier: GoGoPass Plus" }),
    ).toBeTruthy();
  });

  it("opens the same pop-up empty for Add a tier and sends THB", async () => {
    const user = userEvent.setup();
    renderPage();
    await tiersTable();
    await user.click(screen.getByRole("button", { name: "Add a tier" }));
    const dialog = screen.getByRole("dialog", { name: "Add a tier" });
    const name = within(dialog).getByRole("textbox", {
      name: "Tier name",
    }) as HTMLInputElement;
    expect(name.value).toBe("");
    await user.type(name, "GoGoPass Lite");
    await user.type(
      within(dialog).getByRole("textbox", { name: "What it gives (optional)" }),
      "5% more cashback",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "Price a month" }),
      "19",
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: "Extra cashback" }),
      "5",
    );
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "On or off" }),
      "off",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));
    await waitFor(() => expect(h.post).toHaveBeenCalledTimes(1));
    expect(h.post).toHaveBeenCalledWith("/admin/membership/tiers", {
      name: "GoGoPass Lite",
      price: 19,
      currency: "THB",
      benefits: ["5% more cashback"],
      cashback_bonus_percent: 5,
      is_active: false,
    });
    expect(await screen.findByText("You added GoGoPass Lite.")).toBeTruthy();
  });

  it("closes on Escape and gives focus back to Edit", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    const edit = within(tiers).getByRole("button", {
      name: "Edit GoGoPass Plus",
    });
    await user.click(edit);
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: /Edit tier/ })).toBeNull();
    expect(document.activeElement).toBe(edit);
    expect(h.put).not.toHaveBeenCalled();
  });

  it("brings a focus move behind the pop-up (Cmd/Ctrl+K, a script) back to the field that had it (#5210)", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    const edit = within(tiers).getByRole("button", {
      name: "Edit GoGoPass Plus",
    });
    await user.click(edit);
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    const name = within(dialog).getByRole("textbox", { name: "Tier name" });
    expect(name).toHaveFocus();
    edit.focus();
    expect(name).toHaveFocus();
  });

  it("keeps Tab inside the pop-up", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    within(dialog).getByRole("button", { name: "Save tier" }).focus();
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("says what Off does to store renewals", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    expect(
      within(dialog).getByRole("option", { name: OFF_OPTION }),
    ).toBeTruthy();
  });

  it("names the tier's member count in the pop-up when the read carries one", async () => {
    routes.tiers = ok({
      data: [
        {
          id: "tier_plus",
          name: "GoGoPass Plus",
          monthlyPrice: 149,
          cashbackRate: 8,
          isActive: true,
          memberCount: 1284,
        },
      ],
    });
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    expect(
      within(dialog).getByText(
        "1,284 members are on this tier. Only a Super Admin can change prices.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Members on this tier —")).toBeNull();
  });

  it("greys the member count in the pop-up when the read has none (the API)", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    expect(
      within(dialog).getByText("Members on this tier —").closest("[inert]"),
    ).not.toBeNull();
  });

  it("moves focus to the message once a save closes the pop-up", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    const price = within(dialog).getByRole("textbox", {
      name: "Price a month",
    });
    await user.clear(price);
    await user.type(price, "59");
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));
    const message = await screen.findByText("You saved GoGoPass Plus.");
    await waitFor(() => expect(document.activeElement).toBe(message));
    expect(message.getAttribute("role")).toBe("status");
  });

  it("stays open on Escape while a save is running", async () => {
    h.put.mockReturnValueOnce(new Promise(() => {}));
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    const price = within(dialog).getByRole("textbox", {
      name: "Price a month",
    });
    await user.clear(price);
    await user.type(price, "59");
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "Edit tier: GoGoPass Plus" }),
    ).toBeTruthy();
  });

  it("sends nothing when nothing changed, says so, and moves focus to the message (#5547)", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Edit tier: GoGoPass Plus" }),
      ).getByRole("button", { name: "Save tier" }),
    );

    const message = await screen.findByText(
      "You changed nothing on GoGoPass Plus, so nothing was saved.",
    );
    await waitFor(() => expect(document.activeElement).toBe(message));
    expect(screen.queryByRole("dialog", { name: /Edit tier/ })).toBeNull();
    expect(h.put).not.toHaveBeenCalled();
  });

  it("says it saved only after the tiers are read again (#5547)", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readsBefore = callsTo("/admin/membership/tiers").length;
    h.get.mockImplementation(async (url: string) => {
      if (url === "/admin/membership/tiers") await held;
      return answer(route(url));
    });
    const price = within(dialog).getByRole("textbox", {
      name: "Price a month",
    });
    await user.clear(price);
    await user.type(price, "59");
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));

    await waitFor(() =>
      expect(callsTo("/admin/membership/tiers").length).toBeGreaterThan(
        readsBefore,
      ),
    );
    expect(screen.queryByText("You saved GoGoPass Plus.")).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Edit tier: GoGoPass Plus" }),
    ).toBeTruthy();
    release();
    expect(await screen.findByText("You saved GoGoPass Plus.")).toBeTruthy();
  });

  it("reads the tiers again on every visit, and an edit then never puts back another admin's change (#5547)", async () => {
    const user = userEvent.setup();
    const client = newClient();
    const first = renderPage(client);
    await tiersTable();
    first.unmount();
    const readsBefore = callsTo("/admin/membership/tiers").length;

    // Another admin saves a new price meanwhile.
    routes.tiers = ok([{ ...TIERS[0], price: 79 }, TIERS[1]]);
    renderPage(client);
    await waitFor(() =>
      expect(callsTo("/admin/membership/tiers").length).toBe(readsBefore + 1),
    );
    const tiers = await tiersTable();
    await waitFor(() => expect(within(tiers).getByText(/79/)).toBeTruthy());
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    const name = within(dialog).getByRole("textbox", { name: "Tier name" });
    await user.clear(name);
    await user.type(name, "GoGoPass Plus 2");
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));

    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(h.put).toHaveBeenCalledWith(`/admin/membership/tiers/${PLUS_ID}`, {
      name: "GoGoPass Plus 2",
    });
  });
});

describe("1D Delete blocked", () => {
  it("shows the API's refusal and offers Turn tier off instead", async () => {
    h.delete.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, message: IN_USE },
    });
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Delete GoGoPass Plus" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Delete GoGoPass Plus?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Delete tier" }),
    );
    expect(h.delete).toHaveBeenCalledWith(`/admin/membership/tiers/${PLUS_ID}`);

    const blocked = await screen.findByRole("dialog", {
      name: "GoGoPass Plus cannot be deleted",
    });
    expect(within(blocked).getByText(IN_USE)).toBeTruthy();
    expect(within(blocked).getByText(TURN_OFF_RULE)).toBeTruthy();
    await user.click(
      within(blocked).getByRole("button", { name: "Turn tier off" }),
    );
    await waitFor(() =>
      expect(h.put).toHaveBeenCalledWith(`/admin/membership/tiers/${PLUS_ID}`, {
        is_active: false,
      }),
    );
    expect(
      await screen.findByText("You turned GoGoPass Plus off."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: /cannot be deleted/ }),
    ).toBeNull();
  });

  it("holds focus on the pop-up and stays open on Escape while Turn tier off runs (#5210)", async () => {
    h.delete.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, message: IN_USE },
    });
    h.put.mockReturnValueOnce(new Promise(() => {}));
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Delete GoGoPass Plus" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Delete GoGoPass Plus?" }),
      ).getByRole("button", { name: "Delete tier" }),
    );
    const blocked = await screen.findByRole("dialog", {
      name: "GoGoPass Plus cannot be deleted",
    });
    await user.click(
      within(blocked).getByRole("button", { name: "Turn tier off" }),
    );
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(blocked).toHaveAttribute("aria-busy", "true");
    expect(document.activeElement).toBe(blocked);
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("dialog", { name: "GoGoPass Plus cannot be deleted" }),
    ).toBe(blocked);
  });

  it("gives the pop-up the API's reason as its description, for a screen reader", async () => {
    h.delete.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, message: IN_USE },
    });
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Delete GoGoPass Plus" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Delete GoGoPass Plus?" }),
      ).getByRole("button", { name: "Delete tier" }),
    );
    const blocked = await screen.findByRole("dialog", {
      name: "GoGoPass Plus cannot be deleted",
    });
    const describedBy = blocked.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
      IN_USE,
    );
  });

  it("offers only Close for a tier that is already off", async () => {
    routes.tiers = ok([{ ...TIERS[0], is_active: false }]);
    h.delete.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, message: IN_USE },
    });
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    expect(within(tiers).getByText("Off")).toBeTruthy();
    await user.click(
      within(tiers).getByRole("button", { name: "Delete GoGoPass Plus" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Delete GoGoPass Plus?" }),
      ).getByRole("button", { name: "Delete tier" }),
    );
    const blocked = await screen.findByRole("dialog", {
      name: "GoGoPass Plus cannot be deleted",
    });
    expect(
      within(blocked).queryByRole("button", { name: "Turn tier off" }),
    ).toBeNull();
    await user.click(within(blocked).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("deletes a tier with no members", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Delete GoGoPass Max" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Delete GoGoPass Max?" }),
      ).getByRole("button", { name: "Delete tier" }),
    );
    expect(await screen.findByText("You deleted GoGoPass Max.")).toBeTruthy();
    expect(h.delete).toHaveBeenCalledWith(`/admin/membership/tiers/${MAX_ID}`);
  });

  it("reads the tiers again after a delete", async () => {
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    const before = callsTo("/admin/membership/tiers").length;
    await user.click(
      within(tiers).getByRole("button", { name: "Delete GoGoPass Max" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Delete GoGoPass Max?" }),
      ).getByRole("button", { name: "Delete tier" }),
    );
    await screen.findByText("You deleted GoGoPass Max.");
    await waitFor(() =>
      expect(callsTo("/admin/membership/tiers").length).toBeGreaterThan(before),
    );
  });

  it("reads the tiers again after Turn tier off", async () => {
    h.delete.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, message: IN_USE },
    });
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Delete GoGoPass Plus" }),
    );
    await user.click(
      within(
        screen.getByRole("dialog", { name: "Delete GoGoPass Plus?" }),
      ).getByRole("button", { name: "Delete tier" }),
    );
    const blocked = await screen.findByRole("dialog", {
      name: "GoGoPass Plus cannot be deleted",
    });
    const before = callsTo("/admin/membership/tiers").length;
    await user.click(
      within(blocked).getByRole("button", { name: "Turn tier off" }),
    );
    await screen.findByText("You turned GoGoPass Plus off.");
    await waitFor(() =>
      expect(callsTo("/admin/membership/tiers").length).toBeGreaterThan(before),
    );
  });

  describe("the tier RevenueCat maps (#4367 OD1)", () => {
    async function deletePlus(user: ReturnType<typeof userEvent.setup>) {
      const tiers = await tiersTable();
      await user.click(
        within(tiers).getByRole("button", { name: "Delete GoGoPass Plus" }),
      );
      await user.click(
        within(
          screen.getByRole("dialog", { name: "Delete GoGoPass Plus?" }),
        ).getByRole("button", { name: "Delete tier" }),
      );
      return screen.findByRole("dialog", {
        name: "GoGoPass Plus cannot be deleted",
      });
    }

    it("says why, with the API's words and what the server does, and offers no Turn tier off", async () => {
      h.delete.mockRejectedValueOnce(REVENUECAT_REFUSAL);
      const user = userEvent.setup();
      renderPage();
      const blocked = await deletePlus(user);

      expect(h.delete).toHaveBeenCalledWith(
        `/admin/membership/tiers/${PLUS_ID}`,
      );
      expect(
        within(blocked).getByText(ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE),
      ).toBeTruthy();
      expect(within(blocked).getByText(REVENUECAT_RULE)).toBeTruthy();
      expect(within(blocked).queryByText(TURN_OFF_RULE)).toBeNull();
      expect(
        within(blocked).queryByRole("button", { name: "Turn tier off" }),
      ).toBeNull();
      // The question closed on the refusal: never a silent no-op.
      expect(
        screen.queryByRole("dialog", { name: "Delete GoGoPass Plus?" }),
      ).toBeNull();
      expect(screen.queryByText("You deleted GoGoPass Plus.")).toBeNull();
      const describedBy = blocked.getAttribute("aria-describedby");
      expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
        ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
      );

      await user.click(within(blocked).getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(h.put).not.toHaveBeenCalled();
    });

    it("draws the same for a tier that is already off", async () => {
      routes.tiers = ok([{ ...TIERS[0], is_active: false }]);
      h.delete.mockRejectedValueOnce(REVENUECAT_REFUSAL);
      const user = userEvent.setup();
      renderPage();
      const blocked = await deletePlus(user);

      expect(within(blocked).getByText(REVENUECAT_RULE)).toBeTruthy();
      expect(
        within(blocked).queryByRole("button", { name: "Turn tier off" }),
      ).toBeNull();
    });

    it("keeps Turn tier off for the members refusal the next time, which has no code", async () => {
      h.delete.mockRejectedValueOnce(REVENUECAT_REFUSAL).mockRejectedValueOnce({
        status: 409,
        data: { statusCode: 409, message: IN_USE },
      });
      const user = userEvent.setup();
      renderPage();
      const first = await deletePlus(user);
      await user.click(within(first).getByRole("button", { name: "Close" }));

      const second = await deletePlus(user);
      expect(within(second).getByText(IN_USE)).toBeTruthy();
      expect(within(second).getByText(TURN_OFF_RULE)).toBeTruthy();
      expect(within(second).queryByText(REVENUECAT_RULE)).toBeNull();
      expect(
        within(second).getByRole("button", { name: "Turn tier off" }),
      ).toBeTruthy();
    });
  });

  it("shows any other refusal inside the delete question", async () => {
    h.delete.mockRejectedValueOnce({
      status: 404,
      data: { statusCode: 404, message: `Tier ${PLUS_ID} not found` },
    });
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Delete GoGoPass Plus" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Delete GoGoPass Plus?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Delete tier" }),
    );
    expect(
      await within(confirm).findByText(`Tier ${PLUS_ID} not found`),
    ).toBeTruthy();
  });
});

describe("1C One member opened", () => {
  async function openSomchai(user: ReturnType<typeof userEvent.setup>) {
    const members = await membersTable();
    const view = within(members).getByRole("button", {
      name: "View somchai.j",
    });
    await user.click(view);
    return { view, panel: screen.getByRole("dialog", { name: "somchai.j" }) };
  }

  it("shows the plan, the payments and the changes", async () => {
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    expect(within(panel).getByText(SOMCHAI)).toBeTruthy();
    expect(within(panel).getByText("Tier")).toBeTruthy();
    expect(within(panel).getAllByText("GoGoPass Plus").length).toBeGreaterThan(
      0,
    );
    expect(within(panel).getByText("14/11/2099 · auto-renew on")).toBeTruthy();
    expect(await within(panel).findByText("49.00 THB · Renewal")).toBeTruthy();
    expect(
      within(panel).getByRole("combobox", { name: "Move to tier" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Change tier" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Cancel membership" }),
    ).toBeTruthy();
    expect(
      within(panel)
        .getByRole("link", { name: "Open member" })
        .getAttribute("href"),
    ).toBe(`/withdraw/${SOMCHAI}`);
  });

  it("moves the member to another tier", async () => {
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    await user.selectOptions(
      within(panel).getByRole("combobox", { name: "Move to tier" }),
      MAX_ID,
    );
    await user.click(
      within(panel).getByRole("button", { name: "Change tier" }),
    );
    await waitFor(() =>
      expect(h.put).toHaveBeenCalledWith(
        `/admin/membership/users/${SOMCHAI}/tier`,
        {
          tierId: MAX_ID,
        },
      ),
    );
    expect(
      await screen.findByText("You moved somchai.j to GoGoPass Max."),
    ).toBeTruthy();
  });

  it("shows the server's words when the billing provider manages the membership", async () => {
    h.put.mockRejectedValueOnce({
      status: 409,
      data: { statusCode: 409, message: REVENUECAT },
    });
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    await user.selectOptions(
      within(panel).getByRole("combobox", { name: "Move to tier" }),
      MAX_ID,
    );
    await user.click(
      within(panel).getByRole("button", { name: "Change tier" }),
    );
    expect(await within(panel).findByText(REVENUECAT)).toBeTruthy();
  });

  it("cancels with the reason the API requires", async () => {
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    await user.click(
      within(panel).getByRole("button", { name: "Cancel membership" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Cancel somchai.j's membership?",
    });
    const go = within(confirm).getByRole("button", {
      name: "Cancel membership",
    }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await user.type(
      within(confirm).getByRole("textbox", { name: "Reason" }),
      "Asked by the member",
    );
    await user.click(go);
    await waitFor(() =>
      expect(h.put).toHaveBeenCalledWith(
        `/admin/membership/users/${SOMCHAI}/cancel`,
        {
          reason: "Asked by the member",
        },
      ),
    );
    expect(
      await screen.findByText("You cancelled somchai.j's membership."),
    ).toBeTruthy();
    // The open panel shows the cancel at once and offers it no more.
    const after = screen.getByRole("dialog", { name: "somchai.j" });
    expect(within(after).getAllByText("Cancelled").length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "Cancel membership" }),
    ).toBeNull();
  });

  it("offers no change to a membership the billing provider manages, and says why", async () => {
    routes.members = ok(membersPage([apiMember({ source: "revenuecat" })]));
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    expect(
      within(panel).getByText(
        "The billing provider manages this membership, so it cannot be changed here.",
      ),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("combobox", { name: "Move to tier" }),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Change tier" }),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Cancel membership" }),
    ).toBeNull();
  });

  it("shows a payments failure as an error with the server's words, never as Waiting", async () => {
    routes.billing = fail(500, "Internal server error");
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    const alert = await within(panel).findByRole("alert");
    expect(within(alert).getByText("Could not load payments.")).toBeTruthy();
    expect(
      within(alert).getByText("Could not load. The server had a problem."),
    ).toBeTruthy();
  });

  it("closes on Escape and gives focus back to View", async () => {
    const user = userEvent.setup();
    renderPage();
    const { view } = await openSomchai(user);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "somchai.j" })).toBeNull();
    expect(document.activeElement).toBe(view);
  });

  it("greys the billing period: the server sends none", async () => {
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    const row = within(panel).getByText("Billing period").parentElement;
    if (!row) throw new Error("no Billing period row");
    expect(within(row).getByText("Waiting on the server")).toBeTruthy();
    expect(row.querySelector("[inert]")).not.toBeNull();
  });

  it("greys the payments while the billing read is not live (404), never as an error", async () => {
    routes.billing = fail(404, `Cannot GET /admin/members/${SOMCHAI}/billing`);
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    const payments = within(panel).getByText("Payments").closest("section");
    if (!payments) throw new Error("no Payments section");
    expect(
      await within(payments).findByText("Waiting on the server"),
    ).toBeTruthy();
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("marks the open member's row in the list", async () => {
    const user = userEvent.setup();
    renderPage();
    await openSomchai(user);
    const rows = within(await membersTable()).getAllByRole("row");
    expect(rows[1].getAttribute("aria-current")).toBe("true");
    expect(rows[2].getAttribute("aria-current")).toBeNull();
  });

  it("never offers the member's own tier in Move to tier", async () => {
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    const select = within(panel).getByRole("combobox", {
      name: "Move to tier",
    }) as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.text)).toEqual([
      "Pick a tier",
      "GoGoPass Max",
    ]);
  });

  it("marks a tier that is Off in Move to tier", async () => {
    routes.tiers = ok([TIERS[0], { ...TIERS[1], is_active: false }]);
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    const select = within(panel).getByRole("combobox", {
      name: "Move to tier",
    }) as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.text)).toEqual([
      "Pick a tier",
      "GoGoPass Max (Off)",
    ]);
  });

  it("offers no change to a cancelled or expired membership, and says why", async () => {
    const NOK = "64b1c2d3e4f5a6b7c8d9e0f1";
    routes.members = ok(
      membersPage([
        PLOY_ROW,
        apiMember({
          userKey: NOK,
          user_id: { _id: NOK, username: "nok.s", email: "nok@example.com" },
          status: "expired",
          will_renew: false,
        }),
      ]),
    );
    const user = userEvent.setup();
    renderPage();
    const members = await membersTable();
    for (const name of ["ploy.k", "nok.s"]) {
      await user.click(
        within(members).getByRole("button", { name: `View ${name}` }),
      );
      const panel = screen.getByRole("dialog", { name });
      expect(
        within(panel).getByText(
          "Only an active membership can be moved or cancelled.",
        ),
      ).toBeTruthy();
      expect(
        within(panel).queryByRole("combobox", { name: "Move to tier" }),
      ).toBeNull();
      expect(
        within(panel).queryByRole("button", { name: "Change tier" }),
      ).toBeNull();
    }
  });

  it("keeps focus in the open panel after a cancel, and reads the list again", async () => {
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    const before = callsTo("/admin/membership/users").length;
    await user.click(
      within(panel).getByRole("button", { name: "Cancel membership" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Cancel somchai.j's membership?",
    });
    await user.type(
      within(confirm).getByRole("textbox", { name: "Reason" }),
      "Asked by the member",
    );
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel membership" }),
    );
    await screen.findByText("You cancelled somchai.j's membership.");
    const after = screen.getByRole("dialog", { name: "somchai.j" });
    await waitFor(() =>
      expect(after.contains(document.activeElement)).toBe(true),
    );
    await waitFor(() =>
      expect(callsTo("/admin/membership/users").length).toBeGreaterThan(before),
    );
  });

  it("keeps focus in the open panel after a move", async () => {
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    await user.selectOptions(
      within(panel).getByRole("combobox", { name: "Move to tier" }),
      MAX_ID,
    );
    await user.click(
      within(panel).getByRole("button", { name: "Change tier" }),
    );
    await screen.findByText("You moved somchai.j to GoGoPass Max.");
    const after = screen.getByRole("dialog", { name: "somchai.j" });
    await waitFor(() =>
      expect(after.contains(document.activeElement)).toBe(true),
    );
  });

  it("says Not recorded yet when the billing record is not recording", async () => {
    routes.billing = ok({ data: [], recording: false });
    const user = userEvent.setup();
    renderPage();
    const { panel } = await openSomchai(user);
    expect(await within(panel).findByText("Not recorded yet")).toBeTruthy();
  });
});

describe("1E No members yet", () => {
  it("says no member is on a paid tier yet", async () => {
    routes.members = ok(membersPage([], 0));
    renderPage();
    expect(
      await screen.findByText("No member is on a paid tier yet"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Members buy a tier in the app. They show here from their first payment.",
      ),
    ).toBeTruthy();
  });

  it("offers Clear filters when a search finds nobody", async () => {
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    routes.members = ok(membersPage([], 0));
    await user.type(
      screen.getByRole("searchbox", { name: "Search members" }),
      "nobody",
    );
    expect(
      await screen.findByText("No members match this search"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });
});

// The list keeps the last answer while the next loads. Once the app's cache
// has let the unfiltered list go (30 minutes on, or another size), the last
// answer after Clear filters is the filtered, empty one: not this list's
// (#5812 review r3, M1).
describe("1E after Clear filters, while the unfiltered read is out (#5812 review r3, M1)", () => {
  it("draws the loading rows, never No member is on a paid tier yet", async () => {
    let held = false;
    let unfiltered: (value: unknown) => void = () => {};
    h.get.mockImplementation((url: string, config?: unknown) => {
      if (url === "/admin/membership/users") {
        if (paramsOf(config).status) {
          return Promise.resolve({ data: membersPage([], 0) });
        }
        if (held) {
          return new Promise((resolve) => {
            unfiltered = resolve;
          });
        }
      }
      return answer(route(url));
    });
    const client = newClient();
    renderPage(client);
    await membersTable();
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "expired" },
    });
    await screen.findByText("No members match this search");
    client.removeQueries({
      predicate: (query) => {
        const key = JSON.stringify(query.queryKey);
        return key.includes('"members"') && !key.includes("expired");
      },
    });
    held = true;
    const before = callsTo("/admin/membership/users").length;
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(callsTo("/admin/membership/users").length).toBeGreaterThan(before),
    );
    expect(
      paramsOf(callsTo("/admin/membership/users").at(-1)?.[1]).status,
    ).toBeUndefined();
    expect(screen.queryByText("No member is on a paid tier yet")).toBeNull();
    expect(screen.queryByText("No members match this search")).toBeNull();
    expect(screen.getByText("Loading members")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () =>
      unfiltered({ data: membersPage([apiMember(), PLOY_ROW], 2) }),
    );
    expect(await membersTable()).toBeTruthy();
  });
});

describe("1F Loading", () => {
  it("draws grey blocks in the shape of the frames, the tiers and the rows", () => {
    routes = {
      stats: "pending",
      tiers: "pending",
      members: "pending",
      summary: "pending",
      billing: "pending",
    };
    renderPage();
    expect(screen.getByText("Loading the membership frames")).toBeTruthy();
    expect(screen.getByText("Loading the tiers")).toBeTruthy();
    expect(screen.getByText("Loading members")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("1G Could not load", () => {
  it("says what did not load with the server's words, and tries again", async () => {
    routes.tiers = fail(500, "Internal server error");
    const user = userEvent.setup();
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText(
        "Could not load the membership tiers and members.",
      ),
    ).toBeTruthy();
    expect(
      within(alert).getByText("Could not load. The server had a problem."),
    ).toBeTruthy();
    routes.tiers = ok(TIERS);
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    expect(await tiersTable()).toBeTruthy();
  });

  it("never reads every country's counts on Try again for a scoped admin", async () => {
    h.perms.isHq = false;
    routes.tiers = fail(500, "Internal server error");
    const user = userEvent.setup();
    renderPage();
    const alert = await screen.findByRole("alert");
    routes.tiers = ok(TIERS);
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    await tiersTable();
    expect(callsTo("/admin/membership/stats")).toHaveLength(0);
  });

  it("says when only the members did not load, and tries them again", async () => {
    routes.members = fail(500, "Internal server error");
    const user = userEvent.setup();
    renderPage();
    await tiersTable();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Could not load members.")).toBeTruthy();
    routes.members = ok(membersPage([apiMember()]));
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    expect(await membersTable()).toBeTruthy();
  });
});

describe("Who can change what", () => {
  it("gives a viewer no edit or decision control, and the page still loads", async () => {
    h.perms.apiRole = "viewer";
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    expect(screen.queryByRole("button", { name: "Add a tier" })).toBeNull();
    expect(within(tiers).queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(within(tiers).queryByRole("button", { name: /^Delete/ })).toBeNull();
    const members = await membersTable();
    await user.click(
      within(members).getByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(
      within(panel).queryByRole("button", { name: "Change tier" }),
    ).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Cancel membership" }),
    ).toBeNull();
    expect(
      within(panel).queryByRole("combobox", { name: "Move to tier" }),
    ).toBeNull();
  });

  // The routes are `@Roles('superadmin')`. In MOCK mode every read succeeds
  // for any role, so the gate is what keeps these roles from a change.
  it.each(["admin", "approver", "support"])(
    "gives the %s role no change control when its reads succeed (Super Admin only)",
    async (role) => {
      h.perms.apiRole = role;
      const user = userEvent.setup();
      renderPage();
      const tiers = await tiersTable();
      expect(within(tiers).getByText("GoGoPass Plus")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Add a tier" })).toBeNull();
      expect(within(tiers).queryByRole("button", { name: /^Edit/ })).toBeNull();
      expect(
        within(tiers).queryByRole("button", { name: /^Delete/ }),
      ).toBeNull();
      const members = await membersTable();
      await user.click(
        within(members).getByRole("button", { name: "View somchai.j" }),
      );
      const panel = screen.getByRole("dialog", { name: "somchai.j" });
      expect(
        within(panel).queryByRole("combobox", { name: "Move to tier" }),
      ).toBeNull();
      expect(
        within(panel).queryByRole("button", { name: "Change tier" }),
      ).toBeNull();
      expect(
        within(panel).queryByRole("button", { name: "Cancel membership" }),
      ).toBeNull();
    },
  );

  it("gives a Super Admin by the API's other spelling the change controls", async () => {
    h.perms.apiRole = "super_admin";
    renderPage();
    const tiers = await tiersTable();
    expect(screen.getByRole("button", { name: "Add a tier" })).toBeTruthy();
    expect(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    ).toBeTruthy();
  });

  it("shows the server's refusal words to a role the API refuses", async () => {
    h.perms.apiRole = "admin";
    routes.stats = fail(403, FORBIDDEN);
    routes.tiers = fail(403, FORBIDDEN);
    routes.members = fail(403, FORBIDDEN);
    routes.summary = fail(403, FORBIDDEN);
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(FORBIDDEN)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a tier" })).toBeNull();
  });

  // #5287 (founder, 6 Nov 2026): tiers have no country, one THB list for
  // every market, so they are Thailand's. A Super Admin whose markets leave
  // out Thailand (a Vietnam team) must not turn a tier Off for every
  // country; the API refuses it too.
  it("gives a Super Admin whose markets leave out Thailand no tier change, and keeps the member changes", async () => {
    h.perms.isHq = false;
    h.perms.canMutateGlobal = false;
    h.perms.canMutateThbList = false;
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    expect(screen.queryByRole("button", { name: "Add a tier" })).toBeNull();
    expect(within(tiers).queryByRole("button", { name: /^Edit/ })).toBeNull();
    expect(within(tiers).queryByRole("button", { name: /^Delete/ })).toBeNull();
    expect(screen.getByText(OUTSIDE_THAILAND_TIERS)).toBeTruthy();
    // The members list is scoped by the server: Move and Cancel stay.
    const members = await membersTable();
    await user.click(
      within(members).getByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    expect(
      within(panel).getByRole("combobox", { name: "Move to tier" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Cancel membership" }),
    ).toBeTruthy();
  });

  // #5287: a Thailand team is not a worldwide writer (`canMutateGlobal`),
  // yet the tiers are Thailand's, so it gets every tier control.
  it("gives a Thailand team Super Admin Add a tier, Edit and Delete, and no note", async () => {
    h.perms.isHq = false;
    h.perms.canMutateGlobal = false;
    h.perms.canMutateThbList = true;
    renderPage();
    const tiers = await tiersTable();
    expect(screen.getByRole("button", { name: "Add a tier" })).toBeTruthy();
    expect(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    ).toBeTruthy();
    expect(
      within(tiers).getAllByRole("button", { name: /^Delete/ }).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(OUTSIDE_THAILAND_TIERS)).toBeNull();
  });

  it("says nothing about Thailand to a Super Admin who may change tiers", async () => {
    renderPage();
    await tiersTable();
    expect(screen.queryByText(OUTSIDE_THAILAND_TIERS)).toBeNull();
  });
});

/**
 * #5535: the tier save's answers. Only a 4xx is the server's answer, and its
 * words show as they came, the refusal to turn Off the tier RevenueCat maps
 * among them (founder, 4 Nov 2026, batch 4 item 8). A 5xx, an edge page or no
 * answer may have saved, so the pop-up says so and the tiers are read again.
 */
describe("the tier save's refusals (#5535)", () => {
  const OFF_REFUSAL = {
    status: 409,
    data: {
      statusCode: 409,
      message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
      code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      timestamp: "2026-11-05T05:00:00.000Z",
      path: `/admin/membership/tiers/${PLUS_ID}`,
    },
  };

  /** Edit GoGoPass Plus, set it Off and press Save tier. */
  async function saveOff(user: ReturnType<typeof userEvent.setup>) {
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "On or off" }),
      "off",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(h.put.mock.calls[0]?.[0]).toBe(`/admin/membership/tiers/${PLUS_ID}`);
    expect(h.put.mock.calls[0]?.[1]).toMatchObject({ is_active: false });
    return dialog;
  }

  it("shows the refusal to turn Off the tier RevenueCat maps in the server's words, keeps the pop-up open and moves focus to the words", async () => {
    h.put.mockRejectedValueOnce(OFF_REFUSAL);
    const user = userEvent.setup();
    renderPage();
    const dialog = await saveOff(user);

    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent(
      ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
    );
    await waitFor(() => expect(document.activeElement).toBe(alert));
    // A browser focuses a paragraph only with a tabindex (happy-dom does
    // without one), so the attribute is what keeps rule 8 true.
    expect(alert.getAttribute("tabindex")).toBe("-1");
    expect(
      screen.getByRole("dialog", { name: "Edit tier: GoGoPass Plus" }),
    ).toBeTruthy();
    expect(screen.queryByText("You saved GoGoPass Plus.")).toBeNull();
  });

  it("moves focus to the words again when the same refusal comes back after another Save", async () => {
    h.put.mockRejectedValueOnce(OFF_REFUSAL).mockRejectedValueOnce(OFF_REFUSAL);
    const user = userEvent.setup();
    renderPage();
    const dialog = await saveOff(user);
    const first = await within(dialog).findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(first));

    const save = within(dialog).getByRole("button", { name: "Save tier" });
    await user.click(save);
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(2));

    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByRole("alert")),
    );
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
    );
  });

  it("shows a 403's words as they came", async () => {
    h.put.mockRejectedValueOnce({
      status: 403,
      data: { statusCode: 403, message: FORBIDDEN },
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await saveOff(user);

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      FORBIDDEN,
    );
  });

  it.each([
    [
      "the API's 500 envelope",
      {
        status: 500,
        data: {
          statusCode: 500,
          message: "Internal server error",
          timestamp: "2026-11-05T05:00:00.000Z",
          path: `/admin/membership/tiers/${PLUS_ID}`,
        },
      },
      "The server had a problem. It may have been saved.",
    ],
    [
      "an edge page with no body",
      { status: 502, data: "<html>Bad gateway</html>" },
      "No answer came back. It may have been saved.",
    ],
    [
      "no answer",
      new Error("Network Error"),
      "No answer came back. It may have been saved.",
    ],
  ])(
    "says %s may have saved, never its own words, and reads the tiers again",
    async (_label, rejection, title) => {
      h.put.mockRejectedValueOnce(rejection);
      const user = userEvent.setup();
      renderPage();
      await tiersTable();
      const readsBefore = callsTo("/admin/membership/tiers").length;
      const dialog = await saveOff(user);

      expect(await within(dialog).findByRole("alert")).toHaveTextContent(title);
      expect(screen.queryByText("Internal server error")).toBeNull();
      await waitFor(() =>
        expect(callsTo("/admin/membership/tiers").length).toBeGreaterThan(
          readsBefore,
        ),
      );
    },
  );
});

describe("Membership below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws a card per tier, On or Off on its face, with Edit and Delete in its action group, and no table", async () => {
    stubViewportWidth(PHONE_WIDTH);
    routes.tiers = ok([TIERS[0], { ...TIERS[1], is_active: false }]);
    renderPage();

    const tiers = await screen.findByRole("list", { name: "Tiers" });
    expect(screen.queryByRole("table", { name: "Tiers" })).toBeNull();
    expect(within(tiers).getAllByRole("listitem")).toHaveLength(TIERS.length);

    const plus = stackedCard(tiers, "Tier GoGoPass Plus");
    expect(within(plus.fact("tier")).getByText("On")).toBeTruthy();
    expect(plus.fact("month").textContent).toBe("49.00 THB a month");
    expect(plus.fact("cashback").textContent).toBe("+20%");
    expect(
      within(plus.actions()).getByRole("button", {
        name: "Edit GoGoPass Plus",
      }),
    ).toBeTruthy();
    expect(
      within(plus.actions()).getByRole("button", {
        name: "Delete GoGoPass Plus",
      }),
    ).toBeTruthy();
    expect(
      within(stackedCard(tiers, "Tier GoGoPass Max").fact("tier")).getByText(
        "Off",
      ),
    ).toBeTruthy();
  });

  it("draws a card per member with the status in its head and View in its action group", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const members = await screen.findByRole("list", {
      name: "Members on a paid tier",
    });
    expect(
      screen.queryByRole("table", { name: "Members on a paid tier" }),
    ).toBeNull();
    expect(within(members).getAllByRole("listitem")).toHaveLength(2);

    const somchai = stackedCard(members, "Membership of somchai.j");
    expect(somchai.status().textContent).toBe("Active");
    expect(somchai.fact("tier").textContent).toContain("GoGoPass Plus");
    expect(
      within(somchai.actions()).getByRole("button", { name: "View somchai.j" }),
    ).toBeTruthy();
    expect(
      stackedCard(members, "Membership of ploy.k").status().textContent,
    ).toBe("Cancelled");
  });

  it("heads a membership whose account is gone by its place in the list, with no View", async () => {
    stubViewportWidth(PHONE_WIDTH);
    routes.members = ok(
      membersPage([apiMember(), apiMember({ _id: "m-gone-1", user_id: null })]),
    );
    renderPage();
    const members = await screen.findByRole("list", {
      name: "Members on a paid tier",
    });
    const gone = stackedCard(members, "Membership 2 (account removed)");
    expect(gone.status().textContent).toBe("Active");
    expect(
      within(gone.card).queryByRole("button", { name: /^View/ }),
    ).toBeNull();
  });

  it("gives a viewer no tier actions on the cards, as on the table", async () => {
    stubViewportWidth(PHONE_WIDTH);
    h.perms.apiRole = "viewer";
    h.perms.canMutateGlobal = false;
    h.perms.canMutateThbList = false;
    renderPage();
    const tiers = await screen.findByRole("list", { name: "Tiers" });
    expect(within(tiers).getAllByRole("listitem")).toHaveLength(TIERS.length);
    expect(within(tiers).queryByRole("button")).toBeNull();
    expect(
      within(tiers).queryByRole("group", { name: /^Actions for / }),
    ).toBeNull();
  });

  it("opens the member's panel from the card's View", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const members = await screen.findByRole("list", {
      name: "Members on a paid tier",
    });
    await user.click(
      within(
        stackedCard(members, "Membership of somchai.j").actions(),
      ).getByRole("button", { name: "View somchai.j" }),
    );
    expect(screen.getByRole("dialog", { name: "somchai.j" })).toBeTruthy();
  });

  it("keeps both tables from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    await tiersTable();
    await membersTable();
    expect(screen.queryByRole("list", { name: "Tiers" })).toBeNull();
    expect(
      screen.queryByRole("list", { name: "Members on a paid tier" }),
    ).toBeNull();
  });
});

const REF_ID = "11111111-1111-4111-8111-111111111111";
const LIST_HREF = "/membership";

/** The kit's buttons sit beside the alert, not inside it. */
function rejectGet(url: string, error: unknown) {
  h.get.mockImplementation((called: string) => {
    if (called === url) return Promise.reject(error);
    return answer(route(called));
  });
}

describe("Membership error kit (#5710 E5)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [403, "Tiers are closed to you.", "Tiers are closed to you."],
    [401, "jwt expired", "Your session ended."],
    [404, "That list is gone", "It was moved or removed."],
    [409, "The tier list changed", "Someone changed it since you opened it."],
    [
      422,
      "page must be a number",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "the tier read draws a %s with the kit",
    async (status, message, title) => {
      rejectGet("/admin/membership/tiers", httpFailure(status, message));
      const user = userEvent.setup();
      renderPage();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        "Could not load the membership tiers and members.",
      );
      expect(alert).toHaveTextContent(title);
      expect(document.activeElement).not.toBe(document.body);
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 401) {
        expect(alert).toHaveTextContent("Sign in again.");
        expect(alert).not.toHaveTextContent("jwt expired");
        expect(
          kitActions(alert).getByRole("link", { name: /Sign in/ }),
        ).toBeTruthy();
        expect(
          kitActions(alert).getByRole("button", { name: "Try again" }),
        ).toBeTruthy();
      }
      if (status === 404) {
        expect(
          kitActions(alert).getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 409) {
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
        const calls = callsTo("/admin/membership/tiers").length;
        routes.tiers = ok(TIERS);
        h.get.mockImplementation((called: string) => answer(route(called)));
        await user.click(
          kitActions(alert).getByRole("button", { name: "Reload" }),
        );
        await waitFor(() =>
          expect(callsTo("/admin/membership/tiers").length).toBeGreaterThan(
            calls,
          ),
        );
        const tiers = await screen.findByRole("table", { name: "Tiers" });
        expect(within(tiers).getByText("GoGoPass Plus")).toBeTruthy();
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("page must be a number");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
    },
  );

  it("a 5xx on the tier read shows the server's words and the Ref outside the alert", async () => {
    rejectGet(
      "/admin/membership/tiers",
      httpFailure(500, "Database is busy", { "x-request-id": REF_ID }),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Database is busy");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(document.body.textContent).toContain(`Ref: ${REF_ID}`);
    expect(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an offline tier read says you are offline and is not an alert", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    rejectGet("/admin/membership/tiers", new Error("offline"));
    renderPage();
    expect(await screen.findByText("You are offline.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 429 on the tier read says to wait and does not offer Try again", async () => {
    let rejectTiers: (error: unknown) => void = () => {};
    h.get.mockImplementation((url: string) => {
      if (url === "/admin/membership/tiers") {
        return new Promise((_resolve, reject) => {
          rejectTiers = reject;
        });
      }
      return answer(route(url));
    });
    renderPage();
    expect(await screen.findByText("Loading the tiers")).toBeTruthy();
    rejectTiers(httpFailure(429, "Slow down", { "retry-after": "3" }));
    expect(
      await screen.findByText("Too many requests right now."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it.each([
    [403, "Members are closed to you.", "Members are closed to you."],
    [401, "jwt expired", "Your session ended."],
    [404, "That list is gone", "It was moved or removed."],
    [409, "The member list changed", "Someone changed it since you opened it."],
    [
      422,
      "status must be a string",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "the member list draws a %s with the kit and leaves the tiers up",
    async (status, message, title) => {
      routes.members = fail(status, message);
      renderPage();
      await tiersTable();
      const section = await screen.findByRole("region", {
        name: "Members on a paid tier",
      });
      const alert = await within(section).findByRole("alert");
      expect(alert).toHaveTextContent("Could not load members.");
      expect(alert).toHaveTextContent(title);
      expect(within(section).queryByRole("table")).toBeNull();
      expect(screen.getByText("GoGoPass Plus")).toBeTruthy();
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 404) {
        expect(
          kitActions(alert).getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("status must be a string");
      }
    },
  );

  it("a 5xx on the member list shows the Ref outside the alert", async () => {
    rejectGet(
      "/admin/membership/users",
      httpFailure(500, "Member store is down", { "x-request-id": REF_ID }),
    );
    renderPage();
    await tiersTable();
    const section = await screen.findByRole("region", {
      name: "Members on a paid tier",
    });
    const alert = await within(section).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Member store is down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(section.textContent).toContain(`Ref: ${REF_ID}`);
  });

  it("a 429 on the member list keeps the wait in the status region that was already there", async () => {
    let rejectMembers: (error: unknown) => void = () => {};
    h.get.mockImplementation((url: string) => {
      if (url === "/admin/membership/users") {
        return new Promise((_resolve, reject) => {
          rejectMembers = reject;
        });
      }
      return answer(route(url));
    });
    renderPage();
    // The first members region is the whole-page skeleton, which has no kit
    // line. The search box arrives with the real list.
    const search = await screen.findByRole("searchbox", {
      name: "Search members",
    });
    const section = search.closest("section");
    if (!section) throw new Error("no members section");
    await within(section).findByText("Loading members");
    const status = within(section)
      .getAllByRole("status")
      .find((node) => node.textContent?.trim() === "");
    expect(status).toBeTruthy();
    search.focus();
    rejectMembers(httpFailure(429, "Slow down", { "retry-after": "3" }));
    await waitFor(() =>
      expect(status).toHaveTextContent("Too many requests right now."),
    );
    expect(status?.isConnected).toBe(true);
    expect(search).toHaveFocus();
    expect(
      within(section).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 5xx on this month's counts leaves the member list up and shows the Ref", async () => {
    rejectGet(
      "/admin/membership/users/summary",
      httpFailure(503, "Counts are down", { "x-request-id": REF_ID }),
    );
    renderPage();
    await membersTable();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load this month's counts.");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Counts are down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(document.body.textContent).toContain(`Ref: ${REF_ID}`);
    expect(screen.queryByText("Left this month")).toBeNull();
  });

  it("a 403 on this month's counts shows the server's words and no Try again", async () => {
    routes.summary = fail(403, "Counts are closed to you.");
    renderPage();
    await membersTable();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Counts are closed to you.");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(
      kitActions(alert).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(
      screen.getByRole("table", { name: "Members on a paid tier" }),
    ).toBeTruthy();
  });

  async function savePrice(user: ReturnType<typeof userEvent.setup>) {
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Edit GoGoPass Plus" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Edit tier: GoGoPass Plus",
    });
    const price = within(dialog).getByRole("textbox", {
      name: "Price a month",
    });
    await user.clear(price);
    await user.type(price, "59");
    await user.click(within(dialog).getByRole("button", { name: "Save tier" }));
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    return dialog;
  }

  it("a 403 on save shows the server's words, keeps the pop-up, and offers no Try again", async () => {
    h.put.mockRejectedValueOnce(httpFailure(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const dialog = await savePrice(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(FORBIDDEN);
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(
      (
        within(dialog).getByRole("textbox", {
          name: "Price a month",
        }) as HTMLInputElement
      ).value,
    ).toBe("59");
  });

  it("a 401 on save says the session ended and the draft stays", async () => {
    h.put.mockRejectedValueOnce(httpFailure(401, "jwt expired"));
    const user = userEvent.setup();
    renderPage();
    const dialog = await savePrice(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Your draft stays on this page.");
    expect(alert).not.toHaveTextContent("jwt expired");
    expect(within(dialog).getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(
      (
        within(dialog).getByRole("textbox", {
          name: "Price a month",
        }) as HTMLInputElement
      ).value,
    ).toBe("59");
  });

  it("a 404 on save offers Back to the list and no Try again", async () => {
    h.put.mockRejectedValueOnce(httpFailure(404, `Tier ${PLUS_ID} not found`));
    const user = userEvent.setup();
    renderPage();
    const dialog = await savePrice(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(alert).toHaveTextContent(`Tier ${PLUS_ID} not found`);
    expect(
      within(dialog).getByRole("link", { name: "Back to the list" }),
    ).toHaveAttribute("href", LIST_HREF);
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 409 on save says someone changed it and reloads", async () => {
    h.put.mockRejectedValueOnce(
      httpFailure(409, "Someone else saved this tier"),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await savePrice(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("Someone else saved this tier");
    const calls = callsTo("/admin/membership/tiers").length;
    await user.click(within(dialog).getByRole("button", { name: "Reload" }));
    await waitFor(() =>
      expect(callsTo("/admin/membership/tiers").length).toBeGreaterThan(calls),
    );
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 422 on save names the field and focuses it", async () => {
    h.put.mockRejectedValueOnce(httpFailure(422, "name must be longer"));
    const user = userEvent.setup();
    renderPage();
    const dialog = await savePrice(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Not done: Tier name needs a fix.");
    expect(alert).toHaveTextContent("name must be longer");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByRole("textbox", { name: "Tier name" }),
      ),
    );
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 5xx on save says it may have been saved, shows the Ref, and sends the same body again", async () => {
    h.put.mockRejectedValue(
      httpFailure(500, "Tier store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await savePrice(user);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(dialog.textContent).toContain(`Ref: ${REF_ID}`);
    const first = h.put.mock.calls[0];
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(2));
    expect(h.put.mock.calls[1]?.[0]).toBe(first?.[0]);
    expect(h.put.mock.calls[1]?.[1]).toEqual(first?.[1]);
  });

  it("a 429 on save waits and keeps focus off the page body", async () => {
    h.put.mockRejectedValueOnce(
      httpFailure(429, "Slow down", { "retry-after": "4" }),
    );
    const user = userEvent.setup();
    renderPage();
    const dialog = await savePrice(user);
    expect(
      await within(dialog).findByText("Too many requests right now."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an offline save says you are offline and keeps the draft", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    h.put.mockRejectedValueOnce(new Error("offline"));
    const user = userEvent.setup();
    renderPage();
    const dialog = await savePrice(user);
    expect(await within(dialog).findByText("You are offline.")).toBeTruthy();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(
      (
        within(dialog).getByRole("textbox", {
          name: "Price a month",
        }) as HTMLInputElement
      ).value,
    ).toBe("59");
  });

  it("a delete that is not the members refusal uses the kit inside the question", async () => {
    h.delete.mockRejectedValueOnce(
      httpFailure(500, "Could not delete", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    renderPage();
    const tiers = await tiersTable();
    await user.click(
      within(tiers).getByRole("button", { name: "Delete GoGoPass Plus" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Delete GoGoPass Plus?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Delete tier" }),
    );
    const alert = await within(confirm).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert).toHaveTextContent("Could not delete this tier.");
    expect(confirm.textContent).toContain(`Ref: ${REF_ID}`);
    expect(
      screen.queryByRole("dialog", { name: /cannot be deleted/ }),
    ).toBeNull();
  });

  it("a payments failure that is not the missing route uses the kit", async () => {
    routes.billing = fail(403, "Payments are closed to you.");
    const user = userEvent.setup();
    renderPage();
    const members = await membersTable();
    await user.click(
      within(members).getByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load payments.");
    expect(alert).toHaveTextContent("Payments are closed to you.");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(
      within(panel).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(within(panel).getByText("Tier")).toBeTruthy();
  });

  it("a move to another tier shows a 5xx with the Ref and sends the same tier again", async () => {
    h.put.mockRejectedValue(
      httpFailure(500, "Move store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    renderPage();
    const members = await membersTable();
    await user.click(
      within(members).getByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    await user.selectOptions(
      within(panel).getByRole("combobox", { name: "Move to tier" }),
      MAX_ID,
    );
    await user.click(
      within(panel).getByRole("button", { name: "Change tier" }),
    );
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    const alert = await within(panel).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(panel.textContent).toContain(`Ref: ${REF_ID}`);
    await user.click(within(panel).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(2));
    expect(h.put.mock.calls[1]?.[1]).toEqual({ tierId: MAX_ID });
  });

  it("a cancel shows the server's 403 in the question and keeps the reason", async () => {
    h.put.mockRejectedValueOnce(httpFailure(403, FORBIDDEN));
    const user = userEvent.setup();
    renderPage();
    const members = await membersTable();
    await user.click(
      within(members).getByRole("button", { name: "View somchai.j" }),
    );
    const panel = screen.getByRole("dialog", { name: "somchai.j" });
    await user.click(
      within(panel).getByRole("button", { name: "Cancel membership" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Cancel somchai.j's membership?",
    });
    const reason = within(confirm).getByRole("textbox", { name: "Reason" });
    await user.type(reason, "Asked by the member");
    await user.click(
      within(confirm).getByRole("button", { name: "Cancel membership" }),
    );
    const alert = await within(confirm).findByRole("alert");
    expect(alert).toHaveTextContent(FORBIDDEN);
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect((reason as HTMLTextAreaElement).value).toBe("Asked by the member");
    expect(
      within(confirm).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });
});

describe("Membership keeps its members list view in the address (#5707 S13, 1B)", () => {
  const lastRead = () =>
    paramsOf(callsTo("/admin/membership/users").at(-1)?.[1]);
  const searchBox = () =>
    screen.getByRole("searchbox", { name: "Search members" });

  it("a deep link restores the status, the page and the size", async () => {
    routes.members = ok(membersPage([apiMember(), PLOY_ROW], 60));
    startAt("/membership?status=cancelled&page=2&size=10");
    renderPage();
    await membersTable();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(
      "cancelled",
    );
    expect(screen.getByLabelText("Show")).toHaveValue("10");
    await waitFor(() =>
      expect(lastRead()).toMatchObject({
        status: "cancelled",
        page: "2",
        limit: "10",
      }),
    );
    expect(address()).toBe("/membership?status=cancelled&page=2&size=10");
  });

  it("Status, Next and Show rewrite this entry, and Show 25 is never written", async () => {
    routes.members = ok(membersPage([apiMember(), PLOY_ROW], 60));
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    const before = window.history.length;
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/membership?page=2"));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "expired",
    );
    await waitFor(() => expect(address()).toBe("/membership?status=expired"));
    await user.selectOptions(screen.getByLabelText("Show"), "50");
    await waitFor(() =>
      expect(address()).toBe("/membership?status=expired&size=50"),
    );
    await user.selectOptions(screen.getByLabelText("Show"), "25");
    await waitFor(() => expect(address()).toBe("/membership?status=expired"));
    expect(window.history.length).toBe(before);
  });

  it("a search is never written to the address", async () => {
    startAt("/membership?status=active&kept=1");
    const user = userEvent.setup();
    renderPage();
    await membersTable();
    await user.type(searchBox(), "ploy");
    await waitFor(() =>
      expect(
        callsTo("/admin/membership/users").some(
          ([, config]) => paramsOf(config).search === "ploy",
        ),
      ).toBe(true),
    );
    await user.click(
      within(await membersTable()).getAllByRole("button", { name: /view/i })[0],
    );
    await screen.findByRole("dialog");
    expect(address()).not.toContain("ploy");
    expect(address()).toContain("status=active");
    expect(address()).toContain("kept=1");
  });

  it("View puts the open member id in the address as a new entry, and Escape closes it", async () => {
    startAt("/membership?status=active");
    const user = userEvent.setup();
    renderPage();
    const members = await membersTable();
    const before = window.history.length;
    await user.click(
      within(members).getByRole("button", { name: "View somchai.j" }),
    );
    await screen.findByRole("dialog", { name: "somchai.j" });
    expect(address()).toBe(`/membership?status=active&open=${SOMCHAI}`);
    expect(window.history.length).toBe(before + 1);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "somchai.j" })).toBeNull();
    await waitFor(() => expect(address()).toBe("/membership?status=active"));
  });

  it("a deep link opens the member from the rows on screen", async () => {
    startAt(`/membership?open=${SOMCHAI}`);
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "somchai.j" }),
    ).toBeTruthy();
    expect(address()).toBe(`/membership?open=${SOMCHAI}`);
  });

  it("drops an open id that is not in the rows, and a malformed one, and fetches nobody", async () => {
    startAt("/membership?open=64a8d27f1b9c03e5d6a7ffff&kept=1");
    renderPage();
    await membersTable();
    await waitFor(() => expect(address()).toBe("/membership?kept=1"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.get.mock.calls.some(([url]) => /ffff/.test(String(url)))).toBe(
      false,
    );
    startAt("/membership?open=somchai@example.com");
    renderPage();
    await waitFor(() => expect(address()).toBe("/membership"));
  });

  it("an open member who leaves the list under a new filter stays open until closed", async () => {
    startAt(`/membership?open=${SOMCHAI}`);
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("dialog", { name: "somchai.j" });
    routes.members = ok(membersPage([PLOY_ROW], 1));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "cancelled",
    );
    await waitFor(() =>
      expect(address()).toBe(`/membership?open=${SOMCHAI}&status=cancelled`),
    );
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("table", { name: "Members on a paid tier" }),
        ).queryByRole("button", { name: "View somchai.j" }),
      ).toBeNull(),
    );
    expect(screen.getByRole("dialog", { name: "somchai.j" })).toBeTruthy();
    expect(address()).toContain(`open=${SOMCHAI}`);
  });

  it("a search typed on page 2 reads page 1 on its first read, not an empty page 2", async () => {
    routes.members = ok(membersPage([apiMember(), PLOY_ROW], 60));
    startAt("/membership?page=2");
    renderPage();
    await membersTable();
    await waitFor(() => expect(lastRead()).toMatchObject({ page: "2" }));
    lagAddress();
    h.get.mockClear();
    fireEvent.change(searchBox(), { target: { value: "ploy" } });
    await waitFor(() => expect(lastRead()).toMatchObject({ search: "ploy" }));
    expect(
      callsTo("/admin/membership/users").every(
        ([, config]) => paramsOf(config).page === "1",
      ),
    ).toBe(true);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/membership");
  });

  it("strips a bad status and size and keeps the other keys", async () => {
    startAt("/membership?status=somchai&size=15&page=1&kept=1");
    renderPage();
    await membersTable();
    await waitFor(() => expect(address()).toBe("/membership?kept=1"));
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
  });

  it("a deep link past the last page steps back to page 1", async () => {
    routes.members = ok(membersPage([], 0));
    h.get.mockImplementation((url: string) => {
      if (url === "/admin/membership/users") {
        const page = paramsOf(h.get.mock.calls.at(-1)?.[1]).page;
        return answer(
          page === "1"
            ? ok(membersPage([apiMember(), PLOY_ROW], 2))
            : ok(membersPage([], 2)),
        );
      }
      return answer(route(url));
    });
    startAt("/membership?page=5&kept=1");
    renderPage();
    await waitFor(() => expect(address()).toBe("/membership?kept=1"));
    await membersTable();
  });

  it("Clear filters drops the status and the search, and keeps other keys", async () => {
    startAt("/membership?status=cancelled&kept=1");
    routes.members = ok(membersPage([], 0));
    renderPage();
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    routes.members = ok(membersPage([apiMember(), PLOY_ROW], 2));
    fireEvent.click(clear);
    await waitFor(() => expect(address()).toBe("/membership?kept=1"));
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("");
  });
});
