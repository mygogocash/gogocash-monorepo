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
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { cardParts, stackedCard } from "@/redesign/testing/stackedCards";
import type {
  AppChromeView,
  ProductAccessGrantRow,
  ProductAccessGrantsView,
  ProductAccessView,
} from "@/lib/api";
import { makeQueryClient } from "@/lib/query/queryClient";
import { httpFailure, kitActions } from "@/redesign/testing/errorKit";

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
  /** The admin's scope: head office, a region lead, or one country. */
  scope: "hq" as "hq" | "region" | "country",
}));

vi.mock("@/lib/api", () => ({ apiClient: api, default: api }));
vi.mock("@/lib/api/adminV2SharedApi", () => shared);

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    ready: perms.ready,
    countrySet: { hq: "all", region: ["TH", "VN"], country: ["TH"] }[
      perms.scope
    ],
    can: () => true,
    canAny: () => true,
    // The Fee structure rule (head office or a region lead), which this page
    // no longer reads (#5326), and the head-office rule it does.
    canMutateGlobal: perms.scope !== "country",
    canChangeGlobalSetting: perms.scope === "hq",
    role: perms.apiRole === "superadmin" ? "super_admin" : "viewer",
    rolesLoaded: true,
    isHq: perms.scope === "hq",
    scope: {
      hq: { kind: "hq" },
      region: { kind: "region", regionIds: ["sea"] },
      country: { kind: "country", countryCodes: ["TH"] },
    }[perms.scope],
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

// ErrorLine draws "Report this problem", which reads SessionContext (#5790).
vi.mock("next-auth/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth/react")>()),
  useSession: () => ({
    data: {
      user: {
        email:
          perms.apiRole === "superadmin"
            ? "admin@gogocash.co"
            : "analyst@gogocash.co",
        role: perms.apiRole === "superadmin" ? "super_admin" : perms.apiRole,
        apiRole: perms.apiRole,
      },
    },
  }),
}));

import ProductAccessPage from "./ProductAccessPage";

const NINE = ["TH", "VN", "PH", "LA", "MY", "ID", "SG", "KH", "MM"];

/** What the choice says while the 1B question's reads run. */
const COUNTING = "Counting the members it reaches…";

/** What the choice says while a question that leaves Everyone reads the countries. */
const READING = "Reading the countries where it is on…";

/** Said where a pick was not asked because another question holds the page. */
const COMPARE_FIRST = "Finish or cancel the GoGoCompare question first.";

/**
 * GoGoCompare is the one product on the page (#6834 step 3). Its list has
 * `compareCount` members; the brake is on when `apiBrakeOn` is false.
 */
function view(
  compare: ProductAccessView["compare"]["mode"],
  apiBrakeOn = true,
  compareCount = 3,
): ProductAccessView {
  return {
    compare: {
      product: "compare",
      mode: compare,
      grant_count: compareCount,
      api_brake_on: apiBrakeOn,
    },
  };
}

/**
 * The countries where GoGoCompare is on. The API's matrix still carries a
 * `spend` feature (#6834 step 4 drops it); `spendOn` sets it, so a test can
 * prove the page reads none of it.
 */
