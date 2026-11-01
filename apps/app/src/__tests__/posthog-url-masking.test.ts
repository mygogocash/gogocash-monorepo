// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * #4941: the REAL posthog-js (no stub) with the web app's own init options.
 * The page lands with every sensitive parameter in the query and in the
 * fragment, and with a same-origin referrer that carries a code (the LINE
 * return hop does this). Every value is a QX...QX marker, so one pattern finds
 * any survivor.
 *
 * `persistence.get_initial_props()` is what posthog-js puts in the
 * `person_properties` of every /flags request (extensions/browser-client.js
 * `initialPersonProperties`), and /flags never passes through before_send.
 */
const LANDING =
  "/auth/callback?code=QXcodeQX&state=QXstateQX&oobCode=QXoobQX" +
  "&referral_id=QXreferralQX&token=QXtokenQX&access_token=QXaccessQX" +
  "&id_token=QXidtokenQX&refresh_token=QXrefreshQX&tgWebAppData=QXtgQX" +
  "&liff.state=QXliffQX&callbackUrl=QXcallbackQX&email=QXemailQX" +
  "&phone=QXphoneQX&keep=1#tgWebAppData=QXhashtgQX&access_token=QXhashaccessQX";
/** What posthog-js itself builds from LANDING: hash stripped, values masked. */
const MASKED_LANDING =
  "/auth/callback?code=<masked>&state=<masked>&oobCode=<masked>" +
  "&referral_id=<masked>&token=<masked>&access_token=<masked>" +
  "&id_token=<masked>&refresh_token=<masked>&tgWebAppData=<masked>" +
  "&liff.state=<masked>&callbackUrl=<masked>&email=<masked>&phone=<masked>&keep=1";
const SURVIVOR = /QX[a-z]+QX/;

let posthog: typeof import("posthog-js").default;

beforeAll(async () => {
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
    get: () => `${window.location.origin}/?code=QXrefcodeQX&state=QXrefstateQX`,
  });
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
  createPostHogClient(
    { posthogKey: "phc_test_web" },
    { analyticsConsentGranted: true },
  );
});

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("posthog-js with the web app's options > a landing that carries sign-in, reset and invite codes (#4941)", () => {
  it("stores, and sends with every /flags request, the landing page and the referrer without any of them", () => {
    const origin = window.location.origin;
    expect(posthog.__loaded).toBe(true);
    const flagsPersonProperties: Record<string, unknown> =
      posthog.persistence?.get_initial_props() ?? {};

    expect(flagsPersonProperties.$initial_pathname).toBe("/auth/callback");
    expect(flagsPersonProperties.$initial_current_url).toBe(
      `${origin}/auth/callback?keep=1`,
    );
    expect(flagsPersonProperties.$initial_referrer).toBe(`${origin}/`);
    expect(
      JSON.stringify({
        flagsPersonProperties,
        stored: posthog.get_property("$initial_person_info"),
      }),
    ).not.toMatch(SURVIVOR);
  });

  it("masks every value itself, before before_send runs (mask_personal_data_properties + custom_personal_data_properties)", () => {
    const seen: string[] = [];
    const appBeforeSend = posthog.config.before_send;
    const appChain = Array.isArray(appBeforeSend)
      ? appBeforeSend
      : appBeforeSend
        ? [appBeforeSend]
        : [];
    posthog.config.before_send = [
      (event) => {
        seen.push(String(event?.properties?.$current_url));
        return event;
      },
      ...appChain,
    ];
    try {
      posthog.capture("probe_raw_4941");
    } finally {
      posthog.config.before_send = appBeforeSend;
    }

    expect(seen).toEqual([`${window.location.origin}${MASKED_LANDING}`]);
  });

  it("PIN: an event captured on that page carries none of them", () => {
    const captured: unknown[] = [];
    const off = posthog.on("eventCaptured", (event) => {
      captured.push(event);
    });
    posthog.capture("probe_4941");
    off();

    expect(captured).toHaveLength(1);
    const probe = captured[0] as { properties: Record<string, unknown> };
    expect(probe.properties.$current_url).toBe(
      `${window.location.origin}/auth/callback?keep=1`,
    );
    expect(JSON.stringify(probe)).not.toMatch(SURVIVOR);
  });
});
