# Plan: AdMob mediation for rewarded ads (ads plan step 5)

Date: 2026-10-24. Status: **prepared, not implemented.** The founder said "for 5
let's prepare it for now" (ads plan order 1, 6, 2, then 5). Nothing in this plan
changes the app, the API or a console until the founder starts it.

## TL;DR

- **Recommended first network: Pangle (bidding, Pangle ROW).** GoGoCash is not
  a game, and Pangle is the one network whose own docs recommend rewarded video
  for non-gaming apps (tools, e-commerce) while also carrying the strongest
  SEA demand. Liftoff Monetize (also documents rewarded ads in non-gaming apps)
  is second; AppLovin (lightest setup, but its docs frame rewarded around games)
  is third. All three go in one build and are switched on one at a time by
  AdMob A/B test.
- **Meta Audience Network is not viable for v1.** The founder's Monetization
  Manager property offers no rewarded video for this non-gaming app (only
  "Rewarded interstitial (Gaming apps only)"), and Meta would not see our
  requests anyway: every request is non-personalised and AdMob says Meta "don't
  receive non-personalized requests". AdMob needs nothing from Meta. Unity Ads
  is bidding-only since its waterfall ended on 31 Jan 2026 and its docs are
  written for games; wave 2 at best.
- **Ship the adapters on react-native-google-mobile-ads 16.3.4, not a core
  upgrade.** Newer adapters pull `play-services-ads` 25.4.0+, the exact
  coordinate that broke every Android release build in #2321 and that
  `expo-go-compatibility.test.ts` freezes. Adapter versions that resolve to
  25.0.0 exist for every network we want (table in section 2).
- **Expected output:** one native build (1.0.13, after 1.0.12 / #3955) with
  Pangle, Liftoff and AppLovin adapters compiled in, turned on one at a time
  from the AdMob console. Success = higher fill rate and earnings per finished
  ad than the AdMob-only baseline from #4005, with every mediated view still
  minting through SSV. Rollback is a console toggle, no build.

## Sequencing

1. **#4005 (step 6) first.** Its two-week AdMob-only window (due about
   7 Nov 2026) is the control group this plan measures against. Starting
   mediation inside that window would spoil both.
