# Customer app web home (no auth)

Expo web on `:8081` can smoke the marketing/home shell without Firebase OTP.
Auth'd customer journeys stay blocked until Firebase env is present.

## Sub-features

- `app-home-load` opens `http://127.0.0.1:8081` and shows branded chrome.

## How to get to it (user POV)

- Start the app terminal (`npx expo start --web --port 8081`), open the origin.

## Driving it with Playwright

Preconditions:

- App terminal healthy; no Firebase required for this stub.
- Prefer admin verify when the PR is admin/API only.

- **Open.** Goto `http://127.0.0.1:8081`; wait for visible GoGoCash branding or
  home CTA copy.
- **Proof.** Screenshot only. Do not attempt phone OTP.

## Gotchas

- Customer login is Firebase phone OTP — local completion needs
  `EXPO_PUBLIC_FIREBASE_*`. Without it, stop at the home shell.
