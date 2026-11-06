# Plan: AdMob first for rewarded ads, mediation later (ads plan step 5)

Date: 2026-10-24. Status: **prepared, not implemented.** The founder said "for 5
let's prepare it for now" (ads plan order 1, 6, 2, then 5), then set the
priority the same day: "let's focus on AdMob as the main priority". Part A is
that priority. Part B (third-party mediation) is later and optional.

## TL;DR

- **Get the most from AdMob alone first.** Nothing in Part A needs a native
  build: it is console settings, store disclosures, and a few JS-only events.
- **Keep the floor and cap as they are.** Leave the eCPM floor on Google
  optimized "All prices" (the default, maximum fill) and set no AdMob frequency
  cap: the server's permit cap (`REWARDED_ADS_DAILY_CAP`, default 5 a Bangkok
  day) already limits views, and a second cap in AdMob would show members a
  "no ad" after we granted them a slot. Revisit both only with #4005 data.
- **Disclosure debt to clear now.** Google's own SDK disclosures list data our
  store answers do not: on iOS, App Privacy says coarse location, crash data and
  performance data are not collected and lists Product Interaction for
  analytics only; on Android, Data safety still says the Google ad SDK's data
  types are to be added "before rewarded ads are switched on". Ads went live on
  24 Oct.
- **ATT stays on the Watch tap; no consent message is needed for our markets.**
  Every request is non-personalised, so an ATT "Allow" does not turn
  personalisation on; log the ATT answer so a later personalisation decision
  has data. Google's certified-CMP rule is for personalised ads to EEA, UK and
  Swiss users; check store availability in those countries.
- **Mediation later.** Meta Audience Network offers this non-gaming app no
  rewarded video; the founder's AppLovin account is disabled and AppLovin will
  not reactivate it. When mediation returns: Pangle, then Liftoff Monetize
  (both document rewarded ads in non-gaming apps), then Mintegral, InMobi,
  Moloco; Unity last. Before any SDK, AdMob's 24 SDK-less bidders can add
  demand with no build.

## Sequencing

1. **Now:** Part A owner steps (A2, A5) and the disclosure fixes. They do not
   wait for data.
2. **#4005 (step 6):** two weeks of AdMob-only data (due about 7 Nov 2026) set
   the payout and the cap. The same window is the baseline for every decision
   in A6, including whether Part B is worth doing.
