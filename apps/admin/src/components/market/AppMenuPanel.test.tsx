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

vi.mock("@/lib/api", () => ({
  default: {
    getAppChrome: (...args: unknown[]) => getAppChrome(...args),
    updateAppChrome: (...args: unknown[]) => updateAppChrome(...args),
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

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  getAppChrome.mockReset();
  updateAppChrome.mockReset();
  getAppChrome.mockResolvedValue(seededView);
  updateAppChrome.mockResolvedValue(seededView);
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

  it("Save writes features and the 4th tab for one market", async () => {
    render(<AppMenuPanel />);
    await screen.findByRole("heading", { name: /Thailand/ });
    await userEvent.click(screen.getByRole("radio", { name: /^Favorites/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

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
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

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
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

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
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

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
        },
        mobile_density: 3,
      });
    });
  });
});
