import { describe, expect, it, vi } from "vitest";

import type { CookieConsentPurpose } from "@mobile/pdpa/api";

import {
  buildConsentPurposes,
  recordConsentChoice,
  saveWebBannerChoice,
  type ConsentChoiceStorage,
  type WebBannerView,
} from "./consentChoice";

type RecordInput = Parameters<ConsentChoiceStorage["recordDecision"]>[0];
type GranularUpdate = Parameters<ConsentChoiceStorage["writeGranular"]>[0];

/**
 * Storage doubles. Each write is a spy, so a test can check which writes ran,
 * with which arguments, and in which order. The defaults are the happy path.
 */
function fakeStorage(overrides: Partial<ConsentChoiceStorage> = {}) {
  return {
    recordDecision: vi.fn(async (_input: RecordInput) => true),
    writeGranular: vi.fn(
      async (_updates: GranularUpdate, _options: { skipRemote: true }) => ({}),
    ),
    writeAnalytics: vi.fn(
      async (_granted: boolean, _options: { skipRemote: true }) => undefined,
    ),
    markDismissed: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("buildConsentPurposes", () => {
  it("given web accept > then the three rows keep the wording the banner recorded before", () => {
    const expected: CookieConsentPurpose[] = [
      {
        purposeCode: "CASHBACK_TRACKING",
        granted: true,
        consentText: "Essential cashback & contract — banner accept (web)",
      },
      {
        purposeCode: "ANALYTICS_TRACKING",
        granted: true,
        consentText: "Product analytics — banner accept (web)",
      },
      {
        purposeCode: "marketing_analytics",
        granted: true,
        consentText: "Marketing analytics — banner accept (web)",
      },
    ];
    expect(buildConsentPurposes("web", "accept")).toEqual(expected);
  });

  it("given web decline > then reject-non-essential wording on the first two rows and banner decline on marketing", () => {
    expect(buildConsentPurposes("web", "decline")).toEqual([
      {
        purposeCode: "CASHBACK_TRACKING",
        granted: true,
        consentText: "Essential cashback & contract — reject non-essential (web)",
      },
      {
        purposeCode: "ANALYTICS_TRACKING",
        granted: false,
        consentText: "Product analytics — reject non-essential (web)",
      },
      {
        purposeCode: "marketing_analytics",
        granted: false,
        consentText: "Marketing analytics — banner decline (web)",
      },
    ]);
  });

  it("given ios accept > then the rows name the system alert and carry no marketing row, because native withholds that grant", () => {
    const rows = buildConsentPurposes("ios", "accept");
    expect(rows).toEqual([
      {
        purposeCode: "CASHBACK_TRACKING",
        granted: true,
        consentText: "Essential cashback & contract — system alert accept (app)",
      },
      {
        purposeCode: "ANALYTICS_TRACKING",
        granted: true,
        consentText: "Product analytics — system alert accept (app)",
      },
    ]);
    expect(rows.map((row) => row.purposeCode)).not.toContain("marketing_analytics");
  });

  it("given android decline > then every row names the system alert decline, and marketing is refused", () => {
    expect(buildConsentPurposes("android", "decline")).toEqual([
      {
        purposeCode: "CASHBACK_TRACKING",
        granted: true,
        consentText: "Essential cashback & contract — system alert decline (app)",
      },
      {
        purposeCode: "ANALYTICS_TRACKING",
        granted: false,
        consentText: "Product analytics — system alert decline (app)",
      },
      {
        purposeCode: "marketing_analytics",
        granted: false,
        consentText: "Marketing analytics — system alert decline (app)",
      },
    ]);
  });
});

describe("recordConsentChoice", () => {
  it("given web accept and a saved record > then it writes both grants without a second remote write, then marks the banner dismissed in that order", async () => {
    const storage = fakeStorage();
    await expect(recordConsentChoice("web", "accept", storage)).resolves.toBe(true);

    expect(storage.recordDecision).toHaveBeenCalledWith({
      method: "IN_APP_ONBOARDING",
      purposes: buildConsentPurposes("web", "accept"),
    });
    expect(storage.writeGranular).toHaveBeenCalledWith(
      { product_analytics: true, marketing_analytics: true },
      { skipRemote: true },
    );
    expect(storage.writeAnalytics).not.toHaveBeenCalled();
    expect(storage.markDismissed).toHaveBeenCalledTimes(1);

    const recordedAt =
      vi.mocked(storage.recordDecision).mock.invocationCallOrder[0] ?? 0;
    const grantedAt =
      vi.mocked(storage.writeGranular).mock.invocationCallOrder[0] ?? 0;
    const dismissedAt =
      vi.mocked(storage.markDismissed).mock.invocationCallOrder[0] ?? 0;
    expect(recordedAt).toBeLessThan(grantedAt);
    expect(grantedAt).toBeLessThan(dismissedAt);
  });

  it("given web decline and a saved record > then it writes analytics off without a remote write, then marks the banner dismissed", async () => {
    const storage = fakeStorage();
    await expect(recordConsentChoice("web", "decline", storage)).resolves.toBe(true);

    expect(storage.writeAnalytics).toHaveBeenCalledWith(false, { skipRemote: true });
    expect(storage.writeGranular).not.toHaveBeenCalled();
    expect(storage.markDismissed).toHaveBeenCalledTimes(1);
  });

  it("given ios accept and a saved record > then only product analytics is granted, never marketing", async () => {
    const storage = fakeStorage();
    await expect(recordConsentChoice("ios", "accept", storage)).resolves.toBe(true);

    expect(storage.writeGranular).toHaveBeenCalledWith(
      { product_analytics: true, marketing_analytics: false },
      { skipRemote: true },
    );
    expect(storage.markDismissed).toHaveBeenCalledTimes(1);
  });

  it("given android decline and a saved record > then analytics is refused and the alert is marked dismissed", async () => {
    const storage = fakeStorage();
    await expect(recordConsentChoice("android", "decline", storage)).resolves.toBe(true);

    expect(storage.writeAnalytics).toHaveBeenCalledWith(false, { skipRemote: true });
    expect(storage.markDismissed).toHaveBeenCalledTimes(1);
  });

  for (const choice of ["accept", "decline"] as const) {
    it(`given ${choice} and the record is refused > then nothing is written and the choice is not marked dismissed`, async () => {
      const storage = fakeStorage({ recordDecision: vi.fn(async () => false) });
      await expect(recordConsentChoice("ios", choice, storage)).resolves.toBe(false);

      expect(storage.writeGranular).not.toHaveBeenCalled();
      expect(storage.writeAnalytics).not.toHaveBeenCalled();
      expect(storage.markDismissed).not.toHaveBeenCalled();
    });

    it(`given ${choice} and the record throws > then it reports failure and does not mark the choice dismissed`, async () => {
      const storage = fakeStorage({
        recordDecision: vi.fn(async () => {
          throw new Error("offline");
        }),
      });
      await expect(recordConsentChoice("ios", choice, storage)).resolves.toBe(false);

      expect(storage.markDismissed).not.toHaveBeenCalled();
    });
  }

  it("given the record is saved but the local grant write throws > then it reports failure and does not mark the choice dismissed", async () => {
    const storage = fakeStorage({
      writeGranular: vi.fn(async () => {
        throw new Error("secure store unavailable");
      }),
    });
    await expect(recordConsentChoice("web", "accept", storage)).resolves.toBe(false);

    expect(storage.markDismissed).not.toHaveBeenCalled();
  });
});

describe("saveWebBannerChoice", () => {
  /** The banner's view, with each call logged in order next to the storage writes. */
  function viewDouble(calls: string[]): WebBannerView {
    return {
      setSubmitting: vi.fn((submitting: boolean) => {
        calls.push(`setSubmitting:${submitting}`);
      }),
      setWriteFailed: vi.fn((failed: boolean) => {
        calls.push(`setWriteFailed:${failed}`);
      }),
      dismiss: vi.fn(() => {
        calls.push("dismiss");
      }),
    };
  }

  /** Storage doubles that log each write into the same sequence as the view. */
  function loggedStorage(
    calls: string[],
    overrides: Partial<ConsentChoiceStorage> = {},
  ) {
    return fakeStorage({
      recordDecision: vi.fn(async () => {
        calls.push("recordDecision");
        return true;
      }),
      writeGranular: vi.fn(async () => {
        calls.push("writeGranular");
        return {};
      }),
      writeAnalytics: vi.fn(async () => {
        calls.push("writeAnalytics");
      }),
      markDismissed: vi.fn(async () => {
        calls.push("markDismissed");
      }),
      ...overrides,
    });
  }

  it("given web accept and the audit row is saved > then the busy flag clears after the audit row, the grants and the dismissal follow, and the banner closes", async () => {
    const calls: string[] = [];
    const storage = loggedStorage(calls);

    await expect(
      saveWebBannerChoice("web", "accept", viewDouble(calls), storage),
    ).resolves.toBeUndefined();

    expect(calls).toEqual([
      "setSubmitting:true",
      "setWriteFailed:false",
      "recordDecision",
      "setSubmitting:false",
      "writeGranular",
      "markDismissed",
      "dismiss",
    ]);
    expect(storage.writeGranular).toHaveBeenCalledWith(
      { product_analytics: true, marketing_analytics: true },
      { skipRemote: true },
    );
  });

  it("given web decline and the audit row is saved > then analytics is written off in the same order, and the banner closes", async () => {
    const calls: string[] = [];
    const storage = loggedStorage(calls);

    await saveWebBannerChoice("web", "decline", viewDouble(calls), storage);

    expect(calls).toEqual([
      "setSubmitting:true",
      "setWriteFailed:false",
      "recordDecision",
      "setSubmitting:false",
      "writeAnalytics",
      "markDismissed",
      "dismiss",
    ]);
    expect(storage.writeAnalytics).toHaveBeenCalledWith(false, { skipRemote: true });
  });

  for (const choice of ["accept", "decline"] as const) {
    it(`given web ${choice} and the audit row is refused > then the failure text shows, the banner stays, and nothing is written locally`, async () => {
      const calls: string[] = [];
      const storage = loggedStorage(calls, {
        recordDecision: vi.fn(async () => {
          calls.push("recordDecision");
          return false;
        }),
      });

      await saveWebBannerChoice("web", choice, viewDouble(calls), storage);

      expect(calls).toEqual([
        "setSubmitting:true",
        "setWriteFailed:false",
        "recordDecision",
        "setSubmitting:false",
        "setWriteFailed:true",
      ]);
      expect(storage.writeGranular).not.toHaveBeenCalled();
      expect(storage.writeAnalytics).not.toHaveBeenCalled();
      expect(storage.markDismissed).not.toHaveBeenCalled();
    });
  }

  // The audit write is caught on the web, as the banner always did: a throw counts as refused.
  for (const choice of ["accept", "decline"] as const) {
    it(`given web ${choice} and the audit write throws > then it is treated as refused: the failure text shows and nothing is written locally`, async () => {
      const calls: string[] = [];
      const storage = loggedStorage(calls, {
        recordDecision: vi.fn(async () => {
          calls.push("recordDecision");
          throw new Error("offline");
        }),
      });

      await expect(
        saveWebBannerChoice("web", choice, viewDouble(calls), storage),
      ).resolves.toBeUndefined();

      expect(calls).toEqual([
        "setSubmitting:true",
        "setWriteFailed:false",
        "recordDecision",
        "setSubmitting:false",
        "setWriteFailed:true",
      ]);
      expect(storage.writeGranular).not.toHaveBeenCalled();
      expect(storage.writeAnalytics).not.toHaveBeenCalled();
      expect(storage.markDismissed).not.toHaveBeenCalled();
    });
  }

  // Before the shared module, the web banner let a local write error escape: no failure
  // text, no dismissal, buttons enabled again. The phone alert keeps its own catch.
  for (const choice of ["accept", "decline"] as const) {
    it(`given web ${choice} and the local write throws after the audit row is saved > then the promise rejects with that error, no failure text shows, the busy flag clears, and the banner stays`, async () => {
      const calls: string[] = [];
      const view = viewDouble(calls);
      const failure = new Error("secure store unavailable");
      const storage = loggedStorage(
        calls,
        choice === "accept"
          ? {
              writeGranular: vi.fn(async () => {
                throw failure;
              }),
            }
          : {
              writeAnalytics: vi.fn(async () => {
                throw failure;
              }),
            },
      );

      await expect(saveWebBannerChoice("web", choice, view, storage)).rejects.toBe(
        failure,
      );

      expect(view.setWriteFailed).not.toHaveBeenCalledWith(true);
      expect(view.setSubmitting).toHaveBeenLastCalledWith(false);
      expect(view.dismiss).not.toHaveBeenCalled();
      expect(storage.markDismissed).not.toHaveBeenCalled();
    });
  }
});
