---
type: Policy
title: Data rights
description: Export requests must hit the real endpoint. Admin reads of personal data are access-logged.
tags: [audience:internal, compliance]
timestamp: 2026-07-26T00:00:00Z
---

# Data rights

## Data export

Account Settings → **Request data export** must call the session-bound
`POST /pdpa/data-export` via `createPdpaApi` (`apps/app/src/pdpa/api.ts`).

**Not a fake "Request submitted" toast.** A UI that claims a statutory request
was filed when no request was filed is a compliance failure, not a cosmetic one.

## Consent audit trail — implemented

`POST /pdpa/consent` (`apps/api/src/pdpa/pdpa.controller.ts`) persists an
**append-only `PdpaConsent` document** via `PdpaConsentService.recordConsent`.

The client calls the real API base — `${baseUrl}/pdpa/consent` in
`apps/app/src/pdpa/api.ts` — not a web-relative path, and
`CustomerCookieConsentBanner` only marks itself dismissed **after the server
confirms the write**. Dismissal cannot outrun persistence.

This meets the immutable-audit-trail bar in
[security-baseline](../practice/security-baseline.md).

> **Correction, 2026-07-26.** This concept originally said the audit trail was
> "still pending" — copied from `AGENTS.md`, which had not been updated after
> commit `efe65ed8` (2026-07-24) shipped it.

## Admin read audit (#2222)

`admin_activity_events` now records privileged **reads** of personal data, not
only mutations. The row says who looked at whose record. It does not restate
the record: search terms are classified (`email` / `phone` / `objectid` /
`text`) and never stored.

Surfaces: customer list (`GET /user`), MyCashback list/detail, withdrawal
queue, and the admin MyCashback/withdraw summary checks.

Read rows carry `access_kind: read` and `expire_at` (365 days, sparse TTL
`ttl_admin_activity_read_event`). Mutation rows omit both, so they stay
immortal. Platform Activity hides reads unless the query asks for a read
action, a subject id, or `include_reads=true`. A subject lookup matches both
`entity_id` and `metadata.subject_ids`, so a name in a list page still
counts as an access.

A failed audit write fails the GET — a privileged read cannot succeed without
its forensic record.

## Quest task activity purge (account deletion)

`quest_task_activities` stores only HMAC `actor_key` values — never raw user
ids. On the 30-day anonymizing purge in `UserService.purgeDueAccountDeletions`,
the API recomputes `actorKeyForUserId(userId)` and
`deleteMany({ actor_key })` before blanking PII. Wipe failure skips anonymize
so the next cron retries (same pattern as Firebase delete failure).

Anonymous `c:` consent-keyed rows are not joinable to an account and are out of
scope for this purge path.

## Sign-in identity purge (account deletion)

`user_identities` can hold the member's wallet, LINE, Telegram, Google and
Facebook ids next to their account id. Today only MiniPay wallet rows are
written there. The anonymizing purge deletes every
row of the member, active and released (`UserIdentityService.purgeForUser`,
#4644), before it blanks PII. A failed delete skips the anonymize so the next
cron retries, and that night's `ops.account.erasure_incomplete` alert counts
the account. The rows are deleted, not released: a released row still names
the wallet next to the erased account, nothing reads released rows, and the
money history keeps its own copy (`withdraws`, partner event receipts).
Accounts erased before #4644 can still hold rows; the read-only count is on
the ticket.

## Notification ledger purge (account deletion)

`notificationdeliveries` records every notice sent to a member, by email,
push, LINE and the in-app Activity list: which notice, when, and how it went.
In-app rows keep the notice's amounts and shop names (`vars`), and some keys
hold an email address (`security.email_changed` is keyed on the new address).
The admin Messages tab lists these rows. The anonymizing purge deletes every
row of the member before it blanks PII, and once more, best effort, after the
anonymizing write, for a notice that landed during the erasure (P-L2, #5862).
A failed first delete skips the anonymize so the next cron retries. The
member's push devices and notification preferences are not purged yet.

## Terms acceptance and decision history

PDPA data exports include the subject's minimized `termsAcceptances` evidence
and append-only `termsDecisions` timeline. Internal Mongo row ids and the
duplicated `user_id` join key are omitted from the exported records.

The account-anonymization workflow retains these rows as pseudonymous contract
evidence for legal-claims accountability. It erases the direct identifiers on
the linked `User` record but does not rewrite or delete the immutable legal
timeline. Any future expiry or erasure policy for this evidence requires a
separately approved retention change; it must not be implemented as an ordinary
model update or delete.
