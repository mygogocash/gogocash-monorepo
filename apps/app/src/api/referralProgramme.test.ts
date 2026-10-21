import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get }),
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api.test" }),
}));

const load = async () =>
  (await import("@mobile/api/referralProgramme")).getReferralProgramme();

/**
 * One read for the whole offer: the percentage and the operator's sentences
 * together.
 *
 * Together because they describe each other. Fetched separately, a slow second
 * request would leave the card showing a rate from one moment beside wording
 * from another — which is precisely the state where a member is shown a promise
 * nobody is paying.
 *
 * Every failure resolves rather than throws. This endpoint decorates a card the
 * app can already draw on its own; a dead network must cost a member the
 * operator's wording, never the card.
 */
describe("getReferralProgramme", () => {
  beforeEach(() => {
    get.mockReset();
    vi.resetModules();
  });

  it("reads the percentage and the copy in a single request", async () => {
    get.mockResolvedValue({
      referral_bonus_percent: 15,
      copy: { en: { lead: "of their cashback" }, th: { lead: "ของเงินคืน" } },
    });
    const out = await load();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("/point/referral-programme");
    expect(out?.percent).toBe(15);
    expect(out?.copy.en.lead).toBe("of their cashback");
  });

  it("returns nothing when the request fails, so the card keeps its own copy", async () => {
    get.mockRejectedValue(new Error("offline"));
    expect(await load()).toBeUndefined();
  });

  it("returns nothing rather than a card with no percentage", async () => {
    get.mockResolvedValue({ copy: { en: {}, th: {} } });
    expect(await load()).toBeUndefined();
  });

  it("ignores a percentage outside the payable range", async () => {
    // 0 would advertise a bonus nobody earns; 120 is not a share of anything.
    get.mockResolvedValue({ referral_bonus_percent: 0, copy: { en: {}, th: {} } });
    expect(await load()).toBeUndefined();
    get.mockResolvedValue({ referral_bonus_percent: 120, copy: { en: {}, th: {} } });
    vi.resetModules();
    expect(await load()).toBeUndefined();
  });

  it("survives a response with no copy block at all", async () => {
    // An older API build, or a proxy that trimmed it. The percentage is still
    // usable and the card still has its own words.
    get.mockResolvedValue({ referral_bonus_percent: 15 });
    const out = await load();
    expect(out?.percent).toBe(15);
    expect(out?.copy).toEqual({ en: {}, th: {} });
  });

  it("drops anything in the copy block that is not a string", async () => {
    get.mockResolvedValue({
      referral_bonus_percent: 15,
      copy: { en: { lead: 42, body: "you get {percent}%" }, th: {} },
    });
    const out = await load();
    expect(out?.copy.en.lead).toBeUndefined();
    expect(out?.copy.en.body).toBe("you get {percent}%");
  });

  it("ignores a slot the card does not have", async () => {
    get.mockResolvedValue({
      referral_bonus_percent: 15,
      copy: { en: { headline: "anything" }, th: {} },
    });
    const out = await load();
    expect(out?.copy.en).toEqual({});
  });
});

/**
 * #2598: the purchase ceiling and the friend's window are operator settings the
 * engine pays on, so the card reads them from the same request as the
 * percentage. Anything that is not a whole number of 1 or more is dropped and
 * the card keeps its shipped numbers.
 */
describe("getReferralProgramme > the ceiling and the window", () => {
  beforeEach(() => {
    get.mockReset();
    vi.resetModules();
  });

  it("reads the live ceiling and window with the percentage", async () => {
    get.mockResolvedValue({
      referral_bonus_percent: 15,
      inviter_max_conversions: 6,
      friend_purchase_window_days: 45,
      copy: { en: {}, th: {} },
    });
    const out = await load();
    expect(out?.maxConversions).toBe(6);
    expect(out?.windowDays).toBe(45);
  });

  it("drops a ceiling or window that is not a whole number of 1 or more", async () => {
    for (const bad of [0, -3, 2.5, "10", null]) {
      vi.resetModules();
      get.mockResolvedValue({
        referral_bonus_percent: 15,
        inviter_max_conversions: bad,
        friend_purchase_window_days: bad,
        copy: { en: {}, th: {} },
      });
      const out = await load();
      expect(out?.percent).toBe(15);
      expect(out?.maxConversions).toBeUndefined();
      expect(out?.windowDays).toBeUndefined();
    }
  });
});

/**
 * #3101: the referral bonus is switched on and off from admin
 * (`referral_bonus_enabled`, off by default), and the app must not promise the
 * cash bonus while it is off. Only the literal `true` is on, the same rule the
 * API applies to the stored value. A missing field (an API older than the
 * switch), a string or a number is off: the app never promises money that may
 * not be paid.
 */
