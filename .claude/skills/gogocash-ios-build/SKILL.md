---
name: gogocash-ios-build
description: >
  Build and run the GoGoCash customer app (apps/app) on the iOS Simulator on a
  Mac. Use whenever the task is to launch, preview, smoke-test, or debug the
  mobile app in the simulator, or when an `expo run:ios`, CocoaPods,
  code-signing, or Metro failure comes up while doing so. Encodes the one
  command chain that works and the six failures baked into it.
---

# Run GoGoCash on the iOS Simulator

The customer app is an Expo (managed-workflow) React Native app in `apps/app`
(slug `gogocash-mobile`). Getting it onto the simulator hits six separate walls;
this is the sequence that clears all of them. Verified working on an iPhone 17
Pro simulator (Expo CLI 57.0.12, CocoaPods 1.17.0, Ruby 4.0.6).

## The recipe

Run from **`apps/app`** — the working directory matters (wall #5):

```bash
xcrun simctl boot <sim-udid>            # panel/attach only works on a booted device
cd apps/app
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 SENTRY_DISABLE_AUTO_UPLOAD=true
npx expo run:ios -d "iPhone 17 Pro" --no-install   # builds + installs, then CRASHES (harmless)
npx expo start --port 8081              # Metro standalone, because of that crash
```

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
