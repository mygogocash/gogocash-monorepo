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
2. A consent prompt appears on first launch. Either choice continues; nothing
   is restricted by declining. This prompt is analytics consent required by
   Thailand's PDPA. It is not a cookie or tracking prompt: the iOS app has no
   web view and sets no cookies, and the app does not track users, so App
   Tracking Transparency does not apply.
3. Tap Log in / Sign in.
4. Tap "Use email instead", below the phone number field.
5. Enter the credentials in this form.
6. Home shows offers / brands after sign-in.
7. Wallet shows balance; payout methods are PromptPay / bank — do not complete
   a real withdrawal during review unless asked.
8. Account deletion: Profile → Account Settings → delete, or
   https://app.gogocash.co/account-deletion

Sign-in options on iOS are Sign in with Apple, Google, phone number with SMS
one-time code, and email with password. Sign in with Apple is presented first,
above Google. It requests only name and email, fully supports Hide My Email —
an account created from a private relay address works normally — and no in-app
interaction is collected for advertising.

To verify Sign in with Apple: tick the two consent checkboxes, tap Apple, and
complete the system sheet. To see the first-run path again afterwards, revoke via
Settings > Apple ID > Sign-In & Security > Sign in with Apple > GoGoCash > Stop
Using Apple ID.
```

Both added paragraphs exist because of the 2026-08-13 rejection
(`64251591-0394-46a3-a9d5-10d3111b83bd`): Guideline 4.8 for login services and
5.1.2(i) for the consent prompt. Keep them in Review Notes until Sign in with
Apple ships — a reviewer who has to infer either answer is a reviewer who can
reach the wrong one twice.

Step 4 is worded literally on purpose. The screen leads with a phone number
field; "Use email instead" is the link that switches paths, and a reviewer
looking for an "Email" button will not find one.

### Contact

- Support URL: `https://gogocash.co` (or support email once confirmed)
- Privacy policy: `https://gogocash.co/privacy-notice`

---

## Universal Links

Committed `public/.well-known/apple-app-site-association` is fail-closed
(`details: []`) until a real Apple Team ID is known. Do **not** invent a Team ID.
After ASC / Apple Developer Team ID exists, fill `appID` as
`<TeamID>.co.gogocash.app` and redeploy app-web.
