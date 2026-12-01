// @vitest-environment happy-dom
/**
 * Withdraw fee coupons redesign (#4238): one render test per drawn state 1A–1F,
 * plus viewer permission and outside-markets refusal.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from "@gogocash/contracts";

const api = vi.hoisted(() => ({
  listFeeCoupons: vi.fn(),
  getFeeCouponsSummary: vi.fn(),
  createFeeCoupon: vi.fn(),
  updateFeeCoupon: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  apiRole: "approver" as string | undefined,
  canMutateGlobal: true,
  countrySet: "all" as "all" | string[],
  denied: new Set<string>(),
}));

vi.mock("./feeCouponApi", () => ({
  listFeeCoupons: api.listFeeCoupons,
  getFeeCouponsSummary: api.getFeeCouponsSummary,
  createFeeCoupon: api.createFeeCoupon,
  updateFeeCoupon: api.updateFeeCoupon,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  // The real hook's shape (hooks/usePermissions.ts): `apiRole` is the role the
  // API signed in with, in either vocabulary; `countrySet` is "all" at head
  // office.
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
    countrySet: perms.countrySet,
    isHq: perms.countrySet === "all",
    apiRole: perms.apiRole,
    role: perms.role,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import FeeCouponEditor from "./FeeCouponEditor";
import FeeCouponsPage from "./FeeCouponsPage";
import type { FeeCoupon } from "./feeCouponApi";
import {
  FIXTURE_BOUNDED_FEE_COUPON,
  FIXTURE_CODE_USED,
  FIXTURE_FEE_COUPONS,
  FIXTURE_SAVE_REFUSED,
  FIXTURE_SUMMARY,
} from "./feeCouponFixtures";
import { emptyFeeCouponForm, isFeeCouponEnded } from "./feeCouponsModel";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <FeeCouponsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.apiRole = "approver";
  perms.canMutateGlobal = true;
  perms.countrySet = "all";
  perms.denied.clear();
  api.listFeeCoupons.mockResolvedValue({
    data: FIXTURE_FEE_COUPONS,
    total: FIXTURE_FEE_COUPONS.length,
    page: 1,
    limit: 100,
  });
  api.getFeeCouponsSummary.mockResolvedValue({ summary: FIXTURE_SUMMARY });
  api.createFeeCoupon.mockResolvedValue(FIXTURE_FEE_COUPONS[0]);
  api.updateFeeCoupon.mockResolvedValue(FIXTURE_FEE_COUPONS[1]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("FeeCouponsPage: drawn states", () => {
  it("1A Withdraw fee coupons", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("12 free withdrawals")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Withdraw fee coupons",
      }),
    ).toBeTruthy();
    expect(screen.getAllByText("Full fee waiver").length).toBeGreaterThan(0);
    expect(screen.getByText("Made by the system")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add a fee coupon" }),
    ).toBeTruthy();
    expect(screen.getAllByText(/740\.00 THB/).length).toBeGreaterThan(0);
  });

  it("1B Add, code already used", async () => {
    const user = userEvent.setup();
    api.createFeeCoupon.mockRejectedValue({
      status: 409,
      data: { statusCode: 409, message: FIXTURE_CODE_USED },
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Add a fee coupon" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Add a fee coupon" }));
    expect(
      screen.getByRole("heading", { name: "Add a fee coupon" }),
    ).toBeTruthy();
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Clash");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(screen.getByText(FIXTURE_CODE_USED)).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  });

  it("1C Saved", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Add a fee coupon" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Add a fee coupon" }));
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Team perk");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(screen.getByText(/Saved Team perk/)).toBeTruthy();
    });
  });

  it("1D None yet", async () => {
    api.listFeeCoupons.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      limit: 100,
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No fee coupons yet")).toBeTruthy();
    });
  });

  it("1E Loading", () => {
    api.listFeeCoupons.mockReturnValue(new Promise(() => {}));
    api.getFeeCouponsSummary.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading withdraw fee coupons")).toBeTruthy();
    expect(screen.getByText("Loading fee coupons")).toBeTruthy();
  });

  it("1F Could not load", async () => {
    api.listFeeCoupons.mockRejectedValue(new Error("Upstream timed out"));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Could not load fee coupons/i)).toBeTruthy();
    });
    expect(screen.getByText(/Upstream timed out/)).toBeTruthy();
  });
});

describe("FeeCouponsPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no Add or Edit", async () => {
    perms.role = "viewer";
    perms.apiRole = "viewer";
    perms.denied.add("coupon:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("12 free withdrawals")).toBeTruthy();
    });
    expect(
      screen.queryByRole("button", { name: "Add a fee coupon" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("outside markets shows the refused words for list and frames", async () => {
    api.listFeeCoupons.mockRejectedValue(
      new Error(ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    );
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(ADMIN_V2_OUT_OF_SCOPE_MESSAGE)).toBeTruthy();
    });
    expect(
      screen.queryByRole("button", { name: "Add a fee coupon" }),
    ).toBeNull();
  });

  it("a refused save shows its words", () => {
    render(
      <FeeCouponEditor
        open
        mode="add"
        form={emptyFeeCouponForm()}
        editingId={null}
        onChange={() => {}}
        onClose={() => {}}
        onSave={() => {}}
        mayManageElevated
        error={FIXTURE_SAVE_REFUSED}
      />,
    );
    expect(screen.getByText(FIXTURE_SAVE_REFUSED)).toBeTruthy();
  });
});

describe("FeeCouponsPage: an edit sends only what changed (#5157)", () => {
  // Every fixture row is a waiver, a fixed amount or has no limit: only a
  // Super Admin may write to it (#5158).
  beforeEach(() => {
    perms.role = "super_admin";
    perms.apiRole = "superadmin";
  });

  function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('[role="row"]') as HTMLElement;
  }

  it("a rename sends exactly { name }, so a coupon saved on UTC days keeps its window", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowOf("Half fee")).getByRole("button", { name: "Edit" }),
    );
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Half fee two");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-percent",
      { name: "Half fee two" },
    ]);
    expect(api.createFeeCoupon).not.toHaveBeenCalled();
    expect(await screen.findByText(/Saved Half fee two/)).toBeTruthy();
  });

  it("changing only Ends sends only end_at, to the last millisecond of that Bangkok day", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowOf("Half fee")).getByRole("button", { name: "Edit" }),
    );
    // Saved on UTC days: 2026-10-01T00:00Z is 07:00 on 1 Oct and
    // 2026-12-31T23:59:59Z is 06:59 on 1 Jan 2027, Bangkok.
    expect(screen.getByLabelText("Starts")).toHaveValue("2026-10-01");
    expect(screen.getByLabelText("Ends")).toHaveValue("2027-01-01");
    fireEvent.change(screen.getByLabelText("Ends"), {
      target: { value: "2026-12-31" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-percent",
      { end_at: "2026-12-31T16:59:59.999Z" },
    ]);
  });

  it("Switch off sends { disabled: true } alone and opens no panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowOf("Half fee")).getByRole("button", { name: "Switch off" }),
    );
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-percent",
      { disabled: true },
    ]);
    expect(api.createFeeCoupon).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("Switch on sends { disabled: false } alone", async () => {
    const user = userEvent.setup();
    api.listFeeCoupons.mockResolvedValue({
      data: [
        {
          ...FIXTURE_FEE_COUPONS[1]!,
          _id: "wfc-off",
          code: "OFF20",
          name: "Paused perk",
          disabled: true,
        },
      ],
      total: 1,
      page: 1,
      limit: 100,
    });
    renderPage();
    await screen.findByText("Paused perk");
    await user.click(
      within(rowOf("Paused perk")).getByRole("button", { name: "Switch on" }),
    );
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-off",
      { disabled: false },
    ]);
  });

  it("a refused switch shows the server's words", async () => {
    const user = userEvent.setup();
    // A Super Admin lowered to Editor after signing in: the API re-reads the
    // role on each call, so it refuses what the page still offers (since
    // #5216 it takes an Admin's switch off of any coupon).
    // The axios interceptor rejects with the response: { status, data }.
    api.updateFeeCoupon.mockRejectedValue({
      status: 403,
      data: {
        statusCode: 403,
        message: "You don't have permission to manage withdraw fee coupons.",
      },
    });
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowOf("Half fee")).getByRole("button", { name: "Switch off" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You don't have permission to manage withdraw fee coupons.",
    );
  });

  it("a viewer gets no Switch off or Switch on", async () => {
    perms.role = "viewer";
    perms.apiRole = "viewer";
    perms.denied.add("coupon:manage");
    renderPage();
    await screen.findByText("Half fee");
    expect(screen.queryByRole("button", { name: "Switch off" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch on" })).toBeNull();
  });
});

// #5158: the page offers a write only to the admins the API takes it from,
// and each write sends exactly what the admin typed.
const ALL_ROWS: FeeCoupon[] = [
  ...FIXTURE_FEE_COUPONS,
  FIXTURE_BOUNDED_FEE_COUPON,
];
// 01:30 on 1 Nov 2026 in Bangkok, while the UTC day is still 31 Oct.
const EARLY_MORNING = new Date("2026-10-31T18:30:00.000Z");
const CODE = /^GGC[A-HJ-NP-Z2-9]{6}$/;
const NO_LIMIT = "No limit on how many times it can be used in total";
const SUPER_ADMIN_RULE =
  "A full waiver, a fixed amount, 100% or no limit needs a Super Admin.";

function signIn(role: string, apiRole: string | undefined) {
  perms.role = role;
  perms.apiRole = apiRole;
}

function listRows(rows: FeeCoupon[]) {
  api.listFeeCoupons.mockResolvedValue({
    data: rows,
    total: rows.length,
    page: 1,
    limit: 100,
  });
}

function rowNamed(name: string): HTMLElement {
  return screen.getByText(name).closest('[role="row"]') as HTMLElement;
}

function takesOffChoices(): (string | null)[] {
  return within(screen.getByLabelText("Takes off"))
    .getAllByRole("option")
    .map((option) => option.textContent);
}

function freezeClock() {
  // Date only: user-event and waitFor keep their real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(EARLY_MORNING);
}

async function pressAdd(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole("button", { name: "Add a fee coupon" }),
  );
}

async function retype(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  value: string,
) {
  await user.clear(screen.getByLabelText(label));
  await user.type(screen.getByLabelText(label), value);
}

describe("FeeCouponsPage: who sees the writes (#5158)", () => {
  // PT1: label, role, API role, Add buttons, Edit buttons, Switch buttons,
  // "Super Admin only" cells, over the 4 fixture rows and the limited row,
  // all switched on. Since #5216 an Admin may switch off every row.
  it.each<[string, string, string | undefined, number, number, number, number]>(
    [
      ["Super Admin", "super_admin", "superadmin", 1, 5, 5, 0],
      ["Super Admin, invited", "super_admin", "super_admin", 1, 5, 5, 0],
      ["Admin", "admin", "approver", 1, 1, 5, 0],
      ["Admin, invited", "admin", "admin", 1, 1, 5, 0],
      ["Editor", "editor", "support", 0, 0, 0, 0],
      ["Editor, invited", "editor", "editor", 0, 0, 0, 0],
      ["Accountant", "accountant", "accountant", 0, 0, 0, 0],
      ["Viewer", "viewer", "viewer", 0, 0, 0, 0],
      [
        "a custom role holding coupon:manage",
        "marketing-lead",
        "marketing-lead",
        0,
        0,
        0,
        0,
      ],
      ["a session with no API role", "viewer", undefined, 0, 0, 0, 0],
    ],
  )(
    "%s",
    async (_label, role, apiRole, adds, edits, switches, superAdminOnly) => {
      signIn(role, apiRole);
      listRows(ALL_ROWS);
      renderPage();
      await screen.findByText("Twenty percent");
      expect(
        screen.queryAllByRole("button", { name: "Add a fee coupon" }),
      ).toHaveLength(adds);
      expect(screen.queryAllByRole("button", { name: "Edit" })).toHaveLength(
        edits,
      );
      expect(
        screen.queryAllByRole("button", { name: /^Switch (off|on)$/ }),
      ).toHaveLength(switches);
      expect(screen.queryAllByText("Super Admin only")).toHaveLength(
        superAdminOnly,
      );
    },
  );

  // PT2
  it("an Admin gets Edit and Switch off on the limited percent row, and Switch off alone on the others (#5216)", async () => {
    listRows(ALL_ROWS);
    renderPage();
    await screen.findByText("Twenty percent");
    const row = rowNamed("Twenty percent");
    expect(within(row).getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(
      within(row).getByRole("button", { name: "Switch off" }),
    ).toBeTruthy();
    const half = rowNamed("Half fee");
    expect(
      within(half).getByRole("button", { name: "Switch off" }),
    ).toBeTruthy();
    expect(within(half).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(half).queryByText("Super Admin only")).toBeNull();
  });

  // PT3
  it("a country team in Thailand sees the list and no write", async () => {
    signIn("super_admin", "superadmin");
    perms.canMutateGlobal = false;
    perms.countrySet = ["TH"];
    listRows(ALL_ROWS);
    renderPage();
    await screen.findByText("Twenty percent");
    expect(
      screen.queryByRole("button", { name: "Add a fee coupon" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Switch (off|on)$/ }),
    ).toBeNull();
  });

  // PT4
  it.each<[string, string[]]>([
    ["a region without Thailand", ["VN", "MY"]],
    ["a region with no markets", []],
  ])("%s gets no Add while the API answers", async (_label, countrySet) => {
    signIn("super_admin", "superadmin");
    perms.countrySet = countrySet;
    // The API refuses these admins the list; until it answers, nothing may
    // offer a write it will refuse.
    api.listFeeCoupons.mockReturnValue(new Promise(() => {}));
    api.getFeeCouponsSummary.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading fee coupons")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add a fee coupon" }),
    ).toBeNull();
  });

  // PT5
  it("a region with Thailand writes", async () => {
    signIn("super_admin", "superadmin");
    perms.countrySet = ["TH", "VN"];
    listRows(ALL_ROWS);
    renderPage();
    await screen.findByText("Twenty percent");
    expect(
      screen.getByRole("button", { name: "Add a fee coupon" }),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(5);
  });
});

describe("FeeCouponsPage: an empty list (#5158 review L3)", () => {
  // A Super Admin may save a waiver; an Admin only a limited percent off.
  const ASK_ANY = "Add a fee coupon to cut or waive the withdrawal fee.";
  const ASK_PERCENT =
    "Add a fee coupon to take a percent off the withdrawal fee.";
  const NONE = "Fee coupons show here once one is added.";
  const WORDS = [ASK_ANY, ASK_PERCENT, NONE];
  // PT19: label, role, API role, may change worldwide settings, markets,
  // Add buttons (the header's and the empty list's), the empty list's words.
  it.each<
    [
      string,
      string,
      string | undefined,
      boolean,
      "all" | string[],
      number,
      string,
    ]
  >([
    ["a Super Admin", "super_admin", "superadmin", true, "all", 2, ASK_ANY],
    [
      "a Super Admin in a region with Thailand",
      "super_admin",
      "super_admin",
      true,
      ["TH", "VN"],
      2,
      ASK_ANY,
    ],
    ["an Admin", "admin", "approver", true, "all", 2, ASK_PERCENT],
    [
      "an Admin in a region with Thailand",
      "admin",
      "admin",
      true,
      ["TH", "VN"],
      2,
      ASK_PERCENT,
    ],
    ["an Editor", "editor", "support", true, "all", 0, NONE],
    ["an Accountant", "accountant", "accountant", true, "all", 0, NONE],
    ["a Viewer", "viewer", "viewer", true, "all", 0, NONE],
    [
      "a custom role holding coupon:manage",
      "marketing-lead",
      "marketing-lead",
      true,
      "all",
      0,
      NONE,
    ],
    ["a session with no API role", "viewer", undefined, true, "all", 0, NONE],
    [
      "a Super Admin on a country team in Thailand",
      "super_admin",
      "superadmin",
      false,
      ["TH"],
      0,
      NONE,
    ],
  ])(
    "%s",
    async (_label, role, apiRole, canMutateGlobal, countrySet, adds, words) => {
      signIn(role, apiRole);
      perms.canMutateGlobal = canMutateGlobal;
      perms.countrySet = countrySet;
      listRows([]);
      renderPage();
      await screen.findByText("No fee coupons yet");
      expect(
        screen.queryAllByRole("button", { name: "Add a fee coupon" }),
      ).toHaveLength(adds);
      expect(screen.getByText(words)).toBeTruthy();
      for (const other of WORDS.filter((each) => each !== words)) {
        expect(screen.queryByText(other)).toBeNull();
      }
      expect(
        screen.queryByRole("button", { name: "Clear filters" }),
      ).toBeNull();
    },
  );
});

describe("FeeCouponsPage: a search that finds nothing", () => {
  // PT20: label, role, API role, Add buttons (the header's only).
  it.each<[string, string, string, number]>([
    ["a Super Admin", "super_admin", "superadmin", 1],
    ["an Admin", "admin", "approver", 1],
    ["a Viewer", "viewer", "viewer", 0],
  ])(
    "%s reads that nothing matches, not that none exist, and Clear filters lists them again",
    async (_label, role, apiRole, adds) => {
      signIn(role, apiRole);
      // The server searches code and name; "zzz" matches neither.
      api.listFeeCoupons.mockImplementation(
        async ({ search }: { search?: string }) => {
          const rows = search ? [] : ALL_ROWS;
          return { data: rows, total: rows.length, page: 1, limit: 100 };
        },
      );
      const user = userEvent.setup();
      renderPage();
      await screen.findByText("Twenty percent");
      const box = screen.getByRole("searchbox", { name: "Find a coupon" });
      await user.type(box, "  zzz ");
      await screen.findByText("No fee coupon matches");
      expect(
        screen.getByText('Nothing for "zzz" in name or code.'),
      ).toBeTruthy();
      expect(api.listFeeCoupons).toHaveBeenLastCalledWith({
        search: "  zzz ",
        page: 1,
        limit: 100,
      });
      expect(screen.queryByText("No fee coupons yet")).toBeNull();
      expect(
        screen.queryByText("Fee coupons show here once one is added."),
      ).toBeNull();
      expect(screen.queryByText(/^Add a fee coupon to/)).toBeNull();
      expect(
        screen.queryAllByRole("button", { name: "Add a fee coupon" }),
      ).toHaveLength(adds);

      await user.click(screen.getByRole("button", { name: "Clear filters" }));
      await screen.findByText("Twenty percent");
      expect(box).toHaveValue("");
      expect(screen.queryByText("No fee coupon matches")).toBeNull();
      // The button goes away once pressed: focus waits in the search box.
      expect(document.activeElement).toBe(box);
    },
  );
});

describe("FeeCouponsPage: Clear filters lets go of the frame too (#5812 review r2, M1)", () => {
  it("a search that finds nothing under a pressed frame > Clear filters empties the search, lets go of the frame and lists every coupon", async () => {
    // "Twenty percent" ends on 30 Nov 2026 in Bangkok: pin a day it is live.
    freezeClock();
    api.listFeeCoupons.mockImplementation(
      async ({ search }: { search?: string }) => {
        const rows = search ? [] : ALL_ROWS;
        return { data: rows, total: rows.length, page: 1, limit: 100 };
      },
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Twenty percent");
    const ended = screen.getByRole("button", { name: /^Ended/ });
    await user.click(ended);
    expect(ended.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("Twenty percent")).toBeNull();
    expect(screen.getByText("Ten baht off")).toBeTruthy();
    await user.type(
      screen.getByRole("searchbox", { name: "Find a coupon" }),
      "zzz",
    );
    await screen.findByText("No fee coupon matches");
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await screen.findByText("Twenty percent");
    expect(
      screen
        .getByRole("button", { name: /^Ended/ })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    expect(screen.getByText("Half fee")).toBeTruthy();
    expect(screen.getByText("Ten baht off")).toBeTruthy();
  });
});

describe("FeeCouponsPage: a frame that matches nothing (#5812 review r3, L4)", () => {
  it("says nothing matches with Clear filters, never a header-only table, and Clear filters lets go of the frame", async () => {
    // Which rows have ended depends on the day: pin it, so the rows stay put.
    freezeClock();
    const notEnded = ALL_ROWS.filter((row) => !isFeeCouponEnded(row));
    expect(notEnded.length).toBeGreaterThan(0);
    listRows(notEnded);
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Fee coupons" });
    const ended = screen.getByRole("button", { name: /^Ended/ });
    await user.click(ended);
    expect(ended.getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByText("No fee coupon matches")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Fee coupons" })).toBeNull();
    expect(screen.queryByText("No fee coupons yet")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(
      await screen.findByRole("table", { name: "Fee coupons" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: /^Ended/ })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("FeeCouponsPage: what Add sends (#5158)", () => {
  // PT6
  it("an Admin's Add opens as a percent off with a total uses limit", async () => {
    const user = userEvent.setup();
    renderPage();
    await pressAdd(user);
    expect(takesOffChoices()).toEqual(["% off the fee"]);
    expect(screen.getByLabelText("Takes off")).toHaveValue("percent");
    expect(screen.getByLabelText("Percent")).toHaveValue("10");
    expect(screen.getByLabelText("Total uses")).toHaveValue("100");
    expect(screen.queryByLabelText(NO_LIMIT)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "12 free withdrawals" }),
    ).toBeNull();
    expect(screen.getByText(SUPER_ADMIN_RULE)).toBeTruthy();
  });

  // PT7
  it("an Admin's Add sends the typed percent, total uses and uses per member, on Bangkok days", async () => {
    freezeClock();
    const user = userEvent.setup();
    renderPage();
    await pressAdd(user);
    const code = (screen.getByLabelText("Code") as HTMLInputElement).value;
    expect(code).toMatch(CODE);
    await user.type(screen.getByLabelText("Name"), "Team perk");
    await retype(user, "Percent", "50");
    await retype(user, "Total uses", "250");
    await retype(user, "Uses per member", "2");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(api.createFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.createFeeCoupon.mock.calls[0]).toStrictEqual([
      {
        name: "Team perk",
        discount_mode: "percent",
        discount_value: 50,
        currency: "THB",
        start_at: "2026-10-31T17:00:00.000Z",
        end_at: "2026-12-01T16:59:59.999Z",
        unlimited_quantity: false,
        quantity: 250,
        usage_per_user: 2,
        disabled: false,
        applies_to: ["bank_transfer"],
        code,
      },
    ]);
    expect(api.updateFeeCoupon).not.toHaveBeenCalled();
  });

  // PT8
  it("an Admin cannot add 100% or more", async () => {
    const user = userEvent.setup();
    renderPage();
    await pressAdd(user);
    await user.type(screen.getByLabelText("Name"), "Big cut");
    await retype(user, "Percent", "100");
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    await retype(user, "Percent", "99.5");
    expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
  });

  // PT9
  it("a Super Admin's Add offers every kind and sends the typed amount with no limit", async () => {
    freezeClock();
    signIn("super_admin", "superadmin");
    const user = userEvent.setup();
    renderPage();
    await pressAdd(user);
    expect(takesOffChoices()).toEqual([
      "Full fee waiver",
      "% off the fee",
      "THB off the fee",
    ]);
    expect(screen.getByLabelText(NO_LIMIT)).toBeChecked();
    expect(screen.queryByText(SUPER_ADMIN_RULE)).toBeNull();
    const code = (screen.getByLabelText("Code") as HTMLInputElement).value;
    expect(code).toMatch(CODE);
    await user.type(screen.getByLabelText("Name"), "Team perk");
    await retype(user, "Amount", "25");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(api.createFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.createFeeCoupon.mock.calls[0]).toStrictEqual([
      {
        name: "Team perk",
        discount_mode: "fixed",
        discount_value: 25,
        currency: "THB",
        start_at: "2026-10-31T17:00:00.000Z",
        end_at: "2026-12-01T16:59:59.999Z",
        unlimited_quantity: true,
        quantity: undefined,
        usage_per_user: 1,
        disabled: false,
        applies_to: ["bank_transfer"],
        code,
      },
    ]);
  });

  // PT10
  it("a Super Admin's 12 free withdrawals sends a waiver for 12 uses a member, for 365 Bangkok days", async () => {
    freezeClock();
    signIn("super_admin", "superadmin");
    const user = userEvent.setup();
    renderPage();
    await pressAdd(user);
    await user.click(
      screen.getByRole("button", { name: "12 free withdrawals" }),
    );
    const code = (screen.getByLabelText("Code") as HTMLInputElement).value;
    expect(code).toMatch(CODE);
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(api.createFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.createFeeCoupon.mock.calls[0]).toStrictEqual([
      {
        name: "12 free withdrawals",
        discount_mode: "waive",
        discount_value: 0,
        currency: "THB",
        start_at: "2026-10-31T17:00:00.000Z",
        end_at: "2027-11-01T16:59:59.999Z",
        unlimited_quantity: true,
        quantity: undefined,
        usage_per_user: 12,
        disabled: false,
        applies_to: ["bank_transfer"],
        code,
      },
    ]);
  });

  // PT11
  it("a refused Add shows the API's words", async () => {
    const user = userEvent.setup();
    // An Admin lowered to Editor after signing in: the API re-reads the role.
    api.createFeeCoupon.mockRejectedValue({
      status: 403,
      data: {
        statusCode: 403,
        message: "You don't have permission to manage withdraw fee coupons.",
      },
    });
    renderPage();
    await pressAdd(user);
    await user.type(screen.getByLabelText("Name"), "Team perk");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You don't have permission to manage withdraw fee coupons.",
    );
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  });
});

describe("FeeCouponsPage: what an edit sends (#5158)", () => {
  // PT12
  it("an Admin's edit of the limited percent row sends only the changed percent and total", async () => {
    const user = userEvent.setup();
    listRows(ALL_ROWS);
    renderPage();
    await screen.findByText("Twenty percent");
    await user.click(
      within(rowNamed("Twenty percent")).getByRole("button", { name: "Edit" }),
    );
    expect(takesOffChoices()).toEqual(["% off the fee"]);
    expect(screen.queryByLabelText(NO_LIMIT)).toBeNull();
    await retype(user, "Percent", "30");
    await retype(user, "Total uses", "80");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-bounded",
      { discount_value: 30, quantity: 80 },
    ]);
  });

  // PT13
  it("a Super Admin unticking On sends { disabled: true } alone", async () => {
    signIn("super_admin", "superadmin");
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowNamed("Half fee")).getByRole("button", { name: "Edit" }),
    );
    await user.click(screen.getByLabelText("On"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-percent",
      { disabled: true },
    ]);
  });

  // PT14
  it("Save with nothing changed closes the panel and sends nothing", async () => {
    signIn("super_admin", "superadmin");
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowNamed("Half fee")).getByRole("button", { name: "Edit" }),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    });
    expect(api.updateFeeCoupon).not.toHaveBeenCalled();
    expect(screen.queryByText(/Saved/)).toBeNull();
  });

  // PT15
  it("a Super Admin editing a USD coupon sees the fixed amount in USD", async () => {
    signIn("super_admin", "superadmin");
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Made by the system");
    await user.click(
      within(rowNamed("Made by the system")).getByRole("button", {
        name: "Edit",
      }),
    );
    expect(takesOffChoices()).toEqual([
      "Full fee waiver",
      "% off the fee",
      "USD off the fee",
    ]);
  });
});

// #5216: an Admin may switch off any coupon; switching on and editing keep
// the Super Admin rule.
const PAUSED_WAIVER: FeeCoupon = {
  ...FIXTURE_FEE_COUPONS[0]!,
  _id: "wfc-paused",
  code: "PAUSED12",
  name: "Paused waiver",
  disabled: true,
};

describe("FeeCouponsPage: an Admin switches off any coupon (#5216)", () => {
  // PT16
  it("an Admin's Switch off on a waiver sends exactly { disabled: true } and opens no panel", async () => {
    const user = userEvent.setup();
    listRows(ALL_ROWS);
    renderPage();
    await screen.findByText("Twenty percent");
    await user.click(
      within(rowNamed("12 free withdrawals")).getByRole("button", {
        name: "Switch off",
      }),
    );
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls).toStrictEqual([
      ["wfc-team-12", { disabled: true }],
    ]);
    expect(api.createFeeCoupon).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  // PT17
  it("an Admin sees Super Admin only on such a coupon that is off: no Switch on, no Edit", async () => {
    listRows([PAUSED_WAIVER, FIXTURE_BOUNDED_FEE_COUPON]);
    renderPage();
    await screen.findByText("Paused waiver");
    const row = rowNamed("Paused waiver");
    expect(within(row).getByText("Super Admin only")).toBeTruthy();
    expect(
      within(row).queryByRole("button", { name: /^(Edit|Switch (off|on))$/ }),
    ).toBeNull();
  });

  // PT18
  it("a Super Admin keeps Edit and Switch on for such a coupon that is off", async () => {
    signIn("super_admin", "superadmin");
    listRows([PAUSED_WAIVER, FIXTURE_BOUNDED_FEE_COUPON]);
    renderPage();
    await screen.findByText("Paused waiver");
    const row = rowNamed("Paused waiver");
    expect(within(row).getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Switch on" })).toBeTruthy();
    expect(within(row).queryByText("Super Admin only")).toBeNull();
  });
});

describe("FeeCouponsPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each fee coupon as an h2 card with what it takes off, usage, window, status and its actions", async () => {
    // Half fee ends on 31 Dec 2026 (UTC): pin a day it reads Live.
    freezeClock();
    renderPage();
    await screen.findByRole("list", { name: "Fee coupons" });
    const cards = expectCards("Fee coupons", /./, 2);
    const text = cards.map((card) => card.textContent ?? "");
    expect(text.some((t) => t.includes("12 free withdrawals"))).toBe(true);
    expect(text.some((t) => t.includes("Made by the system"))).toBe(true);
    // THB waived is a card fact too, and fills in when the summary lands.
    await waitFor(() => {
      expect(
        cards.some((card) =>
          /THB waived\s*\d[\d,]*\.\d\d THB/.test(card.textContent ?? ""),
        ),
      ).toBe(true);
    });
    // The same row actions as the table, on the coupon an approver may switch.
    const half = cards.find((card) =>
      within(card).queryByRole("heading", { name: "Half fee" }),
    ) as HTMLElement;
    expectCardParts(half, {
      status: "Live",
      facts: ["Takes off", "Used", "THB waived", "Window"],
      folded: ["Coupon", "Per member"],
      action: "Switch off",
    });
  });

  it("given two coupons made by the system > then each card adds its code, so their Switch off groups differ", async () => {
    const system = FIXTURE_FEE_COUPONS.find((row) => row.name === "")!;
    api.listFeeCoupons.mockResolvedValue({
      data: [system, { ...system, _id: "wfc-system-2", code: "SYS002" }],
      total: 2,
      page: 1,
      limit: 100,
    });
    renderPage();
    await screen.findByRole("list", { name: "Fee coupons" });
    const cards = expectCards("Fee coupons", "Made by the system, SYS001", 2);
    expect(within(cards[1]).getByRole("heading").textContent).toBe(
      "Made by the system, SYS002",
    );
    expectCardParts(cards[1], { action: "Switch off" });
  });
});

describe("FeeCouponsPage: Show on page 1 (#5707)", () => {
  it("draws the rows the chosen size says, without pressing Next first", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      ...FIXTURE_FEE_COUPONS[0],
      _id: `wfc${String(i).padStart(4, "0")}`,
      code: `FEE${String(i).padStart(2, "0")}`,
      name: `Fee coupon ${String(i).padStart(2, "0")}`,
    }));
    api.listFeeCoupons.mockResolvedValue({
      data: many,
      total: many.length,
      page: 1,
      limit: 100,
    });
    renderPage();
    const table = await screen.findByRole("table", { name: "Fee coupons" });
    await within(table).findByText("Fee coupon 00");
    const bodyRows = () => within(table).getAllByRole("row").length - 1;
    const nav = pagerNav();
    expect(bodyRows()).toBe(25);
    chooseShow(nav, 10);
    expect(pagerRange(nav)).toBe("Showing 1 to 10 of 60 results");
    expect(bodyRows()).toBe(10);
    chooseShow(nav, 50);
    expect(pagerRange(nav)).toBe("Showing 1 to 50 of 60 results");
    expect(bodyRows()).toBe(50);
  });
});
