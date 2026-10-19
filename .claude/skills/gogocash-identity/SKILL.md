---
name: gogocash-identity
description: >
  Change GoGoCash login, session JWT, LINE mini-app, or social-link without
  mixing token classes or creating duplicate accounts. Use when editing auth,
  Firebase, LINE, Facebook/Google link, refresh tokens, or /login.
---

# Session JWT for API; Firebase only for identity proofs

Canonical: [knowledge/identity/token-precedence.md](../../../knowledge/identity/token-precedence.md),
[knowledge/identity/auth-providers.md](../../../knowledge/identity/auth-providers.md),
[knowledge/identity/guard-ordering.md](../../../knowledge/identity/guard-ordering.md).

## Token precedence

General API calls use the **persisted backend JWT only**. Do not prefer a
Firebase ID token on any platform. Firebase tokens belong only in login,
register, phone-claim, or social-link exchanges.

On 401: rotate **once** via `POST /auth/refresh` with stored `refresh_token`,
persist the new pair, retry. Only then clear the session. Refresh tokens are
`typ: 'refresh'` and `FirebaseAuthGuard` rejects them as access credentials.

An expired access JWT without refresh is how native lost `xtra_click` evidence
(#1104). Check which token was sent before blaming the API.

Reject leftover `demo-session` in backend mode — that is the usual "wallet
won't load" cause.

Auth guard runs **before** rate limiting. Do not reverse that.

## `/login` creates accounts

Register CTA is disabled. Phone OTP / social / LINE on `/login` hit
`POST /auth/register` or `POST /auth/line-login` (creates when unknown).
`POST /auth/log-in` must not mint phone or email-password accounts
(`PHONE_LINK_REQUIRED` / `EMAIL_LINK_REQUIRED`). Extra identities are
**Profile-side** linking.

Age attestation is required on those create-account providers.

## LINE mini-app vs store app

Native LINE login ships on Android and iOS when the store binary includes the
LINE SDK and `EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS` contains `line`. On iOS it is
offered only behind Sign in with Apple (Guideline 4.8 rail). The website→app jump is a security kill switch. Creating a
password with no email cannot log anyone in.

Store-app identifiers, attached while signed in (never `/auth/register`):

- Phone: homepage or Profile → **Link Phone Number** (`claimVerifiedPhone`)
  → store app **SMS login**
- Email + password: homepage or Profile → `POST /auth/link/email-password`
  (OTP + Firebase password token). Persists `email` + `id_password`. Email
  login resolves **only** that password uid and **keeps** `id_firebase`.
  Do not merge by verified email — LINE signup OTP already marks
  `email_verified` and that would be account takeover.

The native LINE button is compiled behind `nativeLineEnabled` and stays hidden
until a store build ships the LINE SDK **and**
`EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS` contains `line` plus a channel id. That
is an EAS rebuild (`gogocash-ota-vs-native`). iOS probes the `LineLogin`
TurboModule at runtime (binaries up to 1.0.10 do not link it) and lists LINE
after Apple; `plugins/withLineIosLogin.js` adds the `line3rdp` scheme and the
AppDelegate hand-off, and `app/+native-intent.tsx` keeps the return URL out of
the router.

## Social link inside in-app browsers

Facebook/Google Login cannot finish inside LINE's in-app browser. Refuse
**before** the Firebase popup; tell the member to open Safari/Chrome, sign in,
then tap Link. Do not map that failure to a generic "couldn't finish" toast.

Copy lives in the overlay (`mobileSocialLinkErrInAppBrowser`) — `gogocash-i18n`.
