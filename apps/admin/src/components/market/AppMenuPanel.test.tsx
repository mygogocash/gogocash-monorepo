// @vitest-environment happy-dom
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveAppChromeMatrix } from "@gogocash/contracts";

const getAppChrome = vi.fn();
const updateAppChrome = vi.fn();
const getProductAccess = vi.fn();
const updateProductAccessMode = vi.fn();

vi.mock("@/lib/api", () => ({
  default: {
    getAppChrome: (...args: unknown[]) => getAppChrome(...args),
    updateAppChrome: (...args: unknown[]) => updateAppChrome(...args),
    getProductAccess: (...args: unknown[]) => getProductAccess(...args),
    updateProductAccessMode: (...args: unknown[]) =>
      updateProductAccessMode(...args),
  },
}));

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("react-hot-toast", () => ({ default: toast }));

const perms = vi.hoisted(() => ({
  /** The admin's scope: head office, a region lead, or a country team. */
  scope: "hq" as "hq" | "region" | "country",
  /** False while the session and the role list are still loading. */
  ready: true,
}));
vi.mock("@/hooks/usePermissions", async () => {
  // The app's own head-office rule (#5326), so the panel reads what it reads.
  const { canChangeGlobalSetting } = await vi.importActual<
    typeof import("@/lib/rbac/geoScope")
  >("@/lib/rbac/geoScope");
  return {
    usePermissions: () => ({
      ready: perms.ready,
      canChangeGlobalSetting: canChangeGlobalSetting(perms.scope),
    }),
  };
});

import AppMenuPanel from "./AppMenuPanel";

/** The API's words for a refused global-setting write (#5326). */
const HEAD_OFFICE_REFUSAL =
  "This setting applies to every country, so only head office can change it. Nothing was saved.";

/** #5367: why Who is off for an admin outside head office. */
function whoNote(product: string) {
  return `Who can use ${product} is set by head office for every country, so it is read only here.`;
}

function whoGroup(product: string) {
  return screen.getByRole("radiogroup", { name: `${product} who can use it` });
}

const seededView = {
  chrome: resolveAppChromeMatrix([
    { market: "VN", slot: "bottom_nav_4", destination: "favorites" },
    { market: "PH", slot: "bottom_nav_4", destination: "favorites" },
  ]),
  recorded: [
    {
      market: "VN",
      slot: "bottom_nav_4",
      destination: "favorites",
      updated_at: "2026-08-23T00:00:00.000Z",
      updated_by: "seed:app-chrome",
    },
    {
      market: "PH",
      slot: "bottom_nav_4",
      destination: "favorites",
      updated_at: "2026-08-23T00:00:00.000Z",
      updated_by: "seed:app-chrome",
    },
  ],
};

const defaultAccess = {
  compare: {
    product: "compare" as const,
    mode: "off" as const,
    grant_count: 0,
    api_brake_on: false,
  },
};

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  perms.scope = "hq";
  perms.ready = true;
  toast.error.mockReset();
  toast.success.mockReset();
  getAppChrome.mockReset();
  updateAppChrome.mockReset();
  getProductAccess.mockReset();
  updateProductAccessMode.mockReset();
  getAppChrome.mockResolvedValue(seededView);
  updateAppChrome.mockResolvedValue(seededView);
  getProductAccess.mockResolvedValue(defaultAccess);
  updateProductAccessMode.mockResolvedValue({
    product: "compare",
    mode: "everyone",
  });
});

