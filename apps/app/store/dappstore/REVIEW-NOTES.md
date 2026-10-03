# Solana dApp Store review notes and release notes

For the `production-dappstore` APK of `co.gogocash.app` (issue #2998). The
reviewer notes go in the Portal's testing-instructions field. The release
notes go in each locale's "What's new" field.

## Blocker: the binary still has a crypto payout rail

Issue #2998 asks us to tell reviewers "no crypto payouts in this version".
The Solana USDC feature is off on this build. But a separate, older
stablecoin rail (an EVM wallet address) is still in the code at the branch
base (`main` at `b559689a4`, 2026-10-03), and nothing gates it on the dApp
Store channels:

- **Rails per market.** In `packages/contracts/src/country-registry.ts`,
  Thailand's `payout_rails` are `bank`, `promptpay` and `crypto`. Vietnam, the
  Philippines and Laos are `crypto` only.
- **Payout tabs.** `resolvePayoutMethodTabs()` in
  `apps/app/src/api/backendIntegrationScope.ts` gives those crypto-only
  markets a Crypto payout tab "on every platform". The tab takes an EVM
  address (`src/withdraw/payoutMethodModel.ts`). Thai native builds hide it.
- **First-run copy.** For Thailand, the first-run payouts card in
  `legacyOnboardingCards()` (`src/onboarding/onboardingCards.ts`) shows
  `PAYOUT_RAIL_LINES` from `src/onboarding/onboardingCopy.ts`: "Withdraw to a
  bank account, PromptPay or a crypto wallet." Welcome v2 has the same line in
  Thai: "ถอนเข้าบัญชีธนาคาร พร้อมเพย์ หรือกระเป๋าคริปโต".
- **No channel gate.** `isDappStoreUpdateChannel()` is used only by the
  feature flags, OTA, Play Integrity and API-base code, never by payout or
  onboarding code.
- **Not checked.** Whether a member can pick Vietnam, the Philippines or Laos
  in production depends on the live country registry.

**Decision needed before the build:**

- **Recommended:** hide the crypto rail and its copy on dApp Store channels
  (code change and a new APK).
- **Or:** rewrite the reviewer notes to disclose the stablecoin rail once
  counsel has answered.

Until one of those is done, "no crypto payouts in this version" is untrue for
this binary. So the block below carries a visible placeholder line instead of a
crypto-payout statement, and `listing.test.mjs` fails if the block claims "no
crypto" while this section is here. After the decision:

1. Remove this section.
2. Replace the placeholder line with the decided statement: Option A, "No
   crypto payouts in this version." once the gated APK is built; Option B, the
   disclosure counsel approves.

The test then fails until the placeholder is gone.

## Reviewer notes

Don't paste this block while it still has the crypto-payout placeholder line
(see the blocker above). Otherwise paste it as-is.
Type the reviewer e-mail and password into the Portal only, over the two
credential placeholders. Never commit them, put them in an issue, or send them
in chat.

<!-- reviewer-notes -->
```text
GoGoCash is a cashback shopping app for Thailand: members paste a product or shop link, shop at the merchant as usual, and earn cashback that is tracked in their GoGoCash account.

Sign-in (reviewer account, e-mail and password):
1. Open the app and go to the sign-in screen.
2. Tap "Use email instead" (labelled "Sign in with email" on wider screens).
3. E-mail: <entered in the Portal only>
4. Password: <entered in the Portal only>

What to know about this build:
- No in-app purchases. The GoGoPass subscription is switched off on this build, and Google Play Billing is not used.
- <crypto-payout statement: pending the crypto-rail decision, see the blocker above>
- The code for a USDC withdrawal option is present in the APK but disabled on this build: no wallet-connect or USDC screen can appear. In Thailand, cashback is withdrawn to PromptPay or a Thai bank account.
- No over-the-air updates on dApp Store channels. The app never checks for or downloads an OTA update; every change ships as a new APK version through the Publisher Portal.
- Google Play Integrity is not called on this build.
- "Wallet" (the centre tab) is the member's cashback balance and withdrawal history, shown in THB for Thai members. It is not a crypto wallet.
- Ads: the AdMob rewarded-ads SDK is included (declared as contains ads), but rewarded ads are switched off on this build.

Account deletion (in the app):
1. Sign in, open the Profile tab and tap "Account Setting".
2. Tap "Request account deletion" and confirm. You are signed out, and the deletion completes after a 30-day grace period.
A public page with the same steps, reachable without the app: https://app.gogocash.co/account-deletion

Support: support@gogocash.co
```

### Where each statement comes from

| Statement | Evidence in the repo |
| --- | --- |
| No in-app purchases | `eas.json` `production-dappstore` pins `EXPO_PUBLIC_ENABLE_GOGOPASS=0`, and `isGoGoPassEnabled()` in `src/config/featureFlags.ts` is false on dApp Store channels |
| USDC code present but off | `resolveSolanaWalletMode()` in `src/config/featureFlags.ts` hides it unless the channel is `dappstore-devnet` or a dev client. The profile also pins `EXPO_PUBLIC_ENABLE_SOLANA_WALLET=0` |
| No OTA | `app.config.js` sets `updates.checkAutomatically: "NEVER"` for dApp Store profiles. `applyOtaUpdateIfAvailable()` returns `"skipped"` on those channels, and no EAS branch maps to them |
| No Play Integrity | `src/withdraw/playIntegrity.ts` sends no token on dApp Store channels |
| Wallet tab | Route `/wallet` (`src/navigation/routes.ts`), `CustomerWalletScreen.tsx`: withdrawable cashback and transactions; base currency THB or USD (`resolveWalletBaseCurrency()`) |
| Ads | SDK: `production-dappstore` is in `isStoreAdsBuildProfile` in `app.config.js` (`withRewardedAdsAndroid`). Off: the profile extends `production`, which sets `EXPO_PUBLIC_ENABLE_REWARDED_ADS=0`, and does not override it (`isRewardedAdsEnabled()` in `src/config/featureFlags.ts`) |
| Sign-in labels | `AuthPhoneStep.tsx` / `AuthEmailStep.tsx` ("Use email instead" / "Sign in with email") |
| Account deletion | Profile → "Account Setting" (route `/language`, `CustomerAccountSettingsScreen.tsx`) → "Request account deletion"; public page `app/account-deletion.tsx` |

### Before pasting (founder)

- **Reviewer account.** Create a production e-mail/password account and sign
  in with it on the dApp Store APK itself: that sign-in has to work off Play.
- **Account deletion.** Confirm it works on this exact build (#2998). Use a
  throwaway account, not the reviewer account.
- **Withdrawal claim.** After the blocker above is resolved, check the
  uploaded APK for each of these. If any appears, "No crypto payouts in this
  version" is untrue and can't replace the placeholder:
  - a wallet-connect entry;
  - a USDC entry;
  - a Crypto payout tab;
  - a "crypto wallet" line on the first-run cards.
- **Crypto-looking art.** Two images in the app show Bitcoin-symbol coins:
  - the bundled `assets/quest-banner2.png`, on the Quest screen
    (`CustomerQuestScreen.tsx`);
  - the GoGoQuest Home banner seen in
    `store/play/tablet-7in/screenshot-1-home.png`.

  A reviewer may read either as a crypto feature. Consider swapping both art
  files before the dApp Store build.

## Release notes

Public text: `listing.test.mjs` scans it for crypto and payout terms, and it
must stay within 500 characters.

### en-US

<!-- field: en-US release_notes max=500 -->
```text
First release on the dApp Store. Paste a product link to earn cashback at Shopee, Lazada, TikTok Shop and hundreds more brands, track your cashback, join GoGoQuest and save your favorite brands.
```

Characters: 194 / 500

### th

<!-- field: th release_notes max=500 -->
```text
เวอร์ชันแรกบน dApp Store วางลิงก์สินค้าเพื่อรับเงินคืนจาก Shopee, Lazada, TikTok Shop และอีกหลายร้อยแบรนด์ ติดตามเงินคืน ร่วมภารกิจ GoGoQuest และบันทึกแบรนด์โปรด
```

Characters: 161 / 500
