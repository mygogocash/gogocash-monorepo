// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The two switches that decide referral money.
 *
 * The payouts control was a tick box reading "Pause payouts" beside a tile
 * reading "Running" — the operator had to hold the inverse of what the screen
 * said. These lock it to the plain reading: ON is paying.
 *
 * The Referral bonus switch (#3101) decides whether friends who sign up from
 * now on earn their inviter a bonus. It replaced an environment variable, so
 * these also lock that it saves as its own boolean and that the page never
 * sends the retired variable's name to an operator again.
 */

const api = vi.hoisted(() => ({
  default: {
    get: vi.fn(),
    saveReferralProgramme: vi.fn(),
  },
}));
vi.mock("@/lib/api", () => api);
const perms = vi.hoisted(() => ({
  /** The admin's scope: head office, a region lead, or a country team. */
  scope: "hq" as "hq" | "region" | "country",
}));
vi.mock("@/hooks/usePermissions", async () => {
  // The app's own head-office rule (#5326), so the section reads what it reads.
  const { canChangeGlobalSetting } = await vi.importActual<
    typeof import("@/lib/rbac/geoScope")
  >("@/lib/rbac/geoScope");
  return {
    usePermissions: () => ({
      can: () => true,
      canChangeGlobalSetting: canChangeGlobalSetting(perms.scope),
    }),
  };
});
const toast = vi.hoisted(() => ({
  default: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("react-hot-toast", () => toast);

import InviterRewardSection from "./InviterRewardSection";

/** #5367: why there is no Edit for an admin outside head office. */
const HEAD_OFFICE_NOTE =
  "The inviter reward is set by head office for every country, so it is read only here.";
/** The API's words for a refused global-setting write (#5326). */
const HEAD_OFFICE_REFUSAL =
  "This setting applies to every country, so only head office can change it. Nothing was saved.";

const REWARD = {
  inviter_reward_percent: 15,
  inviter_max_cap: 0,
  inviter_max_conversions: 10,
  friend_purchase_window_days: 90,
  referral_bonus_enabled: false,
  referral_bonus_paused: false,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  perms.scope = "hq";
});

async function openEditor(reward: Partial<typeof REWARD> = {}) {
  api.default.get.mockResolvedValue({ reward: { ...REWARD, ...reward } });
  render(<InviterRewardSection />);
  await waitFor(() => expect(screen.getByText("Payouts")).toBeTruthy());
  await userEvent.click(screen.getByRole("button", { name: "Edit" }));
}

const payoutsSwitch = () =>
  screen.getByRole("switch", { name: "Referral payouts" });
const bonusSwitch = () =>
  screen.getByRole("switch", { name: "Referral bonus for new sign-ups" });

async function saveAndReadPayload() {
  await userEvent.click(screen.getByRole("button", { name: /Save/ }));
  await waitFor(() =>
    expect(api.default.saveReferralProgramme).toHaveBeenCalled(),
  );
  return api.default.saveReferralProgramme.mock.calls[0]?.[0] as Record<
    string,
    unknown
  >;
}

/** Saves, waits for the editor to close, and returns every body sent. */
async function saveAndReadBodies() {
  await userEvent.click(screen.getByRole("button", { name: /Save/ }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
  );
  return api.default.saveReferralProgramme.mock.calls.map(
    (call) => call[0] as Record<string, unknown>,
  );
}

const setPercent = (value: string) =>
  fireEvent.change(screen.getByDisplayValue("15"), { target: { value } });

describe("InviterRewardSection payouts control", () => {
  it("given payouts are running > then the switch reads Running, not Pause", async () => {
    await openEditor({ referral_bonus_paused: false });

    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.queryByText("Pause payouts")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("given payouts are on hold > then the same control reads On hold", async () => {
    await openEditor({ referral_bonus_paused: true });

    expect(screen.getByText("On hold")).toBeTruthy();
  });

  it("given the switch is turned off > then the saved settings hold payouts", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({ reward: REWARD });
    await openEditor({ referral_bonus_paused: false });

    // The control itself, not its label text: the shared Switch wraps its
    // button in a <label> whose own click is forwarded to that button, so a
    // click on the words toggles twice and lands back where it started.
    await userEvent.click(payoutsSwitch());
    const sent = await saveAndReadPayload();

    // OFF means held. The inversion lives here and nowhere else.
    expect(sent).toMatchObject({ referral_bonus_paused: true });
  });
});

describe("InviterRewardSection Referral bonus switch (#3101)", () => {
  it("given the bonus is off > then the switch reads Off and the page names no environment variable", async () => {
    await openEditor({ referral_bonus_enabled: false });

    expect(bonusSwitch().getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Off")).toBeTruthy();
    expect(document.body.textContent ?? "").not.toContain(
      "REFERRAL_BONUS_ENABLED",
    );
  });

  it("given the bonus is turned on > then it saves referral_bonus_enabled true and leaves the hold alone", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({
      reward: { ...REWARD, referral_bonus_enabled: true },
    });
    await openEditor({ referral_bonus_enabled: false });

    await userEvent.click(bonusSwitch());
    const sent = await saveAndReadPayload();

    expect(sent).toMatchObject({ referral_bonus_enabled: true });
    // #5239: leaving the hold alone means not sending it at all.
    expect(sent).not.toHaveProperty("referral_bonus_paused");
  });

  it("given the bonus is turned off > then it saves referral_bonus_enabled false, a boolean", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({ reward: REWARD });
    await openEditor({ referral_bonus_enabled: true });

    await userEvent.click(bonusSwitch());
    const sent = await saveAndReadPayload();

    expect(sent.referral_bonus_enabled).toBe(false);
  });

  it("given the settings could not be loaded > then Edit stays disabled, so fallback values can never be saved", async () => {
    api.default.get.mockRejectedValue(new Error("network down"));
    render(<InviterRewardSection />);

    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() =>
      expect((edit as HTMLButtonElement).disabled).toBe(true),
    );
    await userEvent.click(edit);
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
    expect(api.default.saveReferralProgramme).not.toHaveBeenCalled();
  });

  it("given the first save turns the bonus on > then the banner shows the start line the save drew", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({
      reward: {
        ...REWARD,
        referral_bonus_enabled: true,
        inviter_bonus_started_at: "2026-10-21T03:00:00.000Z",
      },
    });
    await openEditor({ referral_bonus_enabled: false });
    expect(screen.getByText(/Not started/)).toBeTruthy();

    await userEvent.click(bonusSwitch());
    await saveAndReadPayload();

    await waitFor(() => expect(screen.getByText(/Paying since/)).toBeTruthy());
  });

  it("says the switch is for new sign-ups only, and that invitations are tracked either way", async () => {
    await openEditor();

    const text = document.body.textContent ?? "";
    expect(text).toMatch(/sign up from now on/);
    expect(text).toMatch(/invitations are tracked either way/);
  });
});

describe("InviterRewardSection saves the payouts hold on its own (#5239)", () => {
  it("given a form opened before a hold was set elsewhere > when only a rule changes > then the save never carries the hold", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({ reward: REWARD });
    await openEditor({ referral_bonus_paused: false });

    setPercent("12");
    const bodies = await saveAndReadBodies();

    expect(bodies).toEqual([
      {
        inviter_reward_percent: 12,
        inviter_max_cap: 0,
        inviter_max_conversions: 10,
        friend_purchase_window_days: 90,
        referral_bonus_enabled: false,
      },
    ]);
  });

  it("given only the hold is switched on > then it is sent alone", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({
      reward: { ...REWARD, referral_bonus_paused: true },
    });
    await openEditor({ referral_bonus_paused: false });

    await userEvent.click(payoutsSwitch());

    expect(await saveAndReadBodies()).toEqual([
      { referral_bonus_paused: true },
    ]);
  });

  it("given a rule change and the hold switched on > then the hold goes first and alone, then the rules without it", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({
      reward: { ...REWARD, referral_bonus_paused: true },
    });
    await openEditor({ referral_bonus_paused: false });

    await userEvent.click(payoutsSwitch());
    setPercent("12");
    const bodies = await saveAndReadBodies();

    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual({ referral_bonus_paused: true });
    expect(bodies[1]).not.toHaveProperty("referral_bonus_paused");
    expect(bodies[1]).toMatchObject({ inviter_reward_percent: 12 });
  });

  it("given the hold released with a rule change > then the rules go first and the release last", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({ reward: REWARD });
    await openEditor({ referral_bonus_paused: true });

    await userEvent.click(payoutsSwitch());
    setPercent("12");
    const bodies = await saveAndReadBodies();

    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toHaveProperty("referral_bonus_paused");
    expect(bodies[1]).toEqual({ referral_bonus_paused: false });
  });

  it("given the hold is refused > then the rules are not sent", async () => {
    api.default.saveReferralProgramme.mockRejectedValueOnce(
      new Error("refused"),
    );
    await openEditor({ referral_bonus_paused: false });

    await userEvent.click(payoutsSwitch());
    setPercent("12");
    await userEvent.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save" })).toBeTruthy(),
    );

    expect(api.default.saveReferralProgramme).toHaveBeenCalledTimes(1);
    expect(api.default.saveReferralProgramme.mock.calls[0]?.[0]).toEqual({
      referral_bonus_paused: true,
    });
  });

  it("given the hold was saved and the rules then failed > when the editor saves again > then the hold is not sent again", async () => {
    const rulesAt12 = {
      inviter_reward_percent: 12,
      inviter_max_cap: 0,
      inviter_max_conversions: 10,
      friend_purchase_window_days: 90,
      referral_bonus_enabled: false,
    };
    api.default.saveReferralProgramme
      .mockResolvedValueOnce({
        reward: { ...REWARD, referral_bonus_paused: true },
      })
      .mockRejectedValueOnce(new Error("refused"))
      .mockResolvedValue({
        reward: {
          ...REWARD,
          referral_bonus_paused: true,
          inviter_reward_percent: 12,
        },
      });
    await openEditor({ referral_bonus_paused: false });

    await userEvent.click(payoutsSwitch());
    setPercent("12");
    await userEvent.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() =>
      expect(api.default.saveReferralProgramme).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save" })).toBeTruthy(),
    );

    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );

    expect(
      api.default.saveReferralProgramme.mock.calls.map(
        (call) => call[0] as Record<string, unknown>,
      ),
    ).toEqual([{ referral_bonus_paused: true }, rulesAt12, rulesAt12]);
  });

  it("given payouts are released and no rule changed > then the release is sent alone and the view reads Running", async () => {
    api.default.saveReferralProgramme.mockResolvedValue({ reward: REWARD });
    await openEditor({ referral_bonus_paused: true });

    await userEvent.click(payoutsSwitch());

    expect(await saveAndReadBodies()).toEqual([
      { referral_bonus_paused: false },
    ]);
    expect(screen.getByText("Running")).toBeTruthy();
  });
});

