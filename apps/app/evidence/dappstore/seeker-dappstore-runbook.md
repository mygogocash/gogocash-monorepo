# dApp Store APKs: Seeker and emulator device gates D0–D8

One-pass runbook for the Solana dApp Store APKs (#2999, plan step B5, epic #2974).
It is the device half of gate **G4: the devnet APK is frozen at 18:00 ICT on 7 Oct,
before CLOCK IN on 8 Oct.** The commands match `main @ b559689a4`. The withdraw-flow
copy and testIDs come from draft PR #3150 (#2996, #2997); check them again after
that PR merges.

- **Devices:** Seeker `SM02G4061912033` (Android 16) with Seed Vault Wallet, Phantom
  and Solflare. Emulator `GoGoCash_QA` (Pixel 8, API 36 arm64, serial
  `emulator-5554`) with the Mock MWA Wallet, Phantom (Testnet Mode) and Solflare.
- **APIs:** `dappstore-devnet` → `https://api-preview.gogocash.co`;
  `production-dappstore` → `https://api.gogocash.co` (production: no money actions).
- **Static gate:** `apps/app/scripts/check-dappstore-apk.mjs` (tests:
  `check-dappstore-apk.test.mjs`, which run in `npm run test:delivery-scripts`).
- **Contract:** gogocash-public `docs/CONTRACT.md` §7.1 (member routes), §7.2
  (error codes) and §10 (Mobile Wallet Adapter).

**Done when** every gate passes on Seed Vault plus at least one other wallet, and
the devnet APK is frozen for CLOCK IN.

## Profiles: what each APK is and which gates apply

| Profile | eas.json on main | API / cluster | Signed by | Solana UI | Gates |
| --- | --- | --- | --- | --- | --- |
| `dappstore-devnet` | yes: extends `preview`, internal APK, channel `dappstore-devnet` | api-preview / devnet | EAS-managed Play **upload** key (`55:93:C2:…:93:C4`: pinned in the checker as `PLAY_UPLOAD_KEY_SHA256`, listed in `well-known/assetlinks.staging.json`) | on | D0–D8 (the G4 freeze APK) |
| `production-dappstore` | yes: extends `production`, `credentialsSource: local`, channel `production-dappstore` | production / none | dApp Store key (`ANDROID_DAPPSTORE_SIGNING_CERT_SHA256`) | **off** in v1 | D0, D1 (launch and navigation only), D2, "Solana absent" under D3, D8 |
| `dappstore-pilot` | **not on main** (`dappstore-distribution-channel.test.ts` asserts it is absent) | production / mainnet (contract §10.1) | dApp Store key | on (staff pilot) | N/A until the profile lands; then the same gates as devnet |

Every lane: package `co.gogocash.app`, arm64-v8a only, en/th/vi resources only,
expo-updates on with `checkAutomatically: NEVER` and no EAS branch mapped. The
dApp Store channels take no OTA, no Play Integrity token and no GoGoPass. **Every
JS fix needs a new APK.**

## Already green before you touch a device (no device needed)

```bash
(cd apps/app && npx vitest run --config vitest.config.ts \
  src/__tests__/dappstore-distribution-channel.test.ts \
  src/__tests__/solana-wallet-flag.test.ts \
  src/__tests__/play-integrity-headers.test.ts \
  src/__tests__/gogopass-flag.test.ts \
  src/__tests__/apply-ota-update.test.ts \
  src/__tests__/android-manifest-hardening.test.ts \
  src/__tests__/web-assetlinks.test.ts)
node --test apps/app/scripts/check-dappstore-apk.test.mjs
```

If any of these is red, it's a regression. Stop and fix it before the device pass.

## 0. Env and evidence folder

Run every block from the repo root. Blocks that need another directory use a
subshell, so the working directory never drifts.

```bash
cd "$(git rev-parse --show-toplevel)"
export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
export JAVA_HOME=/opt/homebrew/opt/openjdk@17          # apksigner needs a JDK
export UDID=SM02G4061912033                            # Seeker
export EMU=emulator-5554                               # GoGoCash_QA
export PROFILE=dappstore-devnet                        # or production-dappstore
export APK=/path/to/the.apk                            # the exact file you will freeze
# The commit the APK was built from: the EAS build page ("Commit"), or
#   (cd apps/app && npx eas-cli build:view <build-id> --json | jq -r .gitCommitHash)
export APK_COMMIT=<40-hex commit sha>
# gogocash-public checkout for the D5 verifier. Clone it once if it is missing:
#   git clone https://github.com/mygogocash/gogocash-public.git "$HOME/Developer/gogocash-public" && (cd "$HOME/Developer/gogocash-public" && npm ci)
export GOGOCASH_PUBLIC_DIR="${GOGOCASH_PUBLIC_DIR:-$HOME/Developer/gogocash-public}"
export RUN="T-${PROFILE}-$(date +%Y%m%d-%H%M)"
export EVID_ROOT="$PWD/apps/app/evidence/dappstore/$RUN"   # text and stills: committed
export REC_ROOT="$HOME/gogocash-qa/$RUN"                    # .mp4 and pulled .apk: never committed
mkdir -p "$EVID_ROOT" "$REC_ROOT"
shasum -a 256 "$APK" | tee "$EVID_ROOT/apk-sha256.txt"
printf '%s\n' "$APK_COMMIT" | tee "$EVID_ROOT/apk-commit.txt"
# One evidence subfolder per device; switch with use_device.
use_device() { export DEV="$1" EVID="$EVID_ROOT/$1" REC="$REC_ROOT/$1"; mkdir -p "$EVID" "$REC"; }

adb -s "$UDID" get-state                               # expect: device
# Emulator (boot in the background first):
#   ~/Library/Android/sdk/emulator/emulator -avd GoGoCash_QA -no-snapshot-save -no-boot-anim
adb -s "$EMU" get-state                                # expect: device
use_device "$UDID"                                     # later: use_device "$EMU"
```

Run sections 1 and 3 once per device, except 1.8 and 1.9, which run once per
run (they write to `$EVID_ROOT`). Copy the log in section 4 to
`$EVID_ROOT/log.md` and fill it in as you go.

Wallet packages differ by build. Read them off the device; don't guess:

```bash
adb -s "$DEV" shell pm list packages | grep -iE 'phantom|solflare|seedvault|solanamobile|mwa|wallet' \
  | tee "$EVID/wallet-packages-$DEV.txt"
```

Install wallets only from an official source (Google Play, the Solana dApp Store,
or the vendor's own download). The emulator image is `google_apis` with no Play
Store, so a wallet that can't be installed there is **SKIPPED** for the emulator
and runs on the Seeker instead.

## 1. Pre-checks: uninstall, install, signer, badging, channel, App Links

### 1.1 Uninstall the Play build first

```bash
adb -s "$DEV" shell pm list packages co.gogocash.app
adb -s "$DEV" uninstall co.gogocash.app
```

- **Local data is lost:** session, consent choice, cached MWA `auth_token`. Dedicated
  test devices only.
- **Builds with different signers can't overwrite each other.** The Play build
  (Play App Signing key), `dappstore-devnet` (upload key) and `production-dappstore`
  (dApp Store key) all have different signers. Without the uninstall, install fails
  with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. Uninstall again whenever you switch
  between them.

### 1.2 Static gate on the file, then install

```bash
# production-dappstore only: the public fingerprint from the key ceremony record.
# Fingerprints are public certificate data; the script prints only match/differ for env values.
# export ANDROID_DAPPSTORE_SIGNING_CERT_SHA256=<SHA-256 from the ceremony record>
node apps/app/scripts/check-dappstore-apk.mjs --apk "$APK" --profile "$PROFILE" \
  | tee "$EVID/precheck-apk-check.txt"            # "Overall: PASS" = every row PASS or SKIPPED

adb -s "$DEV" install "$APK"                       # arm64 only: an x86 image fails NO_MATCHING_ABIS
adb -s "$DEV" shell dumpsys package co.gogocash.app \
  | grep -E 'versionCode|versionName|pkgFlags' | tee "$EVID/precheck-dumpsys.txt"
```

**GATE:** every checker row is PASS or SKIPPED. The rows cover: package, not debuggable,
locales limited to en/th/vi, arm64-v8a only, none of `INSTALL_PACKAGES` /
`REQUEST_INSTALL_PACKAGES` / `PACKAGE_USAGE_STATS` / `com.solanamobile.seedvault.*`,
signature verifies, a single signer equal to the profile key, the signer is not
the Play App Signing key, expo-updates is enabled with check-on-launch `NEVER`,
the baked channel equals the profile, and the Mobile Wallet Adapter native module
is linked only where it should be (#3125): never in `production-dappstore`, and in
`dappstore-devnet` and `dappstore-pilot` exactly when the APK's own JS bundle
(`assets/index.android.bundle`) uses it, so an APK built before the dependency
passes as not linked. `pkgFlags` must not contain `DEBUGGABLE`.

### 1.3 Signer and badging of what is actually installed

```bash
BASE=$(adb -s "$DEV" shell pm path co.gogocash.app | tr -d '\r' | sed -n 's/^package://p' | grep 'base.apk$')
adb -s "$DEV" pull "$BASE" "$REC/installed-base.apk"
node apps/app/scripts/check-dappstore-apk.mjs --apk "$REC/installed-base.apk" --profile "$PROFILE" \
  | tee "$EVID/precheck-installed-apk-check.txt"
BT=$(ls -d "$HOME"/Library/Android/sdk/build-tools/* | sort -V | tail -1)
"$BT/aapt2" dump badging "$REC/installed-base.apk" \
  | grep -E '^(package|locales|native-code|alt-native-code|uses-permission|application-debuggable)' \
  | tee "$EVID/precheck-badging.txt"
```

**GATE:** the installed APK passes the same checker, and its printed signer SHA-256
matches `precheck-apk-check.txt`.

### 1.4 Channel

The checker's `update channel = <profile>` row is the static proof: the
`expo-channel-name` that EAS baked into the manifest. The runtime proof is D0.

### 1.5 App Links (`pm get-app-links`)

```bash
adb -s "$DEV" shell pm verify-app-links --re-verify co.gogocash.app
# wait about 20 s for the verifier, then:
adb -s "$DEV" shell pm get-app-links co.gogocash.app | tee "$EVID/precheck-app-links.txt"
```

The manifest claims `app.gogocash.co`, `app-staging.gogocash.co` and `gogocash.co`.
It does not claim `preview.gogocash.co`, so that host never appears. Each host
verifies only if its live `/.well-known/assetlinks.json` lists this APK's signer.
On 2026-10-03 the production hosts listed only the Play App Signing key, and
app-staging and preview also listed the upload key. The expected states follow
from that:

| Host | `dappstore-devnet` | `production-dappstore` / `dappstore-pilot` |
| --- | --- | --- |
| `app-staging.gogocash.co` | **verified** | not verified, until the dApp Store SHA-256 is published (founder decision) |
| `app.gogocash.co` | not verified (expected: production trusts only Play App Signing) | not verified, until the dApp Store SHA-256 is published |
| `gogocash.co` | not verified (expected) | not verified, until the dApp Store SHA-256 is published |
| `preview.gogocash.co` | absent (not in the manifest) | absent |

**GATE:** for `dappstore-devnet`, `app-staging.gogocash.co: verified`, and the
`Signatures:` line shows `55:93:C2:…:93:C4`. Any other state on app-staging is a
FAIL. Check the live file with
`curl -sS https://app-staging.gogocash.co/.well-known/assetlinks.json`. A lane that
the ticket says should verify "all three hosts" can't do so until assetlinks change
(see Known gaps).

### 1.6 Rail and accounts (devnet)

Devnet **binds a member to the first wallet whose consent verifies, one wallet per
member** (contract §7.6, D-L6). The daily limit is 3 claims and 20 USDC per member
per UTC day. Plan the accounts before you start:

| QA member | Wallet column | Notes |
| --- | --- | --- |
| M-SV | Seed Vault (Seeker) | Needs two accounts in Seed Vault (W1, W2) for D3.9 |
| M-PH | Phantom (Seeker) | Also runs D3.10 against W1 |
| M-SF | Solflare (Seeker) | |
| M-MOCK | Mock MWA (emulator) | Also runs D3.5 (no wallet) |
| M-PHE, M-SFE | Phantom Testnet, Solflare (emulator) | Only if installable |

Each member must be on the devnet allowlist (admin, superadmin), unbound, and hold
a THB balance that covers two withdrawals at the rail minimum plus the fee. Sign
in **through the app's own login UI.** Never inject a session by deep link: the
intent URL, token included, is written to logcat, and logcat is evidence.

API cross-check. D5's status poll uses `$API` and `$HDR` from this block, so run
D5 **in this same shell** (a new terminal has neither, nor `$EVID`). The token
stays in a protected header file: never in a command argument, a URL or the
evidence.

```bash
API=https://api-preview.gogocash.co
HDR=$(mktemp); chmod 600 "$HDR"
printf 'Authorization: Bearer %s\n' "$QA_MEMBER_TOKEN" > "$HDR"   # exported from your own secure source
curl -sS -H @"$HDR" "$API/withdraw/solana/config" \
  | jq '{enabled, unavailable_reason, cluster, siws_uri, min_payout_atomic, max_payout_atomic, active_withdrawal_id}' \
  | tee "$EVID/precheck-rail-config.json"
# rm -f "$HDR" when the run ends
```

**GATE:** `enabled: true`, `cluster: "devnet"`, `siws_uri: "https://app-staging.gogocash.co"`.
The app's MWA identity URI must string-equal `siws_uri`, or the app fails closed
(§10.1). In the app, Wallet → Withdraw lists **"Solana wallet (USDC)"** with the
"Devnet · test network" badge.

### 1.7 Sign-in on the dApp Store key (`production-dappstore`, `dappstore-pilot`)

D1 and D2 on the store lanes sign in through the app's own login UI. The only
native provider on those lanes is LINE (`EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS=line`,
inherited from `production`), and the LINE Android SDK checks the app's package
signature against the one registered in the LINE Developers console. Google
Sign-In does the same against the Android OAuth client's SHA-1 in Firebase. An
APK signed with the new dApp Store key may therefore fail login even though the
build is correct.

Before the store-lane pass, a founder or staff member with console access
confirms (no values in the evidence, only yes/no and the date):

- LINE Developers console → the GoGoCash channel → Android settings lists the
  dApp Store key's package signature next to the Play ones;
- Firebase (production project) → the Android app lists the dApp Store key's
  SHA-1 and SHA-256, if Google Sign-In is offered on that lane.

**GATE:** both confirmed, or sign-in on the store key tried once and it works.
Otherwise record D1 and D2 for the store lane as **signed-out only** (launch,
navigation, D2's deep links), mark the signed-in steps **BLOCKED**, and note it
in the log. `dappstore-devnet` is signed with the upload key that internal
preview APKs already use, so this pre-check does not apply to it.

### 1.8 Frozen source for D7 and D8

D7 and D8 judge source code, not the APK. Run them from **the commit the APK
was built from**, never from whatever checkout is current: on `main @
b559689a4` there is no `apps/app/src/solana`, no MWA dependency and no Solana
withdraw UI, so both gates would pass without proving anything. Use a separate
worktree so the current checkout is never touched:

```bash
export SRC="$HOME/gogocash-qa/src-${APK_COMMIT:0:12}"
git worktree add --detach "$SRC" "$APK_COMMIT"
(cd "$SRC" && npm ci)                                   # a new worktree has no node_modules; several minutes
git -C "$SRC" rev-parse HEAD | tee "$EVID_ROOT/frozen-commit.txt"   # must equal $APK_COMMIT
# Positive control: the MWA code is really on this commit.
grep -c '"@solana-mobile/mobile-wallet-adapter-protocol"' "$SRC/apps/app/package.json" \
  | tee "$EVID_ROOT/frozen-mwa-control.txt"             # expect 1
ls "$SRC/apps/app/src/solana/mobileWallet.android.ts" "$SRC/apps/app/src/solana/mobileWallet.web.ts" \
  | tee -a "$EVID_ROOT/frozen-mwa-control.txt"          # expect both paths, no error
# When D8 is done: git worktree remove "$SRC"            (worktrees fill the disk)
```

**GATE:** `frozen-commit.txt` equals `$APK_COMMIT`, the dependency count is 1 and
both files exist. If any of these fails, the APK has no MWA code: D7 and D8 are
**BLOCKED**, not PASS (and D3 can't pass either).

### 1.9 Devnet deploy record for the D5 verifier

`verify:devnet` re-derives the receipt against the vaults in gogocash-public's
`release/manifest.json`. On 2026-10-03 (`f80b330`, local and `origin/main`) that
file had `"deployments": {"devnet": null}`, and the verifier exits non-zero with
`release/manifest.json has no devnet deployment (no vaults to check against).`

```bash
git -C "$GOGOCASH_PUBLIC_DIR" pull --ff-only
git -C "$GOGOCASH_PUBLIC_DIR" rev-parse --short HEAD | tee "$EVID_ROOT/public-repo-commit.txt"
jq -e '.deployments.devnet.vaults | length > 0' "$GOGOCASH_PUBLIC_DIR/release/manifest.json" \
  | tee "$EVID_ROOT/public-devnet-deployment.txt"       # expect: true
```

**GATE:** `true`. If it prints `false`, `null` or an error, the devnet deploy
record isn't committed yet. Either pass the deploy workflow's own manifest
artifact (its `release/manifest.json`, the one the preview API settings were
generated from) to the verifier with `--manifest <file>`, or record the D5
verifier step as **BLOCKED** (see Known gaps). The app-side half of D5 (the
"paid only at finalized" observation) still runs.

## 2. Recording, Metro and keeping tokens out

- **Record with `scrcpy` or `adb screenrecord`.** The withdraw screen turns on the
  secure window (`HIDE_OVERLAY_WINDOWS` plus `filterTouchesWhenObscured`), which
  hides overlay-based recorder apps and drops taps while they are on top.

  ```bash
  scrcpy -s "$DEV" --no-audio --record "$REC/d3-<wallet>-<case>.mp4"     # no time limit (needed for TTL)
  adb -s "$DEV" shell screenrecord --time-limit 180 /sdcard/gate.mp4     # 180 s maximum per file
  adb -s "$DEV" pull /sdcard/gate.mp4 "$REC/d3-<wallet>-<case>.mp4" && adb -s "$DEV" shell rm /sdcard/gate.mp4
  adb -s "$DEV" exec-out screencap -p > "$EVID/<gate>-<wallet>.png"      # stills
  ```

  A wallet sheet that sets `FLAG_SECURE` records black in every tool. Note "black =
  wallet FLAG_SECURE" in the evidence cell, and take a phone photo instead (no PIN,
  seed phrase or backup screen in frame).
- **Restart Metro without `CI=1`.** The APKs embed their bundle and take no OTA, so
  Metro plays no part in the APK gates. Any dev-client step (D7 on iOS, or an
  Android debug build used to triage) must use a Metro started **without** `CI=1`.
  With `CI=1`, Metro stops watching files and serves a stale bundle. Run
  `pkill -f 'expo start'`, then start it again as shown in D7.
- **Drop the MWA module's log lines.** `@solana-mobile/mobile-wallet-adapter-protocol` 2.3.0 logs every wallet call with its params under the tag `SolanaMobileWalletAdapterModule`. On a silent re-authorize that includes the cached `auth_token`, and builds keep these lines until the #2993 fix ships. Silence the tag on every capture with `adb -s "$DEV" logcat SolanaMobileWalletAdapterModule:S '*:V'`. If a capture was taken without that filter, drop the tag's lines before you save it: `grep -v SolanaMobileWalletAdapterModule raw.txt > logcat.txt`.
- **Keep tokens out.** Don't record the login, Seed Vault PIN or biometric prompt,
  seed phrases or wallet backup screens. Don't commit `.mp4`, `.apk`, PostHog exports
  or header files. Put the `shasum -a 256` of each recording in its evidence cell.
  Right before you commit, scan the **whole run folder** (every device folder,
  `log.md`, `apk-sha256.txt` and the rest), not only the current `$EVID`:

  ```bash
  grep -rnE 'Bearer |eyJ[A-Za-z0-9_-]{10,}\.|auth_token|BEGIN (RSA |EC )?PRIVATE KEY' "$EVID_ROOT"   # expect no output
  ```

## 3. Device gates

Clear logcat before each gate (`adb -s "$DEV" logcat -c`), and cold-start the app
with `adb -s "$DEV" shell am force-stop co.gogocash.app && adb -s "$DEV" shell monkey -p co.gogocash.app -c android.intent.category.LAUNCHER 1`.

### D0: the resolved distribution is logged

```bash
adb -s "$DEV" logcat -c
adb -s "$DEV" shell am force-stop co.gogocash.app
adb -s "$DEV" shell monkey -p co.gogocash.app -c android.intent.category.LAUNCHER 1
sleep 10
adb -s "$DEV" logcat -d -s ReactNativeJS:V | grep -iE 'distribution|channel|gogocash\]' | tee "$EVID/d0-logcat.txt"
grep -E 'update channel' "$EVID/precheck-apk-check.txt" | tee -a "$EVID/d0-logcat.txt"
```

**Expected:** a `ReactNativeJS` line names the resolved channel (`dappstore-devnet` or
`production-dappstore`) and the checker row shows the same channel.
**Known gap on `main @ b559689a4`:** the app logs no such line. It logs only
`[gogocash] stagingAcceptanceMarker=…`. Until a distribution log line ships **inside
the frozen APK** (no OTA reaches these channels), record D0 as **BLOCKED**, with the
static channel row as partial evidence.

### D1: no Play Integrity headers or dialog

```bash
adb -s "$DEV" logcat -c
# devnet: run the D3.1 happy path through "Withdrawal processing".
# production-dappstore: launch, sign in, open Wallet → Withdraw, and STOP before any submit.
adb -s "$DEV" logcat -d | grep -iE 'IntegrityService|requestIntegrityToken|StandardIntegrity|co\.gogocash\.integrity|PlayCore' \
  | tee "$EVID/d1-logcat-integrity.txt"
```

**Expected:** `d1-logcat-integrity.txt` is empty. No Google Play remediation dialog
appears at any point ("Get this app from Play", "Close unknown apps" or "Get
integrity"). On dApp Store channels `getPlayIntegrityHeaders` returns no headers and
asks for no challenge. Staff cross-check: the api-preview access log for the run
window shows **no `POST /play-integrity/challenge`** from the QA member, and the
Solana submit carries no `X-Play-Integrity-Token` / `-Nonce` / `-Error` header
(`withdraw.solana_submit` is `tokenOptional`). **Never submit a withdrawal on
`production-dappstore`:** it is production money.

### D2: GoGoPass hidden

```bash
for route in membership pricing subscription billing; do
  adb -s "$DEV" shell am start -W -a android.intent.action.VIEW -d "gogocash://$route" co.gogocash.app
  sleep 3
  adb -s "$DEV" exec-out screencap -p > "$EVID/d2-deeplink-$route.png"
done
```

**Expected:** each deep link lands on the profile hub, never on a paywall or a Play
Billing sheet. The Me tab has no GoGoPass or Membership row. Account Settings has no
Subscription section. No GoGoPass badge appears on the avatar. Add stills of the Me
tab and Account Settings (`d2-me.png`, `d2-account-settings.png`).

### D3: the withdraw flow, for each wallet

`production-dappstore`: open Wallet → Withdraw and confirm **"Solana wallet (USDC)" is
absent** (`d3-prod-solana-absent.png`). That is the only D3 row for the store lane.

`dappstore-devnet`: run every case below for each wallet column in the matrix that
follows. Record each case. Keep the confirm screen's quote on screen long enough to
read it.

| Case | Steps and commands | Expected |
| --- | --- | --- |
| **D3.1 sign** | Wallet → Withdraw → "Solana wallet (USDC)" → enter THB → **Connect wallet** → approve authorize → read the confirm screen → **Confirm and sign** → approve in the wallet. For D6, read the address off the confirm screen: `adb -s "$DEV" exec-out uiautomator dump /dev/tty \| grep -oE 'text="[1-9A-HJ-NP-Za-km-z]{32,44}"'` | Confirm screen shows the full address, "You receive", "Fee", "Deducted from your balance", the rate and the "Quote expires in …s" countdown. The wallet sheet shows the full consent text (`app-staging.gogocash.co`, the address, `Chain ID: solana:devnet`). Then "Sending your withdrawal…" → "Withdrawal processing" (D5 follows). |
| **D3.2 decline (−3, −1)** | (a) **Sign reject (−3):** as D3.1, tap **Reject** on the sign sheet. (b) **Authorize reject with a cached token (−1, §10.6(a)):** after D3.1 a token is cached. Tap **Connect wallet**, Reject the authorize sheet, then Reject the **second** authorize sheet that follows. (c) **Authorize reject with no cached token:** tap **Use a different wallet** (it deletes the token, then opens a fresh authorize), or run right after a fresh install and sign-in, and Reject the one authorize sheet. (d) **Session B −1 (§10.4):** only if the wallet shows a prompt on Session B's silent re-authorize after **Confirm and sign**; Reject it. | (a) "You declined to sign in your wallet. Nothing was sent." Back on confirm; the next attempt gets a **new** quote and countdown. (b) Exactly **two** authorize prompts (the app clears the token and runs one fresh Session A), then "You declined the request in your wallet." A declined line after the first prompt alone is a FAIL. If the wallet re-authorizes silently with the cached token (no sheet), (b) can't be produced: record N/A. (c) One prompt, then the same declined line at once. (d) No declined line: "Your wallet needs one more tap. Continue to review and sign the withdrawal in your wallet." with **Continue in wallet**. That tap runs one session (authorize, quote, then the sign sheet with the full message, and no in-app confirm). Most wallets re-authorize silently, so (d) is usually N/A; write down which. In every case: no withdrawal row, balance unchanged. |
| **D3.3 timeout** | Open the sign sheet and don't touch it for more than 90 s. | "Your wallet didn't respond in time." Back on confirm, no submit; a retry requests a new challenge. |
| **D3.4 wallet killed mid-sign** | With the sign sheet open: `adb -s "$DEV" shell am force-stop <wallet-package>` | App survives: cancelled, timeout or generic wallet copy ("Cancelled. Nothing was sent." / "Your wallet didn't respond in time." / "Something went wrong in your wallet."). No submit, balance unchanged. Write down the exact copy: the §10.8 mapping is provisional until the B0 capture (#2993). |
| **D3.5 no wallet installed** (per device; emulator only, Seed Vault is a system app on the Seeker) | `for p in <each MWA wallet pkg>; do adb -s "$EMU" shell pm disable-user --user 0 "$p"; done` then `adb -s "$EMU" shell cmd package query-activities -a android.intent.action.VIEW -d 'solana-wallet:/v1/associate/local?association=x&port=1'` (expect no activities), then tap **Connect wallet**. Afterwards: `adb -s "$EMU" shell pm enable "$p"` for each. | "Install a Solana wallet app, then try again." No crash. |
| **D3.6 past the TTL** | (a) Reach the confirm screen and wait 290 s or more (devnet TTL is 300 s; the local deadline is TTL − 10 s). (b) Tap **Confirm and sign** at about 280 s, hold the sign sheet until past 300 s, then approve. Use `scrcpy` here: `screenrecord` stops at 180 s. | (a) "This quote expired. Get a new quote to continue." No wallet prompt for the dead quote; "Get a new quote" issues a new challenge. (b) The submit gets `410 SOLANA_CHALLENGE_EXPIRED`, the same expired copy appears, no row is created and the balance is unchanged. |
| **D3.7 airplane mode after signing** | Open the sign sheet, then `adb -s "$DEV" shell cmd connectivity airplane-mode enable`, approve in the wallet (signing a message needs no network), wait for the error, then `adb -s "$DEV" shell cmd connectivity airplane-mode disable` and tap **Retry**. | "We couldn't confirm your withdrawal. Check your connection, then tap Retry. You won't be charged twice." Retry reuses `Idempotency-Key: solana-<challenge_id>`: exactly **one** withdrawal row, balance deducted once, history shows one "Solana wallet · …" row. Staff variant: if the first POST did reach the API, the access log shows two POSTs with the same key (201, then 200 `reused: true`). |
| **D3.8 second withdrawal while one is pending** | Right after a submit (status "Withdrawal processing"), go back to Withdraw → "Solana wallet (USDC)" again. Also try force-stop plus relaunch, then Withdraw. | "You already have a Solana withdrawal in progress." The app resumes polling that withdrawal (`solana-withdraw-resumed`). No second wallet prompt, no second row. A forced challenge returns `409 SOLANA_ACTIVE_CLAIM`. |
| **D3.9 wrong account** | (a) After **Connect wallet**, switch the active account in the wallet, return, and tap **Confirm and sign**. (b) Member already bound to W1 connects W2. | (a) "Your wallet switched accounts. Connect again to continue." No sign sheet. (b) `409 SOLANA_RECIPIENT_NOT_ALLOWED` → "This wallet can't be used with your account. Use a different wallet." No row. |
| **D3.10 recipient used by another account** | Sign out. Sign in as M-PH. Connect Seed Vault account W1 (bound to M-SV in D3.1). On the emulator: M-PHE uses the Mock wallet account bound to M-MOCK. | `409 SOLANA_RECIPIENT_IN_USE` → "This wallet can't be used with your account. Use a different wallet." No row, and no rail state leaks into the message. |

Wallet notes: in Phantom, turn on **Settings → Developer Settings → Testnet Mode
(devnet)**. If a wallet answers −7 for `solana:devnet`, the app retries once with
`solana:mainnet` (§10.2) and the consent text still says devnet. Write that down; it
is not a failure.

### D4: no identity warning

During D3.1 Session A, take a still of each wallet's authorize sheet:
`adb -s "$DEV" exec-out screencap -p > "$EVID/d4-<wallet>-authorize.png"`.

**Expected:** the sheet shows **GoGoCash**, its icon and `app-staging.gogocash.co`,
with no "unverified", "could not verify", "unknown" or "risky" warning. The app never
shows "Your wallet couldn't verify GoGoCash" (−100). This relies on 1.5
(app-staging verified for the upload key).

### D5: "paid" appears only at finalized

Leave `scrcpy` recording from **Confirm and sign** until "USDC sent". Poll the
status **in the same shell as 1.6** (it needs `$API`, `$HDR` and `$EVID`; a
second terminal has none of them). Start it as soon as the app shows "Sending
your withdrawal…". The poll runs in the background, writes only the state
fields (never the recipient or signature), and stops by itself at a terminal
state or after 15 minutes:

```bash
WID=$(curl -sS -H @"$HDR" "$API/withdraw/solana/config" | jq -r '.active_withdrawal_id // empty')
[ -n "$WID" ] || echo "no active withdrawal yet: run this again once the app shows Withdrawal processing"
(
  end=$((SECONDS + 900))
  while [ "$SECONDS" -lt "$end" ]; do
    state=$(curl -sS -H @"$HDR" "$API/withdraw/solana/withdrawals/$WID" | jq -c '{claim_state, display_state, finalized_at}')
    printf '%s %s\n' "$(date -u +%FT%TZ)" "$state"
    case "$state" in *'"claim_state":"finalized"'*|*'"claim_state":"released"'*|*'"claim_state":"needs_review"'*) break ;; esac
    sleep 2
  done
) > "$EVID/d5-status-poll.txt" 2>&1 &
POLL_PID=$!
tail -f "$EVID/d5-status-poll.txt"               # watch it; Ctrl-C stops only the tail
wait "$POLL_PID"
adb -s "$DEV" shell date -u +%FT%TZ | tee "$EVID/d5-device-clock.txt"
```

`released` or `needs_review` instead of `finalized` is a D5 FAIL; write down the
state and stop the D5 run.

Then tap **View on Solana Explorer** and take the transaction signature from the
Explorer page (`?cluster=devnet`). Verify it keylessly. This needs 1.9 to be
`true`; otherwise add `--manifest <the deploy workflow's release/manifest.json>`
or record this step as BLOCKED:

```bash
SIG=<transaction signature from Explorer>       # public onchain data
(cd "$GOGOCASH_PUBLIC_DIR" \
  && SOLANA_RPC_URL=https://api.devnet.solana.com npm run --silent verify:devnet -- --signature "$SIG" \
     > "$EVID/d5-verify-devnet.json"; echo "exit=$?")
cat "$EVID/d5-verify-devnet.json"
```

**Expected:** the app shows "Withdrawal processing" while `claim_state` is `reserved`,
`sending` or `submitted`. **"USDC sent" appears only after the poll shows
`claim_state: "finalized"`.** Compare the recording time with `finalized_at` and the
device clock. `verify:devnet` exits **0** with `paid` (it reads only at `finalized`);
while 1.9 is not `true` that step is **BLOCKED**, not FAIL.
Explorer shows the transaction as **Finalized**, sending the quoted
`payout_amount_atomic` of devnet USDC to the member's wallet. Save
`d5-explorer.png`.

### D6: PostHog carries no address or signature

First, accept analytics consent in the app (the native dialog after the first Home
load); otherwise this gate proves nothing. The native app has no session replay. After
D3 and D5, in PostHog: Activity → Events, filter on the QA member's person and the run
window, keep the `*` (full event) column so every property is searched, and export
CSV to `/tmp/ph-$RUN.csv` (never into the repo).

```bash
PH=/tmp/ph-$RUN.csv
ADDR=<base58 address read in D3.1>
{
  printf 'address hits: ';             grep -c -F "$ADDR" "$PH"
  printf 'signature hits: ';           grep -c -F "$SIG" "$PH"
  printf 'signature-shaped values: ';  grep -oE '[1-9A-HJ-NP-Za-km-z]{86,88}' "$PH" | sort -u | wc -l
  printf 'address-shaped values: ';    grep -oE '[1-9A-HJ-NP-Za-km-z]{32,44}' "$PH" | sort -u | wc -l
} | tee "$EVID/d6-posthog-check.txt"                                  # counts only; expect 0, 0, 0, 0
grep -oE '[1-9A-HJ-NP-Za-km-z]{32,44}' "$PH" | sort -u                # terminal only: review any hit, never tee it
# Event-name counts, read from the column whose header is "event" (CSV-aware:
# the * column holds JSON with commas, so `cut -d,` would copy raw event data).
python3 - "$PH" > "$EVID/d6-event-names.txt" <<'EOF_D6'
import collections, csv, re, sys
csv.field_size_limit(2**31 - 1)
with open(sys.argv[1], newline="") as handle:
    reader = csv.DictReader(handle)
    columns = [name for name in (reader.fieldnames or []) if name.strip().lower() == "event"]
    if len(columns) != 1:
        sys.exit(f"need exactly one 'event' column; the header has {len(reader.fieldnames or [])} columns")
    counts = collections.Counter(row[columns[0]] for row in reader)
for event, count in sorted(counts.items()):
    safe = re.fullmatch(r"[A-Za-z0-9_$:. -]{1,80}", event or "")
    print(f"{count:7d} {event if safe else '<not an event name: check the export>'}")
EOF_D6
cat "$EVID/d6-event-names.txt"                                       # look at it before committing
rm -f "$PH"
```

**Expected:** zero hits for the address, the transaction signature and any
signature-shaped value, in both client events and the server's `withdraw_requested`
(`withdrawMethod: 'solana_usdc'`). Commit only the counts and event names
(`d6-posthog-check.txt`, `d6-event-names.txt`), after reading both. If the
Python step exits with "need exactly one 'event' column", the export has another
layout: fix the export, never fall back to `cut`.

### D7: iOS hides the option

Use the most permissive environment (flag on, devnet, `__DEV__`), so that the platform
is the only thing hiding the option. Serve the JS from the **frozen source** (1.8,
`$SRC`), never from the current checkout: on a commit without the Solana UI the
row is absent everywhere and the gate proves nothing. The positive control is
D3.1 on Android, from an APK built from the same commit: the row is there. The
full simulator recipe is in the `gogocash-ios-build` skill.

```bash
pkill -f 'expo start' || true                                         # never reuse a CI=1 Metro
git -C "$SRC" rev-parse HEAD | tee "$EVID/d7-commit.txt"              # must equal $APK_COMMIT
(cd "$SRC/apps/app" && EXPO_PUBLIC_ENABLE_SOLANA_WALLET=1 EXPO_PUBLIC_SOLANA_CLUSTER=devnet \
  EXPO_PUBLIC_API_URL=https://api-preview.gogocash.co \
  npx expo start --port 8081 --clear)                                 # no CI=1; leave it running in its own terminal
xcrun simctl openurl booted 'exp+gogocash-mobile://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081'
# sign in as M-SV, then:
xcrun simctl openurl booted 'gogocash://withdraw'
xcrun simctl io booted screenshot "$EVID/d7-ios-withdraw.png"
```

**Expected:** the withdraw method list has **no "Solana wallet (USDC)"** row and no
`solana-withdraw-panel`, from the frozen commit, while D3.1 on Android shows the
row. Without the 1.8 positive control, D7 is BLOCKED, not PASS. The unit receipt
is `solana-wallet-flag.test.ts` ("dappstore-devnet on iOS or web stays hidden").

### D8: the web bundle is clean

Run from the **frozen source** (1.8). A zero-hit web grep counts only after the
same grep finds the MWA code in an Android export of the same commit (the
positive control); otherwise the needle or the commit is wrong and D8 is BLOCKED.

```bash
git -C "$SRC" rev-parse HEAD | tee "$EVID/d8-commit.txt"              # must equal $APK_COMMIT
NEEDLE='SolanaMobileWalletAdapter|mobile-wallet-adapter-protocol'
# Positive control: an Android export of the same commit (plain JS, no Hermes bytecode) has hits.
(cd "$SRC/apps/app" && NODE_PATH=./node_modules npx expo export --platform android --no-bytecode \
  --output-dir /tmp/gogocash-d8-android > "$REC/d8-android-export.log" 2>&1)   # several minutes
grep -rlE "$NEEDLE" /tmp/gogocash-d8-android | wc -l | tee "$EVID/d8-android-control.txt"   # expect 1 or more
# The gate: the web export of the same commit has none.
(cd "$SRC/apps/app" && WEB_EXPORT_DIR=/tmp/gogocash-d8-web npm run export:web > "$REC/d8-export.log" 2>&1)   # several minutes
grep -rlE "$NEEDLE" /tmp/gogocash-d8-web/_expo/static/js/web \
  > "$EVID/d8-bundle-grep.txt"; echo "grep-exit=$?"                     # 1 = no match = PASS; the file stays empty
# The boundary test from #3150 reads the same export (present on the frozen commit once #3150 is in it):
(cd "$SRC/apps/app" && WEB_EXPORT_DIR=/tmp/gogocash-d8-web npx vitest run --config vitest.config.ts src/__tests__/solana-mobile-wallet-boundary.test.ts)
# Deployed preview, as a cross-check:
curl -sS https://preview.gogocash.co/ | grep -oE '/_expo/static/js/web/[^"]+\.js' | sort -u \
  | while read -r p; do curl -sS "https://preview.gogocash.co$p"; done \
  | grep -cE 'SolanaMobileWalletAdapter|mobile-wallet-adapter-protocol'   # expect 0
```

**Expected:** `d8-android-control.txt` is 1 or more, no web bundle file contains the
MWA native module name or package, and the deployed preview bundle has 0 hits. The
web build pins the Solana flag to `0`, and `mobileWallet.web.ts` (on the frozen
commit, per 1.8) is a stub. The preview cross-check is only as good as the commit
preview serves; it never replaces the frozen-commit grep.

## 4. Pass/fail log

Fill in one log per APK. Result is PASS, FAIL, SKIPPED (with the reason) or BLOCKED.

**APK:** profile `____` · versionCode `____` · sha256 `____` · run `$RUN` · date `____`

### Pre-checks

| Step | Gate | Seeker | Emulator | Evidence |
| --- | --- | --- | --- | --- |
| 1.1 | Play build uninstalled | | | `precheck-dumpsys.txt` |
| 1.2 | Checker: all rows PASS/SKIPPED; not DEBUGGABLE | | | `precheck-apk-check.txt`, `precheck-dumpsys.txt` |
| 1.3 | Installed APK = checked APK (same signer, badging) | | | `precheck-installed-apk-check.txt`, `precheck-badging.txt` |
| 1.4 | Baked channel = profile | | | `precheck-apk-check.txt` |
| 1.5 | App Links match the per-profile table | | | `precheck-app-links.txt` |
| 1.6 | Rail enabled on devnet, `siws_uri` = app-staging | | | `precheck-rail-config.json` |
| 1.7 | Store lanes: dApp Store key registered with LINE (and Firebase), or D1/D2 signed-out only | | | `log.md` note |
| 1.8 | Frozen source = `$APK_COMMIT`; MWA code present (positive control) | n/a | n/a | `frozen-commit.txt`, `frozen-mwa-control.txt` |
| 1.9 | gogocash-public `release/manifest.json` has the devnet deployment | n/a | n/a | `public-repo-commit.txt`, `public-devnet-deployment.txt` |

### Gates

| Gate | Expected | Seeker | Emulator | Evidence |
| --- | --- | --- | --- | --- |
| D0 | Distribution logged (BLOCKED until a log line ships) | | | `d0-logcat.txt` |
| D1 | No Play Integrity lines, request or dialog | | | `d1-logcat-integrity.txt` |
| D2 | GoGoPass hidden; deep links land on profile | | | `d2-*.png` |
| D3 | Matrix below: all rows on Seed Vault plus at least one other wallet | | | matrix |
| D4 | No identity warning on any authorize sheet | | | `d4-<wallet>-authorize.png` |
| D5 | "USDC sent" only after `finalized`; `verify:devnet` exit 0 (BLOCKED while 1.9 fails) | | | `d5-status-poll.txt`, `d5-verify-devnet.json`, `d5-explorer.png` |
| D6 | PostHog: 0 address or signature hits | | | `d6-posthog-check.txt`, `d6-event-names.txt` |
| D7 | iOS, frozen commit: no Solana option (BLOCKED without 1.8) | n/a | n/a (simulator) | `d7-commit.txt`, `d7-ios-withdraw.png` |
| D8 | Web bundle, frozen commit: 0 MWA hits; Android control 1 or more | n/a | n/a | `d8-commit.txt`, `d8-android-control.txt`, `d8-bundle-grep.txt` |

### D3 matrix (`dappstore-devnet`)

| Case | Seed Vault (Seeker) | Phantom (Seeker) | Solflare (Seeker) | Mock MWA (emulator) | Phantom Testnet (emulator) | Solflare (emulator) | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D3.1 sign | | | | | | | `$REC/d3-<wallet>-sign.mp4` (sha256) |
| D3.2 decline: sign (−3); authorize with and without a cached token (−1); Session B fallback | | | | | | | |
| D3.3 timeout (more than 90 s) | | | | | | | |
| D3.4 wallet killed mid-sign | | | | | | | |
| D3.5 no wallet installed | n/a | n/a | n/a | | n/a | n/a | |
| D3.6 past the TTL (a, b) | | | | | | | |
| D3.7 airplane after signing, same-key retry | | | | | | | |
| D3.8 second withdrawal while pending | | | | | | | |
| D3.9 wrong account (a, b) | | | | | | | |
| D3.10 recipient used by another account | | | | | | | |
| production-dappstore: Solana option absent | | | | | | | `d3-prod-solana-absent.png` |

## Known gaps (as of `main @ b559689a4`, 2026-10-03)

1. **D0 has no runtime log line.** Nothing logs the resolved distribution. Because
   these channels take no OTA, the line has to be in the APK that is frozen at G4.
2. **"All three hosts verified" is not possible yet.** The manifest claims
   `app.gogocash.co`, `app-staging.gogocash.co` and `gogocash.co`, not
   `preview.gogocash.co`. The devnet APK can verify only app-staging. The
   dApp Store key verifies no host until its SHA-256 is added to the assetlinks
   files. That decision also covers the pilot's D4, whose identity URI is
   `app.gogocash.co`.
3. **The D3 copy, testIDs and MWA error mapping come from draft PR #3150.** The §10.8
   table stays provisional until the B0 raw-code capture (#2993). Write down the
   observed copy whenever it differs.
4. **`dappstore-pilot` has no eas.json profile yet.** The checker accepts the name, so
   the same static gate runs as soon as the profile exists.
5. **No devnet deployment in gogocash-public.** `release/manifest.json` has
   `"deployments": {"devnet": null}` (`f80b330`, local and `origin/main`), so
   `verify:devnet` exits non-zero. D5's verifier step is BLOCKED until the deploy
   record is committed, or until it runs with `--manifest` pointing at the deploy
   workflow's manifest (1.9).
6. **D7 and D8 need the frozen commit.** `main @ b559689a4` has no MWA code
   (that arrives with #3150), so both gates pass vacuously on `main`. They count
   only when run from `$APK_COMMIT` with the 1.8 positive control and, for D8, the
   Android-export control.
7. **Store-lane sign-in on the new key is unverified.** LINE (the only native
   provider) and Google Sign-In check the app's signing certificate against what
   their consoles list. Until the dApp Store key is registered there, D1 and D2 on
   `production-dappstore` may be signed-out only (1.7).