2. **1.0.12 (#3955, native Facebook sign-in) ships without mediation.** The
   adapters change the binary, and `runtimeVersion` follows the app version, so
   they need their own version bump (1.0.13) and a store build. They can never
   reach members by OTA.
3. Owner account setup (section 3) can start now; it has approval lead time and
   touches no code.

## Current state (verified on `main`, 24 Oct 2026)

| Fact | Where |
| --- | --- |
| `react-native-google-mobile-ads` pinned to exactly `16.3.4`; it resolves Google Mobile Ads (GMA) Android `25.0.0` and iOS `13.1.0` from its own `package.json` (`sdkVersions`). The iOS pod pins `Google-Mobile-Ads-SDK` exactly. | `apps/app/package.json`, `node_modules/react-native-google-mobile-ads/package.json`, `RNGoogleMobileAds.podspec` |
| The pin is a deliberate freeze: 16.4.0 moved Android to `play-services-ads` 25.4.0, whose AARs carry Kotlin metadata 2.3.0; RN 0.86's Kotlin 2.1.20 could not read it and every Android release build failed (#2321, fixed by #2323). Dependabot ignores all RNGMA updates. | `apps/app/src/__tests__/expo-go-compatibility.test.ts`, `.github/dependabot.yml` |
| Local plugins own the ads config; the vendor Expo plugin is not registered. Android: App ID meta-data, `DELAY_APP_MEASUREMENT_INIT`, `AD_ID` permission. iOS: `GADApplicationIdentifier`, delayed measurement, ATT string, 50 `SKAdNetworkItems`. | `apps/app/plugins/withRewardedAdsAndroid.js`, `apps/app/plugins/withRewardedAdsIos.js`, `apps/app/app.config.js` |
| `expo-build-properties` 58.0.10 sets `ios.useFrameworks: "static"`, Android R8 minify + resource shrink, compileSdk 37 / targetSdk 36. | `apps/app/app.config.js` |
| Every ad request is non-personalised and carries SSV options (`userId`, `customData` = permit id). SDK init happens on the first Watch tap, after ATT on iOS. | `apps/app/src/ads/rewardedAdGoogleAdapter.ts`, `rewardedAdClient.nativeFactory.ts` |
| SSV is the only mint. The API verifies the signature, checks `ad_unit` against `ADMOB_REWARDED_AD_UNIT_IDS`, ignores `reward_amount` (points come from `REWARDED_ADS_POINTS`), parses but neither checks nor stores `ad_network`. | `apps/api/src/ads/rewarded-ads-ssv.ts`, `rewarded-ads.service.ts`, `rewarded-ads-enabled.ts` |
| The client reports "minted" only when `GET /ads/rewarded/status` shows a new grant, so a view without an SSV callback earns the member nothing. | `apps/app/src/ads/playRewardedAd.ts`, `knowledge/rewards/rewarded-ads.md` |
| `app-ads.txt` holds one Google line, and its test fails on any second line or any non-`DIRECT` line. | `apps/app/public/app-ads.txt`, `apps/app/src/__tests__/app-ads-txt.test.ts` |
| Privacy Notice 3.3 (bundled) names Google AdMob in section 4.7, the processor table and purpose row 15. The processor registry spec fails if a registered processor is marked disclosed but not named in the notice. | `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts`, `apps/api/src/legal-documents/data-processor-registry.ts` (+ `.spec.ts`), `legal-baseline-hashes.ts` |
| AdMob console (founder, 24 Oct): two rewarded units (Android `ca-app-pub-5764948750549562/6198877100`, iOS `ca-app-pub-5764948750549562/9016380623`), SSV to `https://api.gogocash.co/ads/rewarded/ssv`, 0 mediation groups, no frequency cap, eCPM floor "Google optimized". | AdMob console |

## Decisions for the founder (Gate 1)

### D1. SDK baseline for the adapters

| Option | Solution | Expected output | Risk | Main tradeoff |
| --- | --- | --- | --- | --- |
| **A (recommended)** | Stay on RNGMA 16.3.4. Pin each adapter to the newest version whose Android POM needs `play-services-ads` <= 25.0.0 and whose iOS pod accepts GMA 13.1.0. | Mediation ships with zero change to the core ad SDK; the #2321 freeze holds. | Low. Adapters are proven against GMA 25.0.0 / iOS 13.x. | Network SDKs are 7 to 9 months old (Q1 2026 builds). Later adapter bumps need option B first. |
| B | Bump RNGMA to 17.4.x (GMA Android 25.5.0, iOS 13.10.0), then use the adapters Google tests against it. | Newest network SDKs; `ad.responseInfo.loadedAdapterResponse.adSourceName` gives per-network client analytics. | Medium. Lifts the #2321 freeze on the money path days after ads went live. 17.0.0 is a major ("requires React Native 0.76+, the New Architecture, iOS 15.1, and Android API 24"). RN 0.88 pins Kotlin 2.2.0, which by the freeze's own one-minor rule should read 2.3.0 metadata, but no finished Android build proves it. | Two native risks in one build; harder to attribute a regression. |
| C | Option B plus Invertase's new `@react-native-google-mobile-ads/<network>` packages (applovin, facebook, pangle, unity, vungle, mintegral, inmobi, moloco, yandex), which autolink the official adapter. | Adapter versions move in lockstep with core. | As B. Peer `react-native-google-mobile-ads >=17.0.0`, so impossible on 16.3.4. Each adds a small native module; Pangle and Mintegral still need their Maven repos added by hand. | Less control over individual pins; a new dependency family. |

**Executive pick: A.** It is the smallest change that proves mediation, keeps the
freeze that has already cost one broken release, and leaves B as a separate,
attributable native build once an Android release build on 17.x has FINISHED.
Reversibility: A is undone by deleting the plugin entry in the next build; the
adapters are dormant anyway until an AdMob mediation group maps them.

### D2. Which networks go in the first build

Recommended: **Pangle, Liftoff Monetize, AppLovin** compiled into 1.0.13;
A/B test Pangle first, then Liftoff, then AppLovin. Each adapter does nothing
until AdMob maps it, so carrying three costs no extra build. The cost is
upfront: all three must be in the privacy notice, Data safety and App Privacy
before the build ships (section 4). The alternative is Pangle only, which cuts
the privacy and account work to a third but needs another store build to add
anything.

### D3. Meta Audience Network: not viable for v1, no decision needed

Two independent blockers, either one enough:

1. **No rewarded format for us.** In Meta Monetization Manager the GoGoCash
   property (business `2396281177134952`, property `1939099230313764`, iOS and
   Android apps added, no placements created) offers only Banner,
   Interstitial, Medium rectangle, Native, Native banner and "Rewarded
   interstitial (Gaming apps only)". There is no rewarded video placement for a
   non-gaming app, so Meta cannot fill our rewarded units. (Meta's public
   ad-format guide states no eligibility rule either way; the console is the
   authority.)
2. **No requests reach Meta.** Meta only bids on personalised requests; ours
   are all non-personalised.

AdMob needs nothing from Meta: no placement, no adapter, no mapping. The
property can stay idle. Meta becomes a candidate again only if we ever add a
non-rewarded format (banner, interstitial, native), which is not planned.

## 1. Networks for Thailand / SEA rewarded video

GoGoCash is a non-gaming (cashback / shopping) app, so the first filter is
whether a network serves rewarded video to non-gaming apps at all; Meta shows
that this cannot be assumed. The second is whether it sees our requests, which
are all non-personalised. No public source gives per-network rewarded eCPMs for
Thailand, so beyond those two filters the AdMob A/B test (section 6) is the
arbiter.

"Gets our requests": AdMob sends secure signals to bidding sources on
non-personalised requests by default ("Secure signals for non-personalized
ads", AdMob Help 11556288), except sources such as Meta that "don't receive
non-personalized requests".

| Network | Rewarded via AdMob | Rewarded video for non-gaming apps, per the network's own docs | Gets our requests? | SEA fit (our assessment, unmeasured) | Owner setup | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| **Pangle** (ByteDance) | Bidding (Pangle ROW covers Thailand) + waterfall | **Yes, explicitly.** Pangle's "Non-gaming App Monetization" recap names "tools, multimedia apps, and e-commerce apps" and lists "implementing rewarded video ads" as a key strategy; non-gaming apps "can follow the lead of gaming apps" | Yes | Strongest SEA-specific demand (TikTok advertiser base) | Medium: app + In-App Bidding placement per platform; Android needs `https://artifact.bytedance.com/repository/pangle/` | **Wave 1, first** |
| **Liftoff Monetize** (ex-Vungle) | Bidding + waterfall | **Yes.** Liftoff's "Busting Ad Monetization Myths in Non-Gaming Apps" (21 Jan 2025) gives rewarded-ad placements in non-gaming apps (Audiomack: saving, lyrics, sleep timer) | Yes | Strong rewarded video, APAC presence | Medium: app + placement reference ID per platform | **Wave 1, second** |
| **AppLovin** | Bidding + waterfall | **Not stated either way.** AppLovin's own pages describe rewarded as watching "for in-game rewards"; no category gate exists in AdMob bidding setup ("Bidding doesn't require app or zone setup") | Yes | Largest rewarded-video demand pool, mostly game-install advertisers | Lowest: SDK key only | **Wave 1, third** (cheap to carry; the A/B test decides) |
| Unity Ads | Bidding only (waterfall "ends January 31, 2026") | **Not stated.** Unity's docs are "Built for game developers" and every rewarded example is in-game; the FAQ has no rule for non-game apps | Yes | Game demand | Low | Wave 2 at best |
| Mintegral | Bidding + waterfall | **Not stated.** Mintegral's non-gaming monetization post (15 Jan 2025) does not mention rewarded formats; its AdMob announcement lists rewarded generally | Yes | Strong APAC | Medium; own Maven repo, large SDK | Wave 2 candidate |
| InMobi | Bidding + waterfall | Not researched for this plan | Yes | Strong India / SEA | Medium | Wave 2 candidate |
| Meta Audience Network | Bidding only (since 2021) | **No.** Monetization Manager offers this app no rewarded video, only "Rewarded interstitial (Gaming apps only)" (D3) | **No** | n/a | n/a | **Not viable (D3)** |

**Bidding, not waterfall, for everything.** Bidding sources compete in a real
auction against AdMob Network per impression, need no manual eCPM per country,
and for AppLovin and Pangle need no reporting keys or zone IDs. Waterfall would
add per-network eCPM upkeep for no gain at our volume. Keep AdMob Network in
every group and leave the floor on "Google optimized".

**Why Pangle first, not AppLovin:** AppLovin is less setup (one key, no Maven
repo, Google's adapter needs no code), but its demand and its own material are
built around games, and nothing it publishes says it buys rewarded video in a
shopping app. Pangle is the only candidate that documents rewarded video for
non-gaming apps and has the SEA advertiser base, so it is the most likely to
lift fill and earnings for a Thai cashback app. The extra setup (app and
placement per platform, one Maven repo) is a one-time cost. Liftoff follows for the same documented
reason; AppLovin rides along in the build because carrying it costs almost
nothing and the A/B test, not our guess, should rule it out.

## 2. Adapter integration in this Expo / config-plugin setup

### 2.1 Constraints found

- **The vendor's Expo example does not work on our version.** The 16.3.4
  `docs/mediation.mdx` shows `expo-build-properties` keys `android.dependencies`
  and `ios.pods`. `expo-build-properties` 58.0.10 defines neither (it has
  `ios.extraPods` and `android.extraMavenRepos`), and its schema does not set
  `additionalProperties: false` at that level, so those keys would be silently
  ignored and the adapters would simply be missing. Android dependencies need a
  local `withAppBuildGradle` plugin (the same `mergeContents` pattern as
  `withPlayAndroidWindow.js`).
- **Gradle resolves `play-services-ads` upward.** RNGMA declares
  `implementation play-services-ads:25.0.0` with no override, so any adapter
  whose POM asks for 25.4.0 silently upgrades the whole app to it: the #2321
  failure, without touching `package.json`. Every Android pin below was checked
  against its POM.
- **CocoaPods fails loudly instead.** RNGMA pins `Google-Mobile-Ads-SDK` exactly
  (13.1.0); an adapter pod requiring `~> 13.3` or `~> 13.6` makes `pod install`
  fail. (`$RNGoogleMobileAdsSDKVersion` can override the pin, but that is
  option B by another name.)
- iOS builds use static frameworks; every adapter pod must install and link
  under `useFrameworks: "static"` (prove with a local simulator build).
- Android release builds run R8; Pangle documents its own ProGuard guidance.

### 2.2 Versions

**Option A (recommended): compatible with RNGMA 16.3.4** (GMA Android 25.0.0,
iOS 13.1.0). Checked 24 Oct 2026 against Google Maven POMs and CocoaPods trunk
podspecs.

| Network | Android coordinate | POM `play-services-ads` | iOS pod | Pod GMA requirement |
| --- | --- | --- | --- | --- |
| Pangle | `com.google.ads.mediation:pangle:7.9.1.1.0` (SDK `com.pangle.global:pag-sdk` from the ByteDance repo) | 25.0.0 | `GoogleMobileAdsMediationPangle` `7.9.1.1.0` | `~> 13.0` |
| Liftoff Monetize | `com.google.ads.mediation:vungle:7.7.1.0` | 25.0.0 | `GoogleMobileAdsMediationVungle` `7.7.2.0` | `~> 13.0` |
| AppLovin | `com.google.ads.mediation:applovin:13.6.1.0` | 25.0.0 | `GoogleMobileAdsMediationAppLovin` `13.6.1.0` | `~> 13.0` |
| Unity Ads (wave 2) | `com.google.ads.mediation:unity:4.17.0.0` | 25.0.0 | `GoogleMobileAdsMediationUnity` `4.18.1.0` | `~> 13.0` |

The next versions up break the constraint: Pangle 7.9.1.2.0 (25.1.0) and iOS
7.9.1.1.1 (`~> 13.3.0`); Liftoff 7.7.2.0 (25.1.0) and iOS 7.7.2.1
(`~> 13.3.0`); AppLovin 13.6.2.1 (25.4.0) and iOS 13.6.4.0 (`~> 13.3`). No
Meta adapter: D3.

**Option B (later): for RNGMA 17.4.x** (GMA Android 25.5.0, iOS 13.10.0). These
are the pins Invertase ships in its 17.4.0 adapter packages: Pangle
`8.3.0.4.0` / pod `8.3.0.8.0`; Liftoff `7.7.8.1` / `7.7.7.0`; AppLovin
`13.6.4.2` / `13.6.4.0`; Unity `4.20.1.0` / `4.20.1.0`. Re-check at
implementation time: each Android POM must ask for <= the core's
`play-services-ads`, each pod's GMA requirement must accept the core's pin.

### 2.3 Config-plugin change sketch (option A)

One table is the single source of truth for Gradle dependencies, Maven repos,
pods and SKAdNetwork IDs.

```js
// apps/app/plugins/withAdMobMediation.js
// AdMob mediation adapters (ads plan step 5). Pins stay on the
// play-services-ads 25.0.0 / Google-Mobile-Ads-SDK 13.1.0 line that
// react-native-google-mobile-ads 16.3.4 resolves (#2321 freeze): Gradle
// silently upgrades the app to the highest play-services-ads any adapter POM
// asks for. Adapters stay dormant until an AdMob mediation group maps them.

const {
  createRunOncePlugin,
  withAppBuildGradle,
} = require("@expo/config-plugins");
const {
  mergeContents,
} = require("@expo/config-plugins/build/utils/generateCode");

const APP_GRADLE_TAG = "gogocash-admob-mediation";

const MEDIATION_ADAPTERS = [
  {
    network: "pangle",
    android: "com.google.ads.mediation:pangle:7.9.1.1.0",
    mavenRepo: "https://artifact.bytedance.com/repository/pangle/",
    iosPod: { name: "GoogleMobileAdsMediationPangle", version: "7.9.1.1.0" },
  },
  {
    network: "liftoff",
    android: "com.google.ads.mediation:vungle:7.7.1.0",
    iosPod: { name: "GoogleMobileAdsMediationVungle", version: "7.7.2.0" },
  },
  {
    network: "applovin",
    android: "com.google.ads.mediation:applovin:13.6.1.0",
    iosPod: { name: "GoogleMobileAdsMediationAppLovin", version: "13.6.1.0" },
  },
];

function applyMediationAppBuildGradle(contents, adapters = MEDIATION_ADAPTERS) {
  const merged = mergeContents({
    src: contents,
    tag: APP_GRADLE_TAG,
    anchor: /dependencies\s*\{/,
    offset: 1,
    comment: "//",
    newSrc: adapters
      .map((adapter) => `    implementation("${adapter.android}")`)
      .join("\n"),
  });
  if (!merged.didMerge && !contents.includes(`@generated begin ${APP_GRADLE_TAG}`)) {
    throw new Error("app/build.gradle has no dependencies { }; cannot add AdMob mediation adapters");
  }
  return merged.contents;
}

function withAdMobMediation(config, { adapters = MEDIATION_ADAPTERS } = {}) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== "groovy") {
      throw new Error("AdMob mediation adapters expect a Groovy app/build.gradle");
    }
    cfg.modResults.contents = applyMediationAppBuildGradle(cfg.modResults.contents, adapters);
    return cfg;
  });
}

module.exports = createRunOncePlugin(withAdMobMediation, "withAdMobMediation", "1.0.0");
module.exports.MEDIATION_ADAPTERS = MEDIATION_ADAPTERS;
module.exports.applyMediationAppBuildGradle = applyMediationAppBuildGradle;
module.exports.mediationIosPods = (adapters = MEDIATION_ADAPTERS) =>
  adapters.map((adapter) => adapter.iosPod);
module.exports.mediationMavenRepos = (adapters = MEDIATION_ADAPTERS) =>
  adapters.filter((adapter) => adapter.mavenRepo).map((adapter) => adapter.mavenRepo);
```

`apps/app/app.config.js`:

```js
const {
  mediationIosPods,
  mediationMavenRepos,
} = require("./plugins/withAdMobMediation");

// in the existing expo-build-properties entry
android: { /* existing keys */ extraMavenRepos: mediationMavenRepos() },
ios: { useFrameworks: "static", extraPods: mediationIosPods() },

// after ./plugins/withRewardedAdsAndroid and ./plugins/withRewardedAdsIos
"./plugins/withAdMobMediation",
```

No adapter needs Android manifest meta-data or an app ID of its own: AppLovin
stopped reading its SDK key from the manifest in adapter 12.1.0.0, and the
Pangle, Liftoff and Unity pages list no manifest entries; their IDs live in the
AdMob mapping. Google's pages list no required code for AppLovin or Liftoff
with Thai traffic (the privacy calls they document are for US-state and EEA
users, which we do not serve).

### 2.4 SKAdNetwork IDs

`withRewardedAdsIos.js` carries Google's 50 IDs. Each wave-1 network publishes
its own list (AppLovin's JSON at
`https://skadnetwork-ids.applovin.com/v1/skadnetworkids.json` held 152 IDs on
24 Oct 2026; Pangle and Liftoff publish theirs in their iOS integration docs).
Merge them into a second, deduplicated constant (for example
`MEDIATION_SKADNETWORK_IDS` in `withAdMobMediation.js`) that
`applyRewardedAdsIosInfoPlist` appends, with the source URL and fetch date in a
comment. Missing IDs do not stop ads; they stop install attribution for that
buyer on iOS, which lowers its bids.

### 2.5 What else the build must prove

- Android merged manifest: no new dangerous permission. `knowledge/compliance/system-consent.md`
  says location is never requested; anything an SDK adds goes into
  `android.blockedPermissions` or the build stops.
- `./gradlew :app:dependencyInsight --dependency play-services-ads --configuration releaseRuntimeClasspath`
  resolves 25.0.0.
- iOS `pod install` + Release simulator build pass with static frameworks.
- APK / IPA size delta per adapter, reported in the PR.

### 2.6 Version and OTA isolation

Bump `version` to `1.0.13` in `apps/app/app.config.js` with the usual history
comment ("1.0.13: AdMob mediation adapters ... a 1.0.12 binary has none, so this
JS must never OTA onto it"). The JS does not change, but the house rule is that
a native dependency change gets its own runtime.

## 3. Owner (human) steps

Accounts are free. Each network needs company details, a payout method and
(for the US companies AppLovin and Liftoff) a tax form, typically W-8BEN-E for
a Thai company.

**Pangle (first)**
1. Create a Pangle account; add the Android and iOS apps (store links) and note
   each **App ID**. Allow time in case Pangle reviews the app before it serves.
2. Create one **rewarded video** placement per app, pricing type **In-App
   Bidding**; note each **Ad Placement ID**. If the rewarded video format is not
   offered for this app (the Meta trap), stop and report it before going on.
3. Send Pangle's `app-ads.txt` lines to engineering (section 4).
4. Category blocks and test mode in the Pangle UI (AdMob's own blocking only
   reaches a bidding source if its "ad filtering" setting applies Google's
   policy).

**Liftoff Monetize (second)**
1. Create a Liftoff Monetize publisher account; add both apps; note each
   **App ID**.
2. Create one **rewarded** placement per app (same check: rewarded must be
   offered); note each **Reference ID**.
3. Category blocks and test mode in the Liftoff dashboard; send its
   `app-ads.txt` lines to engineering.

**AppLovin (third)**
1. Create a publisher account at applovin.com (company, payout, tax).
2. Account > Keys: copy the **SDK Key** (the **Report Key** is only for
   waterfall, which we do not use). Enable test mode for the test devices.
3. Category blocks in AppLovin.

**Meta: nothing.** AdMob needs no Meta placement, adapter or mapping. Leave the
existing Monetization Manager property idle (D3).

**AdMob**
1. Accept the **Ads Data Processing Terms** if not already accepted. Without
   them "AdMob will stop sending secure signals on bid requests from SDK-based
   ad sources".
2. Mediation > **Bidding sources**: for each network, sign the partnership
   agreement, confirm "Secure signal sharing" is on, and turn on **ad
   filtering** where offered so our blocking controls apply.
3. Create **two mediation groups**, format **Rewarded**: one Android (unit
   `.../6198877100`), one iOS (unit `.../9016380623`), country targeting
   Thailand (or all). Keep AdMob Network in. Third-party sources are added
   in the Bidding card with their mappings (Pangle: App ID + Ad Placement ID
   under **Pangle ROW**; Liftoff: App ID + Reference ID; AppLovin: SDK Key),
   but only through step 7.
4. On each rewarded ad unit's **Server-side verification** setting, tick **"Apply
   to all networks in Mediation groups"** (console label as reported by the
   founder; Google's public SSV docs do not describe it, so the proof is a
   callback in section 5). Leave the reward setting's "overrides rewarded
   settings provided by third-party ad networks" checkbox on (the default).
5. Privacy & messaging: add each partner to the GDPR and US-state ad partner
   lists (Google asks for this; harmless for Thai-only traffic).
6. Test devices: register the founder's Android and iOS devices under Settings
   > Test devices, with an **ad inspector gesture**. Ad inspector then opens on
   a shake or flick with no code; its "single ad source testing" forces one
   network at a time (it covers what the old Mediation Test Suite SDK did, so
   that SDK is not needed).
7. Once the build is live: add Pangle, then Liftoff, then AppLovin, each
   through the mediation group's **A/B test** rather than straight into
   production.

## 4. Privacy and store work (must ship with or before the 1.0.13 build)

- **Privacy Notice 3.4.** Section 4.7 says "we and our advertising processor
  Google AdMob may process". Rewrite to name Google AdMob and the ad networks it
  selects for a given ad (Pangle, Liftoff Monetize, AppLovin), the same data
  categories, and the cross-border transfer each implies (Pangle is a ByteDance
  company; confirm its processing location with Pangle's terms). Update the
  processor table rows (EN and TH) and purpose row 15. Legal Management
  publishes the bytes; record the new SHA in `legal-baseline-hashes.ts`. The
  lawful basis stays consent collected at the Watch tap.
- **Processor registry.** One entry per network in
  `data-processor-registry.ts`, `integration: 'apps/app/plugins/withAdMobMediation.js'`,
  `disclosure: disclosed` only once 3.4 is the bundled notice (the spec enforces
  this). Until then the entries are `undisclosed` with `trackedBy` this issue.
- **Play Data safety** (`apps/app/store/play/DATA_SAFETY.md`): add Pangle,
  Liftoff and AppLovin as recipients of **Device or other IDs** (shared,
  Advertising), plus whatever each SDK's own Play Data safety guidance lists
  (approximate location, app interactions, diagnostics are typical; copy from
  each vendor's page, do not guess). The note that Google's own SDK data types
  must be added before ads go on is still open and belongs in the same pass.
  `DECLARATIONS.md` (Contains ads: Yes, Advertising ID: Yes) is unchanged.
- **App Store App Privacy** (`apps/app/store/ios/APP_PRIVACY.md`): tracking is
  already **Yes**; add the third-party advertising partners and any new data
  types from each SDK's privacy manifest. Turn on `privacyManifestAggregationEnabled`
  in `expo-build-properties` or check the merged `PrivacyInfo.xcprivacy` by hand,
  and extend `NSPrivacyTrackingDomains` if a network's manifest does not already
  declare its domains.
- **ATT wording** ("GoGoCash uses your advertising identifier to show and
  measure rewarded video ads.") names no vendor and stays accurate. No change.
  ATT stays on the Watch tap only.
- **Consent (UMP).** None today and none needed for Thai traffic: UMP is for
  EEA/UK/CH and US-state messages, and Google's adapters read UMP signals
  automatically if we ever add it. Our forced non-personalised requests remain
  the strongest privacy setting. Meta needs no privacy work: it is not
  integrated (D3).
- **`app-ads.txt`**: add each network's published lines (they include
  `RESELLER` rows). `app-ads-txt.test.ts` must change from "exactly one line,
  all DIRECT" to an explicit allowlist that still rejects anything unlisted.
  Web deploy only; ship before the native build so crawlers see it.

## 5. Server: SSV under mediation

- **The mint keeps working with no code change.** Google's SSV docs list
  `ad_network` IDs for third-party sources (Pangle ROW bidding
  `3525379893916449117`, Liftoff bidding `4692500501762622185`, AppLovin
  bidding `1328079684332308356`), so mediated fills produce callbacks once the
  ad unit applies SSV to all networks. Our verifier does not pin `ad_network`
  (and must not: a pin would silently zero every new source). `ad_unit` is the
  AdMob unit that made the request, so the allowlist is unaffected. Points come
  from `REWARDED_ADS_POINTS`, so different reward amounts per network cannot
  change what we pay.
- **The failure mode is a missing callback**, not a bad one: if a network's
  fill sends no SSV, the member watches the ad and the client shows no coins.
  Expected, not proven, if the "all networks" box is unticked. Proof per
  network is part of section 6.
- **Recommended small API slice (ships independently, before the build):**
  store `ad_network` on the consumed permit (`ssv_ad_network`) and log it with
  the mint result. That gives per-network reconciliation (mints per source vs
  AdMob's mediation report) and the proof that each source mints, without any
  client analytics change. No new endpoint, no behaviour change.

## 6. Test and rollout

**Before the store build**
1. Plugin unit tests: Gradle merge is idempotent and throws without
   `dependencies {}`; every adapter has Android + iOS pins; SKAdNetwork list has
   no duplicates and still contains Google's 50; Maven repo list is exactly
   Pangle's.
2. Local Android release build (`expo run:android --variant release` or the
   Depot native-android workflow) and iOS Release simulator build; the checks
   in 2.5.
3. Internal test builds (Play internal track, TestFlight) on the founder's test
   devices: ad inspector shows each adapter initialised; single ad source
   testing serves a test rewarded ad from Pangle, Liftoff and AppLovin in turn.
4. With test mode off on one internal device, watch one real ad per network
   and confirm an SSV callback with that network's `ad_network` minted points
   (API log or `ssv_ad_network` from section 5).

**Rollout**
1. Store build 1.0.13 with staged rollout (Play staged percentage, App Store
   phased release). Adapters are dormant until mapped.
2. A/B test Pangle: in each mediation group, a 50/50 variant with Pangle ROW
   added against the AdMob-only control, for at least 7 days. Keep it only if
   the variant wins on the metrics below.
3. Same for Liftoff, then AppLovin, each against the current winner.

**Success metrics** (AdMob mediation report + API + PostHog funnel from #4005,
compared with the #4005 baseline, per platform):
- Fill rate (matched / requests) up; client `no_fill` share down.
- eCPM and **earnings per finished ad** (AdMob earnings / SSV mints) up.
- Mints per network match the network's impressions in AdMob (gap = missing SSV).
- No regression in crash-free sessions or ANRs (Play vitals, EAS Observe), or in
  time from Watch to ad shown (first-tap init now also initialises adapters).

**Rollback**
- One network misbehaving: pause or remove it in the mediation group. Instant,
  no build.
- All mediation: remove third-party sources from both groups (back to today).
- Ads entirely: `REWARDED_ADS_ENABLED` (API, fail-closed) and
  `EXPO_PUBLIC_ENABLE_REWARDED_ADS` (client) as today.
- Adapter code itself: drop the plugin entry in the next native build.

## 7. Effort, cost, risks

**Effort (estimate):** engineering 2 to 3 days (plugin + tests, SKAdNetwork
merge, app-ads.txt + test, privacy docs PR, optional API slice), device QA 1
day. Owner: 1 to 2 days of console work spread over the network approval wait
(days to about two weeks). Store review 1 to 3 days. Measurement 2 to 3 weeks.

**Cost:** no fees; AdMob mediation and the networks are free and pay us. One
extra native build per platform (Depot credit). More payout relationships and
tax forms for finance to reconcile.

**Risks**
| Risk | Mitigation |
| --- | --- |
| A newer adapter drags `play-services-ads` to 25.4.0+ (the #2321 break) | Option A pins verified against POMs; `dependencyInsight` check in the build step; keep the RNGMA freeze test |
| Non-personalised requests earn lower bids from third parties | Measured by the A/B test; turning personalisation on would be a separate product and PDPA decision, not part of this plan |
| A network does not offer rewarded video to a non-gaming app (as Meta does not) | Owner checks the format exists before creating each placement; Pangle and Liftoff document non-gaming rewarded use, AppLovin and Unity do not |
| Mediated views without SSV leave members unpaid | "All networks" SSV setting, per-network real-ad proof, `ssv_ad_network` reconciliation |
| SDK adds a permission or data collection we have not disclosed | Merged-manifest check, privacy-manifest review, notice/Data safety/App Privacy updated before the build ships |
| Unwanted ad categories from third-party demand (e.g. gambling, alcohol, dating) | Category blocks in each network's dashboard and AdMob ad filtering for bidding sources; legal check of Thai ad-content rules is the owner's |
| Static-framework or R8 incompatibility | Local iOS Release simulator build and Android release build before any store build |
| Cross-border transfer and vendor-reputation questions (Pangle) | Named in Privacy Notice 3.4; founder can drop Pangle from D2 without changing the plan |
| Stale network SDKs on option A | Plan option B as its own build after an Android release build on RNGMA 17.x finishes |
| Google's Android GMA SDK (Legacy) is in maintenance mode, per every adapter page | Out of scope; RNGMA 17.x already offers a Next-Gen backend switch for later |

## Action plan (mirrors the GitHub issue)

1. **Owner: accounts and AdMob prerequisites.** Pangle, Liftoff, AppLovin
   accounts; Ads Data Processing Terms; test devices with the ad inspector
   gesture. Done when Pangle and Liftoff each show a rewarded-video placement
   per platform (AppLovin: SDK key), the IDs are recorded in the issue, and
   both test devices open ad inspector.
2. **API: record `ad_network` on SSV mints.** Done when a mediated-source SSV
   test mints and stores `ssv_ad_network`, an unknown `ad_network` still mints,
   and the `ad_unit` allowlist behaviour is unchanged.
3. **Privacy and store docs.** Privacy Notice 3.4 (EN/TH) published by Legal
   Management with its SHA pinned, registry entries, Data safety, App Privacy,
   `app-ads.txt` allowlist. Done when the registry spec passes with the three
   networks `disclosed` and the live `app-ads.txt` serves the new lines.
4. **App: `withAdMobMediation` plugin and 1.0.13 bump.** Done when unit tests
   pass, Android and iOS release builds pass the checks in 2.5, and the PR
   reports size deltas.
5. **Internal-track proof.** Done when ad inspector shows all three adapters,
   each serves a test ad, and one real ad per network produces a minted SSV
   with its `ad_network`.
6. **Rollout and A/B.** Done when Pangle, Liftoff and AppLovin have each
   finished a 7-day A/B in both groups with a keep/drop call recorded, and the
   metrics table is in the issue.

## Sources (fetched 24 Oct 2026)

- Invertase `react-native-google-mobile-ads` 16.3.4 `docs/mediation.mdx` (installed copy) and the v17.0.0 release notes.
- Google AdMob mediation pages: AppLovin, Meta Audience Network, Pangle, Unity Ads, Liftoff Monetize (`developers.google.com/admob/{android,ios}/mediation/...`); choose-networks; SSV (`developers.google.com/admob/android/ssv`).
- AdMob Help: "Secure signals for non-personalized ads" (answer 11556288); rewarded ad unit settings (answer 7311747); bidding ad source ad filtering (answer 11901094).
- Google Maven `com.google.ads.mediation` POMs and CocoaPods trunk podspecs for every pinned version above.
- AppLovin SKAdNetwork list: `https://skadnetwork-ids.applovin.com/v1/skadnetworkids.json`.
- Non-gaming rewarded support, each network's own material: Pangle "A Look Back at Pangle's Non-gaming App Monetization Webinar" (`pangleglobal.com/resource/6632`); Liftoff "Webinar Recap: Busting Ad Monetization Myths in Non-Gaming Apps" (`liftoff.ai/blog/webinar-recap-ad-monetization-myth-non-gaming/`, 21 Jan 2025); Unity Ads FAQ and monetization docs (`docs.unity.com/en-us/grow/ads/references/faq`); Mintegral "Scaling Non-Gaming Apps: Unlocking Hybrid Monetization" (15 Jan 2025); Meta Audience Network ad-format guide (`developers.facebook.com/documentation/audience-network/ad-formats`).
- Meta Monetization Manager, GoGoCash property: format list observed by the founder on 24 Oct 2026.