/*
 * #5367 (founder decision, 3 Nov 2026): the referral programme is one offer
 * for every country, so only head office changes it (#5326). The classic
 * Referral page (the referral-program piece off) gives anyone else no Edit
 * and says why; a save the server still refuses shows the server's words.
 */
describe("InviterRewardSection the inviter reward is head office's (#5367)", () => {
  it.each(["region", "country"] as const)(
    "given a %s admin with fee:manage > then the reward reads with the reason and no Edit",
    async (scope) => {
      perms.scope = scope;
      api.default.get.mockResolvedValue({ reward: REWARD });
      render(<InviterRewardSection />);
      await waitFor(() => expect(screen.getByText("15%")).toBeTruthy());

      expect(screen.getByText(HEAD_OFFICE_NOTE)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(screen.queryByRole("switch")).toBeNull();
      expect(api.default.saveReferralProgramme).not.toHaveBeenCalled();
    },
  );

  it("given head office > then Edit opens the reward as before, with no note", async () => {
    await openEditor();

    expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();
    expect(payoutsSwitch()).toBeTruthy();
  });

  it("given head office and the server refuses the save > then its words show and the editor stays open", async () => {
    api.default.saveReferralProgramme.mockRejectedValue(
      Object.assign(new Error(HEAD_OFFICE_REFUSAL), {
        status: 403,
        code: "GLOBAL_SETTING_COUNTRY_SCOPED",
      }),
    );
    await openEditor();

    setPercent("12");
    await userEvent.click(screen.getByRole("button", { name: /Save/ }));

    await waitFor(() =>
      expect(toast.default.error).toHaveBeenCalledWith(HEAD_OFFICE_REFUSAL),
    );
    expect(toast.default.success).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });
});
