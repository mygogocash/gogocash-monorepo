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

- Contains ads: **No**
- No third-party ad SDKs
- Affiliate / offer listings are product content, not ad mediation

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
| Age | General audience; cashback/withdraw imply adult financial use — follow IARC questionnaire outcomes |

---

## App access (reviewer login)

Play Console → **App content → App access** → provide credentials + steps.

### Recommended: email/password reviewer account

1. Founder creates a dedicated account on production
   (e.g. `play-review@gogocash.co` or similar) with a strong password.
2. Paste email + password into App access.
3. Steps for reviewers:

```text
1. Open GoGoCash.
2. Tap Log in / Sign in.
3. Choose Email (or the email/password path shown on the login screen).
4. Enter the credentials provided in this form.
5. After sign-in you should reach Home with offers / brands.
6. Wallet and withdraw screens show balance and payout methods (PromptPay / bank);
   do not submit a real withdrawal during review unless instructed.
7. Account deletion (policy): Profile / Account Settings → delete account, or
   use the public URL https://app.gogocash.co/account-deletion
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
