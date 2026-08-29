# GoGoTrack iOS — Safari Web Extension (peer to share sheet)

**Status: scoped, NOT approved to build (2026-08-29).**
Same two gates as
[gogotrack-ios-phase1-share-sheet-plan.md](./gogotrack-ios-phase1-share-sheet-plan.md).
DeviceActivity stays rejected —
[gototrack-ios-deviceactivity-spike.md](./gototrack-ios-deviceactivity-spike.md).
Do not file Family Controls. Do not lift the iOS GoGoTrack hide-gate.

Canonical ticket: GitHub #1582 / Linear GGC-266.

## What this is

An `SFSafariWebExtension` target bundled in the iOS app. WebExtension JS runs
on pages the member visits **in Safari**, matches a supported merchant host,
prompts “Activate cashback”, then mints through the existing
`POST /gototrack/detect` (`method: browser_url`, `platform: ios`) →
`POST /gototrack/activate` pair and sends the current tab (or the OS) through
the returned deeplink.

This is the only iOS mechanism that is *automatic after enablement* for
journeys that never open GoGoCash. Rakuten and Honey both ship this shape on
iOS Safari in 2026 (Rakuten Help, updated; Honey Help, 2026-04-10). That is
the review-precedent, not a guarantee we pass.

It does **not** see shopping inside the Shopee or Lazada **native apps**.

## Verified on main (2026-08-29, `c1d103b6`)

| Claim in #1582 | Current |
|---|---|
| iOS GoGoTrack hidden | `resolveGoGoTrackMode` returns `"hidden"` whenever `platformOS === "ios"` (`apps/app/src/config/featureFlags.ts:109-110`) |
| API already accepts iOS URL detection | `detectionMethods` includes `browser_url`; `detectionPlatforms` includes `ios` (`apps/api/src/gototrack/dto/detection-request.dto.ts:4-12`) |
| `s.shopee.co.th` is a universal-link domain | Confirmed live against Apple's CDN. App IDs `4558NDH7M8.com.beeasy.shopee.th` and enterprise variant. Paths include `"*"` and `"/"` after a short NOT-list. `/an_redir` is **not** excluded. |
| `invol.co` has no AASA | Apple CDN returns 404 for `invol.co` |
| `useFrameworks: "static"` | `apps/app/app.config.js:378` |
| Crypto payout tab not iOS-gated | `showCryptoPayoutTab` at `CustomerMoneyActionScreen.tsx:520` |
| Safari extension / share-sheet code | None. No `expo-share-intent` in `apps/app/package.json` |
| `docs/gototrack-ios-safari-extension-plan.md` | This file |

`@bacons/apple-targets` #194 (opened 2026-05-17) is still the dyld
`ReactNativeDependencies.framework` crash when an extension target is added
via that plugin. A **plain native** Safari Web Extension (no React Native in
the extension target) is the intended sidestep; that must be proven on an
EAS device build (milestone 0), not assumed.

## Ranking revision (why Safari is not automatically first)

#1582 ranked Safari extension first because it is the only *automatic*
detector. Deep research on 2026-08-29 adds a commercial constraint the
original ranking did not weigh:

**ShopBack Thailand's live Shopee offer excludes website orders**
(`shopback.co.th/shopee`, retrieved 2026-08-29): cashback is **not** paid for
`การสั่งซื้อบนเว็บไซต์`. Their own tips tell the member to start in the
ShopBack **app**, empty the Shopee cart, and complete the purchase in the
Shopee **app**.

That is ShopBack's deal, not Involve's. If Involve's Shopee TH offer has the
same web-order exclusion — which Gate 1 must answer — then:

- A Safari extension that keeps the member on `shopee.co.th` **in Safari**
  may mint a click and still pay **zero**.
- The money path is **open the Shopee app via a tracked universal link**
  (`s.shopee.co.th/an_redir?...`), which is the share-sheet / GoLink /
  `Linking.openURL` path, not in-Safari browsing.

