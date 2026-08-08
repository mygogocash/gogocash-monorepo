import { beforeEach, describe, expect, it, vi } from "vitest";

// Pattern A (see firebase-client-signout.test.ts): a mutable Platform.OS so one
// suite can exercise both the web and the native branch of the helper.
const platformState = { OS: "web" as "web" | "ios" | "android" };

const openURL = vi.hoisted(() => vi.fn(async (_url: string) => true));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Linking: { ...actual.Linking, openURL },
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

import { openTrackedDestination } from "@mobile/lib/openTrackedDestination";

function makeWindow() {
  const assign = vi.fn((_url: string) => undefined);
  return { assign, win: { location: { assign } } };
}

describe("openTrackedDestination (#1405) > web branch", () => {
  beforeEach(() => {
    platformState.OS = "web";
    openURL.mockReset();
    openURL.mockResolvedValue(true);
  });

  it("navigates the CURRENT tab and reports web_same_tab", async () => {
    const { assign, win } = makeWindow();

    const outcome = await openTrackedDestination(
      "https://invl.me/minted?aff_sub=user_id%3Aa",
      { win },
    );

    expect(assign).toHaveBeenCalledWith(
      "https://invl.me/minted?aff_sub=user_id%3Aa",
    );
    expect(outcome).toEqual({ ok: true, method: "web_same_tab" });
    // Same-tab navigation needs no transient activation, so the native
    // openURL/window.open path must not be touched on web.
    expect(openURL).not.toHaveBeenCalled();
  });

  it("trims before navigating so the assigned URL is the gated one", async () => {
    const { assign } = makeWindow();

    await openTrackedDestination("  https://invl.me/minted  ", {
      win: { location: { assign } },
    });

    expect(assign).toHaveBeenCalledWith("https://invl.me/minted");
  });

  it("reports open_url_failed when assign throws (sandboxed/framed top-level nav)", async () => {
    const error = new Error("SecurityError");
    const assign = vi.fn(() => {
      throw error;
    });

    const outcome = await openTrackedDestination("https://invl.me/minted", {
      win: { location: { assign } },
    });

    expect(outcome).toEqual({
      ok: false,
      reason: "open_url_failed",
      cause: error,
    });
  });

  it("reports no_window rather than hiding a broken web environment as an open failure", async () => {
    const outcome = await openTrackedDestination("https://invl.me/minted", {
      win: null,
    });

    expect(outcome).toEqual({ ok: false, reason: "no_window" });
  });

  it.each([
    ["javascript:alert(1)"],
    ["data:text/html,<script>alert(1)</script>"],
    ["intent://scan/#Intent;scheme=zxing;end"],
    ["https://user:pass@invl.me/minted"],
    ["not a url"],
    [""],
  ])("refuses %s without navigating", async (destination) => {
    const { assign, win } = makeWindow();

    const outcome = await openTrackedDestination(destination, { win });

    expect(outcome).toEqual({ ok: false, reason: "invalid_url" });
    expect(assign).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
  });
});

describe("openTrackedDestination (#1405) > native branch", () => {
  beforeEach(() => {
    platformState.OS = "ios";
    openURL.mockReset();
    openURL.mockResolvedValue(true);
  });

  it("keeps Linking.openURL and never touches window", async () => {
    const { assign, win } = makeWindow();

    const outcome = await openTrackedDestination("https://invl.me/minted", {
      win,
    });

    expect(openURL).toHaveBeenCalledWith("https://invl.me/minted");
    expect(assign).not.toHaveBeenCalled();
    expect(outcome).toEqual({ ok: true, method: "external" });
  });

  it("maps a real openURL rejection to open_url_failed without losing its cause", async () => {
    const error = new Error("no handler");
    openURL.mockRejectedValue(error);

    const outcome = await openTrackedDestination("https://invl.me/minted");

    expect(outcome).toEqual({
      ok: false,
      reason: "open_url_failed",
      cause: error,
    });
  });

  it("still gates the destination before handing it to openURL", async () => {
    const outcome = await openTrackedDestination(
      "intent://scan/#Intent;scheme=zxing;end",
    );

    expect(outcome).toEqual({ ok: false, reason: "invalid_url" });
    expect(openURL).not.toHaveBeenCalled();
  });
});

/**
 * Regression proof of the ORIGINAL defect (#1405) — documents why "just check
 * what openURL returned / catch its rejection" was never a viable fix, and why
 * this PR replaced the primitive instead of patching the catch.
 *
 * `react-native-web/dist/exports/Linking/index.js` is what `Linking.openURL`
 * resolves to on web (`vitest.config.ts` aliases `react-native` to it, and Metro
 * does the same for the web bundle). It does:
 *
 *   window.open(urlToOpen, target, 'noopener')   // return value DISCARDED
 *
 * `window.open` returns null when the popup is blocked and does NOT throw — so
 * `openURL` RESOLVES and the caller's catch never runs. It also returns null on
 * SUCCESS whenever `noopener` is set (HTML spec), so the return value could not
 * have distinguished the two even if it had been forwarded.
 *
 * The deep path is imported directly: rollup's alias matcher only rewrites
 * `react-native` and `react-native/...`, so `react-native-web/...` reaches the
 * real file untouched, and only `invariant` + `canUseDom` come with it — no
 * StyleSheet, so a minimal DOM stub is enough.
 */
const BROWSER_LINKING_MODULE = "react-native-web/dist/exports/Linking";
type BrowserLinkingModule = {
  default: { openURL: (url: string, target?: string) => Promise<void> };
};

describe("react-native-web Linking.openURL > a blocked popup resolves, it does not reject", () => {
  it("resolves even when window.open returns null", async () => {
    const open = vi.fn(() => null);
    // canUseDOM and initialURL are module-level consts there, so the DOM stub
    // must exist before the module is evaluated.
    vi.stubGlobal("window", {
      document: { createElement: () => ({}) },
      location: new URL("https://app.gogocash.co/shop/grocery-galaxy"),
      open,
    });
    vi.resetModules();

    const browserLinking: BrowserLinkingModule = await import(
      BROWSER_LINKING_MODULE
    );
    const settled = await browserLinking.default
      .openURL("https://invl.me/minted")
      .then(
        () => "resolved" as const,
        () => "rejected" as const,
      );

    expect(open).toHaveBeenCalledWith(
      "https://invl.me/minted",
      "_blank",
      // The third argument is the security feature that also makes a SUCCESSFUL
      // open return null, so the return value could never have told "blocked"
      // from "opened" even if it had been forwarded.
      "noopener",
    );
    // Exactly the defect: a blocked popup and a successful one are
    // indistinguishable at this seam, and neither rejects.
    expect(open).toHaveReturnedWith(null);
    expect(settled).toBe("resolved");

    vi.unstubAllGlobals();
    vi.resetModules();
  });
});
