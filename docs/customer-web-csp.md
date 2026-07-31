# Customer web CSP rollout

## Current state

`apps/app/nginx.conf.template` sends two independent policies on customer HTML:

- `Content-Security-Policy` remains the existing, enforced
  `frame-ancestors`-only allowlist for the GoGoCash origin, Telegram Web, and
  LINE web surfaces.
- `Content-Security-Policy-Report-Only` is a complete policy seed. It cannot
  block customer behavior and must not be promoted to enforcement without the
  gate below.

The Report-Only policy has no `report-uri`, `report-to`, or GoGoCash collection
endpoint. During this stage, violations are observed only in an operator's
isolated preview browser session. This avoids creating a new unauthenticated
telemetry endpoint, a request-amplification target, and a stream that could
accidentally retain URLs containing auth state.

The initial allowlist is intentionally explicit:

- same-origin app assets, manifest, workers, API calls, and the PostHog
  `/ingest` reverse proxy;
- exact GoGoCash API environments used by builds;
- Firebase Auth, reCAPTCHA, Google tag / `apis.google.com` (gapi for Google
  Sign-In), and consent-gated Analytics endpoints;
- the LINE LIFF and Telegram SDK/auth endpoints;
- Google Fonts and currently known customer-media hosts.

There is no naked `*`, insecure `http:` source, or `'unsafe-eval'`.
`script-src` has **no** `'unsafe-inline'`: origin HTML inlines (JSON-LD + LINE
auth bootstrap) are sha256-pinned, and Cloudflare edge injections observed in
the Report-Only matrix are either hashed (Google Tag Gateway first-party
bootstraps) or exact-origin allowed (`https://static.cloudflareinsights.com`).
`style-src` keeps `'unsafe-inline'` while React Native Web still emits inline
styles.

Preferred long-term: disable Cloudflare **Google Tag Gateway** and **Web
Analytics** auto-injection on the customer zone so those pins/origins can be
removed. Until then, re-hash the GTG bootstraps if Cloudflare rotates them.

The Firebase auth domain is build-configured. The seed includes the currently
verified production domain; the preview run must record its built
`EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN` and treat a different exact origin as a
required, evidence-backed policy update. Do not replace that check with a
`*.firebaseapp.com` wildcard. Sentry ingest is omitted because founder policy
requires `EXPO_PUBLIC_SENTRY_DSN` to remain unset; enabling web Sentry later
requires adding its exact ingest origin through this same review gate.

## Preview evidence run

Run this only after recording the source SHA, preview image/deployed SHA, tested
host, timestamp, operator, and proof that the preview data plane and providers
cannot reach production money or real member data.

1. Confirm the preview response contains exactly one of each CSP header. Confirm
   the enforced value is still the exact Mini App `frame-ancestors` allowlist,
   and record the built Firebase auth domain.
2. Open a fresh browser profile with DevTools recording enabled. Install a
   `securitypolicyviolation` listener or capture the browser console/CDP security
   log before loading the app. Do not add a server-side reporting endpoint.
3. Exercise the matrix with seeded synthetic accounts and bounded provider use:
   app boot and route navigation; manifest, fonts, workers, images, and media;
   Firebase phone login and reCAPTCHA/OTP; configured Firebase social login;
   consent grant/revoke plus PostHog `/ingest` and Google Analytics; LINE LIFF
   login and Mini App launch; Telegram login and Mini App launch; MiniPay/WebView
   launch; authenticated API navigation and logout.
4. Repeat on current Chrome, Safari/WebKit, and Firefox, then in physical LINE,
   Telegram, and MiniPay/WebView clients for flows a desktop browser cannot
   reproduce.
5. Classify every violation by directive, normalized origin/path, feature,
   browser/client, and disposition. Prefer a code or same-origin proxy fix.
   Add an exact HTTPS origin only when the feature owner and preview trace prove
   it is required. Do not solve violations with a naked wildcard,
   `'unsafe-eval'`, or a scheme-wide source.
6. Re-run the whole matrix after each policy change. A successful page load is
   not acceptance; the relevant flow must complete and the reviewed violation
   set must contain no unexplained entry.

For a quick local contract check:

```bash
npm --prefix apps/app run test -- src/__tests__/web-csp.test.ts
```

When an nginx binary or the container image is available, render the template
with a numeric `PORT` and run `nginx -t` against that rendered configuration.

## Redaction rules

Never save a raw CSP console export. URLs can carry Firebase credentials, OTP
state, LIFF `code`/`liff.state`, Telegram `tgWebAppData`, SIWE nonces, referral
identifiers, or member data.

Before a violation leaves the isolated test session:

- reduce `documentURI`, `blockedURI`, `sourceFile`, and referrer values to
  `origin + pathname`;
- discard query strings, fragments, request/response bodies, cookies, headers,
  inline samples, phone/email/member identifiers, and browser storage;
- replace path segments that are user-, order-, withdrawal-, or session-specific
  with a stable placeholder;
- store only directive, redacted origin/path, browser/client, source/deployed
  SHA, timestamp, and the synthetic flow label;
- review screenshots and traces manually for tokens and personal data before
  attaching them to an issue.

If reliable redaction cannot be proven, record only an aggregate count and the
violated directive, then reproduce the entry with a synthetic URL.

## Enforcement gate

Moving the complete policy from Report-Only to enforcement is a separate,
reviewed change. It requires all of the following:

- exact preview artifact identity and response-header evidence;
- no unexplained violations across the full browser/device matrix for at least
  two clean runs after the last allowlist change;
- successful Firebase OTP/social auth, LIFF, Telegram, MiniPay, analytics,
  media, authenticated API, navigation, and logout acceptance;
- every allowed external origin tied to a current producer and an owner;
- inline script removed or protected by reviewed hashes/nonces;
- the exact existing `frame-ancestors` allowlist retained;
- contract tests, the full app node suite, and nginx syntax checks green;
- security review, a canary plan, and a tested rollback to Report-Only.

After that gate, replace the seed with a complete enforced
`Content-Security-Policy` in its own PR. Do not silently broaden the allowlist
during the pivot. Production verification remains read-only except for
explicitly authorized synthetic flows on an isolated environment.