Until Gate 1 and Gate 2 are posted, treat Safari as **complementary to
Safari-web merchants** (and a review-precedented onboarding surface), not as
the Shopee-TH primary earner.

## Entry-point matrix (updated)

| Option | URL signal | Covers Shopee **app** | Automatic after enable | Build risk | Notes |
|---|---|---|---|---|---|
| **Safari Web Extension** | Yes (Safari only) | No | Yes, after Settings + site permission | Native target; #194 if RN-linked | Strongest for Safari-web merchants. Weak for Shopee TH if web orders are excluded. |
| **Share sheet** | Yes (user shares) | Yes | No | `expo-share-intent` app-open must be public API (2.5.1) | Best URL-bearing path **from inside** Shopee/Lazada. Already scoped. |
| **In-app browser** | Yes | Only if we then `openURL` into the app | Only for journeys we start | JS + existing WebView | GoLink already covers paste-to-mint. Do not duplicate unless Gate 2 needs a visible hop. |
| **GoLink (already ships)** | Yes (paste) | Via `openURL` | No | None | iOS cashback today. Keep. |
| **Shortcuts “App Opened”** | **No URL** | Detects app launch only | Maybe, if Ask Before Running is off | None | Still not a mint path: we learn “Shopee opened”, not which product. iOS 26 can run App automations immediately; iOS 26.6 reports of breakage exist. Do not count on it for attribution. |
| DeviceActivity | Impossible | n/a | n/a | Entitlement | Settled rejected. Do not reopen. |

Out of scope (account revocation, Android collateral): VPN/`NEFilter`,
private-API app-open from extensions, silent clipboard reads.

## Gate 2 — technical protocol (do this first)

**Question:** when iOS opens a minted `https://s.shopee.co.th/an_redir?...`
URL on a phone with Shopee installed, does Involve record a click?

**Already known (not a substitute for the device test):**

1. AASA wildcard will hand `/an_redir` to `com.beeasy.shopee.th`. The GET
   does not hit Safari. Attribution therefore depends on the Shopee app
   parsing `affiliate_id` / `sub_id`.
2. Shopee's own TH partner docs tell publishers to prepend
   `https://s.shopee.co.th/an_redir?origin_link=` and append
   `affiliate_id` / `sub_id` — the format is **designed** for app landing.
3. AASA excludes `NOT /s/browser/*`. If Gate 2 fails, a Safari-only hop on
   that path is the first fallback to investigate — not `invol.co` (no AASA)
   and not `SFSafariViewController` / `WKWebView` (cookie-isolated).
4. Third-party networks claim “forced app redirect” with iOS tracking
   available. Circumstantial.

**Test (one afternoon, one device, one real Involve mint — never a
hand-built URL):**

1. On a phone with Shopee installed, signed into a **non-production**
   Involve / staging mint if available; otherwise a single founder-approved
   production mint.
2. Open the returned deeplink with `Linking.openURL` (same as
   `openAffiliateDeeplink`).
3. Confirm Shopee app opens.
4. In Involve dashboard, confirm a click (and later, if a ฿1 test order is
   approved, a conversion). Screenshot the click row. Redact amounts if
   needed; keep offer id + timestamp.
5. Repeat once with Shopee **uninstalled** (Safari hop) as the control.

Post yes/no + screenshots on #1582. A no changes the share-sheet *and*
extension activation click-out.

## Gate 1 — commercial (founder)

Open **our** Involve dashboard → Shopee Thailand offer → Terms.

Must answer, in writing on #1582:

1. Are **cashback / incentive / loyalty** publishers allowed on Shopee TH?
   Involve's Indonesia Shopee blog historically said cashback partners are
   **not** eligible. MY pages were the original report. TH is unverified in
   our account.
2. Are **website / m-web orders** commissionable, or app-only (ShopBack TH
   excludes website orders)?
3. Is **extension / software** traffic allowed?

ShopBack paying 0.1% on Shopee TH proves *someone* can run Shopee cashback
in Thailand. It does **not** prove *our Involve offer* allows it. Do not
spend relationship capital until Gate 2 is posted.