describe("AppMenuPanel", () => {
  it("Thailand starts on the compiled Quest default with GoGoLink live", async () => {
    render(<AppMenuPanel />);

    expect(
      await screen.findByRole("heading", { name: /Thailand/ }),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^Quest/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /^Live/ })).toBeChecked();
    expect(
      within(screen.getByRole("radiogroup", { name: "GoGoQuest" })).getByRole(
        "radio",
        { name: /^On/ },
      ),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: /GoGoQuest History/ }),
    ).toBeChecked();
  });

  it("Philippines can keep Favorites on the tab while GoGoQuest stays on", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(screen.getByRole("button", { name: /Philippines/ }));

    expect(
      await screen.findByRole("heading", { name: /Philippines/ }),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: /^Favorites/ })).toBeChecked();
    expect(screen.getByText("Fav")).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: /GoGoQuest History/ }),
    ).toBeChecked();
    expect(screen.getByText("🏆 Quest")).toBeTruthy();
  });

  it("First-launch onboarding starts Off and saves as a per-market switch", async () => {
    /*
     * The customer app fails CLOSED on this one: an unfetched or unreachable
     * market resolves to "hidden", so a market that has never been touched
     * here shows no tour. This is the control that turns it on.
     */
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });

    const group = within(
      screen.getByRole("radiogroup", { name: "First-launch onboarding" }),
    );
    expect(group.getByRole("radio", { name: /^Off/ })).toBeChecked();

    await userEvent.click(group.getByRole("radio", { name: /^On/ }));
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith(
        expect.objectContaining({
          market: "TH",
          features: expect.objectContaining({ onboarding: "live" }),
        }),
      );
    });
  });

  it("Messages and Support chat start Off and save as per-market switches", async () => {
    /*
     * `feature.chat` / `feature.support_chat` are the runtime per-market hide
     * for the in-app chat surfaces (plan §12, D-16). Absent rows resolve to
     * Off, so a market nobody has touched shows neither.
     */
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });

    const messages = within(
      screen.getByRole("radiogroup", { name: "Messages" }),
    );
    const support = within(
      screen.getByRole("radiogroup", { name: "Support chat" }),
    );
    expect(messages.getByRole("radio", { name: /^Off/ })).toBeChecked();
    expect(support.getByRole("radio", { name: /^Off/ })).toBeChecked();

    await userEvent.click(messages.getByRole("radio", { name: /^On/ }));
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith(
        expect.objectContaining({
          market: "TH",
          features: expect.objectContaining({
            chat: "live",
            support_chat: "hidden",
          }),
        }),
      );
    });
  });

  it("Support chat alone makes the menu dirty and saves", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    const [save] = screen.getAllByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    await userEvent.click(
      within(
        screen.getByRole("radiogroup", { name: "Support chat" }),
      ).getByRole("radio", { name: /^On/ }),
    );
    expect(save).toBeEnabled();
    await userEvent.click(save);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith(
        expect.objectContaining({
          features: expect.objectContaining({
            chat: "hidden",
            support_chat: "live",
          }),
        }),
      );
    });
  });

  it("Save writes features and the 4th tab for one market", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(screen.getByRole("radio", { name: /^Favorites/ }));
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith({
        market: "TH",
        bottom_nav_4: "favorites",
        features: {
          golink: "live",
          quest: "live",
          gogopass: "live",
          gototrack: "live",
          referral: "live",
          credit_score: "live",
          missing_order: "live",
          compare: "hidden",
          onboarding: "hidden",
          chat: "hidden",
          support_chat: "hidden",
        },
        feature_badges: {
          golink: "none",
          quest: "none",
          gogopass: "none",
          gototrack: "none",
          referral: "none",
          credit_score: "none",
          missing_order: "none",
          compare: "none",
          onboarding: "none",
        },
        mobile_density: 5,
      });
    });
  });

  it("locked to one market hides the country list and saves that ISO", async () => {
    render(<AppMenuPanel lockedMarket="VN" />);

    expect(
      await screen.findByRole("heading", { name: /Vietnam/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Philippines/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Thailand/ })).toBeNull();

    await userEvent.click(screen.getByRole("radio", { name: /^Hide/ }));
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith({
        market: "VN",
        bottom_nav_4: "hidden",
        features: {
          golink: "live",
          quest: "live",
          gogopass: "live",
          gototrack: "live",
          referral: "live",
          credit_score: "live",
          missing_order: "live",
          compare: "hidden",
          onboarding: "hidden",
          chat: "hidden",
          support_chat: "hidden",
        },
        feature_badges: {
          golink: "none",
          quest: "none",
          gogopass: "none",
          gototrack: "none",
          referral: "none",
          credit_score: "none",
          missing_order: "none",
          compare: "none",
          onboarding: "none",
        },
        mobile_density: 5,
      });
    });
  });

  it("Save writes a GoGoPass overlay for one market", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(
      within(screen.getByRole("radiogroup", { name: "GoGoPass" })).getByRole(
        "radio",
        { name: /^Off/ },
      ),
    );
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith(
        expect.objectContaining({
          market: "TH",
          features: expect.objectContaining({ gogopass: "hidden" }),
        }),
      );
    });
  });

  it("Save writes a compact 3-tab country default", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(screen.getByRole("radio", { name: /^3 tabs/ }));
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith({
        market: "TH",
        bottom_nav_4: "quest",
        features: {
          golink: "live",
          quest: "live",
          gogopass: "live",
          gototrack: "live",
          referral: "live",
          credit_score: "live",
          missing_order: "live",
          compare: "hidden",
          onboarding: "hidden",
          chat: "hidden",
          support_chat: "hidden",
        },
        feature_badges: {
          golink: "none",
          quest: "none",
          gogopass: "none",
          gototrack: "none",
          referral: "none",
          credit_score: "none",
          missing_order: "none",
          compare: "none",
          onboarding: "none",
        },
        mobile_density: 3,
      });
    });
  });

  it("country On plus who Off tells the operator nobody sees GoGoCompare", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(
      within(screen.getByRole("radiogroup", { name: "GoGoCompare" })).getByRole(
        "radio",
        { name: /^On/ },
      ),
    );
    expect(screen.getByText(/nobody sees it/i)).toBeTruthy();
    expect(screen.getAllByText(/unsaved/i).length).toBeGreaterThan(0);
  });

  it("Save writes GoGoCompare live for one market", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(
      within(screen.getByRole("radiogroup", { name: "GoGoCompare" })).getByRole(
        "radio",
        { name: /^On/ },
      ),
    );
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith(
        expect.objectContaining({
          market: "TH",
          features: expect.objectContaining({ compare: "live" }),
        }),
      );
    });
  });

  it("Save writes a Beta badge when checked on a live feature", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(
      screen.getByRole("checkbox", { name: "GoGoPass Beta badge" }),
    );
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith(
        expect.objectContaining({
          market: "TH",
          feature_badges: expect.objectContaining({ gogopass: "beta" }),
        }),
      );
    });
  });

  it("Who Everyone PATCHes product-access without waiting for chrome Save", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(
      within(
        screen.getByRole("radiogroup", { name: "GoGoCompare who can use it" }),
      ).getByRole("radio", { name: /^Everyone/ }),
    );

    await waitFor(() => {
      expect(updateProductAccessMode).toHaveBeenCalledWith(
        "compare",
        "everyone",
      );
    });
    expect(updateAppChrome).not.toHaveBeenCalled();
  });
});

