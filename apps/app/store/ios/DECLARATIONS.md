# App Store Connect — declarations & reviewer access (paste-ready)

For `co.gogocash.app` EAS `production` (and `production-closed` Android cohort
parity). GoGoPass is **off / disabled** — do not declare in-app subscriptions
or StoreKit for this IPA.

---

## Export compliance

`ITSAppUsesNonExemptEncryption` is **false** in `app.config.js` (standard HTTPS
only). In ASC answer:

- Uses encryption: Yes (HTTPS)
- Exempt / non-exempt: **exempt** / app only uses standard encryption — matches
  the Info.plist flag already set for EAS export.

Never paste Apple credentials into chat or git.

---

## Financial / business model

- Cashback wallet funded by affiliate conversions after external merchant checkout
- Withdrawals to **PromptPay** or **Thai bank** account
- No crypto trading desk, no peer-to-peer lending, no credit origination
- GoGoPass subscription is **not** in this store binary

---

## Age rating

Shopping / cashback; no UGC, gambling, or violence. Follow the ASC age-rating
questionnaire; unrestricted web content may raise the rating because users open
external merchant sites.

---

## App Review information (reviewer login)

ASC → App Review Information → Sign-in required → provide credentials + notes.

### Recommended: email/password

1. Create `appstore-review@gogocash.co` (or similar) on production.
2. Paste username + password into Review Information.
3. Notes:

```text
1. Open GoGoCash.
2. Tap Log in / Sign in.
3. Choose Email (email/password path).
4. Enter the credentials in this form.
5. Home shows offers / brands after sign-in.
6. Wallet shows balance; payout methods are PromptPay / bank — do not complete
   a real withdrawal during review unless asked.
7. Account deletion: Profile → Account Settings → delete, or
   https://app.gogocash.co/account-deletion
```

### Contact

- Support URL: `https://gogocash.co` (or support email once confirmed)
- Privacy policy: `https://gogocash.co/privacy-notice`

---

## Universal Links

Committed `public/.well-known/apple-app-site-association` is fail-closed
(`details: []`) until a real Apple Team ID is known. Do **not** invent a Team ID.
After ASC / Apple Developer Team ID exists, fill `appID` as
`<TeamID>.co.gogocash.app` and redeploy app-web.
