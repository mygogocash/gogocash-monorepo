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