/*
 * #5367 (founder decision, 3 Nov 2026): who can use GoGoCompare is one
 * setting for every country, so only head office changes it (#5326), on the
 * classic country page and on the Markets redesign page (#5289) alike. The
 * country's own On and Off stay this market's.
 */
describe("AppMenuPanel who can use it is head office's (#5367)", () => {
  it.each(["region", "country"] as const)(
    "given a %s admin > then the Who choice is greyed with the reason, and nothing is sent",
    async (scope) => {
      perms.scope = scope;
      const user = userEvent.setup();
      render(<AppMenuPanel lockedMarket="VN" />);
      await screen.findByRole("heading", { name: /Vietnam/ });

      const group = whoGroup("GoGoCompare");
      for (const radio of within(group).getAllByRole("radio")) {
        expect(radio).toBeDisabled();
      }
      expect(group).toHaveAccessibleDescription(whoNote("GoGoCompare"));
      expect(screen.getByText(whoNote("GoGoCompare"))).toBeInTheDocument();
      expect(within(group).getByRole("radio", { name: /^Off/ })).toBeChecked();

      await user.click(
        within(group).getByRole("radio", {
          name: /^Everyone/,
        }),
      );
      expect(updateProductAccessMode).not.toHaveBeenCalled();
      // The market's own switch is still this admin's to change.
      expect(
        within(
          screen.getByRole("radiogroup", { name: "GoGoCompare" }),
        ).getByRole("radio", { name: /^On/ }),
      ).toBeEnabled();
    },
  );

  it.each(["hq", "region"] as const)(
    "given a %s session whose access is still loading > then the Who choice stays greyed, with no reason yet",
    async (scope) => {
      perms.scope = scope;
      perms.ready = false;
      render(<AppMenuPanel />);
      await screen.findByRole("heading", { name: /Thailand/ });

      for (const radio of within(whoGroup("GoGoCompare")).getAllByRole(
        "radio",
      )) {
        expect(radio).toBeDisabled();
      }
      expect(screen.queryByText(whoNote("GoGoCompare"))).toBeNull();
    },
  );

  it("given head office > then the Who choice is open, with no note", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });

    for (const radio of within(whoGroup("GoGoCompare")).getAllByRole("radio")) {
      expect(radio).toBeEnabled();
    }
    expect(screen.queryByText(whoNote("GoGoCompare"))).toBeNull();
  });

  it("given head office and the server refuses the change > then its words show and the saved choice stays", async () => {
    updateProductAccessMode.mockRejectedValue(
      Object.assign(new Error(HEAD_OFFICE_REFUSAL), {
        status: 403,
        code: "GLOBAL_SETTING_COUNTRY_SCOPED",
      }),
    );
    const user = userEvent.setup();
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });

    await user.click(
      within(whoGroup("GoGoCompare")).getByRole("radio", { name: /^Everyone/ }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(HEAD_OFFICE_REFUSAL),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(
      within(whoGroup("GoGoCompare")).getByRole("radio", { name: /^Off/ }),
    ).toBeChecked();
  });
});

