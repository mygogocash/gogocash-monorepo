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
  ProductAccessGrantRow,
  ProductAccessGrantsView,
  ProductAccessView,
} from "@/lib/api";
import { makeQueryClient } from "@/lib/query/queryClient";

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
  spendCount = 3,
): ProductAccessView {
  return {
    spend: { product: "spend", mode: spend, grant_count: spendCount },
    compare: {
      product: "compare",
      mode: compare,
      grant_count: 0,
      api_brake_on: apiBrakeOn,
    },
  };
}

function chrome(
  spendOn: readonly string[] = ["TH"],
  compareOn: readonly string[] = [],
): AppChromeView {
  return {
    chrome: Object.fromEntries(
      NINE.map((code) => [
        code,
        {
          features: {
            spend: spendOn.includes(code) ? "live" : "hidden",
            compare: compareOn.includes(code) ? "live" : "hidden",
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

const ADDED: ProductAccessGrantRow = {
  user_id: "665f0c0ffee00000000000a1",
  email: "somchai@example.com",
  phone: null,
  granted_by: "admin",
  granted_at: "2026-11-02T06:00:00.000Z",
};

function summary(spend: number, compare: number) {
  return {
    summary: {
      counts: {},
      totals: {},
      items: {
        spend: { counts: { everyone_reach: spend } },
        compare: { counts: { everyone_reach: compare } },
      },
      asOf: "2026-11-02T00:00:00.000Z",
    },
  };
}

/** A promise the test settles by hand, to hold a write while it runs. */
function held<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

function renderPage(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
) {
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
  // Two different numbers, so a section that reads the other product's
  // reach is caught (review r1 M3).
  shared.getProductAccessSummary
    .mockReset()
    .mockResolvedValue(summary(41280, 1234));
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
    // The brake belongs to GoGoCompare only; every row is shown, so no note.
    expect(within(spend).queryByText(/Price check safety brake/)).toBeNull();
    expect(within(spend).queryByText(/Showing the newest/)).toBeNull();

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

  it("1A Everyone > no member list, as the list is only drawn while it is in use", async () => {
    api.getProductAccess.mockResolvedValue(view("everyone", "off"));
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    expect(
      within(spend)
        .getByRole("radio", { name: "Everyone" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(spend).queryByText("Members on the list")).toBeNull();
    expect(within(spend).queryByLabelText("Add a member")).toBeNull();
    expect(api.getProductAccessGrants).not.toHaveBeenCalled();
  });

  it("1A a list longer than the rows the server sends > says how many are shown", async () => {
    // The API sends the newest 200 rows; the heading counts every member.
    api.getProductAccess.mockResolvedValue(view("allowlist", "off", true, 245));
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await within(spend).findByRole("table", { name: "GoGoSpend list" });
    expect(within(spend).getByText("245")).toBeTruthy();
    expect(
      within(spend).getByText("Showing the newest 3 of 245 members."),
    ).toBeTruthy();
  });

  it("1A after a Remove, while the count is still being read > no cut note from the two reads landing apart", async () => {
    const recount = held<ProductAccessView>();
    api.removeProductAccessGrant.mockImplementation(() => {
      api.getProductAccessGrants.mockResolvedValue({
        grants: GRANTS.grants.slice(1),
      });
      api.getProductAccess.mockReturnValue(recount.promise);
      return Promise.resolve({ ok: true });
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
    // The list has 2 rows while the count still says 3.
    await waitFor(() =>
      expect(within(spend).queryByText("nattaya@example.com")).toBeNull(),
    );
    expect(within(spend).getByText("3")).toBeTruthy();
    expect(within(spend).queryByText(/Showing the newest/)).toBeNull();

    recount.settle(view("allowlist", "off", true, 2));
    expect(await within(spend).findByText("2")).toBeTruthy();
    expect(within(spend).queryByText(/Showing the newest/)).toBeNull();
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

  it("1B GoGoCompare > its own countries and its own number, not GoGoSpend's", async () => {
    api.getAppChrome.mockResolvedValue(chrome(["TH"], ["TH", "VN"]));
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Open GoGoCompare to everyone?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("Members it reaches: 1,234."),
    );
    expect(dialog.textContent).toContain(
      "Every member in Thailand and Vietnam can use GoGoCompare at once.",
    );
    expect(dialog.textContent).not.toContain("41,280");
  });

  it("Off and Only members on the list > saved at once, no question, and the page reads it back", async () => {
    api.updateProductAccessMode.mockImplementation(
      (product: string, mode: string) => {
        api.getProductAccess.mockResolvedValue(view("off", "off"));
        return Promise.resolve({ product, mode });
      },
    );
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await within(spend).findByRole("table", { name: "GoGoSpend list" });
    await user.click(within(spend).getByRole("radio", { name: "Off" }));
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith("spend", "off"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("GoGoSpend: Off")).toBeTruthy();
    // The choice and the list follow the server's answer, not the click.
    await waitFor(() =>
      expect(
        within(spend)
          .getByRole("radio", { name: "Off" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(within(spend).queryByText("Members on the list")).toBeNull();
    expect(api.getProductAccess).toHaveBeenCalledTimes(2);
  });

  it("a mode save that is running > the choice is busy and a second pick is not sent", async () => {
    const save = held<{ product: string; mode: string }>();
    api.updateProductAccessMode.mockReturnValue(save.promise);
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    const group = within(spend).getByRole("radiogroup", {
      name: "Who can use GoGoSpend",
    });
    expect(group.closest("[aria-busy]")).toBeNull();

    await user.click(within(group).getByRole("radio", { name: "Off" }));
    await waitFor(() =>
      expect(group.closest("[aria-busy]")?.getAttribute("aria-busy")).toBe(
        "true",
      ),
    );
    await user.click(within(group).getByRole("radio", { name: "Off" }));
    expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);

    save.settle({ product: "spend", mode: "off" });
    expect(await screen.findByText("GoGoSpend: Off")).toBeTruthy();
    await waitFor(() => expect(group.closest("[aria-busy]")).toBeNull());
  });

  it("1B an Everyone save that is running > the question is busy and cannot be sent twice", async () => {
    const save = held<{ product: string; mode: string }>();
    api.updateProductAccessMode.mockReturnValue(save.promise);
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    await user.click(within(spend).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", {
      name: "Open to everyone",
    });
    await user.click(confirm);
    await waitFor(() => expect(dialog.getAttribute("aria-busy")).toBe("true"));
    expect(confirm).toBeDisabled();
    expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);

    save.settle({ product: "spend", mode: "everyone" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("1C Remove a member > asks first, then removes, and the row goes", async () => {
    api.removeProductAccessGrant.mockImplementation(() => {
      api.getProductAccessGrants.mockResolvedValue({
        grants: GRANTS.grants.slice(1),
      });
      api.getProductAccess.mockResolvedValue(view("allowlist", "off", true, 2));
      return Promise.resolve({ ok: true });
    });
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
    await waitFor(() =>
      expect(within(spend).queryByText("nattaya@example.com")).toBeNull(),
    );
    expect(within(spend).getByText("+66812345678")).toBeTruthy();
    expect(within(spend).getByText("2")).toBeTruthy();
  });

  it("1C a remove that is running > the other Remove buttons are off", async () => {
    const removal = held<{ ok: boolean }>();
    api.removeProductAccessGrant.mockReturnValue(removal.promise);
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
    await waitFor(() => expect(dialog.getAttribute("aria-busy")).toBe("true"));
    expect(
      within(spend).getByRole("button", {
        name: "Remove +66812345678 from GoGoSpend",
      }),
    ).toBeDisabled();
    expect(api.removeProductAccessGrant).toHaveBeenCalledTimes(1);

    removal.settle({ ok: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("1C a member with no email or phone > the question names their member ID", async () => {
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
        name: "Remove member 6498f03c2d7e5a1b9c40e6d3 from GoGoSpend?",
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

  it("Add a found member > adds them by member ID, clears the box, and the row appears", async () => {
    api.addProductAccessGrant.mockImplementation(
      (product: string, user_id: string) => {
        api.getProductAccessGrants.mockResolvedValue({
          grants: [ADDED, ...GRANTS.grants],
        });
        api.getProductAccess.mockResolvedValue(
          view("allowlist", "off", true, 4),
        );
        return Promise.resolve({ product, user_id });
      },
    );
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
    expect(await within(spend).findByText("somchai@example.com")).toBeTruthy();
    expect(within(spend).getByText("4")).toBeTruthy();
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

  it("1F the countries do not load > Could not load, not a page without countries; Try again reads them again", async () => {
    api.getAppChrome.mockRejectedValue({ message: "Bad gateway", status: 502 });
    const user = userEvent.setup();
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load product access");
    expect(alert.textContent).toContain("Bad gateway");

    api.getAppChrome.mockResolvedValue(chrome());
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    expect(within(spend).getByText("Thailand")).toBeTruthy();
    expect(api.getAppChrome).toHaveBeenCalledTimes(2);
  });

  it("1F the page read is refused (403) > the API's words and no Try again, as a second try reads the same", async () => {
    // A custom role that holds the route's permission reaches the page, but
    // the API's `@Roles('viewer')` reads refuse a role with no rank.
    perms.apiRole = "ops_lead";
    api.getProductAccess.mockRejectedValue({
      message:
        "You don't have permission for this action. Ask an administrator if you need access.",
      status: 403,
    });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Could not load product access. You don't have permission for this action. Ask an administrator if you need access.",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("region", { name: "GoGoSpend" })).toBeNull();
  });

  it("1F the countries read is refused (403) > the API's words and no Try again", async () => {
    api.getAppChrome.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Could not load product access. Forbidden resource",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

describe("ProductAccessPage permissions", () => {
  // Today the edge gates /product-access to `adminUsers:manage` (Super Admin
  // only), so a Viewer or an Admin is sent to /403 before this page draws.
  // The API's reads allow them (`@Roles('viewer')`), so these two tests keep
  // the page read-only for them if that route gate is ever opened.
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

  it("a custom role > no edit or decision control even if a read were let through", async () => {
    // The API refuses a custom role's reads today (the 403 test under 1F);
    // the page still never offers it a write.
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

  it("after a Remove > focus rests on the list heading, not on the page body", async () => {
    api.removeProductAccessGrant.mockImplementation(() => {
      api.getProductAccessGrants.mockResolvedValue({
        grants: GRANTS.grants.slice(1),
      });
      return Promise.resolve({ ok: true });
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
    await waitFor(() =>
      expect(within(spend).queryByText("nattaya@example.com")).toBeNull(),
    );
    const heading = within(spend).getByRole("heading", {
      level: 3,
      name: /^Members on the list/,
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("after an Add > focus returns to the Add box for the next member", async () => {
    api.addProductAccessGrant.mockImplementation(
      (product: string, user_id: string) => {
        api.getProductAccessGrants.mockResolvedValue({
          grants: [ADDED, ...GRANTS.grants],
        });
        return Promise.resolve({ product, user_id });
      },
    );
    const user = userEvent.setup();
    renderPage();
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    const box = within(spend).getByLabelText("Add a member");
    await user.type(box, "somchai@example.com");
    const add = within(spend).getByRole("button", { name: "Add to GoGoSpend" });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    expect(await within(spend).findByText("somchai@example.com")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(box).toBeEnabled();
  });
});

describe("ProductAccessPage freshness", () => {
  // Review r1 M1: the browser client never reads again on mount and keeps
  // data 30 minutes. Coming back from Markets must show the countries as
  // they are now, and the 1B question must count again.
  it("back from Markets with the app's query client > the countries, the list and the reach are read again", async () => {
    const client = makeQueryClient();
    const user = userEvent.setup();
    const first = renderPage(client);
    const spend = await screen.findByRole("region", { name: "GoGoSpend" });
    expect(within(spend).getByText("Thailand")).toBeTruthy();
    await within(spend).findByRole("table", { name: "GoGoSpend list" });
    await user.click(within(spend).getByRole("radio", { name: "Everyone" }));
    const ask = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(ask.textContent).toContain("Members it reaches: 41,280."),
    );
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    first.unmount();

    // On Markets, GoGoSpend moves from Thailand to Vietnam; meanwhile
    // another admin adds a member and the reach changes.
    api.getAppChrome.mockResolvedValue(chrome(["VN"]));
    api.getProductAccessGrants.mockResolvedValue({
      grants: [ADDED, ...GRANTS.grants],
    });
    const recount = held<ReturnType<typeof summary>>();
    shared.getProductAccessSummary.mockReturnValue(recount.promise);

    renderPage(client);
    const again = await screen.findByRole("region", { name: "GoGoSpend" });
    expect(within(again).getByText("Vietnam")).toBeTruthy();
    expect(within(again).queryByText("Thailand")).toBeNull();
    expect(await within(again).findByText("somchai@example.com")).toBeTruthy();
    expect(api.getAppChrome).toHaveBeenCalledTimes(2);
    expect(api.getProductAccess).toHaveBeenCalledTimes(2);

    await user.click(within(again).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    // The last opening's number is not shown while the new count runs.
    expect(dialog.textContent).toContain("Counting the members it reaches…");
    expect(dialog.textContent).not.toContain("41,280");
    expect(shared.getProductAccessSummary).toHaveBeenCalledTimes(2);
    recount.settle(summary(52003, 1234));
    await waitFor(() =>
      expect(dialog.textContent).toContain("Members it reaches: 52,003."),
    );
    expect(dialog.textContent).toContain(
      "Every member in Vietnam can use GoGoSpend at once.",
    );
    expect(dialog.textContent).not.toContain("41,280");
  });
});
