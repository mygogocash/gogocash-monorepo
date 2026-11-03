// @vitest-environment happy-dom
/**
 * Markets (tab 71, #4263), board 1B: a country opened, its tabs, the same
 * switches and questions as the list, and the load error that never reads
 * as closed.
 */
import React from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import { formatDateTimeLine } from "../format";
import type { MarketsOverview } from "./marketsApi";

const api = vi.hoisted(() => ({
  loadMarketsOverview: vi.fn(),
  loadMarketsSummary: vi.fn(),
  setMarketSwitch: vi.fn(),
  addCountry: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string,
  ready: true,
  /** undefined is every country (HQ); a list limits the admin. */
  countrySet: undefined as string[] | undefined,
}));
const nav = vi.hoisted(() => ({ search: "" }));

vi.mock("./marketsApi", () => ({
  MARKETS_OVERVIEW_KEY: ["admin", "markets", "overview"],
  MARKETS_SUMMARY_KEY: ["admin", "markets", "summary"],
  ...api,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: perms.apiRole,
    countrySet: perms.countrySet,
    ready: perms.ready,
  }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

// The classic editors under the other tabs load their own data; here they
// only need to show that the tab hands them the country, and a control each,
// so a test can see whether the tab lets this admin change anything.
vi.mock("@/components/market/AppMenuPanel", () => ({
  default: ({ lockedMarket }: { lockedMarket: string }) => (
    <div>
      <p>{`App menu editor for ${lockedMarket}`}</p>
      <button type="button">Save app menu</button>
    </div>
  ),
}));
vi.mock("@/components/market/HomeLayoutPanel", () => ({
  default: ({ market }: { market: string }) => (
    <div>
      <p>{`Home layout editor for ${market}`}</p>
      <button type="button">Save home layout</button>
    </div>
  ),
}));
vi.mock(
  "@/components/auth-provider-config/AuthProviderAvailabilityMatrix",
  () => ({
    default: ({ market }: { market: string }) => (
      <div>
        <p>{`Sign-in editor for ${market}`}</p>
        <button type="button">Save sign-in options</button>
      </div>
    ),
  }),
);
vi.mock("@/components/market/MarketCmsOccupancy", () => ({
  default: ({ market }: { market: string }) => <p>{`Artwork for ${market}`}</p>,
}));
vi.mock("@/components/market/MarketSupplyPanel", () => ({
  default: ({ market }: { market: string }) => (
    <div>
      <p>{`Brands editor for ${market}`}</p>
      <button type="button">Add a brand</button>
    </div>
  ),
}));

import MarketCountryPage from "./MarketCountryPage";

function overview(): MarketsOverview {
  return {
    countries: [
      {
        iso2: "TH",
        name: "Thailand",
        timezone: "Asia/Bangkok",
        locale_ids: ["en", "th"],
        payout_rails: ["bank", "promptpay", "crypto"],
        fee_lane: "THB",
      },
      {
        iso2: "VN",
        name: "Vietnam",
        timezone: "Asia/Ho_Chi_Minh",
        locale_ids: ["en", "vi"],
        payout_rails: ["crypto"],
        fee_lane: "USD",
      },
    ],
    view: {
      availability: {
        TH: { launched: true, withdrawalsEnabled: true },
        VN: { launched: true, withdrawalsEnabled: false },
      },
      recorded: [
        {
          market: "VN",
          launched: true,
          withdrawals_enabled: false,
          hold_reason: "Fee rule review",
          updated_at: "2026-10-27T03:15:00.000Z",
          // The server writes the admin's id (the JWT sub), not a name.
          updated_by: "6710c2a9e4b0f1a2b3c4d5e6",
        },
      ],
      readiness: [
        { market: "TH", feeRule: "not-required", legalVariants: 0 },
        { market: "VN", feeRule: "ready", legalVariants: 2 },
      ],
    },
    chrome: {
      chrome: { VN: { bottom_nav_4: "favorites", mobile: { density: 5 } } },
      recorded: [],
    } as unknown as MarketsOverview["chrome"],
  };
}

function renderPage(market = "VN", client = makeTestQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MarketCountryPage market={market} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.ready = true;
  perms.countrySet = undefined;
  nav.search = "";
  api.loadMarketsOverview.mockReset().mockResolvedValue(overview());
  api.loadMarketsSummary.mockReset().mockResolvedValue({
    summary: {
      counts: {},
      totals: {},
      items: {
        VN: {
          counts: { members: 1203, signups_7d: 31, withdrawals_in_review: 2 },
        },
      },
      asOf: "2026-11-02T03:00:00.000Z",
    },
  });
  api.setMarketSwitch.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("MarketCountryPage (1B)", () => {
  it("1B A country opened > five tabs, Sign-up and payouts first, with its switches and last change", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { level: 1, name: /Vietnam$/ }),
    ).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "Vietnam views" });
    const links = within(tabs).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Sign-up and payouts",
      "App menu",
      "Home layout",
      "Sign-in options",
      "Brands and shops",
    ]);
    expect(links[0].getAttribute("aria-current")).toBe("page");
    expect(links[0].getAttribute("href")).toBe("/markets/VN");
    expect(links[1].getAttribute("href")).toBe("/markets/VN?tab=app-menu");
    expect(
      screen.getByRole("link", { name: "All markets" }).getAttribute("href"),
    ).toBe("/markets");

    const signups = await screen.findByRole("switch", {
      name: "New sign-ups in Vietnam",
    });
    expect(signups.getAttribute("aria-checked")).toBe("true");
    expect(
      screen
        .getByRole("switch", { name: "Withdrawals in Vietnam" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByText("Own rule")).toBeTruthy();
    expect(screen.getByText("2 own documents")).toBeTruthy();
    expect(screen.getByText("5 tabs · Favorites")).toBeTruthy();
    expect(screen.getByText("Asia/Ho_Chi_Minh")).toBeTruthy();
    // The board's Languages line, from the languages the server keeps.
    expect(valueOf("Languages").textContent).toBe("Vietnamese, English");
    // When the country was set, from the server's record, not the time now.
    expect(
      screen.getByText(formatDateTimeLine("2026-10-27T03:15:00.000Z")),
    ).toBeTruthy();
    // Who set it is the admin id: mono, with Copy.
    const by = screen.getByText("6710c2a9e4b0f1a2b3c4d5e6");
    expect(by.className).toContain("font-ggc-mono");
    expect(
      screen.getByRole("button", {
        name: "Copy admin ID 6710c2a9e4b0f1a2b3c4d5e6",
      }),
    ).toBeTruthy();
    expect(screen.getByText("Fee rule review")).toBeTruthy();
  });

  it("1B > closing sign-ups from the country page asks the same question with the counts", async () => {
    const user = userEvent.setup();
    api.setMarketSwitch.mockResolvedValue(overview().view);
    renderPage();

    await user.click(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Close new sign-ups in Vietnam?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain("1,203 members can sign in there"),
    );
    await user.type(
      within(dialog).getByLabelText("Why are new sign-ups closing?"),
      "Paused launch",
    );
    await user.click(
      within(dialog).getByRole("button", {
        name: "Close sign-ups",
      }),
    );
    await waitFor(() =>
      expect(api.setMarketSwitch).toHaveBeenCalledWith({
        market: "VN",
        launched: false,
        holdReason: "Paused launch",
      }),
    );
  });

  it("1B > the home country has no sign-ups switch; it is always open", async () => {
    renderPage("TH");
    expect(await screen.findByText("Home country, always open")).toBeTruthy();
    expect(
      screen.queryByRole("switch", { name: "New sign-ups in Thailand" }),
    ).toBeNull();
    expect(
      screen.getByRole("switch", { name: "Withdrawals in Thailand" }),
    ).toBeTruthy();
  });

  it.each([
    ["app-menu", "App menu", ["App menu editor for VN"]],
    ["home-layout", "Home layout", ["Home layout editor for VN"]],
    ["sign-in", "Sign-in options", ["Sign-in editor for VN"]],
    ["brands", "Brands and shops", ["Artwork for VN", "Brands editor for VN"]],
  ])(
    "1B ?tab=%s > %s keeps today's editors for the country",
    async (tab, label, texts) => {
      nav.search = `tab=${tab}`;
      renderPage();
      for (const text of texts) {
        expect(await screen.findByText(text)).toBeTruthy();
      }
      const current = within(
        screen.getByRole("navigation", { name: /views$/ }),
      ).getByRole("link", { name: label });
      expect(current.getAttribute("aria-current")).toBe("page");
      expect(screen.queryByRole("switch")).toBeNull();
    },
  );

  it("1F on the country page > no switch, nothing reads as closed, and Try again reads again", async () => {
    const user = userEvent.setup();
    api.loadMarketsOverview.mockRejectedValueOnce({
      status: 503,
      data: { message: "Service unavailable" },
    });
    renderPage();

    expect(await screen.findByText("Could not load Vietnam")).toBeTruthy();
    expect(screen.getByText("Service unavailable")).toBeTruthy();
    // The board's note (review round 6, B34).
    expect(
      screen.getByText(
        "The switches stay hidden until Vietnam loads, so it never looks closed by mistake.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("Closed")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    ).toBeTruthy();
  });

  it("a code that is not in the country list says so, with the way back", async () => {
    renderPage("ZZ");
    expect(
      await screen.findByText("ZZ is not in the country list"),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it.each(["viewer", "admin", "approver"])(
    "a %s sees the country in words with no switch",
    async (apiRole) => {
      perms.apiRole = apiRole;
      renderPage();
      expect(
        await screen.findByText(
          "Read only. Changing markets needs a Super Admin.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("switch")).toBeNull();
      expect(screen.getByText("Paused")).toBeTruthy();
    },
  );

  it("a Super Admin limited to Vietnam gets no switch on Thailand, and says why", async () => {
    perms.countrySet = ["VN"];
    renderPage("TH");
    expect(
      await screen.findByText(
        "Read only. Your access does not cover Thailand.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText("Running")).toBeTruthy();
  });

  it("a Super Admin limited to Vietnam keeps Vietnam's switches", async () => {
    perms.countrySet = ["VN"];
    renderPage("VN");
    expect(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    ).toBeTruthy();
    expect(screen.queryByText(/^Read only\./)).toBeNull();
  });

  it("a Super Admin whose role reads super_admin (the mock sign-in) gets the switches", async () => {
    perms.apiRole = "super_admin";
    renderPage();
    expect(
      await screen.findByRole("switch", { name: "New sign-ups in Vietnam" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("Read only. Changing markets needs a Super Admin."),
    ).toBeNull();
  });
});

/** The value beside a label in the country's facts. */
function valueOf(label: string): HTMLElement {
  const value = screen.getByText(label, { selector: "dt" }).nextElementSibling;
  if (!(value instanceof HTMLElement)) throw new Error(`no value for ${label}`);
  return value;
}

/** A promise the test settles by hand, to hold a read in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const CLASSIC_TABS = [
  ["app-menu", "Save app menu"],
  ["home-layout", "Save home layout"],
  ["sign-in", "Save sign-in options"],
  ["brands", "Add a brand"],
] as const;

describe("MarketCountryPage review round 3 cases", () => {
  it("a return visit reads the switches again over the app's 2 minute cache, and draws none from the cache meanwhile", async () => {
    const shared = makeQueryClient();
    const first = renderPage("VN", shared);
    expect(
      (
        await screen.findByRole("switch", { name: "Withdrawals in Vietnam" })
      ).getAttribute("aria-checked"),
    ).toBe("false");
    first.unmount();

    // Another Super Admin resumes Vietnam's withdrawals while this one is away.
    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValue(reread.promise);
    renderPage("VN", shared);
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(2),
    );
    expect(screen.queryByRole("switch")).toBeNull();

    const resumed = overview();
    resumed.view.availability.VN = { launched: true, withdrawalsEnabled: true };
    await act(async () => {
      reread.resolve(resumed);
    });
    expect(
      (
        await screen.findByRole("switch", { name: "Withdrawals in Vietnam" })
      ).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("draws no switch until the admin's permissions are known", async () => {
    perms.ready = false;
    renderPage();
    await waitFor(() =>
      expect(api.loadMarketsOverview).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getAllByText("Loading the country").length).toBeGreaterThan(
      0,
    );
  });

  it.each(CLASSIC_TABS)(
    "?tab=%s > a Super Admin limited to Vietnam cannot change Thailand's settings, and is told why",
    async (tab, control) => {
      perms.countrySet = ["VN"];
      nav.search = `tab=${tab}`;
      renderPage("TH");
      expect(
        await screen.findByText(
          "Read only. Only head office changes these settings.",
        ),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: control })).toBeDisabled();
    },
  );

  it.each(CLASSIC_TABS)(
    "?tab=%s > these settings are head office only, so a Super Admin limited to Vietnam cannot change Vietnam's either",
    async (tab, control) => {
      perms.countrySet = ["VN"];
      nav.search = `tab=${tab}`;
      renderPage("VN");
      expect(
        await screen.findByText(
          "Read only. Only head office changes these settings.",
        ),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: control })).toBeDisabled();
    },
  );

  it.each(CLASSIC_TABS)(
    "?tab=%s > a head office admin keeps the editor as it is today",
    async (tab, control) => {
      nav.search = `tab=${tab}`;
      renderPage("TH");
      expect(
        await screen.findByRole("button", { name: control }),
      ).not.toBeDisabled();
      expect(screen.queryByText(/^Read only\./)).toBeNull();
    },
  );

  it.each(CLASSIC_TABS)(
    "?tab=%s > no editor is drawn until the admin's permissions are known",
    async (tab, control) => {
      perms.ready = false;
      nav.search = `tab=${tab}`;
      renderPage("TH");
      expect(
        (await screen.findAllByText("Loading the country")).length,
      ).toBeGreaterThan(0);
      expect(screen.queryByRole("button", { name: control })).toBeNull();
    },
  );
});

describe("MarketCountryPage review round 4 cases", () => {
  it("with the page left open, a question reads the state again and is worded from that read", async () => {
    const user = userEvent.setup();
    renderPage("VN", makeQueryClient());
    const toggle = await screen.findByRole("switch", {
      name: "Withdrawals in Vietnam",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    // Another Super Admin closes Vietnam; this page stays open.
    const closed = overview();
    closed.view.availability.VN = {
      launched: false,
      withdrawalsEnabled: false,
    };
    api.loadMarketsOverview.mockResolvedValue(closed);
    await user.click(toggle);
    const dialog = await screen.findByRole("dialog", {
      name: "Resume withdrawals in Vietnam?",
    });
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Withdrawals stay off until new sign-ups open in Vietnam: a closed country pays nothing out.",
      ),
    );
    expect(dialog.textContent).not.toContain("again from now on");
    expect(api.loadMarketsOverview).toHaveBeenCalledTimes(2);
    expect(
      screen
        .getByRole("switch", { name: "New sign-ups in Vietnam" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });
});

describe("MarketCountryPage review round 5 cases", () => {
  it("1B > a country never set says the default state applies", async () => {
    renderPage("TH");
    expect(
      await screen.findByText("Never set: the default state applies"),
    ).toBeTruthy();
  });

  it("1B > the home country's subtitle says so, between its code and time zone", async () => {
    renderPage("TH");
    expect(
      await screen.findByText("TH · Home country · Asia/Bangkok"),
    ).toBeTruthy();
  });

  it("1B > a question opens only once its read answers, with what it does as its description", async () => {
    const user = userEvent.setup();
    renderPage();
    const toggle = await screen.findByRole("switch", {
      name: "Withdrawals in Vietnam",
    });

    const reread = deferred<MarketsOverview>();
    api.loadMarketsOverview.mockReturnValueOnce(reread.promise);
    await user.click(toggle);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen
        .getByText("Checking the current state of Vietnam…")
        .getAttribute("role"),
    ).toBe("status");

    await act(async () => {
      reread.resolve(overview());
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Resume withdrawals in Vietnam?",
    });
    expect(dialog).toHaveAccessibleDescription(
      "Members in Vietnam can ask for a withdrawal again from now on.",
    );
    expect(dialog.contains(document.activeElement)).toBe(true);
  });
});

describe("MarketCountryPage follow-up cases (option A)", () => {
  it.each(["Money", "Terms of use"])(
    "1B > %s has no server yet, so it is greyed and waits on the server, never made up",
    async (label) => {
      renderPage("TH");
      await screen.findByRole("switch", { name: "Withdrawals in Thailand" });
      const value = valueOf(label);
      expect(within(value).getByText("Waiting on the server")).toBeTruthy();
      // The drawn part is greyed and out of reach, as the kit draws it.
      expect(value.querySelector("[inert]")).not.toBeNull();
      expect(value.textContent).not.toMatch(/THB|baht|Version/);
    },
  );

  it("1B > the board's lines sit with the country's set-up: languages the server keeps, the home country's own first", async () => {
    renderPage("TH");
    await screen.findByRole("switch", { name: "Withdrawals in Thailand" });
    expect(valueOf("Languages").textContent).toBe("Thai, English");
    expect(valueOf("Time zone").textContent).toBe("Asia/Bangkok");
    expect(valueOf("Legal documents").textContent).toBe("Shared documents");
  });

  it("1B > languages the server did not send wait on the server", async () => {
    const data = overview();
    const { locale_ids: _dropped, ...vietnam } = data.countries[1];
    data.countries[1] = vietnam as (typeof data.countries)[number];
    api.loadMarketsOverview.mockResolvedValue(data);
    renderPage("VN");
    await screen.findByRole("switch", { name: "Withdrawals in Vietnam" });
    expect(
      within(valueOf("Languages")).getByText("Waiting on the server"),
    ).toBeTruthy();
  });

  it.each(CLASSIC_TABS)(
    "?tab=%s > a viewer at head office reads these settings, read only",
    async (tab, control) => {
      perms.apiRole = "viewer";
      nav.search = `tab=${tab}`;
      renderPage("VN");
      expect(
        await screen.findByText(
          "Read only. Changing markets needs a Super Admin.",
        ),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: control })).toBeDisabled();
    },
  );

  it.each(CLASSIC_TABS)(
    "?tab=%s > an admin role below Super Admin reads them read only too, as the server's writes are Super Admin only",
    async (tab, control) => {
      perms.apiRole = "admin";
      nav.search = `tab=${tab}`;
      renderPage("TH");
      expect(
        await screen.findByText(
          "Read only. Changing markets needs a Super Admin.",
        ),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: control })).toBeDisabled();
    },
  );
});
