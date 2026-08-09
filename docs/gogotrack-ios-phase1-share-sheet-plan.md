# GoGoTrack iOS Phase 1 — share-sheet activation

**Status: scoped, NOT approved to build (2026-08-08).**
Two gates must clear first, and neither is an engineering task.

Replaces the rejected DeviceActivity track — see
[gototrack-ios-deviceactivity-spike.md](./gototrack-ios-deviceactivity-spike.md).

## The flow

Customer is in the Shopee iOS app → taps Share → picks GoGoCash → we match the
merchant from the URL → mint an affiliate link → open it.

Backend needs **no new work**: `detectionPlatforms` already includes `'ios'`,
`detectionMethods` already includes `'browser_url'`, and `normalizeDomain` +
`domainMatches` are implemented in `apps/api/src/gototrack/gototrack.service.ts`.

## 🚦 Gate 1 (commercial, blocks everything)

**Involve Asia's Shopee offer terms reportedly disallow cashback publishers,
with commission forfeiture as the stated penalty.** This was confirmed on the
Malaysia offer pages; **the Thailand offer terms must be checked in our own
Involve dashboard.**

If cashback publishing is not permitted on Shopee TH, this feature earns nothing
no matter how clean the plumbing is. Settle it with Involve/Shopee TH before any
engineering time goes in.

Owner: founder. Blocking.

## 🚦 Gate 2 (technical, one afternoon, blocks the design)

