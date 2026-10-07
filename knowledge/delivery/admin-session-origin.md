---
type: Environment
title: Admin session origin gate
description: /admin/session/* is origin-gated — verified live; a client sending no Origin is refused.
tags: [audience:internal, delivery, security]
timestamp: 2026-10-07T00:00:00Z
---

# Admin session origin gate

`/admin/session/refresh` and `/admin/session/logout` are gated by
`isAdminSessionOrigin` (`apps/api/src/admin/session/admin-session-origin.ts`),
not by an auth guard. The refresh cookie **is** the credential there, and by
design the caller's access token has usually just expired.

The gate exists because `SameSite=Strict` does not separate `app.gogocash.co`
from `admin.gogocash.co` — they are the same *site*. Without it, script on the
customer app could call refresh with `credentials: 'include'` and read an admin
token out of the response, turning a customer-app XSS into an admin session.

## Verified against api-preview, 2026-08-09

Credential-free probes. A rejected origin returns **403**; an absent or spent
cookie returns **401**. The two are distinguishable, which is what makes this
testable without signing in.

| Request | Status | Meaning |
| ------- | ------ | ------- |
| `POST /admin/session/refresh`, `Origin: https://admin-preview.gogocash.co` | **401** | Origin **accepted**; only the cookie was missing |
| same, `Origin: https://evil.example.com` | **403** | Gate rejects a foreign origin |
| same, **no `Origin` header** | **403** | Gate rejects an origin-less client |
| `OPTIONS /admin/login` preflight from the admin origin | **204** | Credentialed cross-origin POST allowed |

Response headers on the accepted origin:

```text
access-control-allow-credentials: true
access-control-allow-origin: https://admin-preview.gogocash.co
```

That is exactly what a browser requires before it will attach cookies to a
cross-origin `credentials: "include"` request, and it confirms the admin origin
is on the allowlist. A 403 here would lock every admin out of session refresh.

## ⚠️ No `Origin` means no session refresh

**A client that sends no `Origin` header is refused with 403.** React Native
does not send a browser `Origin`, so a native admin client cannot refresh a
session against this endpoint as it stands today.

This is measured, not inferred. The Expo admin client is deleted (2026-10-07);
the origin gate on the **cookie** refresh route still exists to stop
same-site scripts from minting an admin token. Loosening it re-opens the
customer-app-XSS path the gate was built to close, so "just allow empty
Origin" is not a safe default. The historical Expo plan is
[admin-expo-migration-plan](../../docs/admin-expo-migration-plan.md)
(superseded).

## Testing this again

Credential-free, safe to run against any environment:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' \
  -X POST 'https://api-preview.gogocash.co/admin/session/refresh' \
  -H 'Origin: https://admin-preview.gogocash.co'
```

`401` is the healthy answer for an unauthenticated probe. `403` means the origin
allowlist no longer contains that host — treat it as an outage of admin session
refresh, not as a test failure.

## Still unverified

The cookie round-trip itself: that `Set-Cookie` from `POST /admin/login` is
stored by a browser and returned on refresh under `SameSite=Strict`
cross-origin. That needs a real sign-in and cannot be probed anonymously.

## Related

[environments](./environments.md),
[admin-expo-migration-plan](../../docs/admin-expo-migration-plan.md)
