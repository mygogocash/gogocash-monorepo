# #1247 — Preview CSP Report-Only matrix (desktop browsers)

| Field | Value |
| --- | --- |
| Host | `https://preview.gogocash.co` |
| Artifact | tip `cb166a66` / image `…@sha256:4d491bccc33e8c93b9ae799f39bd645362eff2849726252d02e92b0e47d1702c` |
| Manifest | `commit=cb166a66ff17` |
| Probe | `node scripts/probe-customer-csp-matrix.mjs --runs 2` |
| Timestamp (UTC) | 2026-07-31T14:22Z |
| Operator | agent (Playwright chromium/firefox/webkit) |

## Desktop unauth matrix (`/`, `/login`, `/privacy`) × 2 runs

| Browser | Run 1 | Run 2 |
| --- | --- | --- |
| Chromium | 0 | 0 |
| Firefox | 0 | 0 |
| WebKit | 4 | 4 |

### WebKit violations (redacted)

| Count | Flow | Directive | Blocked |
| --- | --- | --- | --- |
| 2×2 | `unauth:home`, `unauth:login` | `script-src-elem` | `https://apis.google.com` (gapi loader + iframe bootstrap) |

`/privacy` was clean on all browsers. No Chromium/Firefox Report-Only hits on this surface.

Producer: Google Sign-In / gapi (`apis.google.com/js/api.js`), loaded from the web entry bundle. Missing from Report-Only `script-src` on tip `cb166a66`.

## Policy fix (local, not yet on preview)

Working tree adds `https://apis.google.com` to `script-src` in
`apps/app/nginx.conf.template` (+ contract test + docs). Preview must be
rebuilt, digest-pinned, and the matrix re-run for two clean WebKit passes.

## Not exercised this run (operator / device gated)

| Flow | Status |
| --- | --- |
| Firebase phone OTP + reCAPTCHA complete | Blocked — needs seeded synthetic phone |
| Firebase Google/Apple social complete | Blocked — needs seeded account + WebKit allowlist live |
| LINE LIFF login / Mini App | Blocked — needs physical LINE client + Tester/published channel |
| Telegram login / Mini App | Blocked — needs physical Telegram client |
| MiniPay / WebView SIWE | Blocked — needs MiniPay WebView |
| Consent + PostHog/GA grant/revoke | Partial — login boot only; no consent interaction |
| Authenticated API nav + logout | Blocked — needs signed-in synthetic session |

## Acceptance impact

Step 2 is **not closed**. Desktop matrix found one required origin gap; after
preview cutover of the `apis.google.com` pin, re-run two clean desktop
matrices, then complete embedded/auth flows.
