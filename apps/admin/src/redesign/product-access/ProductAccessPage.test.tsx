// @vitest-environment happy-dom
/**
 * Product access (tab 29, #4215): one render check per drawn board (1A to
 * 1F), the Super Admin gate, and the server's refusal words.
 */
import React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AppChromeView,
  ProductAccessGrantsView,
  ProductAccessView,
} from "@/lib/api";

const api = vi.hoisted(() => ({
  getProductAccess: vi.fn(),
  getAppChrome: vi.fn(),
  getProductAccessGrants: vi.fn(),
  updateProductAccessMode: vi.fn(),
  addProductAccessGrant: vi.fn(),
  removeProductAccessGrant: vi.fn(),
}));

const shared = vi.hoisted(() => ({
  getProductAccessSummary: vi.fn(),
  lookupMember: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
  ready: true,
}));

vi.mock("@/lib/api", () => ({ apiClient: api, default: api }));
vi.mock("@/lib/api/adminV2SharedApi", () => shared);

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    ready: perms.ready,
    countrySet: "all",
    can: () => true,
    canAny: () => true,
    canMutateGlobal: true,
    role: perms.apiRole === "superadmin" ? "super_admin" : "viewer",
    rolesLoaded: true,
    isHq: true,
    scope: { kind: "hq" },
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import ProductAccessPage from "./ProductAccessPage";

const NINE = ["TH", "VN", "PH", "LA", "MY", "ID", "SG", "KH", "MM"];

function view(
  spend: ProductAccessView["spend"]["mode"],
  compare: ProductAccessView["compare"]["mode"],
  apiBrakeOn = true,
): ProductAccessView {
  return {
    spend: { product: "spend", mode: spend, grant_count: 3 },
    compare: {
      product: "compare",
      mode: compare,
      grant_count: 0,
      api_brake_on: apiBrakeOn,
    },
  };
}

function chrome(): AppChromeView {
  return {
    chrome: Object.fromEntries(
      NINE.map((code) => [
        code,
        {
          features: {
            spend: code === "TH" ? "live" : "hidden",
            compare: "hidden",
          },
        },
      ]),
    ) as unknown as AppChromeView["chrome"],
    recorded: [],
  };
}

const GRANTS: ProductAccessGrantsView = {
  grants: [
    {
      user_id: "64f2a1c9e3b07d5a1c2e9f40",
      email: "nattaya@example.com",
      phone: null,
      granted_by: "admin",
      granted_at: "2026-10-12T03:00:00.000Z",
    },
    {
      user_id: "64a8d27f1b9c03e5d6a7f812",
      email: null,
      phone: "+66812345678",
      granted_by: "admin",
      granted_at: "2026-10-12T04:00:00.000Z",
    },
    {
      user_id: "6498f03c2d7e5a1b9c40e6d3",
      email: null,
      phone: null,
      granted_by: "admin",
      granted_at: "2026-10-20T05:00:00.000Z",
    },
  ],
};

const FOUND = {
  member: {
    userId: "665f0c0ffee00000000000a1",
    name: { displayName: "somchai.k", source: "username" },
    status: "active",
    walletFrozen: false,
    walletFrozenAt: null,
    matchedBy: "email",
  },
  ambiguous: false,
};

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProductAccessPage />
    </QueryClientProvider>,
  );
}

function compareSection() {
  return screen.getByRole("region", { name: "GoGoCompare" });
}

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.ready = true;
  api.getProductAccess.mockReset().mockResolvedValue(view("allowlist", "off"));
  api.getAppChrome.mockReset().mockResolvedValue(chrome());
  api.getProductAccessGrants.mockReset().mockResolvedValue(GRANTS);
  api.updateProductAccessMode
    .mockReset()
    .mockImplementation((product: string, mode: string) =>
      Promise.resolve({ product, mode }),
    );
  api.addProductAccessGrant
    .mockReset()
    .mockImplementation((product: string, user_id: string) =>
      Promise.resolve({ product, user_id }),
    );
  api.removeProductAccessGrant.mockReset().mockResolvedValue({ ok: true });
  shared.getProductAccessSummary.mockReset().mockResolvedValue({
    summary: {
      counts: {},
      totals: {},
      items: {
        spend: { counts: { everyone_reach: 41280 } },
        compare: { counts: { everyone_reach: 41280 } },
      },
      asOf: "2026-11-02T00:00:00.000Z",
    },
  });
  shared.lookupMember.mockReset().mockResolvedValue(FOUND);
});

