# Play Console — declarations & reviewer access (paste-ready)

For `co.gogocash.app` store profiles `production` and `production-closed`
(alpha / closed test). GoGoPass is **off / disabled** (`EXPO_PUBLIC_ENABLE_GOGOPASS=0`);
do not describe in-app subscriptions or Play Billing for this AAB.

---

## Financial features

Declare that the app provides **financial features** related to:

- **Cashback / rewards wallet** — affiliate-confirmed cashback credited to an
  in-app balance after merchant purchase via tracking links.
- **Withdrawals / payouts** — user can withdraw available balance to **PromptPay**
  or a **Thai bank** account (payout method stored for settlement).

Not declared for this build:

- Crypto trading / brokerage
- Peer-to-peer lending
- Credit scoring / loan origination
- Google Play Billing digital goods (GoGoPass subscription is **not** in this
  Android binary)

If the console asks whether users can make purchases: shopping happens on
**external merchant sites** (Shopee, Lazada, etc.) via affiliate links; the app
itself does not process card checkout for merchants.

---

## Ads

- Contains ads: **Yes** (Android AdMob rewarded video in the 1.0.6+ binary.
  The JS flag `EXPO_PUBLIC_ENABLE_REWARDED_ADS` is `"1"` on the store
  profiles since 24 Oct 2026; Play cares about the SDK in the AAB, not the
  flag.)
- iOS 1.0.8+ also ships the ads SDK + ATT. Use App Store Connect App Privacy
  (`store/ios/APP_PRIVACY.md`), not this Play Ads answer.
- Ads to children: **No** — 18+ only, Restrict Minor Access, not
  child-directed.
- Affiliate / offer listings are product content, not a second ad network.

### Advertising ID (App content → Advertising ID)

- Does your app use advertising ID? **Yes.** The AdMob SDK ships in the
  Android binary and `com.google.android.gms.permission.AD_ID` stays in the
  merged manifest on purpose (`apps/app/app.config.js`).
