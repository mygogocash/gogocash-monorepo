---
name: gogocash-admin
description: >
  Change the GoGoCash Next.js admin without hitting mock-mode, silent saves, or
  generic toasts. Use when editing apps/admin, admin forms, uploads, Fee
  Structure, or NEXT_PUBLIC_API_URL.
---

# Admin talks to a mock unless pointed at a real API

Canonical: [knowledge/admin/mock-mode.md](../../../knowledge/admin/mock-mode.md),
[knowledge/admin/form-conventions.md](../../../knowledge/admin/form-conventions.md),
[knowledge/admin/uploads.md](../../../knowledge/admin/uploads.md).

## Mock mode

Without **`NEXT_PUBLIC_API_URL`**, admin falls back to in-memory `/api/mock`.

Tells: offer ids like `o1`; changes never reach Mongo; **response shapes
differ** (plain-string commissions vs Involve objects). Code that would break
on production data passes locally.

Rule: verify admin ↔ customer changes on the **real API**, with a matching URL
on both apps. Point `NEXT_PUBLIC_API_URL` at preview/production or local API.

Tests: `npm test -w gogocash-admin` (Vitest). CI:
`CI / admin · typecheck`, `CI / admin · lint:ci` and `CI / admin · tests`.

## Forms

- Time pickers: **24-hour `HH:mm`**, no AM/PM.
- Errors: `getApiErrorMessage()` — surface the API reason, not "Something
  went wrong".
- Section Save must **PATCH** (e.g. `/admin/update-offer/:id`). Locking the
  UI without a request is not a save.

## Uploads

Multipart `FormData` must strip the default JSON `Content-Type` or the
browser never sets the boundary. Use
`apps/admin/src/lib/multipartFormHeaders.ts`. Do not call a static
`AxiosHeaders.setContentType()` — the headers object is not always a real
instance.

## Money knobs

Fee percent, withdraw mins/fees, and Max cap live in Admin **Fee Structure**
(`knowledge/admin/fee-structure.md`). Do not hardcode those numbers in the
customer app.

## Native admin

`/admin/session/*` is origin-gated. A client sending no Origin is refused —
that blocks naive native admin clients
(`knowledge/delivery/admin-session-origin.md`).