afterEach(() => {
  cleanup();
});

describe("ProductAccessPage boards", () => {
  it("1A Product access > one section per product, who can use it, countries read-only, the list", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Product access" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Who can use GoGoSpend and GoGoCompare. A country must be switched on in Markets, and the member must be allowed here. An empty list means nobody.",
      ),
    ).toBeTruthy();

    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    expect(
      within(spend).getByText("Track daily spending in the app."),
    ).toBeTruthy();
    const spendChoice = within(spend).getByRole("radiogroup", {
      name: "Who can use GoGoSpend",
    });
    expect(
      within(spendChoice)
        .getByRole("radio", { name: "Only members on the list" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(spendChoice).getAllByRole("radio")).toHaveLength(3);

    // Countries: read-only, with the way to Markets.
    expect(within(spend).getByText("Thailand")).toBeTruthy();
    expect(within(spend).getByText("The other 8 countries")).toBeTruthy();
    expect(
      within(spend)
        .getByRole("link", { name: "Change on Markets" })
        .getAttribute("href"),
    ).toBe("/markets");

    // The list: count, the Add box, one row per member with Added and Remove.
    expect(within(spend).getByText("Members on the list")).toBeTruthy();
    expect(within(spend).getByText("3")).toBeTruthy();
    expect(within(spend).getByLabelText("Add a member")).toBeTruthy();
    const table = await within(spend).findByRole("table", {
      name: "GoGoSpend list",
    });
    expect(within(table).getByText("nattaya@example.com")).toBeTruthy();
    expect(within(table).getByText("+66812345678")).toBeTruthy();
    expect(within(table).getByText("6498f03c2d7e5a1b9c40e6d3")).toBeTruthy();
    expect(within(table).getAllByText("12/10/2026")).toHaveLength(2);
    expect(
      within(table).getByRole("button", {
        name: "Remove nattaya@example.com from GoGoSpend",
      }),
    ).toBeTruthy();
    expect(api.getProductAccessGrants).toHaveBeenCalledWith("spend");

    // GoGoCompare is off: no list, all countries off, the brake line.
    const compare = compareSection();
    expect(
      within(compare).getByText("Compare one product's price across shops."),
    ).toBeTruthy();
    expect(within(compare).getByText("All 9 countries")).toBeTruthy();
    expect(within(compare).queryByText("Members on the list")).toBeNull();
    expect(api.getProductAccessGrants).not.toHaveBeenCalledWith("compare");
    expect(
      within(compare).getByText(/Price check safety brake:/).textContent,
    ).toBe(
      "Price check safety brake: off (the server stops price checks when it is on).",
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("1A GoGoCompare with the API brake closed > the brake reads on", async () => {
    api.getProductAccess.mockResolvedValue(view("off", "off", false));
    renderPage();
    await screen.findByRole("region", { name: "GoGoCompare" });
    expect(
      within(compareSection()).getByText(/Price check safety brake:/)
        .textContent,
    ).toBe(
      "Price check safety brake: on (the server stops price checks when it is on).",
    );
  });

  it("1A an empty list > says nobody can use it", async () => {
    api.getProductAccessGrants.mockResolvedValue({ grants: [] });
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    expect(
      await within(spend).findByText("Nobody is on the list yet"),
    ).toBeTruthy();
    expect(
      within(spend).getByText("An empty list means nobody can use GoGoSpend."),
    ).toBeTruthy();
  });

  it("1B Confirm everyone > asks first with the countries and the reach; the list stays", async () => {
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });

    await user.click(within(spend).getByRole("radio", { name: "Everyone" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Open GoGoSpend to everyone?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("Members it reaches: 41,280."),
    );
    expect(dialog.textContent).toContain(
      "Every member in Thailand can use GoGoSpend at once.",
    );
    expect(dialog.textContent).toContain("The member list stays saved.");
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("button", { name: "Open to everyone" }),
    );
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith(
        "spend",
        "everyone",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("GoGoSpend: Everyone")).toBeTruthy();
  });

  it("1B Cancel > nothing is sent", async () => {
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.click(within(spend).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
  });

  it("1B an admin who cannot see every country (R112) > the API's words, no number", async () => {
    shared.getProductAccessSummary.mockRejectedValue({
      status: 403,
      data: {
        statusCode: 403,
        message: "This record is outside your assigned markets.",
      },
    });
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.click(within(spend).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members it reaches: not shown. This record is outside your assigned markets.",
      ),
    );
    expect(dialog.textContent).not.toContain("41,280");
  });

  it("1B the reach route is not on this server yet > waiting on the server", async () => {
    shared.getProductAccessSummary.mockRejectedValue({
      status: 404,
      data: {
        statusCode: 404,
        message: "Cannot GET /admin/product-access/summary",
      },
    });
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.click(within(spend).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members it reaches: waiting on the server.",
      ),
    );
  });

  it("Off and Only members on the list > saved at once, no question", async () => {
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.click(within(spend).getByRole("radio", { name: "Off" }));
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith("spend", "off"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("GoGoSpend: Off")).toBeTruthy();
  });

  it("1C Remove a member > asks first, then removes", async () => {
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    const remove = await within(spend).findByRole("button", {
      name: "Remove nattaya@example.com from GoGoSpend",
    });
    await user.click(remove);

    const dialog = await screen.findByRole("dialog", {
      name: "Remove nattaya@example.com from GoGoSpend?",
    });
    expect(dialog.textContent).toContain(
      "They can no longer use GoGoSpend from their next app open.",
    );
    expect(api.removeProductAccessGrant).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(api.removeProductAccessGrant).toHaveBeenCalledWith(
        "spend",
        "64f2a1c9e3b07d5a1c2e9f40",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Removed from GoGoSpend")).toBeTruthy();
  });

  it("1C a member with no email or phone > the question names them plainly", async () => {
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.click(
      await within(spend).findByRole("button", {
        name: "Remove 6498f03c2d7e5a1b9c40e6d3 from GoGoSpend",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Remove this member from GoGoSpend?",
      }),
    ).toBeTruthy();
  });

  it("1C the server refuses > its words show in the question", async () => {
    api.removeProductAccessGrant.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.click(
      await within(spend).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoSpend",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Forbidden resource",
    );
  });

  it("1D Member not found > the red line under the Add box; Add stays off", async () => {
    shared.lookupMember.mockResolvedValue({ member: null, ambiguous: false });
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.type(
      within(spend).getByLabelText("Add a member"),
      "somchai.j@gmail.com",
    );
    expect(
      await within(spend).findByText(
        "No member with this member ID, email or phone. Check it and try again.",
        {},
        { timeout: 2000 },
      ),
    ).toBeTruthy();
    expect(
      within(spend).getByRole("button", { name: "Add to GoGoSpend" }),
    ).toBeDisabled();
    expect(api.addProductAccessGrant).not.toHaveBeenCalled();
  });

  it("Add a found member > adds them by member ID and clears the box", async () => {
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    const box = within(spend).getByLabelText("Add a member");
    await user.type(box, "somchai@example.com");
    const add = within(spend).getByRole("button", { name: "Add to GoGoSpend" });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    await waitFor(() =>
      expect(api.addProductAccessGrant).toHaveBeenCalledWith(
        "spend",
        "665f0c0ffee00000000000a1",
      ),
    );
    await waitFor(() => expect((box as HTMLInputElement).value).toBe(""));
    expect(await screen.findByText("Added to GoGoSpend")).toBeTruthy();
  });

  it("Add a member already on the list > Add stays off and says so", async () => {
    shared.lookupMember.mockResolvedValue({
      ...FOUND,
      member: { ...FOUND.member, userId: "64f2a1c9e3b07d5a1c2e9f40" },
    });
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await within(spend).findByRole("table", { name: "GoGoSpend list" });
    await user.type(
      within(spend).getByLabelText("Add a member"),
      "nattaya@example.com",
    );
    expect(
      await within(spend).findByText(
        "Already on the GoGoSpend list.",
        {},
        { timeout: 2000 },
      ),
    ).toBeTruthy();
    expect(
      within(spend).getByRole("button", { name: "Add to GoGoSpend" }),
    ).toBeDisabled();
  });

  it("Add refused by the server > its words under the Add box", async () => {
    api.addProductAccessGrant.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.type(
      within(spend).getByLabelText("Add a member"),
      "somchai@example.com",
    );
    const add = within(spend).getByRole("button", { name: "Add to GoGoSpend" });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    expect((await within(spend).findByRole("alert")).textContent).toBe(
      "Forbidden resource",
    );
  });

  it("1E Loading > grey rows while product access loads", async () => {
    api.getProductAccess.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Product access" }),
    ).toBeTruthy();
    // The Toast's live region is a status too; the loading block is the other.
    expect(
      screen
        .getAllByRole("status")
        .some((node) => node.textContent === "Loading product access"),
    ).toBe(true);
    expect(screen.queryByRole("region", { name: "GoGoSpend" })).toBeNull();
  });

  it("1F Could not load > the API's reason and Try again", async () => {
    api.getProductAccess.mockRejectedValue({
      message: "The server did not answer.",
      status: 500,
    });
    const user = userEvent.setup();
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load product access");
    expect(alert.textContent).toContain("The server did not answer.");

    api.getProductAccess.mockResolvedValue(view("allowlist", "off"));
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("region", { name: "GoGoSpend" }),
    ).toBeTruthy();
  });

  it("1F the countries do not load > Could not load, not a page without countries", async () => {
    api.getAppChrome.mockRejectedValue({ message: "Bad gateway", status: 502 });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load product access");
    expect(alert.textContent).toContain("Bad gateway");
  });
});

