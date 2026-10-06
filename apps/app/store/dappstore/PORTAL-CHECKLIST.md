# Solana dApp Store submission checklist (founder)

Plan step B4, issue #2998 (epic #2974). Every step below is the founder's:

- **Founder only:** keys, wallets, consoles, the build and the Portal are
  external or irreversible (Gate 2).
- **Agents:** never read the keystore or `credentials.json`, never run the
  build, and never touch the Portal.
- **Review time:** 3-5 business days. Post the outcome on #2998.
- **Stop-loss:** 5 Oct. After that, report "submitted/pending".

## 0. Before anything

- [ ] **G0 cleared.** #2975 gates every key.
- [ ] **KYB under way.** The publisher KYB and publisher wallet (#2976) have
      started.
- [ ] **Crypto payout rail resolved.** See the blocker in `REVIEW-NOTES.md`:
      the crypto payout rail and the "crypto wallet" first-run copy are either
      gated off on dApp Store channels or disclosed. Then remove the blocker
      section from `REVIEW-NOTES.md` and replace the reviewer notes'
      crypto-payout placeholder line with the decided statement
      (`listing.test.mjs` enforces both).
- [ ] **Screenshots refreshed.** All four screenshots fail the
      store-screenshots rate rule today: dated or expired campaign banners
      (1), a "0% up to 0%" row (2), 0% brand rates (3) and an expired Quest
      prize pool (4). Recapture them on production data without those, or
      pick other captures that meet the rule (see "Refresh before upload" in
      `LISTING.md`).

## 1. Keystore ceremony (outside the repo)

- [ ] **Generate.** Use the Android Studio JBR `keytool -genkeypair -storetype
      PKCS12 -keyalg RSA -keysize 4096 -validity 10950`, outside the repo.
- [ ] **Store.** Put it in the password manager, plus 2 encrypted offline
      copies with named custodians.
- [ ] **Restore test.** Run one restore test. Losing this key ends dApp Store
      updates.

## 2. Register the new certificate (SHA-1 and SHA-256)

- [ ] **Firebase.** In `gogocash-7518f`, add both fingerprints to the Android
      app `co.gogocash.app`. Google Sign-In and the phone reCAPTCHA fallback
      depend on it.
- [ ] **GCP API key.** Add the new SHA-1 to the Android API-key restriction.
      Keep the Play SHA-1.
- [ ] **LINE.** Add the new package signature to the LINE channel.
- [ ] **Android Developer Console.** For developer verification, add the extra
      signing key for `co.gogocash.app`.
- [ ] **assetlinks.** Add the new SHA-256 to `assetlinks.json` (#2994).
- [ ] **`GOOGLE_SERVICES_JSON`.** Refresh it from Firebase after the
      fingerprint change, for the `production-dappstore` build.
- [ ] **Play Integrity.** Never add this key to `PLAY_INTEGRITY_CERT_SHA256`.

## 3. Build and check the APK (founder's Mac only)

- [ ] **Build.** `eas build --local -p android --profile production-dappstore`
      on the Mac. Never on Depot or EAS cloud.
- [ ] **`aapt2 dump badging`:**
  - package `co.gogocash.app`;
  - en/th/vi only;
  - arm64;
  - not debuggable;
  - no INSTALL / REQUEST_INSTALL_PACKAGES, PACKAGE_USAGE_STATS or Seed Vault
    permissions.
- [ ] **`apksigner verify --print-certs`.** The dApp Store SHA-1 must differ
      from Play's.
- [ ] **Signing script.** Optionally run
      `node scripts/verify-android-signing-fingerprint.mjs --apk <apk>
      --expected-env ANDROID_DAPPSTORE_SIGNING_CERT_SHA1 --expected-env
      ANDROID_DAPPSTORE_SIGNING_CERT_SHA256 --forbid-env
      ANDROID_APP_SIGNING_CERT_SHA1`. It reports match or mismatch and never
      prints a fingerprint.
- [ ] **Reviewer account.** On this APK, sign in with the production
      e-mail/password reviewer account. That sign-in must work off Play.
- [ ] **Account deletion.** Confirm in-app deletion works on this APK, with a
      throwaway account (Profile → Account Setting → Request account
      deletion).

## 4. Publisher Portal (https://publish.solanamobile.com)

1. [ ] **Publisher profile and KYB.**
2. [ ] **Publisher wallet.** Connect a Ledger-backed publisher wallet funded
       with about 0.25 SOL (Solana Mobile's guide says about 0.2 SOL for fees
       and storage).
       - Every future release of this app needs this wallet. Don't lose
         access to it.
3. [ ] **Storage.** Set ArDrive as the storage provider. Top up the storage
       balance if the cost estimator says so.
4. [ ] **Add dApp** ("Add a dApp" → "New dApp"). This mints the App NFT.
       - Copy from `LISTING.md`:
         - shared fields (website, privacy, licence and copyright URLs,
           copyright line, support e-mail, category, Google Store package);
         - en-US and th name, short description and long description.
       - Upload these files from this folder:
         - `icon-512.png`;
         - `banner-1200x600.png`;
         - `feature-graphic-1200x1200.png`;
         - `screenshot-1..4-*.png`, in order.
5. [ ] **New Version.**
       - Upload the APK from step 3.
       - Paste the release notes (en-US, th) and the reviewer notes from
         `REVIEW-NOTES.md`. Stop if the reviewer notes still have the
         crypto-payout placeholder line (step 0).
       - Type the reviewer e-mail and password only in the Portal field.
6. [ ] **Sign the Release NFT.** Approve every signing request: the Arweave
       uploads and the Release NFT mint. A skipped request leaves assets
       missing from the submission.

## 5. After submission

- [ ] **Review e-mail.** Watch the developer inbox for
      `publishersupport@dappstore.solanamobile.com` (3-5 business days).
- [ ] **Post the outcome** on #2998: submitted date, review result and any
      reviewer feedback. Leave out credentials and fingerprints.
- [ ] **No reply after 5 business days.** Send an App Review Inquiry in
      `#dev-answers` on the Solana Mobile Discord.
