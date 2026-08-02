import { describe, expect, it, vi } from "vitest";

import {
  fetchActiveAppOpenPopups,
  normalizeAppOpenPopups,
} from "@mobile/features/appOpenPopup/appOpenPopupApi";

const BASE_URL = "https://api.example.test";

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
  } as unknown as Response;
}

const POPUP = {
  id: "p1",
  order: 1,
  imageDesktop: "https://media.gogocash.co/popup-desktop.png",
  imageMobile: "https://media.gogocash.co/popup-mobile.png",
  link: "https://gogocash.co/promo",
  duration: "3",
  startDate: "",
  endForever: true,
  endDate: "",
  enabled: true,
};

describe("fetchActiveAppOpenPopups", () => {
  it("given a 200 payload > then GETs the public endpoint and returns the popups", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [POPUP] }));

    const popups = await fetchActiveAppOpenPopups(`${BASE_URL}/`, fetchImpl as unknown as typeof fetch);

    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE_URL}/app-open-popups`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(popups).toEqual([POPUP]);
  });

  it("given no popups configured > then returns an empty list", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [] }));

    await expect(
      fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
  });

  it("given the network throws > then resolves to an empty list instead of rejecting", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    });

    await expect(
      fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
  });

  it("given a non-2xx response > then resolves to an empty list", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [POPUP] }, false, 500));

    await expect(
      fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
  });

  it("given the body is not JSON > then resolves to an empty list", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    }) as unknown as Response);

    await expect(
      fetchActiveAppOpenPopups(BASE_URL, fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
  });

  it("given an empty base url > then returns an empty list without issuing a request", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ popups: [POPUP] }));

    await expect(
      fetchActiveAppOpenPopups("", fetchImpl as unknown as typeof fetch),
    ).resolves.toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("normalizeAppOpenPopups", () => {
  it("given a non-object payload > then returns an empty list", () => {
    expect(normalizeAppOpenPopups(null)).toEqual([]);
    expect(normalizeAppOpenPopups("nope")).toEqual([]);
    expect(normalizeAppOpenPopups({ popups: "nope" })).toEqual([]);
  });

  it("given entries with missing or wrong-typed fields > then drops only the bad entries", () => {
    const popups = normalizeAppOpenPopups({
      popups: [
        POPUP,
        { ...POPUP, id: "" },
        { ...POPUP, id: "p3", duration: "7" },
        { ...POPUP, id: "p4", imageMobile: null, imageDesktop: null },
        null,
        42,
      ],
    });

    expect(popups.map((popup) => popup.id)).toEqual(["p1"]);
  });

  it("given a valid entry with nullish strings from a legacy writer > then coerces them to empty strings", () => {
    const popups = normalizeAppOpenPopups({
      popups: [{ ...POPUP, link: undefined, startDate: undefined, endDate: undefined }],
    });

    expect(popups).toHaveLength(1);
    expect(popups[0].link).toBe("");
    expect(popups[0].startDate).toBe("");
    expect(popups[0].endDate).toBe("");
  });
});
