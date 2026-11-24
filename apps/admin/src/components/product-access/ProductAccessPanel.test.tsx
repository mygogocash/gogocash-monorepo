// @vitest-environment happy-dom
/**
 * #5367 (founder decision, 3 Nov 2026): who can use GoGoCompare is one setting
 * for every country, so only head office changes it (#5326). The classic
 * Product access page (the product-access piece off) greys the choice for
 * anyone else and says why; a change the server still refuses shows the
 * server's words.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getProductAccess: vi.fn(),
  getAppChrome: vi.fn(),
  updateProductAccessMode: vi.fn(),
  getProductAccessGrants: vi.fn(),
  addProductAccessGrant: vi.fn(),
  removeProductAccessGrant: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ default: api }));

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("react-hot-toast", () => ({ default: toast }));

const perms = vi.hoisted(() => ({
  /** The admin's scope: head office, a region lead, or a country team. */
  scope: "hq" as "hq" | "region" | "country",
  /** False while the session and the role list are still loading. */
  ready: true,
}));
vi.mock("@/hooks/usePermissions", async () => {
  // The app's own head-office rule (#5326), so the page reads what it reads.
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

import ProductAccessPanel from "./ProductAccessPanel";

const HEAD_OFFICE_NOTE =
  "Who can use each product is set by head office for every country, so it is read only here. You can still add and remove members on a product's list.";
/** The API's words for a refused global-setting write (#5326). */
const HEAD_OFFICE_REFUSAL =
  "This setting applies to every country, so only head office can change it. Nothing was saved.";

const ACCESS = {
  compare: {
    product: "compare" as const,
    mode: "everyone" as const,
    grant_count: 0,
    api_brake_on: true,
  },
};

/** The Who choices of GoGoCompare, the one product on the page (#6834). */
function modeRadios() {
  return screen
    .getAllByRole("radio")
    .filter((radio) => radio.getAttribute("name") === "compare-mode");
}

function radio(label: string) {
  const found = modeRadios().find(
    (input) => input.getAttribute("value") === label,
  );
  if (!found) throw new Error(`no ${label} radio for compare`);
  return found;
}

beforeEach(() => {
  perms.scope = "hq";
  perms.ready = true;
  for (const fn of [...Object.values(api), toast.error, toast.success]) {
    fn.mockReset();
  }
  api.getProductAccess.mockResolvedValue(ACCESS);
  api.getAppChrome.mockResolvedValue({ chrome: {}, recorded: [] });
  api.getProductAccessGrants.mockResolvedValue({ grants: [] });
});

afterEach(() => {
  cleanup();
});

describe("ProductAccessPanel who can use it is head office's (#5367)", () => {
  it.each(["region", "country"] as const)(
    "given a %s admin > then the Who choice is greyed with the reason, and nothing is sent",
    async (scope) => {
      perms.scope = scope;
      const user = userEvent.setup();
      render(<ProductAccessPanel />);
      await screen.findByRole("heading", { name: "GoGoCompare" });

      const note = screen.getByText(HEAD_OFFICE_NOTE);
      expect(note).toBeInTheDocument();
      for (const input of modeRadios()) {
        expect(input).toBeDisabled();
      }
      for (const group of screen.getAllByRole("radiogroup")) {
        expect(group).toHaveAccessibleDescription(HEAD_OFFICE_NOTE);
      }
      expect(radio("everyone")).toBeChecked();

      await user.click(radio("off"));
      expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    },
  );

  it.each(["hq", "region"] as const)(
    "given a %s session whose access is still loading > then the Who choice stays greyed, with no reason yet",
    async (scope) => {
      perms.scope = scope;
      perms.ready = false;
      render(<ProductAccessPanel />);
      await screen.findByRole("heading", { name: "GoGoCompare" });

      for (const input of modeRadios()) {
        expect(input).toBeDisabled();
      }
      expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();
    },
  );

  it("given head office > then a Who choice is sent as before, with no note", async () => {
    api.updateProductAccessMode.mockResolvedValue({
      product: "compare",
      mode: "off",
    });
    const user = userEvent.setup();
    render(<ProductAccessPanel />);
    await screen.findByRole("heading", { name: "GoGoCompare" });
    expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();

    await user.click(radio("off"));

    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith(
        "compare",
        "off",
      ),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("GoGoCompare is now off."),
    );
  });

  it("given head office and the server refuses the change > then its words show and the saved choice stays", async () => {
    api.updateProductAccessMode.mockRejectedValue(
      Object.assign(new Error(HEAD_OFFICE_REFUSAL), {
        status: 403,
        code: "GLOBAL_SETTING_COUNTRY_SCOPED",
      }),
    );
    const user = userEvent.setup();
    render(<ProductAccessPanel />);
    await screen.findByRole("heading", { name: "GoGoCompare" });

    await user.click(radio("off"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(HEAD_OFFICE_REFUSAL),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(radio("everyone")).toBeChecked();
  });
});

describe("ProductAccessPanel after the GoGoSpend removal (#6834 step 3)", () => {
  it("given an API that still answers with a spend entry > then no GoGoSpend control or list is drawn, and GoGoCompare's are", async () => {
    // The API keeps the `spend` product key until step 4, so it still sends
    // this entry, in a mode that would draw a section and read a list.
    api.getProductAccess.mockResolvedValue({
      spend: { product: "spend", mode: "allowlist", grant_count: 3 },
      compare: { ...ACCESS.compare, mode: "allowlist", grant_count: 1 },
    });
    render(<ProductAccessPanel />);
    await screen.findByRole("heading", { name: "GoGoCompare" });

    expect(screen.queryByRole("heading", { name: /spend/i })).toBeNull();
    expect(screen.queryByText(/gogospend/i)).toBeNull();
    expect(
      screen
        .getAllByRole("radio")
        .filter((input) => input.getAttribute("name") === "spend-mode"),
    ).toHaveLength(0);
    expect(screen.getAllByRole("radiogroup")).toHaveLength(1);
    expect(modeRadios().map((input) => input.getAttribute("value"))).toEqual([
      "off",
      "allowlist",
      "everyone",
    ]);
    expect(radio("allowlist")).toBeChecked();

    // Only GoGoCompare's member list was read; nothing asked for a Spend one.
    await waitFor(() =>
      expect(api.getProductAccessGrants).toHaveBeenCalledWith("compare"),
    );
    expect(
      api.getProductAccessGrants.mock.calls.map(([product]) => product),
    ).toEqual(["compare"]);
  });
});
