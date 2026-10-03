# Solana dApp Store review notes and release notes

For the `production-dappstore` APK of `co.gogocash.app` (issue #2998). The
reviewer notes go in the Portal's testing-instructions field. The release
notes go in each locale's "What's new" field.

## Crypto payouts

Issue #2998 asks us to tell reviewers "no crypto payouts in this version".
The Solana USDC feature is off on this build (see the evidence table). The
older stablecoin rail (an EVM wallet address) is still in the code for other
builds, but the dApp Store channels never offer or mention it:

- **Gate.** `isDappStoreBuild()` in `src/config/dappStorePayouts.ts` wraps
  `isDappStoreUpdateChannel()` (`production-dappstore`, `dappstore-devnet`).
  The pure resolvers take its answer as a required `dappStore` input.
- **Payout tabs.** `resolvePayoutMethodTabs()` in
  `src/api/backendIntegrationScope.ts` never returns the Crypto tab on these
  channels. Thailand keeps bank and PromptPay. Vietnam, the Philippines, Laos
  and any other crypto-only market get no tab, and Withdraw and Add Payout
  Method show "Withdrawals for your country (…) aren't available in this
  version of GoGoCash." (`PayoutUnavailableState` in
  `CustomerMoneyActionScreen.tsx`) instead of a form.
- **Copy.** The first-run payouts card and the How-you-earn sheet use
  `presentedPayoutRails()` (`src/onboarding/v2/welcomeModel.ts`), so Thailand
  reads "Withdraw to a bank account or PromptPay." and shows no Crypto Wallet
  rail. The wallet's "Total withdrawn" hint drops "crypto wallet"
  (`payoutCopyForBuild()`).
- **Other entry points.** The account-setup Crypto Wallet shortcut is hidden,
  and saved crypto payout methods are not listed (`withoutCryptoPayoutMethods()`).
- **Server.** The API stays the enforcement point; this is presentation only.
- **Build.** Only an APK built from a commit that contains
  `src/config/dappStorePayouts.ts` carries the gate. An older build still
  shows the rail.

## Reviewer notes

Paste this block as-is.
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
- No crypto payouts in this version: no crypto-wallet or stablecoin payout option appears in the app.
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
| No crypto payouts | `isDappStoreBuild()` in `src/config/dappStorePayouts.ts` gates the Crypto payout tab (`resolvePayoutMethodTabs()`), the manual stablecoin withdraw form, the account-setup Crypto Wallet shortcut, saved crypto methods and every payout line that names a crypto wallet (see "Crypto payouts" above) |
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
- **Withdrawal claim.** Check the uploaded APK for each of these. If any
  appears, the APK predates the gate and "No crypto payouts in this version"
  is untrue for it:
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
