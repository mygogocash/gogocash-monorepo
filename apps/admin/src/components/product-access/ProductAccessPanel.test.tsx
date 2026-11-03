// @vitest-environment happy-dom
/**
 * #5367 (founder decision, 3 Nov 2026): who can use GoGoSpend and GoGoCompare
 * is one setting for every country, so only head office changes it (#5326).
 * The classic Product access page (the product-access piece off) greys the
 * choice for anyone else and says why; a change the server still refuses
 * shows the server's words.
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
  spend: { product: "spend" as const, mode: "off" as const, grant_count: 0 },
  compare: {
    product: "compare" as const,
    mode: "everyone" as const,
    grant_count: 0,
    api_brake_on: true,
  },
};

/** The two products' Who choices, in page order (GoGoSpend, GoGoCompare). */
function modeRadios(product: "spend" | "compare") {
  return screen
    .getAllByRole("radio")
    .filter((radio) => radio.getAttribute("name") === `${product}-mode`);
}

function radio(product: "spend" | "compare", label: string) {
  const found = modeRadios(product).find(
    (input) => input.getAttribute("value") === label,
  );
  if (!found) throw new Error(`no ${label} radio for ${product}`);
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
    "given a %s admin > then every Who choice is greyed with the reason, and nothing is sent",
    async (scope) => {
      perms.scope = scope;
      const user = userEvent.setup();
      render(<ProductAccessPanel />);
      await screen.findByRole("heading", { name: "GoGoSpend" });

      const note = screen.getByText(HEAD_OFFICE_NOTE);
      expect(note).toBeInTheDocument();
      for (const product of ["spend", "compare"] as const) {
        for (const input of modeRadios(product)) {
          expect(input).toBeDisabled();
        }
      }
      for (const group of screen.getAllByRole("radiogroup")) {
        expect(group).toHaveAccessibleDescription(HEAD_OFFICE_NOTE);
      }
      expect(radio("spend", "off")).toBeChecked();
      expect(radio("compare", "everyone")).toBeChecked();

      await user.click(radio("spend", "everyone"));
      expect(api.updateProductAccessMode).not.toHaveBeenCalled();
    },
  );

  it.each(["hq", "region"] as const)(
    "given a %s session whose access is still loading > then the Who choices stay greyed, with no reason yet",
    async (scope) => {
      perms.scope = scope;
      perms.ready = false;
      render(<ProductAccessPanel />);
      await screen.findByRole("heading", { name: "GoGoSpend" });

      for (const product of ["spend", "compare"] as const) {
        for (const input of modeRadios(product)) {
          expect(input).toBeDisabled();
        }
      }
      expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();
    },
  );

  it("given head office > then a Who choice is sent as before, with no note", async () => {
    api.updateProductAccessMode.mockResolvedValue({
      product: "spend",
      mode: "everyone",
    });
    const user = userEvent.setup();
    render(<ProductAccessPanel />);
    await screen.findByRole("heading", { name: "GoGoSpend" });
    expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();

    await user.click(radio("spend", "everyone"));

    await waitFor(() =>
      expect(api.updateProductAccessMode).toHaveBeenCalledWith(
        "spend",
        "everyone",
      ),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("GoGoSpend is now everyone."),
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
    await screen.findByRole("heading", { name: "GoGoSpend" });

    await user.click(radio("spend", "everyone"));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(HEAD_OFFICE_REFUSAL),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(radio("spend", "off")).toBeChecked();
  });
});
