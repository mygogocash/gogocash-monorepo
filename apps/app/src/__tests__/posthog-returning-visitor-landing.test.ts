// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The REAL posthog-js (no stub) with the web app's own init options, for a
 * visitor whose consent posthog-js already holds from an earlier visit.
 *
 * posthog-js stores the first landing pair (`$initial_person_info`, `{ r, u }`)
 * inside the first capture() of any event, and masks the landing URL `u` in it
 * but not the referrer `r`. createPostHogClient.web.ts used to rely on the
 * `$opt_in` capture that opt_in_capturing() sent on every call, which stored
 * the pair just before scrubStoredLandingInfo() cleaned it (#4941). Since
 * posthog-js 1.445.1 (#5504) opt_in_capturing() captures `$opt_in` only when the
 * visitor was not already opted in, so for a returning visitor the pair is
 * stored by their first REAL event, after that scrub. The referrer then keeps
 * its codes in storage and in the person properties sent with every /flags
 * request, which never pass through before_send.
 *
 * Every value is a QX...QX marker, so one pattern finds any survivor.
 */
const TOKEN = "phc_test_returning_visitor";
const LANDING =
  "/auth/callback?code=QXcodeQX&state=QXstateQX&referral_id=QXreferralQX&keep=1";
const REFERRER_PATH =
  "/?code=QXrefcodeQX&state=QXrefstateQX&oobCode=QXrefoobQX&keep=1";
const SURVIVOR = /QX[a-z]+QX/;

let posthog: typeof import("posthog-js").default;

/** happy-dom under Node 25+ reports no window.localStorage; posthog-js needs one to keep consent. */
function installLocalStorage(): void {
  const store = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size;
      },
    },
  });
}

beforeAll(async () => {
  installLocalStorage();
  // happy-dom reports navigator.webdriver as true, and posthog-js treats a
  // webdriver browser as a bot: capture() then returns before it stores the
  // landing pair or runs before_send. Report an ordinary browser instead.
  Object.defineProperty(window.navigator, "webdriver", {
    configurable: true,
    get: () => false,
  });
  window.history.replaceState(null, "", LANDING);
  Object.defineProperty(document, "referrer", {
    configurable: true,
    get: () => `${window.location.origin}${REFERRER_PATH}`,
  });
  // posthog-js keeps its consent under this key (lib/src/consent.js). Written
  // before init, it is the "granted on an earlier visit" state.
  window.localStorage.setItem(`__ph_opt_in_out_${TOKEN}`, "1");
  // No network. posthog-js reads fetch and XMLHttpRequest once, at import.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
  vi.stubGlobal("XMLHttpRequest", undefined);
  const happyDOM = (
    window as unknown as {
      happyDOM?: {
        settings: {
          disableJavaScriptFileLoading: boolean;
          disableCSSFileLoading: boolean;
        };
      };
    }
  ).happyDOM;
  if (happyDOM) {
    happyDOM.settings.disableJavaScriptFileLoading = true;
    happyDOM.settings.disableCSSFileLoading = true;
  }
  posthog = (await import("posthog-js")).default;
  const { createPostHogClient } =
    await import("@mobile/analytics/createPostHogClient.web");
  // The /flags call and the event queue wait on timers: frozen, nothing leaves.
  vi.useFakeTimers();
  createPostHogClient({ posthogKey: TOKEN }, { analyticsConsentGranted: true });
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("posthog-js with the web app's options > a visitor whose consent is already stored (#4941)", () => {
  it("starts opted in from the stored consent, which is the premise of this file", () => {
    expect(posthog.__loaded).toBe(true);
    expect(posthog.has_opted_in_capturing()).toBe(true);
  });

  it("the first real event stores the landing pair, and neither the pair nor the /flags person properties keep a code", () => {
    const origin = window.location.origin;

    posthog.capture("probe_first_real_event");

    expect(posthog.get_property("$initial_person_info")).toEqual({
      r: `${origin}/?keep=1`,
      u: `${origin}/auth/callback?keep=1`,
    });
    // get_initial_props() is what posthog-js puts in the person_properties of
    // every /flags request, and /flags never passes through before_send.
    const flagsPersonProperties: Record<string, unknown> =
      posthog.persistence?.get_initial_props() ?? {};
    expect(flagsPersonProperties.$initial_referrer).toBe(`${origin}/?keep=1`);
    expect(flagsPersonProperties.$initial_current_url).toBe(
      `${origin}/auth/callback?keep=1`,
    );
    expect(
      JSON.stringify({
        flagsPersonProperties,
        stored: posthog.get_property("$initial_person_info"),
      }),
    ).not.toMatch(SURVIVOR);
  });
});
