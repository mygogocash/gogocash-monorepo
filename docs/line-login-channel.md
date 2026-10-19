# LINE Login channel status (issue #382)

## Symptom

After tapping **Log in** on LINE’s consent screen, the browser lands on `access.line.me` with:

> **400 Bad Request**  
> This channel is now developing status. User need to have developer role.

This happens **on LINE’s servers before control returns to GoGoCash**. The app never receives an OAuth callback for this failure, so it cannot show a friendlier in-app error.

## Root cause

LINE Login channels (and LIFF apps) start in **Developing** status. In that mode only channel **Admin** / **Tester** accounts can complete login. Everyone else gets the 400 above.

Staging currently uses channel / LIFF:

- Channel ID: `2008237916` (`LINE_CHANNEL_ID` on `gogocash-api`)
- LIFF ID: `2008237916-KY5oR5mW` (`EXPO_PUBLIC_LIFF_ID` on `@gogocash/mobile`)

See [railway-env-matrix.md](./railway-env-matrix.md).

## Fix (LINE Developers Console — required)

Someone with Admin on the LINE provider must do **one** of the following:

### A) Allow all end users (staging/public QA)

1. Open [LINE Developers Console](https://developers.line.biz/console/).
2. Open provider → **LINE Login** channel `2008237916`.
3. Click channel status **Developing** at the top → change to **Published**.  
   - This is **permanent** for the Login channel (cannot revert to Developing).
4. Open the **LIFF** tab → open LIFF `2008237916-KY5oR5mW` → set LIFF app to **Published** as well.
5. Retest LINE sign-in with a normal LINE account (not a developer).

### B) Keep Developing (internal QA only)

1. Channel → **Roles** → invite the tester’s Business ID email as **Tester** (or Admin).
2. That person must link their Business ID to the LINE account they use for login.
3. Retest with that linked LINE account.

Official docs: [Getting started with LINE Login — Publish your channel](https://developers.line.biz/en/docs/line-login/getting-started/), [Managing roles](https://developers.line.biz/en/docs/line-developers-console/managing-roles/).

## Native Android app (store LINE button)

The Play store app uses the LINE **Android SDK**, not LIFF. Mini App channel
`2008237916` / published LIFF `2008237918` is a different LINE product and
cannot host Android package + SHA-1. Native LINE uses **LINE Login** channel
`2009098578` (Published).

On that Login channel, an Admin must add a **native Android app**:

1. Open [LINE Developers Console](https://developers.line.biz/console/).
2. Open LINE Login channel `2009098578` (provider GoGoCash).
3. LINE Login settings → enable **Use LINE Login in your mobile app**.
4. Android package name: `co.gogocash.app`.
5. SHA-1: Play Console → App integrity → App signing → **SHA-1 certificate fingerprint**
   (the Play App Signing cert, not the upload key).

Until those two values match what Play ships, LINE's consent screen returns
after the member taps login and the app never receives a token.

Store builds set `EXPO_PUBLIC_LINE_CHANNEL_ID=2009098578`. The API keeps
`LINE_CHANNEL_ID` as the Mini App prefix and additionally allowlists
`LINE_NATIVE_CHANNEL_ID=2009098578`. Do not replace the Mini App
`LINE_CHANNEL_ID`.

iOS native LINE (owner, 2026-10-19), on the same channel `2009098578`:

1. LINE Login settings → **iOS bundle ID**: `co.gogocash.app`.
2. Leave **iOS universal link** empty: the app returns on the
   `line3rdp.co.gogocash.app` URL scheme (`plugins/withLineIosLogin.js`).

Until the bundle ID is saved, LINE refuses the login from the iOS app. iOS
offers LINE only behind Sign in with Apple (Guideline 4.8).

## Staging Web LINE Login (`invalid url` 400 — issue #2244)

On staging web (`https://preview.gogocash.co/`), tapping LINE login fails with:

> `invalid url. channelId=2008237916, redirectUriString=https://preview.gogocash.co/auth/line-callback...`

### Resolution in LINE Developers Console:

1. Open [LINE Developers Console](https://developers.line.biz/console/) → Channel `2008237916`.
2. Under **LINE Login** tab → **Callback URL**:
   Add:
   - `https://preview.gogocash.co/auth/line-callback`
   - `https://app-staging.gogocash.co/auth/line-callback`
3. Under **LIFF** tab:
   - Add a dedicated Staging LIFF app with Endpoint URL: `https://preview.gogocash.co/` (Scope: `profile`, `openid`).
   - Copy the new LIFF ID (e.g. `2008237916-xxxxxx`).
4. In Railway:
   - Update `EXPO_PUBLIC_LIFF_ID=<new-staging-liff-id>` on service `@gogocash/mobile` for environment `staging`.

## Not a GoGoCash code bug

Callback handoff, LIFF Endpoint URL, and `LINE_CHANNEL_ID` matching are separate concerns (covered by prior LINE callback PRs). This specific 400 is channel publication / role gating / callback URL allow-listing on LINE’s side.