- Purposes: **Advertising or marketing**, **Analytics**, and **Fraud
  prevention, security, and compliance**. These are the purposes Google's Play
  disclosure gives for the device identifiers the Mobile Ads SDK collects
  (AdMob rewarded ads, non-personalised), and the ones the Data safety row
  ticks (#4009). GoGoCash's own code never reads or stores the advertising ID.
- Keep this consistent with Data safety: **Device or other IDs** collected and
  **shared with Google** for advertising, analytics and fraud prevention
  (`DATA_SAFETY.md`). `data-safety-kit-drift.test.ts` fails when the two
  disagree.

---

## App integrity (Play Integrity API)

From app `1.0.10` the Android binary includes the Play Integrity library for
withdraw fraud prevention. It needs no permission and no App content form;
the Data safety answer is in `DATA_SAFETY.md` ("Play Integrity"). Setup,
Console responses and rollout: `docs/PLAY_INTEGRITY_PLAN.md`.

---

## Target audience and Families (Play Policy 2026-08-28)

Play rejected an update: **Families Policy Requirements: Neutral Age Screen**.

GoGoCash is **not** a mixed-audience or Designed for Families app. Terms §3.1
require Thai majority (**20+**). Cashback wallet + PromptPay/bank withdraw are
adult financial features. Do **not** enrol in Designed for Families / Teacher
Approved. Do **not** ship a Families “neutral age screen” unless Play still
classifies the listing as child-directed after the console fix below.

A “I am 20+” checkbox is a **leading age gate**. Google’s Neutral Age Screen
is only required when the target audience includes children **and** older
users. For this product the correct declaration is adults only.

### Console clicks (solves the rejection)

Play Console → **Policy** → **App content** → **Target audience and content**
→ **Manage**:

1. **Target age:** select **18 and over** only. Uncheck every younger group
   (5 and under, 6–8, 9–12, 13–15, 16–17).
2. Enable **Restrict Minor Access** (shown after 18+ is the only group).
3. Ads to children: **No** (18+ only; rewarded ads are not child-directed).
4. Designed primarily for children: **No**.
5. Save. Reply on the Policy issue that this is a cashback/withdraw app for
   adults (Thai majority 20), not designed for children, and that target
   audience is now 18+ with Restrict Minor Access.

Do **not** wait for a new AAB for this declaration. Play reviews Target
audience changes even before the next binary. The “Update in review” row can
still proceed; the Families Neutral Age Screen issue is this form, not the
Quest UI.

If Play still says the **store listing** looks child-directed (cartoon /
youthful marketing), remove those assets from the listing. Do not add children
to the target age groups to “match” the art.

### Play Age Signals (Brazil Digital ECA / Texas SB2420)

Production `co.gogocash.app` currently targets **177 countries including
Brazil and the United States**. Target audience is already **18 and over**
with **Restrict Minor Access**. Do not add under-18 groups.

Android **account create** (phone OTP, social, email signup) calls Play Age
Signals via `expo-age-range` (`requestAgeSignalsAccessAsync` then
`requestAgeRangeAsync`). Fail-closed on a **SHARED** band that is under 18:
refuse account create. `VERIFICATION_REQUIRED` sends the member to
`https://play.google.com/store/account`. `NOT_SHARED`, iOS, web, or a missing
native module skip to the existing Thai **20+** checkbox — Age Signals is
**not** used for ads, profiling, or analytics.

Never persist `lowerBound` / `upperBound` / `ageRangeSource` / `installId` to
PostHog, Sentry extras, or the API. Do **not** add the iOS entitlement
`com.apple.developer.declared-age-range` (Sign in with Apple stays Option B
off). This needs an **EAS native rebuild**; OTA cannot ship the module.

### Appeal paste

```text
GoGoCash is a Thai cashback and wallet app. Users earn affiliate cashback and
withdraw to PromptPay or a bank. Terms require users to be at least 20 (Thai
age of majority). The app is not designed for children and is not in Designed
for Families.

We set Target audience to 18 and over only and enabled Restrict Minor Access.
The in-app “I confirm I am at least 20” checkbox is a legal capacity
attestation for account creation under Thai law, not a mixed-audience age
screen.

The app contains ads: optional AdMob rewarded videos that an adult member
chooses to watch. Ads are not directed at children, and we do not collect data
from children.
```

---

## Content rating (IARC) — answer guide

| Theme | Guidance |
| --- | --- |
| Category | Shopping / Lifestyle (cashback) |
| Violence / sexual content / drugs | None |
| User-generated content | No public UGC, chat, or social feed |
| Gambling | No |
| Share location | No |
| Unrestricted internet | Users open merchant sites / browsers for checkout |
| Digital purchases | External merchants; no Play Billing SKUs in this build |
| Account creation | Yes |
| Age | 18+ / adult financial use (Thai majority 20). Play Target audience = **18 and over only**. |

---

## App access (reviewer login)

Play Console → **App content → App access** → provide credentials + steps.

### Recommended: email/password reviewer account

Live production reviewer mailbox (password only in Play Console, never git):
`playstore-review@gogocash.co`. Thai-market account so review stays on
PromptPay / bank payout, not the non-TH crypto tab.

1. Create that user **in the app** (email signup, both legal boxes ticked).
2. Play Console → **App content → App access** → All or some features
   restricted → add instructions + username + password.
3. Steps for reviewers (paste):

```text
1. Open GoGoCash from Google Play (production or the track under review).
2. First launch may show an analytics consent prompt. Either choice continues.
3. On Sign in, tick BOTH checkboxes:
   - Privacy Notice and Terms of Service
   - Age 20+ / legal capacity under Thai law
   Sign in stays disabled until both are ticked.
4. Use Email (tap "Use email instead" if you see a phone field). Do not use
   Google or phone OTP.
5. Username: playstore-review@gogocash.co
   Password: (the value in this App access form)
6. Home shows live cashback offers. Wallet, GoGoLink, Quest, and Profile
   are in the tab bar. Wallet may be 0 THB.
7. Do not submit a real withdrawal. Payout methods are PromptPay / Thai bank.
8. Account deletion: Profile → Account Settings → delete, or
   https://app.gogocash.co/account-deletion
```

### Optional: phone OTP path

If reviewers must use phone OTP: add a Firebase **test phone number** with a
fixed code on production project `gogocash-7518f`, then document that number +
OTP in App access. Prefer email/password so OTP quota is not consumed.

---

## Restricted permissions

For this store AAB:

- `PACKAGE_USAGE_STATS` — **not** requested (GoGoTrack disabled).
- No special Accessibility / Notification listener for merchant matching.

Do **not** file a Usage Access / core-functionality declaration for this binary.

---

## Related paste kits

- Listing copy + assets: `apps/app/store/play/LISTING.md`
- Data safety answers: `apps/app/store/play/DATA_SAFETY.md`
- Runbook: `docs/PLAYSTORE_LAUNCH.md` §9–§10