/*
 * #6834 step 3: the Spend controls are gone from this menu. The API keeps the
 * `spend` product key and the `feature.spend` chrome slot until step 4, so a
 * market can still hold it live with a Beta badge and the access read still
 * answers with a `spend` entry. The panel must draw none of it and must not
 * send it back on Save.
 */
describe("AppMenuPanel after the GoGoSpend removal (#6834 step 3)", () => {
  beforeEach(() => {
    getAppChrome.mockResolvedValue({
      ...seededView,
      chrome: resolveAppChromeMatrix([
        {
          market: "TH",
          slot: "feature.spend",
          destination: "live",
          badge: "beta",
        },
      ]),
    });
    getProductAccess.mockResolvedValue({
      ...defaultAccess,
      spend: { product: "spend", mode: "everyone", grant_count: 2 },
    });
  });

  it("draws no GoGoSpend radio, Who control or Beta badge, and still draws GoGoCompare's", async () => {
    const { container } = render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });

    expect(
      screen.queryAllByRole("radiogroup", { name: /spend/i }),
    ).toHaveLength(0);
    expect(screen.queryAllByRole("checkbox", { name: /spend/i })).toHaveLength(
      0,
    );
    expect(container.querySelector('input[name="spend"]')).toBeNull();
    expect(container.querySelector('input[name="spend-who"]')).toBeNull();
    expect(container.innerHTML).not.toMatch(/gogospend/i);

    // GoGoCompare keeps its country switch, its Who control and its badge.
    expect(
      screen.getByRole("radiogroup", { name: "GoGoCompare" }),
    ).toBeInTheDocument();
    expect(whoGroup("GoGoCompare")).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "GoGoCompare Beta badge" }),
    ).toBeInTheDocument();
  });

  it("Save sends no spend feature or badge, so a stored one is left alone", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(
      within(screen.getByRole("radiogroup", { name: "GoGoPass" })).getByRole(
        "radio",
        { name: /^Off/ },
      ),
    );
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => expect(updateAppChrome).toHaveBeenCalledTimes(1));
    const [sent] = updateAppChrome.mock.calls[0];
    expect(sent.features).toEqual(
      expect.objectContaining({ gogopass: "hidden" }),
    );
    expect(sent.features).not.toHaveProperty("spend");
    expect(sent.feature_badges).not.toHaveProperty("spend");
  });
});
