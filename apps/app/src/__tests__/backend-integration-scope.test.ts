import { describe, expect, it } from "vitest";

import {
  MOBILE_BACKEND_EXCLUDED_API_PREFIXES,
  MOBILE_BACKEND_EXCLUDED_INTEGRATIONS,
  resolveAuthSocialProviders,
  resolvePayoutMethodTabs,
} from "@mobile/api/backendIntegrationScope";
import { webAuthPage } from "@mobile/design/webDesignParity";

describe("backendIntegrationScope", () => {
  it("lists Crossmint and on-chain Web3 as out of scope for mobile backend", () => {
    expect(MOBILE_BACKEND_EXCLUDED_INTEGRATIONS).toEqual(
      expect.arrayContaining(["crossmint-auth", "web3-on-chain-withdraw"]),
    );
    expect(MOBILE_BACKEND_EXCLUDED_INTEGRATIONS).not.toContain("minipay-siwe");
    expect(MOBILE_BACKEND_EXCLUDED_API_PREFIXES).toEqual(["/auth/sign-in"]);
  });

  it("resolveAuthSocialProviders > backend web > keeps Google, LINE, Facebook, Telegram", () => {
    // Founder (2026-07-12): Apple, X, Microsoft disabled for launch; Wallet has no backend.
    // Facebook + Telegram RE-ENABLED 2026-07-22 (founder) — both sign-in seams were already
    // built (Facebook: Firebase FacebookAuthProvider; Telegram: /auth/log-in/telegram +
    // Login Widget). Order follows webAuthPage.socialProviders.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        platform: "web",
      }).map((p) => p.id),
    ).toEqual(["facebook", "google", "line", "telegram"]);
  });

  it("resolveAuthSocialProviders > backend iOS > offers Apple first, then Google", () => {
    // App Review Guideline 4.8 (rejection 2026-08-13, submission
    // 64251591-0394-46a3-a9d5-10d3111b83bd): offering a third-party login service
    // obliges an equivalent option, and Sign in with Apple is the one Apple names.
    //
    // Apple FIRST is the part worth pinning. The shared registry lists google at
    // index 1 and apple at index 4, so registry order would rank Google above the
    // option that satisfies the rule; 4.8 and the Sign in with Apple HIG both
    // expect the equivalent option to be at least as prominent.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: true,
        nativeGoogleEnabled: true,
        platform: "ios",
      }).map((p) => p.id),
    ).toEqual(["apple", "google"]);
  });

  it("resolveAuthSocialProviders > backend iOS > offers Facebook (Limited Login) after Apple when its probe is on", () => {
    // Owner, 2026-10-19: Facebook on iPhone through Limited Login, behind Apple like
    // every other third-party provider (Guideline 4.8).
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: true,
        nativeFacebookEnabled: true,
        nativeGoogleEnabled: true,
        nativeLineEnabled: true,
        platform: "ios",
      }).map((p) => p.id),
    ).toEqual(["apple", "facebook", "google", "line"]);
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: false,
        nativeFacebookEnabled: true,
        platform: "ios",
      }),
    ).toEqual([]);
  });

  it("resolveAuthSocialProviders > backend iOS > drops Google too when Apple is unavailable", () => {
    // The regression that would re-trigger 4.8, and the reason Apple is coupled
    // rather than merely ordered first: if the availability probe fails on a
    // device, Google must NOT be left standing alone. Falling back to phone plus
    // email is a worse screen and a shippable one; Google alone is a rejection.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: false,
        nativeGoogleEnabled: true,
        platform: "ios",
      }),
    ).toEqual([]);
  });

  it("resolveAuthSocialProviders > backend iOS > offers LINE after Apple when the native LINE probe is on", () => {
    // Owner, 2026-10-19: LINE on iPhone. Sign in with Apple is offered, so 4.8 is
    // met; LINE rides behind it the same way Google does, never ahead of it.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: true,
        nativeGoogleEnabled: true,
        nativeLineEnabled: true,
        platform: "ios",
      }).map((p) => p.id),
    ).toEqual(["apple", "google", "line"]);
  });

  it("resolveAuthSocialProviders > backend iOS > drops LINE too when Apple is unavailable", () => {
    // LINE alone is the same 4.8 violation as Google alone.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: false,
        nativeLineEnabled: true,
        platform: "ios",
      }),
    ).toEqual([]);
  });

  it("resolveAuthSocialProviders > backend iOS > withdraws LINE when the matrix disables Apple", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: true,
        nativeLineEnabled: true,
        platform: "ios",
        remoteAvailability: { apple: false, line: true },
      }),
    ).toEqual([]);
  });

  it("resolveAuthSocialProviders > backend Android > offers LINE when the native LINE probe is on", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeGoogleEnabled: true,
        nativeLineEnabled: true,
        platform: "android",
      }).map((p) => p.id),
    ).toEqual(["google", "line"]);
  });

  it("resolveAuthSocialProviders > backend Android > never offers Apple", () => {
    // expo-apple-authentication has no Android implementation. The flag is passed
    // true on purpose: platform, not configuration, is the gate.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: true,
        nativeGoogleEnabled: true,
        platform: "android",
      }).map((p) => p.id),
    ).toEqual(["google"]);
  });

  it("resolveAuthSocialProviders > backend Android > offers Facebook only when its native SDK probe is on", () => {
    // Withdrawn 2026-08-13 (#1777) when Facebook reached Firebase as a web-method
    // credential. The Meta Android SDK path replaced it, and the owner switched it
    // back on 2026-10-19 — still only when the build carries the SDK and its config.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeFacebookEnabled: true,
        nativeGoogleEnabled: true,
        platform: "android",
      }).map((p) => p.id),
    ).toEqual(["facebook", "google"]);
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeFacebookEnabled: false,
        nativeGoogleEnabled: true,
        platform: "android",
      }).map((p) => p.id),
    ).toEqual(["google"]);
  });

  it("resolveAuthSocialProviders > backend native > omits unavailable SDK providers", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeFacebookEnabled: false,
        nativeGoogleEnabled: false,
        platform: "android",
      }),
    ).toEqual([]);
  });

  it("resolveAuthSocialProviders > backend + MiniPay runtime > surfaces Connect Wallet", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        minipayRuntime: true,
        platform: "web",
      }).map((p) => p.id),
    ).toEqual(["facebook", "google", "line", "telegram", "wallet"]);
  });

  // Owner, 2026-10-19: X, Microsoft and Connect Wallet are hidden in demo and
  // fixtures builds too, so they match what members see. Real (backend)
  // builds already hid them.
  it("resolveAuthSocialProviders > fixtures > hides X, Microsoft and Connect Wallet", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "fixtures").map(
        (p) => p.id,
      ),
    ).toEqual(["facebook", "google", "line", "telegram", "apple"]);
  });

  it("resolveAuthSocialProviders > fixtures + MiniPay runtime > keeps Connect Wallet", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "fixtures", {
        minipayRuntime: true,
      }).map((p) => p.id),
    ).toContain("wallet");
  });

  it("resolveAuthSocialProviders > native fixtures > keeps every launched provider", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "fixtures", {
        nativeFacebookEnabled: false,
        nativeGoogleEnabled: false,
        platform: "android",
      }).map((p) => p.id),
    ).toEqual(["facebook", "google", "line", "telegram", "apple"]);
  });

  /*
   * Slice 2 of the admin toggles: the matrix from the API narrows what a build
   * already supports, and can never widen it.
   *
   * The API refuses an illegal write with 409, but the API and an installed
   * binary ship on different release cycles — a phone from six weeks ago has to
   * be unable to render an illegal screen even if the server is wrong or the
   * response was tampered with. So every guarantee here is enforced client-side
   * too, not assumed from the server.
   */
  describe("resolveAuthSocialProviders > remote availability", () => {
    const iosCompiled = {
      nativeAppleEnabled: true,
      nativeGoogleEnabled: true,
      platform: "ios",
    } as const;

    // The fail-safe default, and the single most important case: a failed fetch,
    // a timeout, or a first render before the request resolves all arrive here as
    // `undefined`, and all three must behave exactly as the build did before the
    // feature existed. Never "all on" (the 4.8 violation) and never "all off"
    // (nobody can sign in).
    it("given no remote matrix > then behaves exactly as the compiled build", () => {
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          platform: "web",
          remoteAvailability: undefined,
        }).map((p) => p.id),
      ).toEqual(["facebook", "google", "line", "telegram"]);
    });

    it("given an empty remote matrix > then changes nothing, since absence is not an opinion", () => {
      // Day one: the collection is empty. Reading absence as "off" would strip
      // every social button on first deploy.
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          platform: "web",
          remoteAvailability: {},
        }).map((p) => p.id),
      ).toEqual(["facebook", "google", "line", "telegram"]);
    });

    it("disables a supported provider when the matrix says false", () => {
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          platform: "web",
          remoteAvailability: { google: false },
        }).map((p) => p.id),
      ).toEqual(["facebook", "line", "telegram"]);
    });

    it("treats an explicit true as no change rather than as an instruction", () => {
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          platform: "web",
          remoteAvailability: { google: true, line: false },
        }).map((p) => p.id),
      ).toEqual(["facebook", "google", "telegram"]);
    });

    /*
     * The capability ceiling. A remote `true` cannot conjure a provider the
     * binary has no module for — LINE needs the native SDK probe (off here),
     * Telegram is a browser-only flow that can never complete natively, and Facebook's native credential reaches
     * Firebase as a web method and always fails. Surfacing any of them would be a
     * 2.1 App Completeness rejection, strictly worse than showing fewer buttons.
     */
    it("cannot enable a provider the platform does not support", () => {
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          ...iosCompiled,
          remoteAvailability: {
            facebook: true,
            line: true,
            telegram: true,
          },
        }).map((p) => p.id),
      ).toEqual(["apple", "google"]);
    });

    it("cannot enable Google on android when the build has no client ids", () => {
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          nativeGoogleEnabled: false,
          platform: "android",
          remoteAvailability: { google: true },
        }),
      ).toEqual([]);
    });

    it("narrows android to nothing when the matrix disables Google", () => {
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          nativeGoogleEnabled: true,
          platform: "android",
          remoteAvailability: { google: false },
        }),
      ).toEqual([]);
    });

    /*
     * THE case this whole precedence order exists for.
     *
     * The compiled check passes — this binary can do Apple — so the existing
     * `nativeAppleEnabled` guard does not fire. Apple is withdrawn afterwards, by
     * the matrix, leaving Google standing alone: precisely the state App Review
     * rejected on 2026-08-13. The rail must run after narrowing and take Google
     * with it.
     */
    it("withdraws Google too when the matrix disables Apple on iOS", () => {
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          ...iosCompiled,
          remoteAvailability: { apple: false, google: true },
        }),
      ).toEqual([]);
    });

    it("keeps Apple alone when the matrix disables only Google on iOS", () => {
      // Apple by itself is compliant: it IS the qualifying equivalent option.
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          ...iosCompiled,
          remoteAvailability: { google: false },
        }).map((p) => p.id),
      ).toEqual(["apple"]);
    });

    it("keeps Apple ordered first after narrowing", () => {
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
          ...iosCompiled,
          remoteAvailability: { apple: true, google: true },
        }).map((p) => p.id),
      ).toEqual(["apple", "google"]);
    });

    // Fixtures mode is the design-parity surface and must stay untouched by a
    // production matrix: it returns every launched provider regardless.
    it("ignores the matrix entirely in fixtures mode", () => {
      expect(
        resolveAuthSocialProviders(webAuthPage.socialProviders, "fixtures", {
          platform: "web",
          remoteAvailability: { google: false, line: false },
        }).map((p) => p.id),
      ).toEqual(["facebook", "google", "line", "telegram", "apple"]);
    });
  });

  it("resolvePayoutMethodTabs > backend > omits crypto payout tab", () => {
    expect(resolvePayoutMethodTabs("backend")).toEqual(["promptpay", "bank"]);
  });

  it("resolvePayoutMethodTabs > backend + MiniPay runtime > keeps crypto tab", () => {
    expect(
      resolvePayoutMethodTabs("backend", { minipayRuntime: true }),
    ).toEqual(["promptpay", "bank", "crypto"]);
  });

  it("resolvePayoutMethodTabs > backend + non-TH market > stablecoin is the ONLY rail (M1)", () => {
    // Stablecoin-only launch: Thai fiat tabs must not be offered to a VN/PH/LA
    // user — they would file THB withdrawals nobody can settle.
    expect(resolvePayoutMethodTabs("backend", { market: "VN" })).toEqual([
      "crypto",
    ]);
    expect(resolvePayoutMethodTabs("fixtures", { market: "PH" })).toEqual([
      "crypto",
    ]);
    for (const market of ["LA", "ID", "SG", "MY", "MM"] as const) {
      expect(resolvePayoutMethodTabs("backend", { market })).toEqual([
        "crypto",
      ]);
    }
    // TH keeps the historical MiniPay-runtime-only gate; an absent or
    // unknown market behaves like TH.
    expect(resolvePayoutMethodTabs("backend", { market: "TH" })).toEqual([
      "promptpay",
      "bank",
    ]);
    expect(resolvePayoutMethodTabs("backend", { market: undefined })).toEqual([
      "promptpay",
      "bank",
    ]);
  });

  /**
   * #2185 Phase 1b. A Create-country market is unknown to the eight compiled
   * SEEDED_COUNTRIES, so without the live registry it has no known rails and is
   * misread as stablecoin-only. The server's intake guard does pass the
   * registry, so the member would be shown only the crypto tab for a market
   * whose bank withdrawal the API accepts.
   */
  it("resolvePayoutMethodTabs > registry-only market with a bank rail > offers the bank tab", () => {
    const brazil = [
      {
        iso2: "BR",
        name: "Brazil",
        timezone: "America/Sao_Paulo",
        locale_ids: ["en" as const],
        payout_rails: ["bank" as const],
        fee_lane: "USD" as const,
      },
    ];

    expect(
      resolvePayoutMethodTabs("backend", { market: "BR", countries: brazil }),
    ).toEqual(["promptpay", "bank"]);

    // Without the registry the same market collapses to crypto-only.
    expect(resolvePayoutMethodTabs("backend", { market: "BR" })).toEqual([
      "crypto",
    ]);
  });

  it("resolvePayoutMethodTabs > registry not loaded yet > Thailand keeps its fiat tabs", () => {
    expect(
      resolvePayoutMethodTabs("backend", { market: "TH", countries: [] }),
    ).toEqual(["promptpay", "bank"]);
  });

  it("resolvePayoutMethodTabs > fixtures > keeps crypto tab", () => {
    expect(resolvePayoutMethodTabs("fixtures")).toEqual([
      "promptpay",
      "bank",
      "crypto",
    ]);
  });
});
