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

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import AppMenuPanel from "./AppMenuPanel";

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
  spend: { product: "spend" as const, mode: "off" as const, grant_count: 0 },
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
  getAppChrome.mockReset();
  updateAppChrome.mockReset();
  getProductAccess.mockReset();
  updateProductAccessMode.mockReset();
  getAppChrome.mockResolvedValue(seededView);
  updateAppChrome.mockResolvedValue(seededView);
  getProductAccess.mockResolvedValue(defaultAccess);
  updateProductAccessMode.mockResolvedValue({
    product: "spend",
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

  it("Welcome 2.0 starts Off and saves as a per-market switch", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });

    const group = within(
      screen.getByRole("radiogroup", { name: "Welcome 2.0" }),
    );
    expect(group.getByRole("radio", { name: /^Off/ })).toBeChecked();
    expect(
      screen.queryByRole("checkbox", { name: "Welcome 2.0 Beta badge" }),
    ).toBeNull();

    await userEvent.click(group.getByRole("radio", { name: /^On/ }));
    expect(screen.getAllByText(/unsaved/i).length).toBeGreaterThan(0);
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith(
        expect.objectContaining({
          market: "TH",
          features: expect.objectContaining({
            welcome_v2: "live",
            onboarding: "hidden",
          }),
          feature_badges: expect.objectContaining({ welcome_v2: "none" }),
          customer_shell: "legacy",
        }),
      );
    });
  });

  it("App design starts on the current app and saves 2.0 for one market", async () => {
    render(<AppMenuPanel lockedMarket="TH" />);
    await screen.findByRole("heading", { name: /Thailand/ });

    const group = within(
      screen.getByRole("radiogroup", { name: "App design" }),
    );
    expect(group.getByRole("radio", { name: /^Current/ })).toBeChecked();
    expect(group.getByRole("radio", { name: /^2\.0/ })).not.toBeChecked();

    await userEvent.click(group.getByRole("radio", { name: /^2\.0/ }));
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith(
        expect.objectContaining({
          market: "TH",
          customer_shell: "v2",
          features: expect.objectContaining({ welcome_v2: "hidden" }),
        }),
      );
    });
  });

  it("App design reflects a market already recorded on 2.0", async () => {
    getAppChrome.mockResolvedValue({
      chrome: resolveAppChromeMatrix([
        { market: "TH", slot: "customer.shell", destination: "v2" },
        { market: "TH", slot: "feature.welcome_v2", destination: "live" },
      ]),
      recorded: [],
    });
    render(<AppMenuPanel lockedMarket="TH" />);
    await screen.findByRole("heading", { name: /Thailand/ });

    expect(
      within(screen.getByRole("radiogroup", { name: "App design" })).getByRole(
        "radio",
        { name: /^2\.0/ },
      ),
    ).toBeChecked();
    expect(
      within(screen.getByRole("radiogroup", { name: "Welcome 2.0" })).getByRole(
        "radio",
        { name: /^On/ },
      ),
    ).toBeChecked();
    expect(screen.getAllByRole("button", { name: "Save" })[0]).toBeDisabled();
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
          spend: "hidden",
          compare: "hidden",
          onboarding: "hidden",
          welcome_v2: "hidden",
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
          spend: "none",
          compare: "none",
          onboarding: "none",
          welcome_v2: "none",
        },
        mobile_density: 5,
        customer_shell: "legacy",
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
          spend: "hidden",
          compare: "hidden",
          onboarding: "hidden",
          welcome_v2: "hidden",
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
          spend: "none",
          compare: "none",
          onboarding: "none",
          welcome_v2: "none",
        },
        mobile_density: 5,
        customer_shell: "legacy",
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
          spend: "hidden",
          compare: "hidden",
          onboarding: "hidden",
          welcome_v2: "hidden",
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
          spend: "none",
          compare: "none",
          onboarding: "none",
          welcome_v2: "none",
        },
        mobile_density: 3,
        customer_shell: "legacy",
      });
    });
  });

  it("country On plus who Off tells the operator nobody sees GoGoSpend", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(
      within(screen.getByRole("radiogroup", { name: "GoGoSpend" })).getByRole(
        "radio",
        { name: /^On/ },
      ),
    );
    expect(screen.getByText(/nobody sees it/i)).toBeTruthy();
    expect(screen.getAllByText(/unsaved/i).length).toBeGreaterThan(0);
  });

  it("Save writes GoGoSpend live for one market", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(
      within(screen.getByRole("radiogroup", { name: "GoGoSpend" })).getByRole(
        "radio",
        { name: /^On/ },
      ),
    );
    await userEvent.click(screen.getAllByRole("button", { name: "Save" })[0]);

    await waitFor(() => {
      expect(updateAppChrome).toHaveBeenCalledWith(
        expect.objectContaining({
          market: "TH",
          features: expect.objectContaining({ spend: "live" }),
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
        screen.getByRole("radiogroup", { name: "GoGoSpend who can use it" }),
      ).getByRole("radio", { name: /^Everyone/ }),
    );

    await waitFor(() => {
      expect(updateProductAccessMode).toHaveBeenCalledWith("spend", "everyone");
    });
    expect(updateAppChrome).not.toHaveBeenCalled();
  });
});
