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

One export runs at a time per member (P-M1, #5862). A request first claims the
member's slot in `data-export-claim` (one document, `_id` = the member id, with
the claim time) and gives it back when it ends. A request that finds the slot
held is told an export is already being prepared (429); a request within 24
hours of a sent export is told to try again tomorrow (429). A slot left by a
crash stays until the member's next request after 15 minutes takes it over and
gives it back, or until the account's erasure deletes it. The route allows 2
requests a minute per signed-in member, and 10 a minute per address across
members.

## Consent audit trail — implemented

`POST /pdpa/consent` (`apps/api/src/pdpa/pdpa.controller.ts`) persists an
**append-only `PdpaConsent` document** via `PdpaConsentService.recordConsent`.

The client calls the real API base — `${baseUrl}/pdpa/consent` in
`apps/app/src/pdpa/api.ts` — not a web-relative path. The web banner
(`CustomerCookieConsentBanner`) and the phone consent alert
(`apps/app/src/pdpa/nativeConsentAlert.ts`) only mark a choice dismissed
**after the server confirms the write**. Dismissal cannot outrun persistence.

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

A read whose client has already hung up should not count as an access
(#6128). The command palette's lookup (`admin_lookup.viewed`) aborts the
requests an admin types past. When the API sees the connection already closed
by the time the results are ready, it writes no row and answers no member. A
`delivered: false` row was rejected: a subject lookup would still list the
members of an answer nobody saw.

What is proven and what is not:

- Proven only by a test against the API process directly (a raw HTTP client
  that hangs up while the read is held open).
- Not proven in production. It depends on Cloudflare and Railway closing the
  connection to the API when the browser aborts. If either keeps that
  connection open, the row is still written, as before #6128.
- An abort that lands after the audit write but before the answer still
  leaves a row. How often that happens is not measured.

Every gap leaves an extra row, never a missing one for an answer that was
delivered. #6128 stays open until production logs show aborted lookups writing
no row.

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
A failed first delete skips the anonymize so the next cron retries.

## Notification channels and export claim purge (account deletion)

Before it blanks PII, the anonymizing purge also deletes, with the same retry
rule (#5862 review round 1):

- `pushdevices`: the member's push tokens and web push subscriptions;
- `notificationpreferences`: the member's push, email and LINE opt-ins;
- `push_outbox`: every push retry of the member, whatever its status. The
  rows hold the rendered notice text. The consumer never prunes `quarantined`
  rows (the operator's record of a device that stopped accepting pushes) and
  keeps `completed` ones for 7 days; an erased member needs none of them;
- `data-export-claim`: a data export slot a crash left.

`NotificationService.dispatch` reads the member once (by `_id`, the fields its
channels need) and sends nothing on any channel, the in-app Activity row
included, when `anonymized_at` is set. Erasure deletes the ledger, and with it
the duplicate-send check, so without this a late money event after erasure
wrote a new in-app row and pushed again. The skip is logged with the last 6
characters of the member id. A failed read stops nothing: each channel then
reads the member itself, as before.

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