`s.shopee.co.th` **is a registered universal-link domain with wildcard paths**
(verified against Apple's associated-domains CDN). So when we open a minted
`an_redir` affiliate URL, iOS hands it straight to the Shopee app and **the GET
never reaches Shopee's server**.

The click is therefore only recorded if the Shopee app itself parses
`affiliate_id` / `sub_id` out of the incoming universal link. Shopee's public
docs are silent on this.

**The test:** take one real Involve Asia link, tap it from a device with the
Shopee app installed, confirm the click appears in the Involve dashboard.

- If it registers → the design below is correct and cheap.
- If it does not → we need a browser hop, and the latency/UX design changes
  materially. Re-scope before building.

Owner: engineering. Half a day. Do this first.

## Design (assuming both gates clear)

### Opening the link — do not overthink it

Use React Native's `Linking.openURL`. It calls `UIApplication.open` with empty
options, which is the OS-level user-instantiated open that affiliate networks
require for attribution. **No new dependency.** `openAffiliateDeeplink` already
does exactly this.

**Do not** route through `invol.co` — it publishes no apple-app-site-association
(Apple's CDN returns 404), so it drops the user into Safari and gambles on a 302
handing off to the merchant app. Reported as flaky.

**Do not** open in `SFSafariViewController` or `WKWebView`. Both are
cookie-isolated from Safari and from each other, and `SFSafariViewController`
renders the page rather than handing off to the app — the documented way to
lose the commission.

Mint on the merchant's own universal-link domain (`s.shopee.co.th`,
`c.lazada.co.th` / `s.lazada.co.th`).

### The share extension — the real architectural constraint

**An iOS Share Extension cannot legitimately open its containing app.** Apple
Frameworks Engineer, on the record: *"There's no supported way for you to launch
your app directly from App Extensions, except Today and Widgets."* The common
workaround walks the Obj-C runtime to reach `UIApplication.sharedApplication`,
which is non-public API use under guideline **2.5.1**.

⚠️ **This is the single thing to verify in the spike.** `expo-share-intent@8.0.1`
ships explicit SDK 57 support, and its whole purpose is getting shared content
into the app — so it must resolve this somehow. **Determine exactly how before
adopting it.** If it uses the runtime workaround, that is a submission risk we
are choosing, not a detail.

Two possible shapes, and the spike picks one:

1. **Extension as dumb courier** — write the URL to an App Group, let the app
   pick it up on next foreground. Safe, but the customer has to switch apps
   themselves, which hurts conversion.
2. **Extension does the whole job** — mint and open from inside the extension
   process. Extension targets are forced to `APPLICATION_EXTENSION_API_ONLY=YES`,
   so `UIApplication.shared.open` is unavailable there; needs its own network
   call and Keychain access-group sharing to read the JWT.

### Package choice

| Package | Verdict |
| --- | --- |
| **`expo-share-intent@8.0.1`** | **Candidate.** Only package with explicit, shipped SDK 57 support (peer `expo: ^57`; commit "support Expo SDK 57" landed 2026-07-03). Our `expo-constants ~57.0.7` and `expo-linking ~57.0.4` already satisfy its peers. |
| `expo-share-extension@5.0.6` | **Reject.** Compatibility table stops at SDK 54; SDK 55 and 56 issues still open; open New-Architecture crash (#117) and SDK 57 is New-Arch-only. Last publish 2026-02-23. |
| `@bacons/apple-targets@5.0.0` | **High risk here.** Supports a `share` target, but SDK 57 is unverified — its last functional commit predates SDK 57 and every example still pins `expo ^55`. Open issue **#194**: adding an extension target builds green on EAS then dyld-kills the app with `Library not loaded: ReactNativeDependencies.framework`. We set `ios: { useFrameworks: "static" }` unconditionally at `app.config.js:263` for the Firebase pods — that is exactly the framework-embedding surface the bug lives on. |

### Not OTA

A new extension target is native. Every iteration needs an EAS build; budget the
quota. This also means Phase 1 cannot ship behind an OTA flag flip.

## App Store review checklist

Nothing in the guidelines mentions affiliate, commission, rebate or cashback —
the business model itself is fine. These are the real risks:

- **3.1.5(v) — highest variance, and repo-specific.** *"Cryptocurrency apps may
  not offer currency for completing tasks."* We ship a crypto payout tab
  (`CustomerMoneyActionScreen.tsx:449`, `showCryptoPayoutTab`), and it is **not**
  platform-gated. "Cashback for clicks, paid in crypto" is the most rejectable
  framing available. **Consider hiding the crypto payout tab on iOS for v1.**
- **5.1.2(i)** — never gate cashback on the customer enabling ATT, push, or
  location. Apple names "monetary or other compensation" explicitly.
- **Framing** — App Review has unpublished stock language rejecting apps whose
  purpose is "perform digital tasks in exchange for compensation." Present the
  product as *shop as normal, get cash back on real purchases*, never as
  *complete actions to earn*.
- **5.1.1(vii)** — the affiliate hop must be visible; no hidden or zero-size
  `SFSafariViewController`.
- **4.4** — the extension must ship help/settings UI.
- **2.3.1(a)** — describe the share extension with specificity in Notes for
  Review, with a demo URL and test account. Unfound extensions are a classic
  rejection.
- **Privacy label** — declare **Browsing History, linked to the user**. The
  extension necessarily sends the merchant URL to our server. Rakuten, Honey and
  ShopBack all declare this.
- **ATT** — not required by the mint itself. Rakuten and PayPal Honey ship with
  no "Data Used to Track You" section at all. What forces the prompt is an
  ads/attribution SDK stack (Meta, Google Ads, Singular class), not the affiliate
  flow. Keep those out of the binary.
- **Silent-failure landmine** — if any bundled SDK's privacy manifest lists our
  redirect host under `NSPrivacyTrackingDomains`, iOS 17+ fails that request
  whenever ATT is declined, and the mint breaks with a *network* error rather
  than a policy one. Mint on a first-party `gogocash.co` domain and do the hop
  server-side.
- **FTC 16 CFR 255.5** requires disclosing the commission relationship, and
  255.0(f) requires it be "unavoidable" in an interactive medium. Honey and
  ShopBack both put it in the App Store description — copy that, and repeat it on
  the mint confirmation sheet.
- **Do not overwrite an affiliate tag the user already has.** That is the Honey
  cookie-stuffing theory (still live in N.D. Cal. after the Nov 2025 dismissal
  with leave to amend) plus guideline 3.2.2(vii). Mint only when no existing
  affiliate parameter is present, or disclose the override.
- **Amazon is out as a launch merchant.** Associates §6(g) bans offering any
  incentive for using Special Links, and §5 bans them in client-side software.

## Sequencing

1. **Gate 1** — Involve/Shopee TH cashback-publisher terms (founder, blocking).
2. **Gate 2** — universal-link attribution test with a real Involve link
   (engineering, half a day, blocking).
3. **Spike** — stub extension target on a branch: confirm `expo-share-intent`'s
   app-open mechanism is public API, and confirm it builds and launches with
   `useFrameworks: "static"`. This is where issue #194 either bites or does not.
4. **Contract** — define the extension → app payload and the mint request shape.
   Reuses `POST /gototrack/detect` with `method: 'browser_url'`, `platform: 'ios'`.
5. **Build + EAS** — extension, help/settings UI, disclosure copy.
6. **Lift the gate** — `resolveGoGoTrackEnabled` drops its `"ios"` branch only
   when a real activation path ships.

No estimate past step 3 — steps 1–3 can each invalidate the design, and quoting
a number through unresolved gates would be fiction.

## Open items independent of Phase 1

- The app registers **no** `addNotificationResponseReceivedListener` anywhere,
  so the iOS local-notification fallback in `GototrackLiveActivityModule` taps
  into nothing.
- `handleGoGoTrackPromptDeepLink` has zero callers; `app/gototrack/activate.tsx`
  duplicates its logic **without** the account-scope ownership check the bridge
  performs. Money-path divergence, worth its own ticket.