function chrome(
  compareOn: readonly string[] = ["TH"],
  spendOn: readonly string[] = [],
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

/**
 * The reach the API answers with. It still has a `spend` line (the contract
 * keeps both products until #6834 step 4); the page reads GoGoCompare's only.
 */
function summary(compare: number, spend = 1234) {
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

// Inside a <main>, as the frame draws every page (AdminFrame.tsx): a focus
// move to the main panel then shows here as it does live (#5710 r1 M1).
function renderPage(client = makeTestQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <main>
        <ProductAccessPage />
      </main>
    </QueryClientProvider>,
  );
}

function compareSection() {
  return screen.getByRole("region", { name: "GoGoCompare" });
}

const REF_ID = "11111111-1111-4111-8111-111111111111";
const LIST_HREF = "/product-access";

/** The kit's buttons sit beside the alert, not inside it. */
/** The loading block with this label (the Toast's live region is a status too). */
function loadingBlock(label: string) {
  return screen
    .queryAllByRole("status")
    .find((node) => node.textContent === label);
}

/** How many times the list of one product was read. */
function listReads(product: "compare") {
  return api.getProductAccessGrants.mock.calls.filter(
    ([asked]) => asked === product,
  ).length;
}

beforeEach(() => {
  // The Added dates are drawn in the viewer's zone; the fixtures are Bangkok
  // dates (review r4 L5).
  vi.stubEnv("TZ", "Asia/Bangkok");
  perms.apiRole = "superadmin";
  perms.ready = true;
  perms.scope = "hq";
  api.getProductAccess.mockReset().mockResolvedValue(view("allowlist"));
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
  // Two different numbers, so a section that reads the other line's reach
  // (the `spend` one the API still sends) is caught (review r1 M3).
  shared.getProductAccessSummary.mockReset().mockResolvedValue(summary(41280));
  shared.lookupMember.mockReset().mockResolvedValue(FOUND);
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("ProductAccessPage boards", () => {
  it("1A Product access > the one section, who can use it, countries read-only, the list", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Product access" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Who can use GoGoCompare. A country must be switched on in Markets, and the member must be allowed here. An empty list means nobody.",
      ),
    ).toBeTruthy();

    // GoGoCompare is the one product left to set (#6834 step 3).
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(
      within(compare).getByText("Compare one product's price across shops."),
    ).toBeTruthy();
    const compareChoice = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
    });
    expect(
      within(compareChoice)
        .getByRole("radio", { name: "Only members on the list" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(compareChoice).getAllByRole("radio")).toHaveLength(3);

    // Countries: read-only, with the way to Markets.
    expect(within(compare).getByText("Thailand")).toBeTruthy();
    expect(within(compare).getByText("The other 8 countries")).toBeTruthy();
    expect(
      within(compare)
        .getByRole("link", { name: "Change on Markets" })
        .getAttribute("href"),
    ).toBe("/markets");

    // The list: count, the Add box, one row per member with Added and Remove.
    expect(within(compare).getByText("Members on the list")).toBeTruthy();
    expect(within(compare).getByText("3")).toBeTruthy();
    expect(within(compare).getByLabelText("Add a member")).toBeTruthy();
    const table = await within(compare).findByRole("table", {
      name: "GoGoCompare list",
    });
    expect(within(table).getByText("nattaya@example.com")).toBeTruthy();
    expect(within(table).getByText("+66812345678")).toBeTruthy();
    expect(within(table).getByText("6498f03c2d7e5a1b9c40e6d3")).toBeTruthy();
    expect(within(table).getAllByText("12/10/2026")).toHaveLength(2);
    expect(
      within(table).getByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    ).toBeTruthy();
    expect(api.getProductAccessGrants).toHaveBeenCalledWith("compare");
    // The price check brake line is GoGoCompare's; every row is shown, so no
    // cut note.
    expect(
      within(compare).getByText(/Price check safety brake:/).textContent,
    ).toBe(
      "Price check safety brake: off (the server stops price checks when it is on).",
    );
    expect(within(compare).queryByText(/Showing the newest/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // #6834 step 3: the Spend section is gone from this page. The API keeps the
  // `spend` product key until step 4, so it still answers with a `spend` mode,
  // a `spend` feature per country and a `spend` reach. None of it is drawn,
  // read or written.
  it("no Spend control > only GoGoCompare's section is drawn, though the API still sends spend", async () => {
    api.getProductAccess.mockResolvedValue({
      spend: { product: "spend", mode: "allowlist", grant_count: 7 },
      ...view("allowlist"),
    });
    api.getAppChrome.mockResolvedValue(chrome(["TH"], ["VN", "PH"]));
    const user = userEvent.setup();
    const { container } = renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });

    // No Spend section, heading, choice, country or word anywhere.
    expect(screen.queryAllByRole("region", { name: /spend/i })).toHaveLength(0);
    expect(screen.queryAllByRole("heading", { name: /spend/i })).toHaveLength(
      0,
    );
    expect(
      screen.queryAllByRole("radiogroup", { name: /spend/i }),
    ).toHaveLength(0);
    expect(container.innerHTML).not.toMatch(/gogospend/i);
    expect(within(compare).queryByText("Vietnam")).toBeNull();
    expect(within(compare).queryByText("Philippines")).toBeNull();

    // GoGoCompare keeps every control it had.
    const choice = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
    });
    expect(within(choice).getAllByRole("radio")).toHaveLength(3);
    expect(within(compare).getByText("Thailand")).toBeTruthy();
    expect(
      within(compare).getByRole("link", { name: "Change on Markets" }),
    ).toBeTruthy();
    expect(within(compare).getByLabelText("Add a member")).toBeTruthy();
    expect(within(compare).getByText(/Price check safety brake:/)).toBeTruthy();

    // Only GoGoCompare's list was read; nothing asked for a Spend one.
    expect(
      api.getProductAccessGrants.mock.calls.map(([product]) => product),
    ).toEqual(["compare"]);

    // Its question counts its own reach, and every write names GoGoCompare.
    await user.click(within(choice).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Open GoGoCompare to everyone?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("Members it reaches: 41,280."),
    );
    expect(dialog.textContent).not.toContain("1,234");
    await user.click(
      within(dialog).getByRole("button", { name: "Open to everyone" }),
    );
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith(
        "compare",
        "everyone",
      ),
    );
    expect(
      api.updateProductAccessMode.mock.calls.every(
        ([product]) => product === "compare",
      ),
    ).toBe(true);
  });

  it("1A GoGoCompare with the API brake closed > the brake reads on", async () => {
    api.getProductAccess.mockResolvedValue(view("off", false));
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
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(
      await within(compare).findByText("Nobody is on the list yet"),
    ).toBeTruthy();
    expect(
      within(compare).getByText(
        "An empty list means nobody can use GoGoCompare.",
      ),
    ).toBeTruthy();
  });

  it("1A Everyone > no member list, as the list is only drawn while it is in use", async () => {
    api.getProductAccess.mockResolvedValue(view("everyone"));
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(
      within(compare)
        .getByRole("radio", { name: "Everyone" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(compare).queryByText("Members on the list")).toBeNull();
    expect(within(compare).queryByLabelText("Add a member")).toBeNull();
    expect(api.getProductAccessGrants).not.toHaveBeenCalled();
  });

  it("1A a list longer than the rows the server sends > says how many are shown", async () => {
    // The API sends the newest 200 rows; the heading counts every member.
    api.getProductAccess.mockResolvedValue(view("allowlist", true, 245));
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    expect(within(compare).getByText("245")).toBeTruthy();
    expect(
      within(compare).getByText("Showing the newest 3 of 245 members."),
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
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    // The list has 2 rows while the count still says 3.
    await waitFor(() =>
      expect(within(compare).queryByText("nattaya@example.com")).toBeNull(),
    );
    expect(within(compare).getByText("3")).toBeTruthy();
    expect(within(compare).queryByText(/Showing the newest/)).toBeNull();

    recount.settle(view("allowlist", true, 2));
    expect(await within(compare).findByText("2")).toBeTruthy();
    expect(within(compare).queryByText(/Showing the newest/)).toBeNull();
  });

  it("1B Confirm everyone > asks first with the countries and the reach; the list stays", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });

    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Open GoGoCompare to everyone?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("Members it reaches: 41,280."),
    );
    expect(dialog.textContent).toContain(
      "Every member in Thailand can use GoGoCompare at once.",
    );
    expect(dialog.textContent).toContain("The member list stays saved.");
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("button", { name: "Open to everyone" }),
    );
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith(
        "compare",
        "everyone",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("GoGoCompare: Everyone")).toBeTruthy();
  });

  it("1B Cancel > nothing is sent, and the page is free for the next question", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();

    // Cancel gives the page back: a Remove can ask next.
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Remove nattaya@example.com from GoGoCompare?",
      }),
    ).toBeTruthy();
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
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members it reaches: not shown. This record is outside your assigned markets.",
      ),
    );
    expect(dialog.textContent).not.toContain("41,280");
  });

  // L1 on #5655: the reach read its 403 from the top-level status only, so a
  // raw axios error's refusal was drawn as a count that failed.
  it("1B a refusal as a raw axios error carries it (status on `response`) > the API's words, no number, never could not count", async () => {
    shared.getProductAccessSummary.mockRejectedValue({
      response: {
        status: 403,
        data: {
          statusCode: 403,
          message: "This record is outside your assigned markets.",
        },
      },
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members it reaches: not shown. This record is outside your assigned markets.",
      ),
    );
    expect(dialog.textContent).not.toContain("could not count");
    expect(dialog.textContent).not.toContain("41,280");
  });

  it("1B a refusal with no words of its own > the plain no-permission line, never a line that says to try again", async () => {
    shared.getProductAccessSummary.mockRejectedValue({ status: 403, data: "" });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members it reaches: not shown. You don't have permission to do that. Ask an administrator if you need access.",
      ),
    );
    expect(dialog.textContent).not.toContain("Something went wrong");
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
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members it reaches: waiting on the server.",
      ),
    );
  });

  it("1B GoGoCompare > its own countries and its own number, not the spend ones the API still sends", async () => {
    // The API still answers with a `spend` feature per country and a `spend`
    // reach (#6834 step 4 drops them); the page reads GoGoCompare's only.
    api.getAppChrome.mockResolvedValue(chrome(["TH", "VN"], ["PH"]));
    shared.getProductAccessSummary.mockResolvedValue(summary(1234, 41280));
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(within(compare).queryByText("Philippines")).toBeNull();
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
    expect(dialog.textContent).not.toContain("Philippines");
  });

  // Review r3 L1: the kit's consequence is not a live region, so the count
  // is in it before the question opens (a screen reader reads it as the
  // dialog opens), and Open to everyone never shows before the count.
  it("1B while the count runs > no question yet, the choice says it is counting, and the question opens with the number in its description", async () => {
    const recount = held<ReturnType<typeof summary>>();
    shared.getProductAccessSummary.mockReturnValue(recount.promise);
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const group = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
    });
    await user.click(within(group).getByRole("radio", { name: "Everyone" }));

    const counting = await within(compare).findByText(COUNTING);
    expect(counting.getAttribute("role")).toBe("status");
    expect(group.closest("[aria-busy]")?.getAttribute("aria-busy")).toBe(
      "true",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open to everyone" }),
    ).toBeNull();
    // A second pick while it counts sends nothing.
    await user.click(within(group).getByRole("radio", { name: "Off" }));
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();

    recount.settle(summary(41280));
    const dialog = await screen.findByRole("dialog", {
      name: "Open GoGoCompare to everyone?",
    });
    const described = document.getElementById(
      dialog.getAttribute("aria-describedby") ?? "",
    );
    expect(described?.textContent).toContain("Members it reaches: 41,280.");
    expect(described?.textContent).not.toContain("Counting");
    expect(
      within(dialog).getByRole("button", { name: "Open to everyone" }),
    ).toBeEnabled();
    expect(within(compare).queryByText(COUNTING)).toBeNull();
    expect(group.closest("[aria-busy]")).toBeNull();
  });

  // Review r3 M1: the question waits for this opening's countries too.
  it("1B the countries read lands after the count > no question until both land", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const moved = held<AppChromeView>();
    api.getAppChrome.mockReturnValue(moved.promise);
    shared.getProductAccessSummary.mockResolvedValue(summary(52003));
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    await waitFor(() =>
      expect(shared.getProductAccessSummary).toHaveBeenCalledTimes(1),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(compare).getByText(COUNTING)).toBeTruthy();

    moved.settle(chrome(["VN"]));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "Every member in Vietnam can use GoGoCompare at once. Members it reaches: 52,003.",
    );
  });

  it("1B the countries cannot be read again when Everyone is picked > no question, nothing sent, and the reason under the choice", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    api.getAppChrome.mockRejectedValue({ message: "Bad gateway", status: 502 });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const asked = await within(compare).findByRole("alert");
    expect(asked).toHaveTextContent(
      "Could not read product access again before asking",
    );
    expect(asked).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(asked).toHaveTextContent("Bad gateway");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    // The page keeps what it drew, with its own note and Try again above.
    expect(within(compare).getByText("Thailand")).toBeTruthy();
    expect(
      screen.getByText("Could not load product access again."),
    ).toBeTruthy();
  });

  it("1B the modes cannot be read again when Everyone is picked > no question and the reason under the choice", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    api.getProductAccess.mockRejectedValue({
      message: "The server did not answer.",
      status: 500,
    });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const asked = await within(compare).findByRole("alert");
    expect(asked).toHaveTextContent(
      "Could not read product access again before asking",
    );
    expect(asked).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(asked).toHaveTextContent("The server did not answer.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("1B another admin opened it to everyone meanwhile > no question; the choice shows Everyone", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    api.getProductAccess.mockResolvedValue(view("everyone"));
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    await waitFor(() =>
      expect(
        within(compare)
          .getByRole("radio", { name: "Everyone" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    await waitFor(() =>
      expect(within(compare).queryByText(COUNTING)).toBeNull(),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    expect(within(compare).queryByText("Members on the list")).toBeNull();
    // Review r4 L2: the choice does not flip without a word, as if the click
    // had saved Everyone without asking.
    const said = within(compare).getByText(
      "Another admin has already opened GoGoCompare to everyone.",
    );
    expect(said.getAttribute("role")).toBe("status");
    expect(screen.queryByRole("alert")).toBeNull();

    // The next pick clears it.
    await user.click(
      within(compare).getByRole("radio", { name: "Only members on the list" }),
    );
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith(
        "compare",
        "allowlist",
      ),
    );
    expect(within(compare).queryByText(/Another admin/)).toBeNull();
  });

  it("1B the 'another admin' line > goes once a later read shows the product moved off Everyone", async () => {
    const client = makeTestQueryClient();
    const user = userEvent.setup();
    renderPage(client);
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    api.getProductAccess.mockResolvedValue(view("everyone"));
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    expect(
      await within(compare).findByText(
        "Another admin has already opened GoGoCompare to everyone.",
      ),
    ).toBeTruthy();

    // Someone moves GoGoCompare back to the list; the next read of the page
    // shows it.
    api.getProductAccess.mockResolvedValue(view("allowlist"));
    await client.invalidateQueries({
      queryKey: ["product-access"],
      exact: true,
    });
    await waitFor(() =>
      expect(
        within(compare)
          .getByRole("radio", { name: "Only members on the list" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(within(compare).queryByText(/Another admin/)).toBeNull();

    // The question that was not asked does not keep the page from asking the
    // next one.
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    expect(
      await screen.findByRole("dialog", {
        name: "Open GoGoCompare to everyone?",
      }),
    ).toBeTruthy();
  });

  // Review r4 L3: the reason under the choice goes once the page reads again.
  it("1B a failed re-read, then the page's Try again works > the reason under the choice goes too", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    api.getAppChrome.mockRejectedValue({ message: "Bad gateway", status: 502 });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const asked = await within(compare).findByRole("alert");
    expect(asked).toHaveTextContent(
      "Could not read product access again before asking",
    );
    expect(asked).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(asked).toHaveTextContent("Bad gateway");
    const note = (
      await screen.findByText("Could not load product access again.")
    ).closest('[role="alert"]') as HTMLElement;
    expect(
      within(note).queryByRole("button", { name: "Try again" }),
    ).toBeNull();

    api.getAppChrome.mockResolvedValue(chrome());
    await user.click(
      kitActions(note).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Could not load product access again."),
      ).toBeNull(),
    );
    expect(within(compare).queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    // A question that was not asked leaves the page free for the next one.
    await user.click(
      within(compare).getByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Remove nattaya@example.com from GoGoCompare?",
      }),
    ).toBeTruthy();
  });

  // Review r3 L2: the save went through; only the read after it failed.
  it("a saved Off whose read-back fails > the choice shows Off and the list goes, with the could-not-load note above", async () => {
    api.getProductAccess.mockResolvedValue(view("allowlist"));
    api.updateProductAccessMode.mockImplementation(
      (product: string, mode: string) => {
        api.getProductAccess.mockRejectedValue({
          message: "Bad gateway",
          status: 502,
        });
        return Promise.resolve({ product, mode });
      },
    );
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    await user.click(within(compare).getByRole("radio", { name: "Off" }));
    expect(await screen.findByText("GoGoCompare: Off")).toBeTruthy();
    const note = await screen.findByText(
      "Could not load product access again.",
    );
    expect(note.closest('[role="alert"]')?.textContent).toContain(
      "Bad gateway",
    );
    expect(
      within(compare)
        .getByRole("radio", { name: "Off" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(compare).queryByText("Members on the list")).toBeNull();
  });

  it("Off and Only members on the list > saved at once, no question, and the page reads it back", async () => {
    api.updateProductAccessMode.mockImplementation(
      (product: string, mode: string) => {
        api.getProductAccess.mockResolvedValue(view("off"));
        return Promise.resolve({ product, mode });
      },
    );
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    await user.click(within(compare).getByRole("radio", { name: "Off" }));
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith(
        "compare",
        "off",
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("GoGoCompare: Off")).toBeTruthy();
    // The choice and the list follow the server's answer, not the click.
    await waitFor(() =>
      expect(
        within(compare)
          .getByRole("radio", { name: "Off" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(within(compare).queryByText("Members on the list")).toBeNull();
    expect(api.getProductAccess).toHaveBeenCalledTimes(2);
  });

  it("a mode save that is running > the choice is busy and a second pick is not sent", async () => {
    const save = held<{ product: string; mode: string }>();
    api.updateProductAccessMode.mockReturnValue(save.promise);
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const group = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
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

    save.settle({ product: "compare", mode: "off" });
    expect(await screen.findByText("GoGoCompare: Off")).toBeTruthy();
    await waitFor(() => expect(group.closest("[aria-busy]")).toBeNull());
  });

  it("1B an Everyone save that is running > the question is busy and cannot be sent twice", async () => {
    const save = held<{ product: string; mode: string }>();
    api.updateProductAccessMode.mockReturnValue(save.promise);
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", {
      name: "Open to everyone",
    });
    await user.click(confirm);
    await waitFor(() => expect(dialog.getAttribute("aria-busy")).toBe("true"));
    expect(confirm).toBeDisabled();
    expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);

    save.settle({ product: "compare", mode: "everyone" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("1C Remove a member > asks first, then removes, and the row goes", async () => {
    api.removeProductAccessGrant.mockImplementation(() => {
      api.getProductAccessGrants.mockResolvedValue({
        grants: GRANTS.grants.slice(1),
      });
      api.getProductAccess.mockResolvedValue(view("allowlist", true, 2));
      return Promise.resolve({ ok: true });
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const remove = await within(compare).findByRole("button", {
      name: "Remove nattaya@example.com from GoGoCompare",
    });
    await user.click(remove);

    const dialog = await screen.findByRole("dialog", {
      name: "Remove nattaya@example.com from GoGoCompare?",
    });
    expect(dialog.textContent).toContain(
      "They can no longer use GoGoCompare from their next app open.",
    );
    expect(api.removeProductAccessGrant).not.toHaveBeenCalled();
    // Board 1C: removing stops something, so the button is the danger look.
    const confirm = within(dialog).getByRole("button", { name: "Remove" });
    expect(confirm.className).toContain("bg-ggc-danger");

    await user.click(confirm);
    await waitFor(() =>
      expect(api.removeProductAccessGrant).toHaveBeenCalledWith(
        "compare",
        "64f2a1c9e3b07d5a1c2e9f40",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Removed from GoGoCompare")).toBeTruthy();
    // The toast names the member as the list did, not by member ID.
    const toast = screen
      .getAllByRole("status")
      .find((node) => node.textContent?.includes("Removed from GoGoCompare"));
    expect(toast?.textContent).toContain("nattaya@example.com");
    expect(toast?.textContent).not.toContain("64f2a1c9e3b07d5a1c2e9f40");
    await waitFor(() =>
      expect(within(compare).queryByText("nattaya@example.com")).toBeNull(),
    );
    expect(within(compare).getByText("+66812345678")).toBeTruthy();
    expect(within(compare).getByText("2")).toBeTruthy();
  });

  it("1C a remove that is running > the other Remove buttons are off", async () => {
    const removal = held<{ ok: boolean }>();
    api.removeProductAccessGrant.mockReturnValue(removal.promise);
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(dialog.getAttribute("aria-busy")).toBe("true"));
    expect(
      within(compare).getByRole("button", {
        name: "Remove +66812345678 from GoGoCompare",
      }),
    ).toBeDisabled();
    expect(api.removeProductAccessGrant).toHaveBeenCalledTimes(1);

    removal.settle({ ok: true });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("1C a member with no email or phone > the question names their member ID", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove 6498f03c2d7e5a1b9c40e6d3 from GoGoCompare",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Remove member 6498f03c2d7e5a1b9c40e6d3 from GoGoCompare?",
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
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    const refused = await within(dialog).findByRole("alert");
    expect(refused).toHaveTextContent("Could not remove this member.");
    expect(refused).toHaveTextContent("Forbidden resource");
    expect(refused).toHaveClass("text-ggc-ink-muted");
    expect(
      kitActions(refused).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("1D Member not found > the red line under the Add box; Add stays off", async () => {
    shared.lookupMember.mockResolvedValue({ member: null, ambiguous: false });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.type(
      within(compare).getByLabelText("Add a member"),
      "somchai.j@example.com",
    );
    expect(
      await within(compare).findByText(
        "No member with this member ID, email or phone. Check it and try again.",
        {},
        { timeout: 2000 },
      ),
    ).toBeTruthy();
    expect(
      within(compare).getByRole("button", { name: "Add to GoGoCompare" }),
    ).toBeDisabled();
    expect(api.addProductAccessGrant).not.toHaveBeenCalled();
  });

  it("Add a found member > adds them by member ID, clears the box, and the row appears", async () => {
    api.addProductAccessGrant.mockImplementation(
      (product: string, user_id: string) => {
        api.getProductAccessGrants.mockResolvedValue({
          grants: [ADDED, ...GRANTS.grants],
        });
        api.getProductAccess.mockResolvedValue(view("allowlist", true, 4));
        return Promise.resolve({ product, user_id });
      },
    );
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const box = within(compare).getByLabelText("Add a member");
    await user.type(box, "somchai@example.com");
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    await waitFor(() =>
      expect(api.addProductAccessGrant).toHaveBeenCalledWith(
        "compare",
        "665f0c0ffee00000000000a1",
      ),
    );
    await waitFor(() => expect((box as HTMLInputElement).value).toBe(""));
    expect(await screen.findByText("Added to GoGoCompare")).toBeTruthy();
    // The toast names the member as the lookup found them.
    expect(
      screen
        .getAllByRole("status")
        .find((node) => node.textContent?.includes("Added to GoGoCompare"))
        ?.textContent,
    ).toContain("somchai.k");
    expect(
      await within(compare).findByText("somchai@example.com"),
    ).toBeTruthy();
    expect(within(compare).getByText("4")).toBeTruthy();
  });

  it("Add a member already on the list > Add stays off and says so", async () => {
    shared.lookupMember.mockResolvedValue({
      ...FOUND,
      member: { ...FOUND.member, userId: "64f2a1c9e3b07d5a1c2e9f40" },
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    await user.type(
      within(compare).getByLabelText("Add a member"),
      "nattaya@example.com",
    );
    expect(
      await within(compare).findByText(
        "Already on the GoGoCompare list.",
        {},
        { timeout: 2000 },
      ),
    ).toBeTruthy();
    expect(
      within(compare).getByRole("button", { name: "Add to GoGoCompare" }),
    ).toBeDisabled();
  });

  it("Add refused by the server > its words under the Add box", async () => {
    api.addProductAccessGrant.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.type(
      within(compare).getByLabelText("Add a member"),
      "somchai@example.com",
    );
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    const refused = await within(compare).findByRole("alert");
    expect(refused).toHaveTextContent("Could not add this member.");
    expect(refused).toHaveTextContent("Forbidden resource");
    expect(refused).toHaveClass("text-ggc-ink-muted");
    expect(
      kitActions(refused).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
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
    expect(screen.queryByRole("region", { name: "GoGoCompare" })).toBeNull();
  });

  it("1F Could not load > the API's reason and Try again", async () => {
    api.getProductAccess.mockRejectedValue({
      message: "The server did not answer.",
      status: 500,
    });
    const user = userEvent.setup();
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load product access.");
    expect(alert.textContent).toContain(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).toContain("The server did not answer.");
    expect(
      within(alert).queryByRole("button", { name: "Try again" }),
    ).toBeNull();

    api.getProductAccess.mockResolvedValue(view("allowlist"));
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    expect(
      await screen.findByRole("region", { name: "GoGoCompare" }),
    ).toBeTruthy();
  });

  it("1F the countries do not load > Could not load, not a page without countries; Try again reads them again", async () => {
    api.getAppChrome.mockRejectedValue({ message: "Bad gateway", status: 502 });
    const user = userEvent.setup();
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load product access.");
    expect(alert.textContent).toContain(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).toContain("Bad gateway");
    expect(
      within(alert).queryByRole("button", { name: "Try again" }),
    ).toBeNull();

    api.getAppChrome.mockResolvedValue(chrome());
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(within(compare).getByText("Thailand")).toBeTruthy();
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
    // The kit's refusal: the server's words, in grey, with no Try again.
    // The first read had no control focused, so the kit takes the alert.
    expect(alert).toHaveTextContent("Could not load product access.");
    expect(alert).toHaveTextContent(
      "You don't have permission for this action. Ask an administrator if you need access.",
    );
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(alert).not.toHaveClass("text-ggc-danger");
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("region", { name: "GoGoCompare" })).toBeNull();
    expect(document.activeElement).toBe(alert);
  });

  it("1F the countries read is refused (403) > the API's words and no Try again", async () => {
    api.getAppChrome.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load product access.");
    expect(alert).toHaveTextContent("Forbidden resource");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(alert).not.toHaveClass("text-ggc-danger");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("1F a refusal with no words of its own > the plain no-permission line, never that the server refused it", async () => {
    api.getProductAccess.mockRejectedValue({ status: 403, data: "" });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load product access.");
    expect(alert).toHaveTextContent(
      "You don't have permission to do that. Ask an administrator if you need access.",
    );
  });

  // Rule 8: Try again is gone once the read comes back refused, so focus
  // goes to the refusal's words, never the page body (as on pages 46 and 47).
  it("1F a Try again that comes back refused > focus moves to the server's words", async () => {
    api.getProductAccess.mockRejectedValue({
      message: "The server did not answer.",
      status: 500,
    });
    const user = userEvent.setup();
    renderPage();
    const failed = await screen.findByRole("alert");
    expect(
      within(failed).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    api.getProductAccess.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    await user.click(
      kitActions(failed).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent("Could not load product access.");
      expect(alert).toHaveTextContent("Forbidden resource");
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("alert"));
  });

  // Review r3 L3: the refusal's own words, not the other read's failure.
  it("1F one read fails and the other is refused > the refusal's words, and no Try again", async () => {
    api.getProductAccess.mockRejectedValue({
      message: "The server did not answer.",
      status: 500,
    });
    api.getAppChrome.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load product access.");
    expect(alert).toHaveTextContent("Forbidden resource");
    expect(alert).not.toHaveTextContent("The server did not answer.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  // Review r3 L3: the list's own Try again reads the list again.
  it("1A the list does not load > its Try again reads the list again and draws it", async () => {
    api.getProductAccessGrants.mockRejectedValue({
      message: "Internal server error",
      status: 500,
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const alert = await within(compare).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the GoGoCompare list");
    expect(
      within(alert).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    api.getProductAccessGrants.mockResolvedValue(GRANTS);
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    expect(
      await within(compare).findByRole("table", { name: "GoGoCompare list" }),
    ).toBeTruthy();
    expect(listReads("compare")).toBe(2);
  });

  // Review r3 L3: after an Add the count can land before the rows. The note
  // waits for both, not only the page read.
  it("1A after an Add, while the list is still being read > no cut note from the two reads landing apart", async () => {
    const relist = held<ProductAccessGrantsView>();
    api.addProductAccessGrant.mockImplementation(
      (product: string, user_id: string) => {
        api.getProductAccess.mockResolvedValue(view("allowlist", true, 4));
        api.getProductAccessGrants.mockReturnValue(relist.promise);
        return Promise.resolve({ product, user_id });
      },
    );
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    await user.type(
      within(compare).getByLabelText("Add a member"),
      "somchai@example.com",
    );
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    // The count says 4 while the list still has the 3 rows from before.
    expect(await within(compare).findByText("4")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(compare).queryByText(/Showing the newest/)).toBeNull();

    relist.settle({ grants: [ADDED, ...GRANTS.grants] });
    expect(
      await within(compare).findByText("somchai@example.com"),
    ).toBeTruthy();
    expect(within(compare).queryByText(/Showing the newest/)).toBeNull();
  });

  // A rate limit is a wait, not an alert, and it offers no Try again.
  it("1F a rate limit (429) > the kit waits, with no Try again", async () => {
    let rejectAccess: (error: unknown) => void = () => {};
    api.getProductAccess.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectAccess = reject;
      }),
    );
    renderPage();
    expect(await screen.findByText("Loading product access")).toBeTruthy();
    const status = screen
      .getAllByRole("status")
      .find(
        (node) =>
          node.classList.contains("sr-only") && node.textContent?.trim() === "",
      );
    expect(status).toBeTruthy();
    rejectAccess(httpFailure(429, "Slow down", { "retry-after": "3" }));
    expect(
      await screen.findByText("Too many requests right now."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(status?.isConnected).toBe(true);
    expect(status?.textContent).not.toContain("Too many requests right now.");
  });

  // Review r2 L6: the write was saved; only the read after it failed.
  it("1F a failed read after a saved Add > the page stays, with the reason and Try again above it", async () => {
    api.addProductAccessGrant.mockImplementation(
      (product: string, user_id: string) => {
        api.getProductAccess.mockRejectedValue({
          message: "Bad gateway",
          status: 502,
        });
        return Promise.resolve({ product, user_id });
      },
    );
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.type(
      within(compare).getByLabelText("Add a member"),
      "somchai@example.com",
    );
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    expect(await screen.findByText("Added to GoGoCompare")).toBeTruthy();

    const alert = await screen.findByText(
      "Could not load product access again.",
    );
    const block = alert.closest('[role="alert"]') as HTMLElement;
    expect(block).toHaveTextContent("Could not load product access again.");
    expect(block).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(block).toHaveTextContent("Bad gateway");
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(screen.getByRole("region", { name: "GoGoCompare" })).toBe(compare);

    api.getProductAccess.mockResolvedValue(view("allowlist", true, 4));
    await user.click(
      kitActions(block).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Could not load product access again."),
      ).toBeNull(),
    );
    expect(await within(compare).findByText("4")).toBeTruthy();
  });

  // Review r2 L2 (MU5): no rows came, so there is no "newest N of M".
  it("1A the list does not load > Could not load the list, and no note about the rows shown", async () => {
    api.getProductAccess.mockResolvedValue(view("allowlist", true, 245));
    api.getProductAccessGrants.mockRejectedValue({
      message: "Internal server error",
      status: 500,
    });
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const alert = await within(compare).findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the GoGoCompare list");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).not.toContain("Internal server error");
    expect(within(compare).queryByText(/Showing the newest/)).toBeNull();
  });

  // Review r2 L7: the heading count reads like the note under it.
  it("1A a long list > the heading count groups thousands", async () => {
    api.getProductAccess.mockResolvedValue(view("allowlist", true, 1245));
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    expect(within(compare).getByRole("heading", { level: 3 }).textContent).toBe(
      "Members on the list 1,245",
    );
    expect(
      within(compare).getByText("Showing the newest 3 of 1,245 members."),
    ).toBeTruthy();
  });

  // Review r2 L2 (MU9): a number the server did not send is never drawn.
  it("1B the count has no line for this product > waiting on the server, not 0", async () => {
    shared.getProductAccessSummary.mockResolvedValue({
      summary: {
        counts: {},
        totals: {},
        items: { spend: { counts: { everyone_reach: 1234 } } },
        asOf: "2026-11-02T00:00:00.000Z",
      },
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members it reaches: waiting on the server.",
      ),
    );
    expect(dialog.textContent).not.toContain("Members it reaches: 0");
  });

  // Review r2 L2 (MU10): a broken count is not a route that is not there yet.
  it("1B the count fails on the server > could not count, with its words", async () => {
    shared.getProductAccessSummary.mockRejectedValue({
      message: "Internal server error",
      status: 500,
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Members it reaches: could not count. Internal server error",
      ),
    );
    expect(dialog.textContent).not.toContain("waiting on the server");
  });

  // Review r2 L8: COMPARE_ENABLED off (`api_brake_on` false) stops price checks.
  it("1B GoGoCompare with the safety brake on > says price checks stay stopped", async () => {
    api.getProductAccess.mockResolvedValue(view("off", false));
    api.getAppChrome.mockResolvedValue(chrome(["TH"]));
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Open GoGoCompare to everyone?",
    });
    await waitFor(() => expect(dialog.textContent).toContain("41,280"));
    expect(dialog.textContent).toContain(
      "Price checks stay stopped while the safety brake is on.",
    );
  });

  // Review r2 L2 (MU2, MU3): one Add, one request.
  it("an Add that is running > Add and the box are off, and a second click sends nothing", async () => {
    const adding = held<{ product: string; user_id: string }>();
    api.addProductAccessGrant.mockReturnValue(adding.promise);
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const box = within(compare).getByLabelText("Add a member");
    await user.type(box, "somchai@example.com");
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    await waitFor(() => expect(add).toBeDisabled());
    expect(box).toBeDisabled();
    await user.click(add);
    expect(api.addProductAccessGrant).toHaveBeenCalledTimes(1);

    adding.settle({ product: "compare", user_id: "665f0c0ffee00000000000a1" });
    expect(await screen.findByText("Added to GoGoCompare")).toBeTruthy();
    expect(api.addProductAccessGrant).toHaveBeenCalledTimes(1);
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
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });

    expect(
      screen.getByText(
        "Read only. Changing who can use GoGoCompare needs a Super Admin.",
      ),
    ).toBeTruthy();
    // #5326 review r1 L1: the head-office note is for a Super Admin only.
    expect(screen.queryByText(/set by head office/)).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(within(compare).getByText("Only members on the list")).toBeTruthy();
    expect(within(compare).queryByLabelText("Add a member")).toBeNull();
    const table = await within(compare).findByRole("table", {
      name: "GoGoCompare list",
    });
    expect(within(table).getByText("nattaya@example.com")).toBeTruthy();
    expect(within(table).queryByRole("button", { name: /^Remove/ })).toBeNull();
    // Countries and the way to Markets stay readable.
    expect(
      within(compare).getByRole("link", { name: "Change on Markets" }),
    ).toBeTruthy();
  });

  it("an Admin (not Super Admin) > read only too, as the server allows writes to Super Admin only", async () => {
    perms.apiRole = "admin";
    renderPage();
    await screen.findByRole("region", { name: "GoGoCompare" });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByLabelText("Add a member")).toBeNull();
    expect(screen.getByText(/needs a Super Admin/)).toBeTruthy();
    expect(screen.queryByText(/set by head office/)).toBeNull();
  });

  it("a Super Admin in the UI vocabulary (super_admin) > the controls show", async () => {
    perms.apiRole = "super_admin";
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(
      within(compare).getByRole("radiogroup", {
        name: "Who can use GoGoCompare",
      }),
    ).toBeTruthy();
    expect(within(compare).getByLabelText("Add a member")).toBeTruthy();
    expect(screen.queryByText(/Read only/)).toBeNull();
    expect(screen.queryByText(/set by head office/)).toBeNull();
  });

  // Review r5 M1. Founder decisions, 2 Nov 2026 (#4215 item 1, then #5326):
  // who can use each product is set for every country, so it is head
  // office's, and a region lead or a country admin sees it read only. The
  // server's own check is #5301 and #5326; the list following the admin's
  // countries is #5302.
  it.each<[string, "region" | "country"]>([
    ["a region lead", "region"],
    ["a Super Admin assigned to countries", "country"],
  ])(
    "%s > who can use it shows as text with the head-office note; Add and Remove stay",
    async (_label, scope) => {
      perms.scope = scope;
      api.getProductAccess.mockResolvedValue(view("allowlist"));
      const user = userEvent.setup();
      renderPage();
      const compare = await screen.findByRole("region", {
        name: "GoGoCompare",
      });

      expect(
        screen.getByText(
          "Who can use each product is set by head office for every country, so it is read only here. You can still add and remove members on a product's list.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/needs a Super Admin/)).toBeNull();
      expect(screen.queryByRole("radiogroup")).toBeNull();
      expect(screen.queryByRole("radio")).toBeNull();
      expect(
        within(compare).getByText("Only members on the list"),
      ).toBeTruthy();

      // The list stays theirs.
      expect(within(compare).getByLabelText("Add a member")).toBeTruthy();
      await user.click(
        await within(compare).findByRole("button", {
          name: "Remove nattaya@example.com from GoGoCompare",
        }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "Remove nattaya@example.com from GoGoCompare?",
      });
      await user.click(within(dialog).getByRole("button", { name: "Remove" }));
      await waitFor(() =>
        expect(api.removeProductAccessGrant).toHaveBeenCalledWith(
          "compare",
          "64f2a1c9e3b07d5a1c2e9f40",
        ),
      );
      expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    },
  );

  it("a custom role > no edit or decision control even if a read were let through", async () => {
    // The API refuses a custom role's reads today (the 403 test under 1F);
    // the page still never offers it a write.
    perms.apiRole = "ops_lead";
    renderPage();
    await screen.findByRole("region", { name: "GoGoCompare" });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText(/Read only/)).toBeTruthy();
    expect(screen.queryByText(/set by head office/)).toBeNull();
  });

  it("a refused mode change > the server's words under the choice", async () => {
    api.updateProductAccessMode.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Off" }));
    const refused = await within(compare).findByRole("alert");
    expect(refused).toHaveTextContent("Could not save who can use it.");
    expect(refused).toHaveTextContent("Forbidden resource");
    expect(refused).toHaveClass("text-ggc-ink-muted");
    expect(
      kitActions(refused).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a refused Everyone > the server's words in the question", async () => {
    api.updateProductAccessMode.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Open to everyone" }),
    );
    const refused = await within(dialog).findByRole("alert");
    expect(refused).toHaveTextContent("Could not save who can use it.");
    expect(refused).toHaveTextContent("Forbidden resource");
    expect(refused).toHaveClass("text-ggc-ink-muted");
    expect(
      kitActions(refused).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(within(compare).queryByRole("alert")).toBeNull();
  });

  it("the session is still loading > loading, not a read-only page", async () => {
    perms.ready = false;
    renderPage();
    expect(await screen.findByText("Loading product access")).toBeTruthy();
    expect(screen.queryByText(/Read only/)).toBeNull();
    expect(screen.queryByRole("region", { name: "GoGoCompare" })).toBeNull();
  });
});

describe("ProductAccessPage accessibility", () => {
  it("Escape closes the Remove question and focus returns to its Remove button", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const remove = await within(compare).findByRole("button", {
      name: "Remove nattaya@example.com from GoGoCompare",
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
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(within(compare).queryByText("nattaya@example.com")).toBeNull(),
    );
    const heading = within(compare).getByRole("heading", {
      level: 3,
      name: /^Members on the list/,
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // A browser focuses a heading only with a tabindex; out of the Tab order.
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });

  // Review r3 L3: the Remove twin of the Add test below.
  it("after a Remove, when the admin has moved outside the list > focus stays where they are", async () => {
    const reread = held<ProductAccessView>();
    api.removeProductAccessGrant.mockImplementation(() => {
      api.getProductAccessGrants.mockResolvedValue({
        grants: GRANTS.grants.slice(1),
      });
      api.getProductAccess.mockReturnValue(reread.promise);
      return Promise.resolve({ ok: true });
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // The admin moves on, out of the list, while the page reads again.
    const elsewhere = within(compare).getByRole("link", {
      name: "Change on Markets",
    });
    elsewhere.focus();
    reread.settle(view("allowlist", true, 2));
    expect(await within(compare).findByText("2")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(elsewhere);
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
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const box = within(compare).getByLabelText("Add a member");
    await user.type(box, "somchai@example.com");
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    expect(
      await within(compare).findByText("somchai@example.com"),
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(box).toBeEnabled();
  });

  // Review r2 M1: the kit's choice moves arrow keys from the checked option.
  // Focus left on an unchecked Everyone after the question closes would send
  // the next arrow key from an option the admin does not see focused.
  it("Escape out of the Everyone question > focus goes back to the choice that stands", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    const group = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
    });
    const standing = within(group).getByRole("radio", {
      name: "Only members on the list",
    });
    standing.focus();
    await user.keyboard("{ArrowRight}");
    await screen.findByRole("dialog", {
      name: "Open GoGoCompare to everyone?",
    });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(standing));
    expect(standing.getAttribute("aria-checked")).toBe("true");
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();

    // The next arrow key moves from the option that has focus, so what the
    // admin sees focused and what is saved agree.
    api.updateProductAccessMode.mockImplementation(
      (product: string, mode: string) => {
        api.getProductAccess.mockResolvedValue(view("off"));
        return Promise.resolve({ product, mode });
      },
    );
    await user.keyboard("{ArrowLeft}");
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1),
    );
    expect(api.updateProductAccessMode).toHaveBeenCalledWith("compare", "off");
    const off = within(group).getByRole("radio", { name: "Off" });
    await waitFor(() => expect(off.getAttribute("aria-checked")).toBe("true"));
    expect(document.activeElement).toBe(off);
  });

  it("Cancel on the Everyone question > focus goes back to the choice that stands", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(compare).getByRole("radio", {
          name: "Only members on the list",
        }),
      ),
    );
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
  });

  it("an arrow key while a mode save runs > once it settles, focus rests on the saved choice", async () => {
    const save = held<{ product: string; mode: string }>();
    api.updateProductAccessMode.mockImplementation(() => {
      api.getProductAccess.mockResolvedValue(view("off"));
      return save.promise;
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const group = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
    });
    const off = within(group).getByRole("radio", { name: "Off" });
    await user.click(off);
    await waitFor(() =>
      expect(group.closest("[aria-busy]")?.getAttribute("aria-busy")).toBe(
        "true",
      ),
    );
    // While the save runs, focus stays on the pick being saved.
    expect(document.activeElement).toBe(off);
    // The pick is dropped while the save runs, but the kit moves focus.
    await user.keyboard("{ArrowRight}");
    expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);

    save.settle({ product: "compare", mode: "off" });
    await waitFor(() => expect(off.getAttribute("aria-checked")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(off));
    expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);
  });

  // Review r2 L3: the admin has moved on, out of the list.
  it("after an Add, when the admin has moved outside the list > focus stays where they are", async () => {
    const reread = held<ProductAccessView>();
    api.addProductAccessGrant.mockImplementation(
      (product: string, user_id: string) => {
        api.getProductAccess.mockReturnValue(reread.promise);
        return Promise.resolve({ product, user_id });
      },
    );
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const box = within(compare).getByLabelText("Add a member");
    await user.type(box, "somchai@example.com");
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    await waitFor(() => expect(api.getProductAccess).toHaveBeenCalledTimes(2));

    const elsewhere = within(compare).getByRole("link", {
      name: "Change on Markets",
    });
    elsewhere.focus();
    reread.settle(view("allowlist", true, 4));
    await waitFor(() => expect((box as HTMLInputElement).value).toBe(""));
    await waitFor(() => expect(box).toBeEnabled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(elsewhere);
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
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(within(compare).getByText("Thailand")).toBeTruthy();
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const ask = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(ask.textContent).toContain("Members it reaches: 41,280."),
    );
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    first.unmount();

    // On Markets, GoGoCompare moves from Thailand to Vietnam; meanwhile
    // another admin adds a member and the reach changes.
    api.getAppChrome.mockResolvedValue(chrome(["VN"]));
    api.getProductAccessGrants.mockResolvedValue({
      grants: [ADDED, ...GRANTS.grants],
    });
    const recount = held<ReturnType<typeof summary>>();
    shared.getProductAccessSummary.mockReturnValue(recount.promise);

    renderPage(client);
    const again = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(within(again).getByText("Vietnam")).toBeTruthy();
    expect(within(again).queryByText("Thailand")).toBeNull();
    expect(await within(again).findByText("somchai@example.com")).toBeTruthy();
    // The first visit read them on mount and as its question opened.
    expect(api.getAppChrome).toHaveBeenCalledTimes(3);
    expect(api.getProductAccess).toHaveBeenCalledTimes(3);

    await user.click(within(again).getByRole("radio", { name: "Everyone" }));
    // The last opening's number is never shown: the question waits for the
    // new count.
    expect(await within(again).findByText(COUNTING)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shared.getProductAccessSummary).toHaveBeenCalledTimes(2);
    recount.settle(summary(52003));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "Every member in Vietnam can use GoGoCompare at once. Members it reaches: 52,003.",
    );
    expect(dialog.textContent).not.toContain("41,280");
  });

  // Review r2 L1: the count is this visit's, so the rows must be too.
  it("a revisit > the list shows loading rows until this visit's list read lands, not the last visit's rows", async () => {
    const client = makeQueryClient();
    const first = renderPage(client);
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    first.unmount();

    // Meanwhile another admin removed nattaya; this visit's list read is slow.
    api.getProductAccess.mockResolvedValue(view("allowlist", true, 2));
    const slowList = held<ProductAccessGrantsView>();
    api.getProductAccessGrants.mockReturnValue(slowList.promise);
    shared.lookupMember.mockResolvedValue({
      ...FOUND,
      member: { ...FOUND.member, userId: "64f2a1c9e3b07d5a1c2e9f40" },
    });
    const user = userEvent.setup();
    renderPage(client);
    const again = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(within(again).getByText("2")).toBeTruthy();
    expect(loadingBlock("Loading the GoGoCompare list")).toBeTruthy();
    expect(within(again).queryByText("nattaya@example.com")).toBeNull();
    expect(within(again).queryByRole("button", { name: /^Remove/ })).toBeNull();

    // Looking nattaya up: the last visit's rows do not say she is listed,
    // and Add waits for this visit's rows.
    await user.type(
      within(again).getByLabelText("Add a member"),
      "nattaya@example.com",
    );
    expect(
      await within(again).findByText(/Member found by/, {}, { timeout: 2000 }),
    ).toBeTruthy();
    expect(
      within(again).queryByText("Already on the GoGoCompare list."),
    ).toBeNull();
    const add = within(again).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    expect(add).toBeDisabled();

    slowList.settle({ grants: GRANTS.grants.slice(1) });
    expect(await within(again).findByText("+66812345678")).toBeTruthy();
    expect(within(again).queryByText("nattaya@example.com")).toBeNull();
    await waitFor(() => expect(add).toBeEnabled());
    expect(
      within(again).queryByText("Already on the GoGoCompare list."),
    ).toBeNull();
  });

  // Review r2 L2 (MU1): the countries land first; the mode is not drawn from
  // the last visit while its own read runs.
  it("a revisit where the mode read lands after the countries > loading until it lands", async () => {
    const client = makeQueryClient();
    const first = renderPage(client);
    await screen.findByRole("region", { name: "GoGoCompare" });
    first.unmount();

    const reread = held<ProductAccessView>();
    api.getProductAccess.mockReturnValue(reread.promise);
    renderPage(client);
    await waitFor(() =>
      expect(
        client.getQueryState(["product-access", "countries"])?.dataUpdateCount,
      ).toBe(2),
    );
    expect(loadingBlock("Loading product access")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "GoGoCompare" })).toBeNull();

    reread.settle(view("off"));
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(
      within(compare)
        .getByRole("radio", { name: "Off" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  // Review r3 L3: the twin of the test above, the other way round.
  it("a revisit where the countries read lands after the mode read > loading until it lands, not the last visit's countries", async () => {
    const client = makeQueryClient();
    const first = renderPage(client);
    await screen.findByRole("region", { name: "GoGoCompare" });
    first.unmount();

    const moved = held<AppChromeView>();
    api.getAppChrome.mockReturnValue(moved.promise);
    renderPage(client);
    await waitFor(() =>
      expect(client.getQueryState(["product-access"])?.dataUpdateCount).toBe(2),
    );
    expect(loadingBlock("Loading product access")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "GoGoCompare" })).toBeNull();
    expect(screen.queryByText("Thailand")).toBeNull();

    moved.settle(chrome(["VN"]));
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(within(compare).getByText("Vietnam")).toBeTruthy();
    expect(within(compare).queryByText("Thailand")).toBeNull();
  });

  // Review r3 M1: Markets changes while this page stays open (a second tab,
  // or another admin), and the app's client does not read again on focus.
  // The next question reads the countries again with the count, so it never
  // pairs the old countries with a new number.
  it("Markets changes while the page stays open > the next question names the countries as they are now, with this opening's count", async () => {
    const user = userEvent.setup();
    renderPage(makeQueryClient());
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const first = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(first.textContent).toContain("Members it reaches: 41,280."),
    );
    expect(first.textContent).toContain(
      "Every member in Thailand can use GoGoCompare at once.",
    );
    await user.click(within(first).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Elsewhere, Vietnam is switched on for GoGoCompare and the reach grows.
    api.getAppChrome.mockResolvedValue(chrome(["TH", "VN"]));
    shared.getProductAccessSummary.mockResolvedValue(summary(52003));
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const second = await screen.findByRole("dialog");
    expect(second.textContent).toContain(
      "Every member in Thailand and Vietnam can use GoGoCompare at once. Members it reaches: 52,003.",
    );
    expect(second.textContent).not.toContain("41,280");
    // The section names them too, without drawing the page again.
    expect(within(compare).getByText("Vietnam")).toBeTruthy();
    expect(screen.getByRole("region", { name: "GoGoCompare" })).toBe(compare);
    expect(api.getAppChrome).toHaveBeenCalledTimes(3);
    expect(shared.getProductAccessSummary).toHaveBeenCalledTimes(2);
  });

  // Review r2 L2 (MU4, MU7): the app's client retries a 5xx three times with
  // backoff; these reads answer at once instead.
  it("1F with the app's query client > a 5xx shows at once, each read sent once", async () => {
    api.getProductAccess.mockRejectedValue({
      message: "The server did not answer.",
      status: 500,
    });
    api.getAppChrome.mockRejectedValue({ message: "Bad gateway", status: 502 });
    renderPage(makeQueryClient());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load product access.");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(api.getProductAccess).toHaveBeenCalledTimes(1);
    expect(api.getAppChrome).toHaveBeenCalledTimes(1);
  });

  // Review r2 L2 (MU8).
  it("the list read fails with the app's query client > shown at once, sent once", async () => {
    api.getProductAccessGrants.mockRejectedValue({
      message: "Internal server error",
      status: 500,
    });
    renderPage(makeQueryClient());
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const alert = await within(compare).findByRole("alert");
    expect(alert.textContent).toContain("Could not load the GoGoCompare list");
    expect(listReads("compare")).toBe(1);
  });

  // Review r2 L5: every list read writes an access-log row on the API, and
  // the reach is counted only while the question is open.
  it("a GoGoCompare write > reads the page and its list again, not the reach", async () => {
    const client = makeTestQueryClient();
    const user = userEvent.setup();
    renderPage(client);
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    expect(listReads("compare")).toBe(1);

    // An Add: the page (for the count) and the list.
    const box = within(compare).getByLabelText("Add a member");
    await user.type(box, "somchai@example.com");
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    await waitFor(() => expect((box as HTMLInputElement).value).toBe(""));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(api.getProductAccess).toHaveBeenCalledTimes(2);
    expect(listReads("compare")).toBe(2);

    // Everyone: the page once as the question opens (with the countries and
    // the count) and once after the save. The count is not read again once
    // it closes. The server's read after the save says Everyone.
    api.updateProductAccessMode.mockImplementation(
      (product: string, mode: string) => {
        api.getProductAccess.mockResolvedValue(view(mode as "everyone"));
        return Promise.resolve({ product, mode });
      },
    );
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("41,280");
    expect(api.getProductAccess).toHaveBeenCalledTimes(3);
    await user.click(
      within(dialog).getByRole("button", { name: "Open to everyone" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("GoGoCompare: Everyone")).toBeTruthy();
    await waitFor(() => expect(api.getProductAccess).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(listReads("compare")).toBe(2);
    expect(shared.getProductAccessSummary).toHaveBeenCalledTimes(1);
  });
});

// Founder decision, 2 Nov 2026 (#4215 item 5): Off cuts every member off, so
// switching a product from Everyone to Off asks first, like Everyone does.
describe("ProductAccessPage Everyone to Off", () => {
  const OFF_WORDS =
    "Every member loses access to GoGoCompare at once, and so do visitors who are not signed in. Nobody can use it until it is switched back on here. The member list stays saved.";

  async function openOnEveryone() {
    api.getProductAccess.mockResolvedValue(view("everyone"));
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const group = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
    });
    return { user, compare, group };
  }

  it("Off from Everyone > asks first, naming the product and that every member loses access; nothing is sent", async () => {
    const { user, group } = await openOnEveryone();
    await user.click(within(group).getByRole("radio", { name: "Off" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Switch off GoGoCompare?",
    });
    const described = document.getElementById(
      dialog.getAttribute("aria-describedby") ?? "",
    );
    expect(described?.textContent).toBe(OFF_WORDS);
    const confirm = within(dialog).getByRole("button", {
      name: "Switch off GoGoCompare",
    });
    // A step that stops something: the kit's danger tone.
    expect(confirm.className).toContain("bg-ggc-danger");
    expect(confirm).toBeEnabled();
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    // The choice still shows what is saved.
    expect(
      within(group)
        .getByRole("radio", { name: "Everyone" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("Off from Everyone, Cancel > nothing is sent and focus goes back to Everyone", async () => {
    const { user, group } = await openOnEveryone();
    await user.click(within(group).getByRole("radio", { name: "Off" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off GoGoCompare?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const everyone = within(group).getByRole("radio", { name: "Everyone" });
    await waitFor(() => expect(document.activeElement).toBe(everyone));
    expect(everyone.getAttribute("aria-checked")).toBe("true");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
  });

  it("Off from Everyone, Switch off > saves Off once, and the choice shows Off", async () => {
    const save = held<{ product: string; mode: string }>();
    api.updateProductAccessMode.mockImplementation(() => {
      api.getProductAccess.mockResolvedValue(view("off"));
      return save.promise;
    });
    const { user, group } = await openOnEveryone();
    await user.click(within(group).getByRole("radio", { name: "Off" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off GoGoCompare?",
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Switch off GoGoCompare",
    });
    await user.click(confirm);
    await waitFor(() => expect(dialog.getAttribute("aria-busy")).toBe("true"));
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);
    expect(api.updateProductAccessMode).toHaveBeenCalledWith("compare", "off");

    save.settle({ product: "compare", mode: "off" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("GoGoCompare: Off")).toBeTruthy();
    await waitFor(() =>
      expect(
        within(group)
          .getByRole("radio", { name: "Off" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);

    // The saved question leaves the page free for the next one.
    await user.click(
      within(compareSection()).getByRole("radio", { name: "Everyone" }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Open GoGoCompare to everyone?",
      }),
    ).toBeTruthy();
  });

  it("an arrow key from Everyone onto Off > opens the question instead of saving", async () => {
    const { user, group } = await openOnEveryone();
    const everyone = within(group).getByRole("radio", { name: "Everyone" });
    everyone.focus();
    // From the last option, the next arrow wraps to Off.
    await user.keyboard("{ArrowRight}");
    await screen.findByRole("dialog", { name: "Switch off GoGoCompare?" });
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(everyone));

    // Home jumps to Off too.
    await user.keyboard("{Home}");
    await screen.findByRole("dialog", { name: "Switch off GoGoCompare?" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
  });

  // Review r5 M2: an empty list lets nobody in, so leaving Everyone for it
  // cuts every member off, as Off does.
  it("Only members on the list from Everyone with nobody on it > asks first, in the danger tone; Cancel sends nothing", async () => {
    api.getProductAccess.mockResolvedValue(view("everyone", true, 0));
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const group = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
    });
    await user.click(
      within(group).getByRole("radio", { name: "Only members on the list" }),
    );

    const dialog = await screen.findByRole("dialog", {
      name: "Limit GoGoCompare to an empty list?",
    });
    const described = document.getElementById(
      dialog.getAttribute("aria-describedby") ?? "",
    );
    expect(described?.textContent).toBe(
      "The list is empty. Every member loses access to GoGoCompare at once, and so do visitors who are not signed in. Only members added to the list can use it.",
    );
    const confirm = within(dialog).getByRole("button", {
      name: "Limit to the list",
    });
    expect(confirm.className).toContain("bg-ggc-danger");
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    expect(
      within(group)
        .getByRole("radio", { name: "Everyone" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
  });

  // #5302 review r1 L1 asked a region lead's question about its own
  // countries, as its count is theirs only. Since #5326 a region lead does
  // not choose the mode at all, so no question opens and the page never
  // calls its countries' list empty. The countries-only words stay pinned
  // in productAccessModel.test.ts, should a non-head-office admin ever
  // choose the mode again.
  it("a region lead with nobody on the list in its countries > no mode question opens, and the list is never called empty", async () => {
    perms.scope = "region";
    api.getProductAccess.mockResolvedValue(view("everyone", true, 0));
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });

    expect(within(compare).queryByRole("radio")).toBeNull();
    expect(within(compare).getByText("Everyone")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/The list is empty\./)).toBeNull();
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
  });

  it("an arrow key from Everyone onto an empty list > asks; Limit to the list saves it once", async () => {
    api.getProductAccess.mockResolvedValue(view("everyone", true, 0));
    api.getProductAccessGrants.mockResolvedValue({ grants: [] });
    api.updateProductAccessMode.mockImplementation(
      (product: string, mode: string) => {
        api.getProductAccess.mockResolvedValue(view("allowlist", true, 0));
        return Promise.resolve({ product, mode });
      },
    );
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    within(compare).getByRole("radio", { name: "Everyone" }).focus();
    // The kit's choice selects on the arrow key: one ArrowLeft picks the list.
    await user.keyboard("{ArrowLeft}");
    const dialog = await screen.findByRole("dialog", {
      name: "Limit GoGoCompare to an empty list?",
    });
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("button", { name: "Limit to the list" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);
    expect(api.updateProductAccessMode).toHaveBeenCalledWith(
      "compare",
      "allowlist",
    );
    expect(
      await within(compare).findByText("Nobody is on the list yet"),
    ).toBeTruthy();
  });

  it("Only members on the list from Everyone with members on it > saved at once, as the listed members keep it", async () => {
    const { user, group } = await openOnEveryone();
    await user.click(
      within(group).getByRole("radio", { name: "Only members on the list" }),
    );
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith(
        "compare",
        "allowlist",
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Only members on the list from Off with nobody on it > saved at once, as nobody had it", async () => {
    api.getProductAccess.mockResolvedValue(view("off", true, 0));
    api.getProductAccessGrants.mockResolvedValue({ grants: [] });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      within(compare).getByRole("radio", { name: "Only members on the list" }),
    );
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith(
        "compare",
        "allowlist",
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // Review r5 L2: with no country on in Markets, no member uses it now.
  it("Off from Everyone with no country on > says no member can use it in the app now", async () => {
    api.getAppChrome.mockResolvedValue(chrome([]));
    const { user, group } = await openOnEveryone();
    await user.click(within(group).getByRole("radio", { name: "Off" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off GoGoCompare?",
    });
    const described = document.getElementById(
      dialog.getAttribute("aria-describedby") ?? "",
    );
    expect(described?.textContent).toBe(
      "GoGoCompare is switched on in no country, so no member can use it in the app now. Visitors who are not signed in lose it at once. Nobody can use it until it is switched back on here. The member list stays saved.",
    );
  });

  // The question says whether any member uses it now, so it reads the
  // countries again on opening, as 1B does (review r3 M1).
  it("Off from Everyone after Markets switched a country on > the question reads the countries again and says every member loses access", async () => {
    api.getAppChrome.mockResolvedValue(chrome([]));
    const { user, compare, group } = await openOnEveryone();
    expect(within(compare).getByText("All 9 countries")).toBeTruthy();
    api.getAppChrome.mockResolvedValue(chrome(["TH"]));
    await user.click(within(group).getByRole("radio", { name: "Off" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off GoGoCompare?",
    });
    const described = document.getElementById(
      dialog.getAttribute("aria-describedby") ?? "",
    );
    expect(described?.textContent).toBe(OFF_WORDS);
    expect(within(compare).getByText("Thailand")).toBeTruthy();
  });

  it("Off from Everyone when the countries cannot be read again > still asks, saying every member loses access", async () => {
    api.getAppChrome.mockResolvedValue(chrome([]));
    const { user, group } = await openOnEveryone();
    api.getAppChrome.mockRejectedValue({ message: "Bad gateway", status: 502 });
    await user.click(within(group).getByRole("radio", { name: "Off" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off GoGoCompare?",
    });
    const described = document.getElementById(
      dialog.getAttribute("aria-describedby") ?? "",
    );
    expect(described?.textContent).toBe(OFF_WORDS);
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
  });

  // Review r5 L3: nothing holds the page while a read hangs.
  it("Off from Everyone while the countries are read again > the choice says so, and Cancel beside it asks nothing", async () => {
    const { user, compare, group } = await openOnEveryone();
    const moved = held<AppChromeView>();
    api.getAppChrome.mockReturnValue(moved.promise);
    await user.click(within(group).getByRole("radio", { name: "Off" }));
    const reading = await within(compare).findByText(READING);
    expect(reading.getAttribute("role")).toBe("status");
    expect(group.closest("[aria-busy]")?.getAttribute("aria-busy")).toBe(
      "true",
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(
      within(compare).getByRole("button", {
        name: "Cancel the GoGoCompare question",
      }),
    );
    expect(within(compare).queryByText(READING)).toBeNull();
    expect(group.closest("[aria-busy]")).toBeNull();
    const everyone = within(group).getByRole("radio", { name: "Everyone" });
    expect(document.activeElement).toBe(everyone);
    moved.settle(chrome());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    expect(everyone.getAttribute("aria-checked")).toBe("true");
  });

  it("a refused Off > the server's words in the question, which stays open", async () => {
    api.updateProductAccessMode.mockRejectedValue({
      message: "Forbidden resource",
      status: 403,
    });
    const { user, compare, group } = await openOnEveryone();
    await user.click(within(group).getByRole("radio", { name: "Off" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off GoGoCompare?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Switch off GoGoCompare" }),
    );
    const refused = await within(dialog).findByRole("alert");
    expect(refused).toHaveTextContent("Could not save who can use it.");
    expect(refused).toHaveTextContent("Forbidden resource");
    expect(refused).toHaveClass("text-ggc-ink-muted");
    expect(
      kitActions(refused).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(within(compare).queryByRole("alert")).toBeNull();
  });
});

// Review r4 L1: the kit's dialogs each trap focus and each close on one
// Escape, so the page asks one question at a time.
describe("ProductAccessPage one question at a time", () => {
  it("while the count runs > a Remove is dropped, and only one question opens", async () => {
    const recount = held<ReturnType<typeof summary>>();
    shared.getProductAccessSummary.mockReturnValue(recount.promise);
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });

    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    await within(compare).findByText(COUNTING);
    // Nothing is said by the list until a Remove there is not asked.
    expect(within(compare).queryByText(COMPARE_FIRST)).toBeNull();

    await user.click(
      within(compare).getByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    // Review r5 L3: the Remove that was not asked says why, by the list.
    const saidByList = within(compare).getByText(COMPARE_FIRST);
    expect(saidByList.getAttribute("role")).toBe("status");
    expect(
      within(compare)
        .getByRole("heading", { name: /Members on the list/ })
        .parentElement?.contains(saidByList),
    ).toBe(true);

    recount.settle(summary(41280));
    await screen.findByRole("dialog", {
      name: "Open GoGoCompare to everyone?",
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);

    // Once it closes, a Remove can ask, and the words go.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(compare).queryByText(COMPARE_FIRST)).toBeNull();
    await user.click(
      within(compare).getByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Remove nattaya@example.com from GoGoCompare?",
      }),
    ).toBeTruthy();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    expect(api.removeProductAccessGrant).not.toHaveBeenCalled();
    // The Remove that was not asked earlier says nothing about this question.
    expect(screen.queryByText(/^Finish or cancel/)).toBeNull();
  });

  it("while a Remove question is open > a pick that asks is dropped, and says why under the choice", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    await screen.findByRole("dialog", {
      name: "Remove nattaya@example.com from GoGoCompare?",
    });

    const group = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
    });
    await user.click(within(group).getByRole("radio", { name: "Everyone" }));
    expect(within(compare).queryByText(COUNTING)).toBeNull();
    // Review r5 L3: the pick that was not asked says why, under the choice.
    const saidUnderChoice = within(compare).getByText(COMPARE_FIRST);
    expect(saidUnderChoice.getAttribute("role")).toBe("status");
    expect(group.parentElement?.parentElement?.contains(saidUnderChoice)).toBe(
      true,
    );
    // Only the Remove question stays, and nothing was counted or saved.
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(shared.getProductAccessSummary).not.toHaveBeenCalled();
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
  });

  it("after a Remove question closes > the page is free and the next question opens", async () => {
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    const remove = await screen.findByRole("dialog");
    await user.click(within(remove).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    expect(
      await screen.findByRole("dialog", {
        name: "Open GoGoCompare to everyone?",
      }),
    ).toBeTruthy();
  });

  // Review r5 L1: only a pick that asks takes the page.
  it("a refused save sent at once > leaves the page free for the next question", async () => {
    api.updateProductAccessMode.mockRejectedValueOnce({
      message: "Server error",
      status: 500,
    });
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(within(compare).getByRole("radio", { name: "Off" }));
    const saved = await within(compare).findByRole("alert");
    expect(saved).toHaveTextContent("Could not save who can use it.");
    expect(saved).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(saved).toHaveTextContent("Server error");
    // The list can ask next: a save that was not asked never took the page.
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Remove nattaya@example.com from GoGoCompare?",
      }),
    ).toBeTruthy();
  });

  // Review r5 L1: a part that goes away gives the page back.
  it("a Remove question whose list goes away > the page is free for the next question", async () => {
    const client = makeTestQueryClient();
    const user = userEvent.setup();
    renderPage(client);
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    await screen.findByRole("dialog", {
      name: "Remove nattaya@example.com from GoGoCompare?",
    });

    // A read of the page lands with GoGoCompare moved off the list (another
    // admin), so the list goes, and its question with it.
    api.getProductAccess.mockResolvedValue(view("off"));
    await client.invalidateQueries({
      queryKey: ["product-access"],
      exact: true,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(compare).queryByText("Members on the list")).toBeNull();

    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    expect(
      await screen.findByRole("dialog", {
        name: "Open GoGoCompare to everyone?",
      }),
    ).toBeTruthy();
    expect(api.removeProductAccessGrant).not.toHaveBeenCalled();
  });

  // Review r5 L3: a slow count no longer holds the page until a reload.
  it("while the count runs > Cancel beside the count ends it, frees the page, and the late count opens nothing", async () => {
    const recount = held<ReturnType<typeof summary>>();
    shared.getProductAccessSummary.mockReturnValue(recount.promise);
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    const group = within(compare).getByRole("radiogroup", {
      name: "Who can use GoGoCompare",
    });
    await user.click(within(group).getByRole("radio", { name: "Everyone" }));
    await within(compare).findByText(COUNTING);

    await user.click(
      within(compare).getByRole("button", {
        name: "Cancel the GoGoCompare question",
      }),
    );
    expect(within(compare).queryByText(COUNTING)).toBeNull();
    expect(group.closest("[aria-busy]")).toBeNull();
    expect(
      within(compare).queryByRole("button", { name: /^Cancel the/ }),
    ).toBeNull();
    // Focus goes back to the choice that stands.
    expect(document.activeElement).toBe(
      within(group).getByRole("radio", { name: "Only members on the list" }),
    );

    // The page is free: a Remove asks, while the count is still running.
    await user.click(
      within(compare).getByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    const remove = await screen.findByRole("dialog", {
      name: "Remove nattaya@example.com from GoGoCompare?",
    });
    // The count lands late and opens nothing beside it.
    recount.settle(summary(41280));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog")).toBe(remove);
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();

    // Once the Remove closes, the choice asks again and its question opens.
    await user.click(within(remove).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(within(group).getByRole("radio", { name: "Everyone" }));
    expect(
      await screen.findByRole("dialog", {
        name: "Open GoGoCompare to everyone?",
      }),
    ).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });
});

/**
 * #5342 (founder decision, 3 Nov 2026): the API refuses adding or removing a
 * member outside the admin's countries, or a member ID nobody holds, with one
 * answer: 404 USER_NOT_FOUND and these words. The page shows the words as
 * written and never acts as if the write went through.
 */
describe("ProductAccessPage writes outside the admin's countries (#5342)", () => {
  const NOT_ADDED =
    "This member is not in your countries, or their account is gone. Nothing was added.";
  const NOT_REMOVED =
    "This member is not in your countries, or their account is gone. Nothing was removed.";

  /** What `apiClient` throws for the API's refusal. */
  function refusal(message: string) {
    return Object.assign(new Error(message), {
      status: 404,
      code: "USER_NOT_FOUND",
    });
  }

  it("a refused Add > the API's words under the Add box; no Added toast, and the box keeps the member", async () => {
    perms.scope = "country";
    api.addProductAccessGrant.mockRejectedValue(refusal(NOT_ADDED));
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    const box = within(compare).getByLabelText("Add a member");
    await user.type(box, "somchai@example.com");
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);

    const refused = await within(compare).findByRole("alert");
    expect(refused).toHaveTextContent("Could not add this member.");
    expect(refused).toHaveTextContent("It was moved or removed.");
    expect(refused).toHaveTextContent(NOT_ADDED);
    expect(api.addProductAccessGrant).toHaveBeenCalledTimes(1);
    expect(api.addProductAccessGrant).toHaveBeenCalledWith(
      "compare",
      "665f0c0ffee00000000000a1",
    );
    expect(screen.queryByText("Added to GoGoCompare")).toBeNull();
    // A saved Add clears the box; a refused one leaves it as typed.
    expect((box as HTMLInputElement).value).toBe("somchai@example.com");
    // The heading still counts the members read before the Add.
    expect(
      within(compare).getByRole("heading", { name: "Members on the list 3" }),
    ).toBeTruthy();
  });

  it("a refused Remove > the API's words in the question, which stays open; no Removed toast and the row stays; Cancel hands focus back", async () => {
    perms.scope = "country";
    api.removeProductAccessGrant.mockRejectedValue(refusal(NOT_REMOVED));
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const removeButton = await within(compare).findByRole("button", {
      name: "Remove nattaya@example.com from GoGoCompare",
    });
    await user.click(removeButton);
    const dialog = await screen.findByRole("dialog", {
      name: "Remove nattaya@example.com from GoGoCompare?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));

    const refused = await within(dialog).findByRole("alert");
    expect(refused).toHaveTextContent("Could not remove this member.");
    expect(refused).toHaveTextContent("It was moved or removed.");
    expect(refused).toHaveTextContent(NOT_REMOVED);
    expect(api.removeProductAccessGrant).toHaveBeenCalledTimes(1);
    expect(api.removeProductAccessGrant).toHaveBeenCalledWith(
      "compare",
      "64f2a1c9e3b07d5a1c2e9f40",
    );
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(screen.queryByText("Removed from GoGoCompare")).toBeNull();
    expect(within(compare).getByText("nattaya@example.com")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(removeButton);
  });
});

describe("ProductAccessPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws the list as one card per member, an h4 under 'Members on the list', with Added and Remove, and no table", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const list = await within(compare).findByRole("list", {
      name: "GoGoCompare list",
    });
    expect(within(compare).queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(
      GRANTS.grants.length,
    );

    const card = stackedCard(list, "Member nattaya@example.com");
    expect(card.heading.tagName).toBe("H4");
    expect(card.fact("added").textContent).toBe("12/10/202610:00");
    expect(
      within(card.fact("member")).getByRole("button", {
        name: "Copy user ID of nattaya@example.com",
      }),
    ).toBeTruthy();
    // A member with no email or phone is told apart by the ID.
    expect(
      stackedCard(list, "Member 6498f03c2d7e5a1b9c40e6d3").card,
    ).toBeTruthy();

    await user.click(
      within(card.actions()).getByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    expect(
      await screen.findByRole("dialog", {
        name: "Remove nattaya@example.com from GoGoCompare?",
      }),
    ).toBeTruthy();
  });

  it("tells two members with one phone apart by their user ID, on the heading and its action group (review round 1, L1)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const twin = { ...GRANTS.grants[1], user_id: "64a8d27f1b9c03e5d6a7f999" };
    api.getProductAccessGrants.mockResolvedValue({
      grants: [GRANTS.grants[0], GRANTS.grants[1], twin],
    });
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const list = await within(compare).findByRole("list", {
      name: "GoGoCompare list",
    });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => cardParts(item).heading.textContent),
    ).toEqual([
      "Member nattaya@example.com",
      "Member +66812345678, ID 64a8d27f1b9c03e5d6a7f812",
      "Member +66812345678, ID 64a8d27f1b9c03e5d6a7f999",
    ]);
    const card = stackedCard(
      list,
      "Member +66812345678, ID 64a8d27f1b9c03e5d6a7f999",
    );
    expect(
      within(card.actions()).getByRole("button", {
        name: "Remove +66812345678 from GoGoCompare",
      }),
    ).toBeTruthy();
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(
      await within(compare).findByRole("table", { name: "GoGoCompare list" }),
    ).toBeTruthy();
    expect(
      within(compare).queryByRole("list", { name: "GoGoCompare list" }),
    ).toBe(null);
  });
});

describe("Product access error kit (#5710 E5)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function openCompare() {
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    await within(compare).findByRole("table", { name: "GoGoCompare list" });
    return compare;
  }

  async function addSomchai(
    user: ReturnType<typeof userEvent.setup>,
    compare: HTMLElement,
  ) {
    const box = within(compare).getByLabelText("Add a member");
    await user.type(box, "somchai@example.com");
    const add = within(compare).getByRole("button", {
      name: "Add to GoGoCompare",
    });
    await waitFor(() => expect(add).toBeEnabled(), { timeout: 2000 });
    await user.click(add);
    return box;
  }

  async function confirmRemove(
    user: ReturnType<typeof userEvent.setup>,
    compare: HTMLElement,
  ) {
    await user.click(
      await within(compare).findByRole("button", {
        name: "Remove nattaya@example.com from GoGoCompare",
      }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Remove nattaya@example.com from GoGoCompare?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    return dialog;
  }

  it.each([
    [
      403,
      "Product access is closed to you.",
      "Product access is closed to you.",
    ],
    [401, "jwt expired", "Your session ended."],
    [404, "That page is gone", "It was moved or removed."],
    [409, "The access list changed", "Someone changed it since you opened it."],
    [
      422,
      "country must be a code",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "the page read draws a %s with the kit",
    async (status, message, title) => {
      api.getProductAccess.mockRejectedValue(httpFailure(status, message));
      const user = userEvent.setup();
      renderPage();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Could not load product access.");
      expect(alert).toHaveTextContent(title);
      expect(document.activeElement).not.toBe(document.body);
      expect(
        within(alert).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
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
        expect(alert).toHaveTextContent("That page is gone");
        expect(
          kitActions(alert).getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 409) {
        const calls = api.getProductAccess.mock.calls.length;
        api.getProductAccess.mockResolvedValue(view("allowlist"));
        await user.click(
          kitActions(alert).getByRole("button", { name: "Reload" }),
        );
        await waitFor(() =>
          expect(api.getProductAccess.mock.calls.length).toBeGreaterThan(calls),
        );
        expect(
          await screen.findByRole("region", { name: "GoGoCompare" }),
        ).toBeTruthy();
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("country must be a code");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
    },
  );

  it("a 5xx on the page read shows the server's words and the Ref outside the alert", async () => {
    api.getProductAccess.mockRejectedValue(
      httpFailure(500, "Database is busy", { "x-request-id": REF_ID }),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load product access.");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Database is busy");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(document.body.textContent).toContain(`Ref: ${REF_ID}`);
    expect(
      within(alert).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an offline page read says you are offline and is not an alert", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.getProductAccess.mockRejectedValue(new Error("offline"));
    renderPage();
    expect(await screen.findByText("You are offline.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("one read is refused and the other failed > only the refusal, and the page stays down", async () => {
    api.getProductAccess.mockRejectedValue(
      httpFailure(500, "Database is busy", { "x-request-id": REF_ID }),
    );
    api.getAppChrome.mockRejectedValue(
      httpFailure(403, "Countries are closed to you."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load product access.");
    expect(alert).toHaveTextContent("Countries are closed to you.");
    expect(alert).not.toHaveTextContent("Database is busy");
    expect(document.body.textContent).not.toContain(`Ref: ${REF_ID}`);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("region", { name: "GoGoCompare" })).toBeNull();
  });

  it.each([
    [403, "This list is closed to you.", "This list is closed to you."],
    [401, "jwt expired", "Your session ended."],
    [404, "That list is gone", "It was moved or removed."],
    [409, "The member list changed", "Someone changed it since you opened it."],
    [
      422,
      "page must be a number",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "the GoGoCompare list draws a %s with the kit and leaves the page up",
    async (status, message, title) => {
      api.getProductAccessGrants.mockRejectedValue(
        httpFailure(status, message),
      );
      renderPage();
      const compare = await screen.findByRole("region", {
        name: "GoGoCompare",
      });
      expect(within(compare).getByText("Thailand")).toBeTruthy();
      const alert = await within(compare).findByRole("alert");
      expect(alert).toHaveTextContent("Could not load the GoGoCompare list");
      expect(alert).toHaveTextContent(title);
      expect(
        within(alert).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
      expect(within(compare).queryByRole("table")).toBeNull();
      // A failed list is partial: the choice and the countries stay up.
      expect(
        within(compare).getByRole("radiogroup", {
          name: "Who can use GoGoCompare",
        }),
      ).toBeTruthy();
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 401) {
        expect(alert).not.toHaveTextContent("jwt expired");
        expect(
          kitActions(alert).getByRole("link", { name: /Sign in/ }),
        ).toBeTruthy();
      }
      if (status === 404) {
        expect(
          kitActions(alert).getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("page must be a number");
      }
    },
  );

  it("a 5xx on the list shows the Ref in the section, outside the alert", async () => {
    api.getProductAccessGrants.mockRejectedValue(
      httpFailure(500, "Member store is down", {
        "x-request-id": REF_ID,
      }),
    );
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const alert = await within(compare).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Member store is down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(compare.textContent).toContain(`Ref: ${REF_ID}`);
    expect(
      within(alert).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
  });

  it("a 429 on the list keeps the wait in the status that was already there", async () => {
    let rejectList: (error: unknown) => void = () => {};
    api.getProductAccessGrants.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectList = reject;
        }),
    );
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    const box = await within(compare).findByLabelText("Add a member");
    const statuses = within(compare)
      .getAllByRole("status")
      .filter(
        (node) =>
          node.classList.contains("sr-only") && node.textContent?.trim() === "",
      );
    expect(statuses.length).toBeGreaterThan(0);
    box.focus();
    rejectList(httpFailure(429, "Slow down", { "retry-after": "3" }));
    await waitFor(() =>
      expect(
        statuses.some((node) =>
          node.textContent?.includes("Too many requests right now."),
        ),
      ).toBe(true),
    );
    expect(statuses.every((node) => node.isConnected)).toBe(true);
    expect(box).toHaveFocus();
    expect(
      within(compare).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("an offline list says you are offline and leaves the choice up", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.getProductAccessGrants.mockRejectedValue(new Error("Network Error"));
    renderPage();
    const compare = await screen.findByRole("region", { name: "GoGoCompare" });
    expect(await within(compare).findByText("You are offline.")).toBeTruthy();
    expect(within(compare).queryByRole("alert")).toBeNull();
    expect(within(compare).getByRole("radio", { name: "Off" })).toBeTruthy();
  });

  it.each([
    [403, "You cannot add this member.", "You cannot add this member."],
    [401, "jwt expired", "Your session ended."],
    [404, "That member is gone", "It was moved or removed."],
    [409, "Someone else added them", "Someone changed it since you opened it."],
    [
      422,
      "user_id is required",
      "Not done: the server did not accept what was sent.",
    ],
  ] as const)(
    "an Add draws a %s with the kit and keeps the typed member",
    async (status, message, title) => {
      api.addProductAccessGrant.mockRejectedValue(httpFailure(status, message));
      const user = userEvent.setup();
      const compare = await openCompare();
      const box = await addSomchai(user, compare);
      const alert = await within(compare).findByRole("alert");
      expect(alert).toHaveTextContent("Could not add this member.");
      expect(alert).toHaveTextContent(title);
      expect((box as HTMLInputElement).value).toBe("somchai@example.com");
      expect(screen.queryByText("Added to GoGoCompare")).toBeNull();
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 401) {
        expect(alert).toHaveTextContent("Your draft stays on this page.");
        expect(alert).not.toHaveTextContent("jwt expired");
        expect(
          kitActions(alert).getByRole("link", { name: /Sign in/ }),
        ).toBeTruthy();
      }
      if (status === 404) {
        expect(alert).toHaveTextContent("That member is gone");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
        expect(
          kitActions(alert).getByRole("link", { name: "Back to the list" }),
        ).toHaveAttribute("href", LIST_HREF);
      }
      if (status === 409) {
        expect(api.addProductAccessGrant).toHaveBeenCalledTimes(1);
        await user.click(
          kitActions(alert).getByRole("button", { name: "Reload" }),
        );
        await waitFor(() => expect(listReads("compare")).toBeGreaterThan(1));
        expect(api.addProductAccessGrant).toHaveBeenCalledTimes(1);
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("user_id is required");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
    },
  );

  it("a 5xx on Add says it may have been saved, shows the Ref, and sends the same member again", async () => {
    api.addProductAccessGrant.mockRejectedValue(
      httpFailure(500, "Grant store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    const compare = await openCompare();
    await addSomchai(user, compare);
    const alert = await within(compare).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert).toHaveTextContent("Grant store is down");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(compare.textContent).toContain(`Ref: ${REF_ID}`);
    expect(
      within(alert).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() =>
      expect(api.addProductAccessGrant).toHaveBeenCalledTimes(2),
    );
    expect(api.addProductAccessGrant.mock.calls[1]).toEqual(
      api.addProductAccessGrant.mock.calls[0],
    );
  });

  it("a 429 on Add waits and offers no Try again", async () => {
    api.addProductAccessGrant.mockRejectedValue(
      httpFailure(429, "Slow down", { "retry-after": "4" }),
    );
    const user = userEvent.setup();
    const compare = await openCompare();
    await addSomchai(user, compare);
    expect(
      await within(compare).findByText("Too many requests right now."),
    ).toBeTruthy();
    expect(
      within(compare).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an offline Add says you are offline and keeps the typed member", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.addProductAccessGrant.mockRejectedValue(new Error("offline"));
    const user = userEvent.setup();
    const compare = await openCompare();
    const box = await addSomchai(user, compare);
    expect(await within(compare).findByText("You are offline.")).toBeTruthy();
    expect(within(compare).queryByRole("alert")).toBeNull();
    expect((box as HTMLInputElement).value).toBe("somchai@example.com");
  });

  it.each([
    [403, "You cannot remove this member.", "You cannot remove this member."],
    [401, "jwt expired", "Your session ended."],
    [404, "That member is gone", "It was moved or removed."],
    [
      409,
      "Someone else removed them",
      "Someone changed it since you opened it.",
    ],
    [
      422,
      "user_id is required",
      "Not done: the server did not accept what was sent.",
    ],
  ] as const)(
    "a Remove draws a %s with the kit and keeps the question open",
    async (status, message, title) => {
      api.removeProductAccessGrant.mockRejectedValue(
        httpFailure(status, message),
      );
      const user = userEvent.setup();
      const compare = await openCompare();
      const dialog = await confirmRemove(user, compare);
      const alert = await within(dialog).findByRole("alert");
      expect(alert).toHaveTextContent("Could not remove this member.");
      expect(alert).toHaveTextContent(title);
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(within(compare).queryByRole("alert")).toBeNull();
      expect(screen.queryByText("Removed from GoGoCompare")).toBeNull();
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
      if (status === 401) {
        expect(alert).toHaveTextContent("Your draft stays on this page.");
        expect(alert).not.toHaveTextContent("jwt expired");
      }
      if (status === 409) {
        expect(api.removeProductAccessGrant).toHaveBeenCalledTimes(1);
        await user.click(
          kitActions(alert).getByRole("button", { name: "Reload" }),
        );
        await waitFor(() => expect(listReads("compare")).toBeGreaterThan(1));
        expect(api.removeProductAccessGrant).toHaveBeenCalledTimes(1);
        expect(screen.getByRole("dialog")).toBe(dialog);
      }
      if (status === 422) {
        expect(alert).toHaveTextContent("user_id is required");
      }
    },
  );

  it("a 5xx on Remove says it may have been saved and sends the same member again", async () => {
    api.removeProductAccessGrant.mockRejectedValue(
      httpFailure(500, "Grant store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    const compare = await openCompare();
    const dialog = await confirmRemove(user, compare);
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(dialog.textContent).toContain(`Ref: ${REF_ID}`);
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() =>
      expect(api.removeProductAccessGrant).toHaveBeenCalledTimes(2),
    );
    expect(api.removeProductAccessGrant.mock.calls[1]).toEqual(
      api.removeProductAccessGrant.mock.calls[0],
    );
  });

  it("a 429 on Remove waits inside the question", async () => {
    api.removeProductAccessGrant.mockRejectedValue(
      httpFailure(429, "Slow down", { "retry-after": "3" }),
    );
    const user = userEvent.setup();
    const compare = await openCompare();
    const dialog = await confirmRemove(user, compare);
    expect(
      await within(dialog).findByText("Too many requests right now."),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it.each([
    [
      403,
      "You cannot change who can use it.",
      "You cannot change who can use it.",
    ],
    [401, "jwt expired", "Your session ended."],
    [404, "That product is gone", "It was moved or removed."],
    [
      409,
      "Someone else saved the mode",
      "Someone changed it since you opened it.",
    ],
    [
      422,
      "mode is not a mode",
      "Not done: the server did not accept what was sent.",
    ],
  ] as const)(
    "a direct mode save draws a %s with the kit",
    async (status, message, title) => {
      api.updateProductAccessMode.mockRejectedValue(
        httpFailure(status, message),
      );
      const user = userEvent.setup();
      const compare = await openCompare();
      await user.click(within(compare).getByRole("radio", { name: "Off" }));
      const alert = await within(compare).findByRole("alert");
      expect(alert).toHaveTextContent("Could not save who can use it.");
      expect(alert).toHaveTextContent(title);
      expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);
      if (status === 409) {
        await user.click(
          kitActions(alert).getByRole("button", { name: "Reload" }),
        );
        await waitFor(() =>
          expect(api.getProductAccess.mock.calls.length).toBeGreaterThan(1),
        );
        expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);
      }
      if (status === 403) {
        expect(alert).toHaveClass("text-ggc-ink-muted");
        expect(
          kitActions(alert).queryByRole("button", { name: "Try again" }),
        ).toBeNull();
      }
    },
  );

  it("a 5xx on a direct mode save says it may have been saved and does not send a second save until Try again", async () => {
    api.updateProductAccessMode.mockRejectedValue(
      httpFailure(500, "Mode store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    const compare = await openCompare();
    await user.click(within(compare).getByRole("radio", { name: "Off" }));
    const alert = await within(compare).findByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(compare.textContent).toContain(`Ref: ${REF_ID}`);
    expect(api.updateProductAccessMode).toHaveBeenCalledTimes(1);
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledTimes(2),
    );
    expect(api.updateProductAccessMode.mock.calls[1]?.[0]).toBe("compare");
    expect(api.updateProductAccessMode.mock.calls[1]?.[1]).toBe("off");
  });

  it("a 5xx while opening Everyone says it may have been saved inside the question", async () => {
    api.updateProductAccessMode.mockRejectedValue(
      httpFailure(500, "Mode store is down", { "x-request-id": REF_ID }),
    );
    const user = userEvent.setup();
    const compare = await openCompare();
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Open GoGoCompare to everyone?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Open to everyone" }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Could not save who can use it.");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(dialog.textContent).toContain(`Ref: ${REF_ID}`);
    expect(within(compare).queryByRole("alert")).toBeNull();
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it("a failed re-read before the question draws the kit and does not save", async () => {
    const user = userEvent.setup();
    const compare = await openCompare();
    api.getProductAccess.mockRejectedValue(
      httpFailure(403, "You cannot read this again."),
    );
    await user.click(within(compare).getByRole("radio", { name: "Everyone" }));
    const alert = await within(compare).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not read product access again before asking",
    );
    expect(alert).toHaveTextContent("You cannot read this again.");
    expect(alert).toHaveClass("text-ggc-ink-muted");
    expect(
      kitActions(alert).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.updateProductAccessMode).not.toHaveBeenCalled();
  });
});
