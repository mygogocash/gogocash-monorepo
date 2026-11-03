// @vitest-environment happy-dom
/**
 * #5367 (founder decision, 3 Nov 2026): the referral card is one offer for
 * every country, so only head office changes its wording (#5326). The classic
 * Referral programme page (the referral-offer piece off) greys every box and
 * Save for anyone else and says why; a save the server still refuses shows
 * the server's words.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  saveReferralProgramme: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ default: api }));

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock("react-hot-toast", () => ({ default: toast }));

const perms = vi.hoisted(() => ({
  /** The admin's scope: head office, a region lead, or a country team. */
  scope: "hq" as "hq" | "region" | "country",
  /** Whether the admin's role holds fee:manage. */
  feeManage: true,
}));
vi.mock("@/hooks/usePermissions", async () => {
  // The app's own head-office rule (#5326), so the page reads what it reads.
  const { canChangeGlobalSetting } = await vi.importActual<
    typeof import("@/lib/rbac/geoScope")
  >("@/lib/rbac/geoScope");
  return {
    usePermissions: () => ({
      can: (permission: string) =>
        permission === "fee:manage" ? perms.feeManage : false,
      canChangeGlobalSetting: canChangeGlobalSetting(perms.scope),
    }),
  };
});

import ReferralProgrammeForm from "./ReferralProgrammeForm";

const HEAD_OFFICE_NOTE =
  "The referral card wording is set by head office for every country, so it is read only here.";
const ROLE_NOTE =
  "You can read this page, but changing what members are promised needs the fee:manage permission.";
/** The API's words for a refused global-setting write (#5326). */
const HEAD_OFFICE_REFUSAL =
  "This setting applies to every country, so only head office can change it. Nothing was saved.";

const PROGRAMME = {
  referral_bonus_percent: 10,
  copy: { cash_tag_en: "For new members", cash_tag_th: "สำหรับสมาชิกใหม่" },
};

async function show() {
  render(<ReferralProgrammeForm />);
  await screen.findByRole("heading", { name: "The wording" });
}

beforeEach(() => {
  perms.scope = "hq";
  perms.feeManage = true;
  for (const fn of [
    api.get,
    api.saveReferralProgramme,
    toast.error,
    toast.success,
  ]) {
    fn.mockReset();
  }
  api.get.mockResolvedValue(PROGRAMME);
});

afterEach(() => {
  cleanup();
});

describe("ReferralProgrammeForm the card wording is head office's (#5367)", () => {
  it.each(["region", "country"] as const)(
    "given a %s admin with fee:manage > then every box and Save are greyed with the reason",
    async (scope) => {
      perms.scope = scope;
      await show();

      expect(screen.getByDisplayValue("For new members")).toBeInTheDocument();
      for (const box of screen.getAllByRole("textbox")) {
        expect(box).toBeDisabled();
      }
      const save = screen.getByRole("button", { name: "Save wording" });
      expect(save).toBeDisabled();
      expect(save).toHaveAccessibleDescription(HEAD_OFFICE_NOTE);
      expect(screen.getByText(HEAD_OFFICE_NOTE)).toBeInTheDocument();
      expect(screen.queryByText(ROLE_NOTE)).toBeNull();
      expect(api.saveReferralProgramme).not.toHaveBeenCalled();
    },
  );

  it("given a role without fee:manage outside head office > then the role is the reason it reads", async () => {
    perms.scope = "region";
    perms.feeManage = false;
    await show();

    expect(screen.getByRole("button", { name: "Save wording" })).toBeDisabled();
    expect(screen.getByText(ROLE_NOTE)).toBeInTheDocument();
    expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();
  });

  it("given head office > then the boxes are open and a change saves as before, with no note", async () => {
    api.saveReferralProgramme.mockImplementation(
      async (body: Record<string, string>) => ({ copy: body }),
    );
    const user = userEvent.setup();
    await show();
    expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();

    fireEvent.change(screen.getByDisplayValue("For new members"), {
      target: { value: "For members who join" },
    });
    await user.click(screen.getByRole("button", { name: "Save wording" }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Referral card wording saved.",
      ),
    );
    expect(api.saveReferralProgramme.mock.calls[0]?.[0]).toMatchObject({
      cash_tag_en: "For members who join",
      cash_tag_th: "สำหรับสมาชิกใหม่",
    });
  });

  it("given head office and the server refuses the save > then its words show and the boxes keep the change", async () => {
    api.saveReferralProgramme.mockRejectedValue(
      Object.assign(new Error(HEAD_OFFICE_REFUSAL), {
        status: 403,
        code: "GLOBAL_SETTING_COUNTRY_SCOPED",
      }),
    );
    const user = userEvent.setup();
    await show();

    fireEvent.change(screen.getByDisplayValue("For new members"), {
      target: { value: "For members who join" },
    });
    await user.click(screen.getByRole("button", { name: "Save wording" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(HEAD_OFFICE_REFUSAL),
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(
      screen.getByDisplayValue("For members who join"),
    ).toBeInTheDocument();
  });
});
