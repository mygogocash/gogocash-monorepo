import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("Remaining customer route parity", () => {
  it("route handoff > given deep-scan generic shells > then dedicated Expo screens own each Next.js flow", () => {
    const dedicatedRoutes = [
      {
        file: "app/age-verification.tsx",
        screen: "CustomerAgeVerificationScreen",
        oldScreen: "CustomerUtilityScreen",
      },
      {
        file: "app/membership.tsx",
        screen: "CustomerMembershipScreen",
        oldScreen: "CustomerUtilityScreen",
      },
      {
        file: "app/link-mycashback/my-cashback-sign-in.tsx",
        screen: "CustomerMyCashbackSignInScreen",
        oldScreen: "CustomerLinkCashbackScreen",
      },
      {
        file: "app/profile/offer.tsx",
        screen: "CustomerProfileOffersScreen",
        oldScreen: "CustomerProfileDetailScreen",
      },
      {
        file: "app/profile/cf-phone.tsx",
        screen: "CustomerProfilePhoneScreen",
        oldScreen: "CustomerProfileDetailScreen",
      },
      {
        file: "app/profile/verify-phone.tsx",
        screen: "CustomerProfilePhoneScreen",
        oldScreen: "CustomerProfileDetailScreen",
      },
    ] as const;

    for (const route of dedicatedRoutes) {
      const routeFile = readMobileFile(route.file);

      expect(routeFile).toContain(route.screen);
      expect(routeFile).not.toContain(route.oldScreen);
    }

    const ratingRoute = readMobileFile("app/profile/my-rating.tsx");

    expect(ratingRoute).toContain("Redirect");
    // Flag-aware alias: -> /credit-score when enabled, -> /profile when hidden.
    expect(ratingRoute).toContain("isCreditScoreEnabled");
    expect(ratingRoute).toContain("/credit-score");
    expect(ratingRoute).toContain("/profile");
    expect(ratingRoute).not.toContain("CustomerProfileDetailScreen");
  });

  it("auth callback > given a Firebase callback > then Expo exchanges or persists the handoff and redirects safely", () => {
    const callbackScreen = readMobileFile(
      "src/screens/CustomerAuthCallbackScreen.tsx",
    );

    expect(callbackScreen).toContain("useLocalSearchParams");
    expect(callbackScreen).toContain("persistMobileSessionIfEmpty");
    expect(callbackScreen).toContain("sanitizeCallbackPath");
    expect(callbackScreen).toContain("exchangeMobileAuthCode");
    expect(callbackScreen).toContain("createDevRawTokenSession");
    expect(callbackScreen).toContain("access_token");
    expect(callbackScreen).toContain('provider: "firebase"');
    expect(callbackScreen).toContain('auth_flow: "telegram"');
    expect(callbackScreen).toContain("router.replace(destination");
    expect(callbackScreen).not.toContain(
      "GoGoCash is completing the secure session handoff.",
    );
  });

  it("protected route gating > given native route protection > then Expo gates via Stack.Protected and a synchronous session read", () => {
    const rootLayout = readMobileFile("app/_layout.tsx");
    const tabsLayout = readMobileFile("app/(tabs)/_layout.tsx");
    const guardSession = readMobileFile("src/auth/useAuthGuardSession.ts");
    const stateFile = readMobileFile("src/components/CustomerRouteState.tsx");

    // Protected routes are gated natively, so the navigator stays mounted across navigations.
    expect(rootLayout).toContain("Stack.Protected");
    expect(rootLayout).toContain("guard={isAuthed}");

    const protectedListMatch = rootLayout.match(
      /PROTECTED_SCREEN_NAMES = \[([\s\S]*?)\] as const;/,
    );
    expect(protectedListMatch?.[1] ?? "").not.toContain('"wallet"');
    expect(protectedListMatch?.[1] ?? "").not.toContain('"favorite"');

    // Wallet, Favorites, and profile self-guard with `<Redirect>` so unauthenticated
    // taps reach `/login?callbackUrl=…` instead of falling back to home.
    // Wallet is a dock tab now (see wallet-is-a-tab.test.ts), guarded the same way.
    const walletRoute = readMobileFile("app/(tabs)/wallet.tsx");
    expect(readMobileFile("app/(tabs)/_layout.tsx")).toContain('name="wallet"');
    expect(walletRoute).toContain("Redirect");
    expect(walletRoute).toContain("buildProtectedLoginRedirect");
    const favoriteRoute = readMobileFile("app/favorite.tsx");
    expect(rootLayout).toContain('name="favorite"');
    expect(favoriteRoute).toContain("Redirect");
    expect(favoriteRoute).toContain("buildProtectedLoginRedirect");
    expect(favoriteRoute).toContain("if (!ready)");
    expect(favoriteRoute).toContain('variant="loading"');

    // The /profile tab self-guards: a Tabs.Protected fallback can only reach a sibling
    // tab, so unauthenticated access is redirected to /login from the screen instead.
    const profileRoute = readMobileFile("app/(tabs)/profile.tsx");
    expect(tabsLayout).toContain('name="profile"');
    expect(profileRoute).toContain("buildProtectedLoginRedirect");
    expect(profileRoute).toContain("router.replace");
    // Profile splits the hydrate window (!ready -> neutral loading) from logged-out
    // (ready && !isAuthed -> "Sign in required") so an authed user never sees a Sign-in
    // flash on cold start. The combined `!ready || !isAuthed` guard is the regression.
    expect(profileRoute).toContain("if (!ready)");
    expect(profileRoute).toContain("if (!isAuthed)");
    expect(profileRoute).toContain('variant="loading"');
    expect(profileRoute).not.toContain("if (!ready || !isAuthed)");
    // Wallet mirrors the loading treatment instead of a blank screen while hydrating.
    expect(walletRoute).toContain("if (!ready)");
    expect(walletRoute).toContain('variant="loading"');

    const bottomNav = readMobileFile(
      "src/components/CustomerMobileBottomNav.tsx",
    );
    expect(bottomNav).toContain("queueProtectedBottomNavWhileSessionHydrates");
    expect(bottomNav).toContain("handleBottomNavPress");
    // Native session hydrate is async (`ready: false`). Swallowing the press leaves Wallet/Profile
    // dead until the next tap — push the protected href so the route self-guard can run.
    expect(bottomNav).not.toMatch(/if\s*\(\s*!ready\s*\)\s*\{\s*return;\s*\}/);

    // Home re-exports the shared bottom nav — no second implementation to drift (#1148).
    const homeBottomNav = readMobileFile(
      "src/screens/home/CustomerMobileBottomNav.tsx",
    );
    expect(homeBottomNav).toContain(
      'from "@mobile/components/CustomerMobileBottomNav"',
    );
    expect(homeBottomNav).not.toContain(
      "queueProtectedBottomNavWhileSessionHydrates",
    );
    // Profile tab must not paint a blank scene while the login redirect settles.
    expect(profileRoute).toContain('variant="unauthenticated"');
    expect(profileRoute).toContain("Sign in required");

    // The guard signal is synchronous-correct on web (localStorage) and async on native.
    expect(guardSession).toContain("createAvailableSessionStore");
    expect(guardSession).toContain("readWebSessionSync");
    expect(guardSession).toContain("subscribeMobileSessionChange");
    expect(readMobileFile("src/auth/session.ts")).toContain(
      "window.localStorage.getItem",
    );

    // The shared route-state component still uses the Next typography tokens.
    expect(stateFile).toContain("ActivityIndicator");
    expect(stateFile).toContain("fontWeight: typography.titleWeight");
    expect(stateFile).toContain("lineHeight: typography.titleLineHeight");
    expect(stateFile).toContain("fontWeight: typography.bodyWeight");
    expect(stateFile).toContain("lineHeight: typography.bodyLineHeight");
  });

  it("auth callback loading > given Firebase session handoff states > then Expo uses the shared Next typography tokens", () => {
    const callbackScreen = readMobileFile(
      "src/screens/CustomerAuthCallbackScreen.tsx",
    );
    const stateFile = readMobileFile("src/components/CustomerRouteState.tsx");

    expect(callbackScreen).toContain("CustomerRouteState");
    expect(stateFile).toContain("ActivityIndicator");
    expect(callbackScreen).toContain("Signing you in");
    expect(callbackScreen).toContain("Signed in");
    expect(stateFile).toContain("fontWeight: typography.titleWeight");
    expect(stateFile).toContain("lineHeight: typography.titleLineHeight");
    expect(stateFile).toContain("fontWeight: typography.bodyWeight");
    expect(stateFile).toContain("lineHeight: typography.bodyLineHeight");
    expect(callbackScreen).not.toContain('fontWeight: "700"');
    expect(callbackScreen).not.toContain("lineHeight: 22");
  });

  it("mycashback sign-in > given the Next desktop reference > then Expo renders the method/verify/success linking flow", () => {
    const signInScreen = readMobileFile(
      "src/screens/CustomerMyCashbackSignInScreen.tsx",
    );

    expect(signInScreen).toContain("Select Your Preferred Link");
    expect(signInScreen).toContain("LinkOtpBoxes");
    expect(signInScreen).toContain("Verification successful");
    expect(signInScreen).toContain("AccountPageShell");
    expect(signInScreen).toContain("showProfileRail");
  });

  it("age verification > given the PDPA Next flow > then Expo validates over-20 birth dates", () => {
    const ageScreen = readMobileFile(
      "src/screens/CustomerAgeVerificationScreen.tsx",
    );

    expect(ageScreen).toContain("pdpaAgeVerifyTitle");
    expect(ageScreen).toContain("pdpaAgeVerifyBody");
    expect(ageScreen).toContain("pdpaAgeVerifyUnder20");
    expect(ageScreen).toContain("pdpaAgeVerifyIncompleteCode");
    expect(ageScreen).toContain("isOver20");
    // Birth date is entered via the BirthDateField calendar picker (web: native <input type="date">,
    // native: @react-native-community/datetimepicker), not a free-text TextInput.
    expect(ageScreen).toContain("BirthDateField");
  });

  it("withdraw method add/edit > given desktop > then Expo renders the AccountPageShell sub-page + wires ?id= edit prefill", () => {
    const moneyAction = readMobileFile(
      "src/screens/CustomerMoneyActionScreen.tsx",
    );
    // Desktop-only: the Add/Edit form renders inside the profile shell (rail), like the list + withdraw.
    expect(moneyAction).toContain('mode === "methodCreate" && isDesktop');
    expect(moneyAction).toContain("showProfileRail");
    // Edit reuses /method/create?id=<id>, prefilled from the shared withdraw-method fixture.
    expect(moneyAction).toContain("useLocalSearchParams");
    expect(moneyAction).toContain("isEditingMethod");
  });

  it("subscription routes > given Stripe is disabled locally > then Expo shows the real disabled billing contract", () => {
    const subscriptionScreen = readMobileFile(
      "src/screens/CustomerSubscriptionScreen.tsx",
    );

    expect(subscriptionScreen).toContain(
      "Stripe checkout is not enabled in this environment.",
    );
    expect(subscriptionScreen).toContain("GoGoPass Annual");
    expect(subscriptionScreen).toContain("49 THB");
    expect(subscriptionScreen).toContain("490 THB");
    expect(subscriptionScreen).toContain("No active subscription");
    expect(subscriptionScreen).toContain("Manage Subscription");
    expect(subscriptionScreen).not.toContain("Ready");
  });

  it("membership landing > given the Next savings + social-proof sections > then Expo renders the proof card and stat row", () => {
    const membershipScreen = readMobileFile(
      "src/screens/CustomerMembershipScreen.tsx",
    );
    const parityFixture = readMobileFile("src/design/webDesignParity.ts");

    expect(parityFixture).toContain("webMembershipLanding");
    expect(parityFixture).toContain("Annual saves you real money");
    expect(parityFixture).toContain("฿588");
    expect(parityFixture).toContain("฿490");
    expect(parityFixture).toContain("฿98 (~16%)");
    expect(parityFixture).toContain("220+");
    expect(parityFixture).toContain("Built for real shopping in Thailand");
    expect(parityFixture).toContain("per month on the flexible monthly plan");

    expect(membershipScreen).toContain("webMembershipLanding");
    expect(membershipScreen).toContain("styles.savingsSection");
    expect(membershipScreen).toContain("styles.socialSection");
    expect(membershipScreen).toContain(
      "webMembershipLanding.savings.youSaveValue",
    );
    expect(membershipScreen).toContain(
      "webMembershipLanding.socialProof.stats.map",
    );
  });

  it("profile detail routes > given offer and phone flows > then Expo keeps the Next data and OTP contracts visible", () => {
    const offerScreen = readMobileFile(
      "src/screens/CustomerProfileOffersScreen.tsx",
    );
    const offerModel = readMobileFile(
      "src/screens/guide/offer/offerGuideModel.ts",
    );
    const offerGuide = readMobileFile("src/screens/guide/offer/OfferGuide.tsx");
    const phoneScreen = readMobileFile(
      "src/screens/CustomerProfilePhoneScreen.tsx",
    );

    // #3673 — offer_id / deeplink / createdAt live on the fixture model + guide
    // rows; the screen wires copyToClipboard and resolveMyOfferRows.
    expect(offerModel).toContain("offer_id");
    expect(offerModel).toContain("deeplink");
    expect(offerModel).toContain("createdAt");
    expect(offerGuide).toContain("createdAt");
    expect(offerGuide).toContain("deeplink");
    expect(offerScreen).toContain("copyToClipboard");
    expect(offerScreen).toContain("resolveMyOfferRows");

    expect(phoneScreen).toContain("Link Your Phone Number");
    expect(phoneScreen).toContain("Verification Code");
    expect(phoneScreen).toContain("Invalid phone number");
    expect(phoneScreen).toContain("sendPhoneOtpWithRecaptcha(phoneE164)");
    expect(phoneScreen).toContain("linkVerifiedPhone");
    expect(phoneScreen).toContain("/profile/cf-phone");
    expect(phoneScreen).toContain("#00B14F");
  });

  it("rn web warnings > given account image screens > then resizeMode is passed as an Image prop", () => {
    const walletScreen = readMobileFile("src/screens/CustomerWalletScreen.tsx");
    const questScreen = readMobileFile("src/screens/CustomerQuestScreen.tsx");

    expect(walletScreen).not.toContain("resizeMode:");
    expect(questScreen).not.toContain("resizeMode:");
  });
});
