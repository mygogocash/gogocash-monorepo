---
name: gogocash-ios-build
description: >
  Build and run the GoGoCash customer app (apps/app) on the iOS Simulator on a
  Mac. Use whenever the task is to launch, preview, smoke-test, or debug the
  mobile app in the simulator, or when an `expo run:ios`, CocoaPods,
  code-signing, or Metro failure comes up while doing so. Encodes the one
  command chain that works and the eight failures baked into it.
---

# Run GoGoCash on the iOS Simulator

The customer app is an Expo (managed-workflow) React Native app in `apps/app`
(slug `gogocash-mobile`). Getting it onto the simulator hits eight separate
walls; this is the sequence that clears all of them. Verified twice: an iPhone 17
Pro simulator (Expo CLI 57.0.12, CocoaPods 1.17.0, Ruby 4.0.6), and again
2026-09-13 from a **fresh git worktree** on an iPhone 17 Pro Max (Expo CLI
57.0.21, Xcode 26.6, CocoaPods 1.17.0, Ruby 3.4.7) — that second run is where
walls #7 and #8 surfaced, because a fresh worktree starts with no `ios/` at all.

## The recipe

Run from **`apps/app`** — the working directory matters (wall #5):

```bash
xcrun simctl boot <sim-udid>            # panel/attach only works on a booted device
cd apps/app
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 SENTRY_DISABLE_AUTO_UPLOAD=true
# Wall #8 — keep these three set for BOTH pod install and the build.
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
export PATH="$DEVELOPER_DIR/Toolchains/XcodeDefault.xctoolchain/usr/bin:$PATH"

# First run in a fresh checkout or git worktree only — `ios/` is gitignored, so a
# new worktree has zero native state and `--no-install` will NOT create Pods (#7).
npx expo prebuild -p ios --no-install
/usr/libexec/PlistBuddy -c "Delete :com.apple.developer.applesignin" \
  ios/GoGoCash/GoGoCash.entitlements                                  # wall #2
/usr/libexec/PlistBuddy -c "Delete :com.apple.developer.associated-domains" \
  ios/GoGoCash/GoGoCash.entitlements                                  # wall #2
(cd ios && pod install)                                               # wall #7

npx expo run:ios -d "iPhone 17 Pro" --no-install   # builds + installs, then CRASHES (harmless)
npx expo start --port 8081              # Metro standalone, because of that crash
```

`expo run:ios` prints `** BUILD FAILED **` and still **exits 0**; so does a
`pod install` that dies in a script phase. Never trust the exit code here —
check for `** BUILD SUCCEEDED **` and for an actual `.app` under
`~/Library/Developer/Xcode/DerivedData/GoGoCash-*/Build/Products/Debug-iphonesimulator/`.

Then open the dev-client deep link and tap **Open** on the iOS dialog:

```
exp+gogocash-mobile://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081
```

Also start the local API (dev-server name `api`, port 8080): `EXPO_PUBLIC_API_URL`
points there and the app shows offline cards without it.

## Why each flag is there — every one is a real wall

1. **`LANG`/`LC_ALL`** — CocoaPods 1.17.0 on Ruby 4.0.6 dies with `Unicode
   Normalization not appropriate for ASCII-8BIT` when the locale is unset.
2. **Entitlements must be stripped for the simulator.** `app.config.js` sets
   `usesAppleSignIn: true` and `associatedDomains`, which compile to the
   `com.apple.developer.applesignin` and `associated-domains` entitlements.
   `expo run:ios` then demands a signing identity *even for a simulator build*,
   and this Mac has none. Fix: delete both keys from
   `apps/app/ios/GoGoCash/GoGoCash.entitlements` (PlistBuddy `Delete`). `ios/` is
   gitignored prebuild output, so this is **local-only, and any future
   `expo prebuild` regenerates the file and the error returns.** The error text
   says "physical iOS devices" — it is not about the device.
3. **`SENTRY_DISABLE_AUTO_UPLOAD=true`** — otherwise the Sentry build phase tries
   to upload source maps and dies on a missing org. Also kept in
   `apps/app/.env.local` so local builds stay side-effect-free.
4. **`--no-install`** — otherwise expo prompts "Install the updated
   dependencies?" (it wants to rewrite `package.json`) and dies non-interactively.
5. **cwd must be `apps/app`.** Launched from `apps/app/ios`, expo walks up to the
   monorepo root, mislabels the project `gogocashmonorepo`, and fails with a
   bogus "sandbox is not in sync with Podfile.lock" while the lockfiles are
   identical. Sanity signal: the run must print `env: load .env.local`.
6. **The final crash is expected.** After install, expo runs AppleScript to front
   Simulator.app; that doesn't run headless and kills the process *and* Metro.
   Build + install are already done — just start Metro standalone (above).

7. **`--no-install` skips `pod install`, not just the npm prompt.** On Expo CLI
   57.0.21 the flag suppresses CocoaPods too, so a checkout with no `ios/Pods`
   builds against nothing and dies with
   `ExpoWidgetsTarget/index.swift:3:17: error: Unable to resolve module
   dependency: 'ExpoWidgets'`. `ExpoWidgets` is a pod
   (`node_modules/expo-widgets/ios/ExpoWidgets.podspec`, `s.name = 'ExpoWidgets'`),
   and `app.config.js` sets `widgets: []` but the plugin still emits the
   `ExpoWidgetsTarget` Live Activity extension — so the pod is mandatory even
   with zero widgets configured. Run `pod install` explicitly after prebuild.
   This only bites on a **fresh checkout or git worktree**: `ios/` is gitignored,
   so nothing carries over and the original recipe's single `expo run:ios`
   silently assumed pods from an earlier build. Sanity signal: `ls ios/Pods | wc -l`
   should be ~40, and `xcodebuild` must run with `-workspace GoGoCash.xcworkspace`,
   never `-project GoGoCash.xcodeproj` — the project target does not link pods.

8. **Command Line Tools newer than Xcode breaks the pod build.** If
   `/Library/Developer/CommandLineTools/SDKs` carries a higher SDK than Xcode
   (observed: CLT `MacOSX27.0.sdk` vs Xcode 26.6 topping out at `MacOSX26.5.sdk`),
   `pod install` dies in a script phase with
   `ld: tapi error: malformed file ... libSystem.B.tbd: error: unknown architecture
   arm64e.x1-macos`. Cause: `expo-modules-jsi/apple/scripts/create-stub-xcframework.sh`
   pipes into **bare `clang`** — no `xcrun`, no `-isysroot` — so it resolves
   through `PATH` to `/usr/bin/clang` and picks the CLT SDK. A correct
   `xcode-select -p` does **not** protect you. Fix without touching the Xcode
   install (no password needed): export `SDKROOT`, which `clang` honours directly.
   Keep `SDKROOT`/`DEVELOPER_DIR`/`PATH` exported for the **`xcodebuild` run too**
   — the pod script phases re-execute during the build and the same failure
   returns at compile time otherwise.

**Both of these failures exit 0.** `expo run:ios` prints `** BUILD FAILED **`
and `pod install` prints `[!] ... linker command failed`, and each returns
success. Verify by artifact — a `.app` in DerivedData, `ios/Pods` populated —
never by exit code.

## Simulator gotchas

- `-d <sim-UDID>` is misclassified as a physical device by this CLI version — pass
  the **device name** (`"iPhone 17 Pro"`), not the UDID.
- iOS shows an "Open in GoGoCash?" dialog on the deep link that must be tapped.
- Apple sign-in cannot work in this build (entitlement stripped) — use **mock
  sign-in** from `.env.local` to get in.

## Native dependency gotcha

`npx expo install <pkg>` run from `apps/app` delegates to npm, which walks to the
**monorepo root** and declares the dependency there — wrong workspace — and can
silently skip required companions (a missing `react-native-worklets` surfaces as
the pod error "Failed to validate worklets version"). Instead, declare native
deps by hand in `apps/app/package.json` using the exact pins from
`node_modules/expo/bundledNativeModules.json`, then `npm install` at the root. Do
**not** set `REACT_NATIVE_NODE_MODULES_DIR` to fix pod resolution — reanimated and
Sentry read it with incompatible meanings and it breaks RNSentry.
