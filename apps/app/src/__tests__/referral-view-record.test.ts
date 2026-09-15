import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  forgetReferralViewRecord,
  readReferralViewRecord,
} from "@mobile/pdpa/referralViewRecord";

/**
 * What we still hold about a visitor's invite landings, and letting them be rid
 * of it early (C2).
 *
 * Unlike the beacons, this one is read by a screen: the answer is shown to the
 * person standing in front of it, so it has to come back rather than fly away.
 */
describe("the invite record on the privacy screen", () => {
  let fetchImpl: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchImpl = vi.fn();
  });

  function args() {
    return {
      apiUrl: "https://api.example.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      readHeaders: async () => ({ "X-PDPA-Consent-ID": "c_m1_abcdef123456" }),
    };
  }

  it("reads back what is held and when it disappears", async () => {
    fetchImpl.mockResolvedValue({
      json: async () => ({ deletes_on: "2026-12-14T04:00:00.000Z", held: 2 }),
      ok: true,
    });

    await expect(readReferralViewRecord(args())).resolves.toEqual({
      deletesOn: "2026-12-14T04:00:00.000Z",
      held: 2,
    });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.example.test/user/referral-view");
    expect(init.method).toBe("GET");
    expect(init.headers["X-PDPA-Consent-ID"]).toBe("c_m1_abcdef123456");
  });

  /*
   * A privacy screen that shows an error where the answer should be reads as a
   * refusal to the person asking. Nothing held is the honest fallback: it is
   * also what the screen shows when there genuinely is nothing.
   */
  it("says nothing is held when the request fails", async () => {
    fetchImpl.mockRejectedValue(new Error("offline"));

    await expect(readReferralViewRecord(args())).resolves.toEqual({
      deletesOn: null,
      held: 0,
    });
  });

  it("says nothing is held when the server refuses", async () => {
    fetchImpl.mockResolvedValue({ ok: false, status: 500 });

    await expect(readReferralViewRecord(args())).resolves.toEqual({
      deletesOn: null,
      held: 0,
    });
  });

  it("deletes the record and reports it is gone", async () => {
    fetchImpl.mockResolvedValue({
      json: async () => ({ deleted: 2, deletes_on: null, held: 0 }),
      ok: true,
    });

    await expect(forgetReferralViewRecord(args())).resolves.toEqual({
      deleted: 2,
      ok: true,
    });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.example.test/user/referral-view");
    expect(init.method).toBe("DELETE");
  });

  /*
   * The one place honesty beats a soft landing. Telling somebody their record
   * is gone when the delete never happened is the worst outcome on this screen,
   * so a failed delete has to say so.
   */
  it("admits it when the delete did not happen", async () => {
    fetchImpl.mockRejectedValue(new Error("offline"));

    await expect(forgetReferralViewRecord(args())).resolves.toEqual({
      deleted: 0,
      ok: false,
    });
  });

  it("admits it when the server refuses the delete", async () => {
    fetchImpl.mockResolvedValue({ ok: false, status: 429 });

    await expect(forgetReferralViewRecord(args())).resolves.toEqual({
      deleted: 0,
      ok: false,
    });
  });

  it("asks for nothing without an api address", async () => {
    await expect(
      readReferralViewRecord({ ...args(), apiUrl: "" }),
    ).resolves.toEqual({ deletesOn: null, held: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