## Extension design (only if both gates clear and Safari is in the pick)

### Auth

Extension JS cannot see `expo-secure-store`. Position: **App Group keychain
item + `SFSafariWebExtensionHandler` native messaging** (public API). Scope
the group to the app + extension targets only. Session JWT stays
`typ: access`; never put a Firebase ID token on the wire
(`gogocash-identity`).

Fallback of “sign in again inside the popup” is rejected.

### Detection

Do not compile the merchant host list into the extension. Serve it (or pass
it at native-message time) so a merchant change is not a store release.
`merchant_domains` coverage is still an operational dependency (preview_url
fallback remains until production coverage is proven; #1719 tooling exists).

Match on host only. Send `browser_url` detect with the page URL. Never log
the destination URL to PostHog.

### Activation

On accept: `activate` → `tabs.update` to the minted URL **or** hand to the
OS via the native handler so universal links can open the Shopee app.
Gate 2 decides which. If web orders are excluded, the handler **must**
prefer `UIApplication.open` of the `s.shopee.co.th` mint, not an in-Safari
navigation to `shopee.co.th`.

Never overwrite an existing affiliate tag (Honey cookie-stuffing; 3.2.2(vii)).
Never compose an Involve URL on the client.

### Enablement

Safari extensions ship **off**. Budget an in-app walkthrough:
Settings → Apps → Safari → Extensions, then “Always Allow on Every Website”
(Rakuten's published steps). Single-digit-percent opt-in is the planning
number. The extension complements GoLink; it does not replace it.

### Build

Milestone 0 before any feature code: empty Safari Web Extension target,
EAS iOS build, install, launch **without** dyld crash. Prefer a native
Xcode target / config plugin that does **not** pull React Native into the
extension. `@bacons/apple-targets` is the known #194 landmine if it rewrites
main-app Embed Frameworks.

Every iteration is an EAS native build. No OTA.

### Review extras (on top of the share-sheet checklist)

- **4.4 / 4.4.1** — help/settings UI; description must say it detects
  supported merchant sites to offer cashback activation. No misleading
  “we track all shopping automatically in every app”.
- Privacy nutrition: **Browsing History, linked to the user**.
- Hide `showCryptoPayoutTab` on iOS for v1 (3.1.5(v)).
- Notes for Review: demo account, one merchant URL, enablement steps.
- FTC 16 CFR 255.5 disclosure in the store description (copy Honey/ShopBack).

## Effort (after gates)

| Milestone | Size | Gated on |
|---|---|---|
| 0. Empty extension target, EAS, launches on device | 1–2 days | nothing (de-risk #194) |
| 1. Host list + detect prompt | 3–4 days | domain coverage |
| 2. App Group JWT relay | 2–3 days | token-sharing design |
| 3. Activation click-out | 2 days | **Gate 2** |
| 4. In-app enablement walkthrough | 2 days | design |

## Suggested pick (provisional — fill after gates)

- **Keep GoLink.** Already the iOS earner.
- **Share sheet as the Shopee/Lazada-app entry** if Gate 2 is yes (URL from
  inside the merchant app → mint → `openURL`).
- **Safari Web Extension as the Safari-web entry** if Gate 1 says web
  orders pay. If Gate 1 says web orders do not pay, **do not build the
  extension for Shopee**; consider it only for merchants that pay on web.
- **Do not** lift `platformOS === "ios"` in `resolveGoGoTrackMode` until a
  real entry ships and `feature-hide-flags.test.ts` goes red→green.
- **Do not** request Family Controls.

## What is still blocked

- [ ] Gate 2 result on #1582 (Involve click yes/no + evidence)
- [ ] Gate 1 result on #1582 (Shopee TH cashback + web-order commission)
- [ ] Decision comment naming the entry point(s), mirrored to GGC-266
- [ ] Milestone 0 EAS receipt
- [ ] iOS gate lift (last, TDD)