describe("ProductAccessPage permissions", () => {
  it("a viewer > the page loads with no edit or decision control", async () => {
    perms.apiRole = "viewer";
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });

    expect(
      screen.getByText(
        "Read only. Changing who can use GoGoSpend and GoGoCompare needs a Super Admin.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(within(spend).getByText("Only members on the list")).toBeTruthy();
    expect(within(spend).queryByLabelText("Add a member")).toBeNull();
    const table = await within(spend).findByRole("table", {
      name: "GoGoSpend list",
    });
    expect(within(table).getByText("nattaya@example.com")).toBeTruthy();
    expect(within(table).queryByRole("button", { name: /^Remove/ })).toBeNull();
    // Countries and the way to Markets stay readable.
    expect(
      within(spend).getByRole("link", { name: "Change on Markets" }),
    ).toBeTruthy();
  });

  it("an Admin (not Super Admin) > read only too, as the server allows writes to Super Admin only", async () => {
    perms.apiRole = "admin";
    renderPage();
    await screen.findByRole("region", { name: "GoGoSpend" });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByLabelText("Add a member")).toBeNull();
  });

  it("a Super Admin in the UI vocabulary (super_admin) > the controls show", async () => {
    perms.apiRole = "super_admin";
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    expect(
      within(spend).getByRole("radiogroup", { name: "Who can use GoGoSpend" }),
    ).toBeTruthy();
    expect(within(spend).getByLabelText("Add a member")).toBeTruthy();
    expect(screen.queryByText(/Read only/)).toBeNull();
  });

  it("a custom role > read only, as the API's Super Admin routes refuse it", async () => {
    perms.apiRole = "ops_lead";
    renderPage();
    await screen.findByRole("region", { name: "GoGoSpend" });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText(/Read only/)).toBeTruthy();
  });

  it("a refused mode change > the server's words under the choice", async () => {
    api.updateProductAccessMode.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.click(within(spend).getByRole("radio", { name: "Off" }));
    expect((await within(spend).findByRole("alert")).textContent).toBe(
      "Forbidden resource",
    );
  });

  it("a refused Everyone > the server's words in the question", async () => {
    api.updateProductAccessMode.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.click(within(spend).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Open to everyone" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Forbidden resource",
    );
  });

  it("the session is still loading > loading, not a read-only page", async () => {
    perms.ready = false;
    renderPage();
    expect(await screen.findByText("Loading product access")).toBeTruthy();
    expect(screen.queryByText(/Read only/)).toBeNull();
    expect(screen.queryByRole("region", { name: "GoGoSpend" })).toBeNull();
  });
});

describe("ProductAccessPage accessibility", () => {
  it("Escape closes the Remove question and focus returns to its Remove button", async () => {
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    const remove = await within(spend).findByRole("button", {
      name: "Remove nattaya@example.com from GoGoSpend",
    });
    await user.click(remove);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(remove);
  });
});