describe("getReferralProgramme > the admin bonus switch (#3101)", () => {
  beforeEach(() => {
    get.mockReset();
    vi.resetModules();
  });

  it("reads the switch on from the same request as the percentage", async () => {
    get.mockResolvedValue({
      referral_bonus_percent: 15,
      referral_bonus_enabled: true,
      copy: { en: {}, th: {} },
    });
    const out = await load();
    expect(get).toHaveBeenCalledTimes(1);
    expect(out?.bonusEnabled).toBe(true);
  });

  it("reads the switch off", async () => {
    get.mockResolvedValue({
      referral_bonus_percent: 15,
      referral_bonus_enabled: false,
      copy: { en: {}, th: {} },
    });
    expect((await load())?.bonusEnabled).toBe(false);
  });

  it("treats an API that does not send the switch as off", async () => {
    get.mockResolvedValue({ referral_bonus_percent: 15, copy: { en: {}, th: {} } });
    const out = await load();
    expect(out?.percent).toBe(15);
    expect(out?.bonusEnabled).toBe(false);
  });

  it.each([["true"], [1], [null], [{}]])("treats %j as off: only the literal true is on", async (value) => {
    get.mockResolvedValue({
      referral_bonus_percent: 15,
      referral_bonus_enabled: value,
      copy: { en: {}, th: {} },
    });
    expect((await load())?.bonusEnabled).toBe(false);
  });

  it("keeps the rest of the offer while the switch is off", async () => {
    // The invite rows still count each friend's purchases against the ceiling,
    // and the points card still quotes the window, whatever the switch says.
    get.mockResolvedValue({
      referral_bonus_percent: 15,
      referral_bonus_enabled: false,
      inviter_max_conversions: 6,
      friend_purchase_window_days: 45,
      copy: { en: { lead: "of their cashback" }, th: {} },
    });
    const out = await load();
    expect(out?.maxConversions).toBe(6);
    expect(out?.windowDays).toBe(45);
    expect(out?.copy.en.lead).toBe("of their cashback");
  });
});

/**
 * The one rule every cash-bonus surface reads (#3101): a percentage may be
 * promised only while the switch is on and the percentage is payable. Anything
 * the app cannot confirm promises nothing, exactly as a missing percentage
 * already drops the cash card.
 */
describe("referralCashBonusPercent (#3101)", () => {
  const cashBonus = async () =>
    (await import("@mobile/api/referralProgramme")).referralCashBonusPercent;
  const programme = (over: Record<string, unknown> = {}) =>
    ({ bonusEnabled: true, copy: { en: {}, th: {} }, percent: 15, ...over }) as never;

  it("promises the live percentage while the switch is on", async () => {
    expect((await cashBonus())(programme())).toBe(15);
  });

  it("promises nothing while the switch is off", async () => {
    expect((await cashBonus())(programme({ bonusEnabled: false }))).toBeNull();
  });

  it("promises nothing when the answer carries no switch", async () => {
    expect((await cashBonus())(programme({ bonusEnabled: undefined }))).toBeNull();
  });

  it("promises nothing before the read arrives, or when it fails", async () => {
    expect((await cashBonus())(undefined)).toBeNull();
  });

  it.each([[0], [120], [Number.NaN]])("never promises an unpayable percentage (%s) even with the switch on", async (percent) => {
    expect((await cashBonus())(programme({ percent }))).toBeNull();
  });
});

/**
 * The invite-code answer, "{name} will get a bonus when you shop." (#3101).
 *
 * It speaks about the member's OWN purchases, which pay their inviter by the
 * stamp saved on the member's account at sign-up, not by today's switch. When
 * the API reports that stamp it decides; a surface with no payable share at
 * all still promises nothing. An API older than the field reports none, and
 * the answer keeps #3846's live-switch rule.
 */
describe("inviteAnswerPromisesBonus (#3101)", () => {
  const rule = async () =>
    (await import("@mobile/api/referralProgramme")).inviteAnswerPromisesBonus;

  it("own stamp eligible > promises, even while today's switch is off", async () => {
    expect((await rule())(true, { live: false, payable: true })).toBe(true);
  });

  it("own stamp not eligible > promises nothing, even while today's switch is on", async () => {
    expect((await rule())(false, { live: true, payable: true })).toBe(false);
  });

  it("own stamp eligible but no payable share here > promises nothing", async () => {
    expect((await rule())(true, { live: false, payable: false })).toBe(false);
  });

  it.each([[true], [false]])("no stamp reported (older API) > the live switch decides (%s)", async (live) => {
    expect((await rule())(undefined, { live, payable: true })).toBe(live);
  });
});