3. **Part B only if A6 says so,** and never inside the #4005 window (it would
   spoil the baseline). Any SDK adapter is a native change: its own version
   (after 1.0.12 / #3955) and a store build, never an OTA.

## Current state (verified on `main`, 24 Oct 2026)

| Fact | Where |
| --- | --- |
| AdMob console (founder, 24 Oct): two rewarded units (Android `ca-app-pub-5764948750549562/6198877100`, iOS `ca-app-pub-5764948750549562/9016380623`), SSV to `https://api.gogocash.co/ads/rewarded/ssv`, 0 mediation groups, no frequency cap, eCPM floor "Google optimized". | AdMob console |
| Every ad request is non-personalised (`requestNonPersonalizedAdsOnly: true`) and carries SSV options (`userId`, `customData` = permit id). SDK init runs on the first Watch tap; on iOS the ATT prompt runs just before it, only if the status is undetermined, and the answer is not recorded. | `apps/app/src/ads/rewardedAdGoogleAdapter.ts`, `rewardedAdClient.nativeFactory.ts`, `rewardedAdClient.ios.ts` |
| SSV is the only mint. The API checks the signature and `ad_unit` (`ADMOB_REWARDED_AD_UNIT_IDS`), pays `REWARDED_ADS_POINTS` (default 1) up to `REWARDED_ADS_DAILY_CAP` (default 5, Asia/Bangkok day), and ignores `reward_amount`. The client says "minted" only when `GET /ads/rewarded/status` shows a new grant. | `apps/api/src/ads/`, `apps/app/src/ads/playRewardedAd.ts`, `knowledge/rewards/rewarded-ads.md` |
| No rewarded-ad funnel events are in the analytics schema yet; #4005 starts once they and the Quest card fix (#4000) are live. | `packages/analytics-schema/src`, #4005 |
| `react-native-google-mobile-ads` is frozen at exactly `16.3.4` (GMA Android `25.0.0`, iOS `13.1.0`): 16.4.0's `play-services-ads` 25.4.0 broke every Android release build (#2321). The UMP SDK ships inside it, so the `AdsConsent` API is already in the 1.0.8+ binaries. | `apps/app/package.json`, `apps/app/src/__tests__/expo-go-compatibility.test.ts`, `RNGoogleMobileAds.podspec` |
| Play Data safety: only Device or other IDs is shared with Google. Approximate location, App interactions and Diagnostics are declared for analytics or app functionality only, and the doc still says to add the Google ad SDK's data types "before rewarded ads are switched on". | `apps/app/store/play/DATA_SAFETY.md` |
| App Store App Privacy: Device ID and Advertising Data are declared for third-party advertising with tracking; Product Interaction is analytics only; Coarse Location, Crash Data and Performance Data are declared **not collected**. | `apps/app/store/ios/APP_PRIVACY.md` |
| Privacy Notice 3.3 names Google AdMob (section 4.7, processor table, purpose row 15: consent collected at the Watch tap). | `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts` |

## Part A: AdMob first

### A1. Measure (feeds every decision in A6)

| Metric | Source | Why it matters |
| --- | --- | --- |
| Requests, match rate (fill), show rate, impressions, eCPM, estimated earnings, per platform and per ad unit | AdMob Reports | Fill tells us whether members who tap Watch get an ad at all; eCPM and earnings are the revenue side |
| Card seen, tap, permit, ad loaded, finished, points paid; client `no_fill` and `load_failed` share; time from tap to ad shown | PostHog funnel (#4005 events) | Shows where members drop out, and whether failures are no-fill (demand) or errors (ours) |
| Mints per day | API (SSV mints) | The money truth; should match finished ads |
| **Earnings per finished ad** = AdMob earnings / SSV mints; **margin per ad** = that minus `REWARDED_ADS_POINTS` x the THB value of a point | Derived | The number #4005 tunes the payout and the cap against |
| ATT answer on iOS (allow / deny / restricted / already decided) | New JS-only event (A3) | Opt-in rate, for any later personalisation decision |

AdMob's estimated earnings settle at month end, so weekly reads are trend, not
accounting. A weekly pull via the AdMob API (`networkReport:generate`) is
optional and needs an OAuth client; until then a weekly export by the founder is
enough.

### A2. Rewarded ad unit settings (owner, both units)

- **eCPM floor: keep Google optimized, "All prices".** AdMob offers High floor
  (Beta), Medium floor (Beta), All prices, Manual and Disabled; "by default,
  all ad units have Google optimized floors enabled for all prices". High and
  Medium trade fill for price. Our ads are member-initiated and capped at a
  few a day, so a no-fill costs a paid slot and the member's trust, not just
  revenue. Try Medium only if fill stays at or above about 95% on a platform for
  the whole #4005 window, as a fixed-length before/after comparison on that
  platform; roll back if fill drops more than earnings per finished ad rises.
- **Frequency cap: none.** The server permit cap is the authority and is shown
  to members (`dailyCap` in the status endpoint). An AdMob cap below it turns a
  granted slot into a "no ad"; a cap above it does nothing. If a fraud backstop
  is wanted, set it to the server cap + 1 per day and change both together when
  #4005 moves the cap.
- **SSV: leave as is** (on, our URL). The reward amount and item shown by the
  SDK do not affect what we pay.
- **Blocking controls:** block sensitive categories that do not belong in a
  Thai cashback app (gambling, dating, alcohol, get-rich-quick and similar) and
  use the Ad review center for individual bad creatives. Which categories Thai
  advertising law requires is the owner's legal call.
- **Account health:** iOS app-ads.txt verification can sit on "Requires review"
  for up to 7 days after the store link (Android reads Verified); Policy center
  clean; payments profile and tax info complete so earnings pay out.

### A3. iOS ATT timing: keep it on the Watch tap

- ATT stays where it is: on the first Watch tap, never at launch and never in
  the PDPA banner (App Review 5.1.2(i) history, `knowledge/compliance/system-consent.md`).
- Because every request is non-personalised, "Allow" does not make ads
  personalised; it only gives Google the IDFA for frequency capping,
  measurement and fraud checks. A pre-prompt to raise opt-in would therefore
  move revenue very little today and is not proposed.
- **Do:** record the ATT answer as an analytics event (status before, status
  after) in `rewardedAdClient.ios.ts`. JS only; it can ship by OTA to 1.0.8+
  iOS binaries, which already contain `expo-tracking-transparency`.
  **Correction (6 Nov 2026, #5665 review round 2):** JS only is not enough.
  `runtimeVersion` follows `appVersion`, and #5161 moved main to 1.0.13 while
  both stores still serve 1.0.12, so the event built from main reaches iPhones
  only with the first 1.0.13 binary, or by a cherry-pick onto a 1.0.12 OTA
  lane (a founder call).
- **Decision for later (not now):** personalised ads for members who opt in
  (ATT on iOS plus a new PDPA advertising consent on both platforms) are likely
  the biggest AdMob-only revenue lever left (unmeasured for our traffic). They need a consent design, Privacy
  Notice change and store answers of their own. Decide after #4005, using the
  ATT opt-in rate from this event.

### A4. Consent (UMP) for our markets

- Google's UMP messages cover the EEA, UK and Switzerland (GDPR), US state
  laws, and an optional IDFA explainer. None is required for Thailand or our
  other shopping countries; our basis remains PDPA consent at the Watch tap
  (Privacy Notice purpose row 15).
- Google's certified-CMP requirement applies to serving personalised ads to
  EEA, UK and Swiss users (AdMob Help 13554020). We serve none.
- **Owner check:** Play Console and App Store Connect country availability. If
  EEA, UK or Swiss storefronts are enabled and those members are not a target,
  remove them. If they must stay, configure the UMP GDPR message in AdMob
  Privacy & messaging and call `AdsConsent` before the first ad request (the
  UMP SDK is already in the binary, so this is JS only).

### A5. Store privacy answers (clear the debt)

**Play Data safety** (Google's GMA SDK disclosure lists IP address "which may
be used to estimate the general location", user product interactions "app
launch, taps, and video views", diagnostic information, and device and account
identifiers "ad ID, app set ID"; all "encrypted in transit"):
- Approximate location, App interactions, Diagnostics: add **Advertising** and
  **Fraud prevention** purposes and mark **Shared** with Google, alongside the
  existing analytics answers. Device or other IDs: already shared with Google.
- Rewrite the "before rewarded ads are switched on" note in
  `apps/app/store/play/DATA_SAFETY.md` as done, with the evidence row, and
  submit the console form.

**App Store App Privacy** (Google's iOS disclosure lists IP address for general
location, non-user-related crash logs, user-associated performance data, device
ID, advertising data, and product interactions such as taps and video views):
- Add **Coarse Location** (Third-Party Advertising; decide "used for tracking"
  the same way as the existing Device ID row), **Product Interaction** with Third-Party
  Advertising as a purpose, and **Crash Data** and **Performance Data** for the
  ad SDK. Update `apps/app/store/ios/APP_PRIVACY.md` (it lists Coarse Location
  under "Not collected") and the App Store Connect answers.
- Cross-check the merged privacy manifest of the 1.0.8+ IPA (Google's SDK has
  shipped one since 11.2.0) against these answers.

### A6. How the data feeds decisions

| Decision | Inputs | When | Owner |
| --- | --- | --- | --- |
| Points per ad and daily cap | Margin per ad, finished ads per member per day | End of #4005 window (about 7 Nov) | Founder, via #4005 |
| eCPM floor (stay on All prices or test Medium) | Fill and eCPM per platform over the window | After #4005 | Founder |
| Personalised ads for opted-in members | ATT opt-in rate, eCPM, legal view on a PDPA advertising consent | After #4005; its own plan | Founder + legal |
| Start Part B (mediation) | Fill below about 90% on a platform for 14 days, or margin per ad too thin to pay a worthwhile reward | After #4005 | Founder |

## Part B: Mediation (later, optional)

### B1. What we found

- **Meta Audience Network: not viable.** In Meta Monetization Manager the
  GoGoCash property (business `2396281177134952`, property `1939099230313764`,
  iOS and Android apps added, no placements created) offers only Banner,
  Interstitial, Medium rectangle, Native, Native banner and "Rewarded
  interstitial (Gaming apps only)": no rewarded video for a non-gaming app.
  Meta also does not receive non-personalised requests (AdMob Help 11556288:
  sources "such as Meta Audience Network, don't offer this option because they
  don't receive non-personalized requests"). AdMob needs nothing from Meta; the
  property can stay idle. Meta returns as a candidate only if we add a
  non-rewarded format, which is not planned.
- **AppLovin: unavailable.** The founder's account shows "Your account is
  currently disabled. We're not able to reactivate it at this time."
- **SDK-less bidders first.** AdMob lists 24 sources under "No third-party SDKs
  required" (bidding only), including Index Exchange, InMobi Exchange, Magnite
  DV+, OpenX, PubMatic, Equativ and Verve Group. Google's OpenX guide says it
  needs "no additional SDK or adapter libraries" and no app code, and supports
  rewarded. Rewarded support varies per bidder, so check each partner's AdMob
  page. These add competition inside AdMob with no build; each still needs a
  partnership agreement in AdMob and a line in the Privacy Notice, since it
  receives bid requests.
- **Unity Ads waterfall ended 31 Jan 2026**; Unity is bidding only.

### B2. Network ranking for when mediation returns

GoGoCash is not a game, so the first filter is whether the network serves
rewarded video to non-gaming apps (Meta shows this cannot be assumed); the
second is whether it receives our non-personalised requests (by default AdMob
sends secure signals to SDK bidders on non-personalised requests, Meta
excepted). eCPM in Thailand is unpublished for every network, so order beyond
those filters is our assessment, to be settled by AdMob A/B tests.

| Rank | Network | Non-gaming rewarded, per the network's own material | AdMob integration | Notes |
| --- | --- | --- | --- | --- |
| 1 | **Pangle** (ByteDance) | **Yes.** Pangle's "Non-gaming App Monetization" recap names "tools, multimedia apps, and e-commerce apps" and lists "implementing rewarded video ads" as a key strategy | Bidding (Pangle ROW covers Thailand) + waterfall | Strongest SEA demand in our assessment; Android needs `https://artifact.bytedance.com/repository/pangle/`; ByteDance cross-border transfer must be named in the notice |
| 2 | **Liftoff Monetize** (ex-Vungle) | **Yes.** "Busting Ad Monetization Myths in Non-Gaming Apps" (21 Jan 2025) gives rewarded placements in non-gaming apps (Audiomack) | Bidding + waterfall | Maven Central, no extra repo |
| 3 | Mintegral | **Not stated.** Its non-gaming monetization post (15 Jan 2025) does not mention rewarded; its AdMob announcement lists rewarded generally | Bidding + waterfall | Strong APAC; own Maven repo; large SDK |
| 4 | InMobi | **Partly.** InMobi's blog names non-gaming apps using rewarded video (Nebula, Duolingo), from 2022 | Bidding + waterfall; InMobi Exchange is also an SDK-less bidder | Try InMobi Exchange (B1) before the SDK |
| 5 | Moloco | **Partly.** Says its SDK serves "gaming and non-gaming apps" and supports rewarded; no non-gaming rewarded example | Bidding only | Newer network |
| 6 | Unity Ads | **Not stated.** Unity's docs are "Built for game developers" and every rewarded example is in-game | Bidding only | Last |
| n/a | Meta Audience Network | **No** (B1) | Bidding only | Not viable |
| n/a | AppLovin | n/a | Bidding + waterfall | Account disabled (B1) |

### B3. Integration on react-native-google-mobile-ads 16.3.4

Stay on 16.3.4. A core upgrade to 17.x (GMA Android 25.5.0, iOS 13.10.0)
would lift the #2321 freeze on the money path; it can come later as its own
build, after an Android release build on 17.x has finished. On 16.3.4:

- **Gradle resolves `play-services-ads` upward**: an adapter whose POM asks for
  25.4.0 silently upgrades the app to it, the #2321 failure. **CocoaPods fails
  loudly**: RNGMA pins `Google-Mobile-Ads-SDK` exactly (13.1.0), so a pod
  requiring `~> 13.3` breaks `pod install`.
- **The vendor's Expo example is silently ignored**: its
  `expo-build-properties` keys `android.dependencies` and `ios.pods` do not
  exist in 58.0.10 (which has `ios.extraPods` and `android.extraMavenRepos`),
  and the schema does not reject unknown keys there. Android dependencies need
  a local `withAppBuildGradle` plugin (the `mergeContents` pattern of
  `withPlayAndroidWindow.js`).

Pins compatible with 16.3.4, checked 24 Oct 2026 against Google Maven POMs and
CocoaPods trunk podspecs:

| Network | Android coordinate | POM `play-services-ads` | iOS pod | Pod GMA requirement |
| --- | --- | --- | --- | --- |
| Pangle | `com.google.ads.mediation:pangle:7.9.1.1.0` | 25.0.0 | `GoogleMobileAdsMediationPangle` `7.9.1.1.0` | `~> 13.0` |
| Liftoff Monetize | `com.google.ads.mediation:vungle:7.7.1.0` | 25.0.0 | `GoogleMobileAdsMediationVungle` `7.7.2.0` | `~> 13.0` |
| Unity Ads | `com.google.ads.mediation:unity:4.17.0.0` | 25.0.0 | `GoogleMobileAdsMediationUnity` `4.18.1.0` | `~> 13.0` |

The next versions up break the constraint (Pangle 7.9.1.2.0 asks for 25.1.0 and
iOS 7.9.1.1.1 for `~> 13.3.0`; Liftoff 7.7.2.0 asks for 25.1.0 and iOS 7.7.2.1
for `~> 13.3.0`). Mintegral, InMobi and Moloco pins are to be picked the same
way at implementation time. For a 17.4.x core, Invertase's adapter packages pin
Pangle `8.3.0.4.0` / `8.3.0.8.0`, Liftoff `7.7.8.1` / `7.7.7.0`, Unity
`4.20.1.0` / `4.20.1.0` (packages need core >= 17.0.0).

Config-plugin sketch (one table drives Gradle dependencies, Maven repos, pods
and SKAdNetwork IDs):

```js
// apps/app/plugins/withAdMobMediation.js
// AdMob mediation adapters. Pins stay on the play-services-ads 25.0.0 /
// Google-Mobile-Ads-SDK 13.1.0 line of react-native-google-mobile-ads 16.3.4
// (#2321 freeze): Gradle silently upgrades the app to the highest
// play-services-ads any adapter POM asks for. Adapters stay dormant until an
// AdMob mediation group maps them.
const { createRunOncePlugin, withAppBuildGradle } = require("@expo/config-plugins");
const { mergeContents } = require("@expo/config-plugins/build/utils/generateCode");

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
];

function applyMediationAppBuildGradle(contents, adapters = MEDIATION_ADAPTERS) {
  const merged = mergeContents({
    src: contents,
    tag: APP_GRADLE_TAG,
    anchor: /dependencies\s*\{/,
    offset: 1,
    comment: "//",
    newSrc: adapters.map((a) => `    implementation("${a.android}")`).join("\n"),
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
module.exports.mediationIosPods = (adapters = MEDIATION_ADAPTERS) => adapters.map((a) => a.iosPod);
module.exports.mediationMavenRepos = (adapters = MEDIATION_ADAPTERS) =>
  adapters.filter((a) => a.mavenRepo).map((a) => a.mavenRepo);
```

In `apps/app/app.config.js`: pass `mediationMavenRepos()` as
`android.extraMavenRepos` and `mediationIosPods()` as `ios.extraPods` in the
existing `expo-build-properties` entry, and register
`./plugins/withAdMobMediation` after the two `withRewardedAds*` plugins. No
adapter needs manifest meta-data; the network IDs live in the AdMob mapping.
Merge each network's published SKAdNetwork IDs, deduplicated, into what
`withRewardedAdsIos.js` writes (it carries Google's 50 today). The build must
also show: `./gradlew :app:dependencyInsight --dependency play-services-ads
--configuration releaseRuntimeClasspath` resolves 25.0.0; iOS `pod install`
and a Release simulator build pass with `useFrameworks: "static"`; the merged
Android manifest gains no dangerous permission (location stays absent); APK
and IPA size deltas. Bump the app version (runtime follows it).

### B4. Owner steps when mediation starts

1. SDK-less bidders: in AdMob Mediation > Bidding sources, sign the partnership
   agreements for the bidders whose pages list rewarded; turn on ad filtering
   where offered.
2. Accept AdMob's **Ads Data Processing Terms** (without them "AdMob will stop
   sending secure signals on bid requests from SDK-based ad sources").
3. Pangle, then Liftoff: publisher account; both apps; one **rewarded video**
   placement per platform (In-App Bidding for Pangle). If rewarded video is not
   offered for this app, stop and report it (the Meta trap). Category blocks and
   test mode in each dashboard; send their `app-ads.txt` lines to engineering.
4. Two mediation groups (format Rewarded; one per platform, one per unit), AdMob
   Network kept in; each source added through the group's **A/B test**.
5. On each rewarded unit's SSV setting, tick "Apply to all networks in Mediation
   groups" (the console label as reported; Google's public SSV docs do not
   describe it, so B6 proves it).
6. Test devices with an ad inspector gesture; single ad source testing replaces
   the old Mediation Test Suite SDK.

### B5. Privacy and store work for mediation

Privacy Notice 3.4 naming each network (and the SDK-less bidders, or the
category "advertising exchanges Google runs auctions with"), with cross-border
transfers; one `data-processor-registry.ts` entry per SDK network (the spec
fails if a processor marked disclosed is not named in the notice); Play Data
safety and App Privacy rows from each SDK's own disclosure page; `app-ads.txt`
lines (they include `RESELLER` rows), with `app-ads-txt.test.ts` moved from
"exactly one line, all DIRECT" to an explicit allowlist.

### B6. Server, test, rollout, rollback

- **SSV keeps working.** Google's SSV docs list `ad_network` IDs for third-party
  sources (Pangle ROW bidding `3525379893916449117`, Liftoff bidding
  `4692500501762622185`, Mintegral bidding `6250601289653372374`, InMobi
  Exchange bidding `5264320421916134407`). Our verifier does not pin
  `ad_network` and must not; `ad_unit` stays our AdMob unit; points come from
  `REWARDED_ADS_POINTS`. The risk is a fill with no callback: the member
  watches and gets nothing. Small API slice worth shipping first: store
  `ad_network` on the consumed permit (`ssv_ad_network`) and log it, for
  per-network reconciliation and proof.
- **Proof before rollout:** ad inspector shows each adapter; single ad source
  testing serves each; one real ad per network mints with its `ad_network`.
- **Rollout:** staged store rollout; one A/B test per source (at least 7 days,
  50/50 against the current setup), keep only winners on fill, earnings per
  finished ad and time to show, with no crash or ANR regression.
- **Rollback:** pause a source in the mediation group (instant, no build);
  remove all third-party sources to return to AdMob only;
  `REWARDED_ADS_ENABLED` and `EXPO_PUBLIC_ENABLE_REWARDED_ADS` as today;
  adapter code leaves with the next build.

## Effort, cost, risks

**Part A:** owner console and store-form work about 1 day; engineering about
1 day (ATT answer event, store-doc PR, optional UMP call if A4 requires it).
No native build, no fees. **Part B:** 2 to 3 engineering days, a native build
per platform (Depot credit), owner account work with approval lead time, 2 to 3
weeks of A/B tests; networks are free and pay us, but each adds a payout
relationship and tax forms.

| Risk | Mitigation |
| --- | --- |
| Store answers under-declare what the Google ad SDK collects (a policy or review problem) | A5, now |
| A floor or frequency cap set in AdMob turns granted slots into "no ad" | A2: All prices, no AdMob cap; changes only with #4005 data |
| EEA, UK or Swiss members served without a consent message | A4 availability check, or UMP via JS |
| Unwanted ad categories in a Thai cashback app | A2 blocking controls; owner's legal check |
| Decisions made on estimated, unsettled earnings | A1: weekly trend only; settle on month-end figures |
| (Part B) An adapter drags `play-services-ads` to 25.4.0+ (#2321) | Pins in B3 checked against POMs; `dependencyInsight` check |
| (Part B) A network offers no rewarded video for non-gaming apps | B4 step 3 check before setup |
| (Part B) Mediated views without SSV leave members unpaid | B4 step 5, B6 proof, `ssv_ad_network` reconciliation |

## Action plan (mirrors the GitHub issue)

**Part A, AdMob first**
1. **Owner: rewarded unit settings and account health (A2).** Done when both
   units show floor "Google optimized, All prices" and no frequency cap,
   sensitive categories are blocked, and app-ads.txt verification, Policy
   center and payments are clean or have a recorded follow-up.
2. **Store privacy answers (A5).** Done when `DATA_SAFETY.md` and
   `APP_PRIVACY.md` list the Google ad SDK's data types with advertising
   purposes and Google as recipient, and the founder has submitted both console
   forms.
3. **Consent availability check (A4).** Done when the EEA/UK/CH storefront
   status is recorded and either those storefronts are off or a UMP GDPR message
   ships before the first ad request.
4. **ATT answer event (A3).** Done when an iOS Watch tap records the ATT status
   before and after the prompt, a test covers allow and deny, and the change
   reaches iPhones in members' hands (corrected 6 Nov 2026: with the first
   1.0.13 binary, or a 1.0.12 OTA lane if the founder picks one; see A3).
5. **Baseline and decisions (A1, A6).** Done when the #4005 window closes with
   the A1 metrics per platform recorded, and the founder has made the A6 calls
   (payout and cap, floor, personalisation, Part B go or no-go).

**Part B, mediation (only if A6 says go)**
6. **SDK-less bidders and the `ad_network` API slice (B1, B6).**
7. **Pangle, then Liftoff adapters in a native build, with privacy work (B3 to
   B5), each switched on by A/B test (B6).**

## Sources (fetched 24 Oct 2026)

- AdMob Help: eCPM floors (answer 3418058: "By default, all ad units have Google optimized floors enabled for all prices"); "Secure signals for non-personalized ads" (11556288); rewarded ad unit settings (7311747); bidding ad source ad filtering (11901094); Google consent management requirements for the EEA, UK and Switzerland (13554020).
- Google Mobile Ads SDK data disclosures: Play (`developers.google.com/admob/android/privacy/play-data-disclosure`) and App Store (`developers.google.com/admob/ios/privacy/data-disclosure`).
- AdMob choose-networks (`developers.google.com/admob/ios/choose-networks`, "No third-party SDKs required"); Google mediation pages for Pangle, Liftoff Monetize, Unity Ads, Meta Audience Network, OpenX; SSV (`developers.google.com/admob/android/ssv`).
- Invertase `react-native-google-mobile-ads` 16.3.4 `docs/mediation.mdx` (installed copy), v17.0.0 release notes, 17.4.0 adapter packages on npm.
- Google Maven `com.google.ads.mediation` POMs and CocoaPods trunk podspecs for every pin above.
- Network material on non-gaming rewarded: Pangle `pangleglobal.com/resource/6632`; Liftoff `liftoff.ai/blog/webinar-recap-ad-monetization-myth-non-gaming/`; Mintegral "Scaling Non-Gaming Apps" (15 Jan 2025); InMobi blog (2022); Moloco SDK page; Unity Ads docs and FAQ; Meta Audience Network ad-format guide.
- Founder observations, 24 Oct 2026: Meta Monetization Manager format list; AppLovin account status message.
