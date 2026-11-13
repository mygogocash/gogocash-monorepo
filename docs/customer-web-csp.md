# Customer web CSP rollout

## Current state

`apps/app/nginx.conf.template` enforces a complete
`Content-Security-Policy` on the SPA document (`location /`):

- script hashes for origin HTML inlines (JSON-LD + LINE auth bootstrap, the
  same bytes in `public/index.html` and the static export's `app/+html.tsx`),
  Expo's hydrate flag on static-export pages (#4020), and Cloudflare Google
  Tag Gateway first-party bootstraps;
- exact origins for Firebase Auth, reCAPTCHA, Google Sign-In (`apis.google.com` script + connect),
  Analytics, LINE LIFF, Telegram, media, fonts, and API environments;
- the Mini App / Heatmaps `frame-ancestors` allowlist retained inside the same
  policy;
- **no** Report-Only header on `/` (enforcement canary, #1247);
- **no** `report-uri` / `report-to` collector.

`location ^~ /__/auth/` still sends a `frame-ancestors`-only policy (LINE /
Telegram embed allowlist without PostHog Heatmaps).

`script-src` has **no** `'unsafe-inline'`. `style-src` keeps `'unsafe-inline'`
while React Native Web still emits inline styles.

Preferred long-term: disable Cloudflare **Google Tag Gateway** and **Web
Analytics** auto-injection on the customer zone so those pins/origins can be
removed. Until then, re-hash the GTG bootstraps if Cloudflare rotates them.

The Firebase auth domain is build-configured. The policy includes the currently
verified production domain; a different built
`EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN` needs an evidence-backed policy update. Do
not replace that check with a `*.firebaseapp.com` wildcard. Sentry ingest is
omitted because founder policy requires `EXPO_PUBLIC_SENTRY_DSN` to remain
unset.

## Enforcement canary (#1247)

Preview-first. Do **not** promote to production until:

1. Preview digest cutover of the enforcement image is SUCCESS.
2. Desktop matrix (`/`, `/login`, `/privacy`) × 2 runs on Chromium / Firefox /
   WebKit reports **0** `securitypolicyviolation` events with disposition
   `enforce` (use `npm run security:probe:customer-csp-matrix -- --runs 2`).
3. Operator completes seeded OTP/social, LIFF, Telegram, MiniPay, analytics
   consent, authenticated nav, and logout on preview (device clients as needed).
4. Soak without unexplained blocks; then `npm run promote:production` + verify
   canonical hosts.

### Rollback to Report-Only

1. Prefer **image rollback**: re-pin `gogocash-app-preview` to the last
   Report-Only digest (pre-enforcement) and `serviceInstanceDeployV2`.
2. Code rollback: restore the dual-header shape on `location /`:
   - enforced `Content-Security-Policy` = `frame-ancestors` Heatmaps allowlist
     only;
   - complete policy as `Content-Security-Policy-Report-Only`;
   - keep `/__/auth/` frame-ancestors-only unchanged.
3. Re-run the matrix; confirm disposition is `report` again and no customer
   blocks.

## Matrix probe

```bash
npm run security:probe:customer-csp-matrix -- --host https://preview.gogocash.co --runs 2
npm --prefix apps/app run test -- src/__tests__/web-csp.test.ts
```

Redaction rules: never save raw CSP console exports. Strip query strings,
fragments, bodies, cookies, headers, inline samples, auth/OTP/LIFF/Telegram
payloads, and member-specific paths. Store only directive, normalized
origin/path, browser/client, artifact identity, timestamp, and synthetic flow
label.

## Allowlist ownership

Every external origin must stay tied to a current producer. Add an exact HTTPS
origin only when a preview trace proves it is required. Do not solve violations
with a naked wildcard, `'unsafe-eval'`, or a scheme-wide `http:` source.
