---
type: Policy
title: GoGoTrack detection data
description: Only enabled-merchant packages are uploaded, unmatched rows keep no observation fields, and detection events expire after 90 days.
tags: [audience:internal, compliance, gototrack]
timestamp: 2026-07-28T00:00:00Z
---

# GoGoTrack detection data

The Android detector reads the foreground app package. That is the most
privacy-sensitive datum in the product — a durable log of which apps a member
opens — so what leaves the device and how long it survives is a compliance
question, not just a product one.

Fixed in #973. Before that, the detector uploaded **every** foreground package
and the server persisted it forever, whether or not it matched a merchant.

## The three limits

**1. Only enabled-merchant packages are uploaded.** Both upload paths filter the
foreground package against the enabled merchant catalogue before calling the API,
so opening a banking, health or messaging app produces no request at all:

- Foreground JS runner — required `isMerchantPackage` predicate
  (`apps/app/src/gototrack/detectionRunner.ts`)
- Background native monitor — SharedPreferences allowlist synced from JS
  (`GototrackMonitorService` + `syncBackgroundPromptConfig`)

Both **fail closed** — empty / missing allowlist uploads nothing. Detecting no
merchant is a recoverable product gap; uploading an unbounded app-usage log is
not. The native path used to POST every foreground package; that residual of
#973 is closed alongside the JS runner.

**2. An unmatched observation keeps no identifying fields.** When the server does
not match a merchant it stores no `package_name`, no `url` and no
`notification_text` (`apps/api/src/gototrack/gototrack.service.ts`).

Safe because nothing reads them on such a row: `gogosense_detection_events` has
exactly one reader, the activation-evidence lookup, and it filters
`matched: true`. Those fields on an unmatched row were liability with no product
value.

**3. Detection events expire after 90 days — for rows written after #973.** A
Mongo TTL index (`ttl_gototrack_detection_event`, `expireAfterSeconds: 0`) deletes
each row 90 days after the observation it records.

> ⚠️ **Rows written BEFORE #973 do not expire until the backfill has run in that
> environment.** A TTL index only deletes documents that actually have the indexed
> field, and pre-#973 rows have no `expires_at` — so the historical log is immortal
> until the backfill has been applied there (in-container — see below). Limit 3
> is not true of an environment where that has not happened. See
> [Retrofitting the historical log](#retrofitting-the-historical-log-backfill)
> below, and check before answering a retention question or filing a form.

The window is derived, not picked: the customer shop page discloses tracking
"within 30 day" then confirm "within 30 day", so cashback is not final for 60
days. 90 days is that plus 30 days of slack for a Missing Order dispute raised at
the very end of it. `expires_at` is stamped from `observed_at`, not from write
time, so a delayed upload cannot buy extra lifetime.

## Retrofitting the historical log (backfill)

`apps/api/scripts/backfill-gototrack-detection-retention.ts` applies both limits
to rows that predate #973. Run it once per environment.

### Run it IN-CONTAINER — it cannot work from a laptop

`MONGO_URI` is `mongodb.railway.internal` in both `preview` and `production`, so a
local process cannot resolve it. `railway run` does not help either: it injects the
variables into a **local** command, and the host is private-network only.

The api image exists for this — the Dockerfile copies `apps/api/scripts` and
`apps/api/src` into the runtime stage on purpose ("they just make the documented
commands real"), and pins in-container npm to 12.0.1, which satisfies the repo's
`devEngines` range that fails on a dev machine running npm 12.

`WORKDIR` is `/app/apps/api`, so invoke node directly and skip workspace
resolution entirely:

```bash
railway ssh --environment production --service gogocash-api -- 'node -r ./scripts/register-swc-runtime.cjs scripts/backfill-gototrack-detection-retention.ts --dry-run'
```

Swap `--dry-run` for `--apply` to write. Pass the whole command as **one quoted
argument** — `railway ssh` re-parses args, so no `sh -c` and no stdin. SSH to
`ssh.railway.com` times out roughly one attempt in three; just retry.

The equivalent npm scripts also work in-container
(`npm run backfill:gototrack-detection-retention:dry`), but the direct node form
avoids both the workspace flag and the npm-version pin.

**Dry run is the default** — the opposite of `backfill-conversion-userid`, because
this script removes fields and arms a delete rather than populating a field.
`--dry-run` also beats `--apply` if both are passed.

**The retention stamp is a deletion.** Setting
`expires_at = observed_at + 90 days` on a row observed more than 90 days ago makes
it immediately TTL-eligible, so Mongo removes it within about a minute. The dry run
prints that count — `observed before <date> — the TTL will DELETE these` — before
you commit. Read it; that is the number of rows APPLY destroys.

The deadline is computed from each row's own `observed_at` (falling back to
`createdAt`), never from now: `$$NOW + 90d` would silently grant every historical
row a fresh 90 days, exempting exactly the rows the script exists to expire.

Redaction runs **before** the stamp, so stopping after step 1 has minimised the
surviving rows without arming the delete. Redaction is scoped to `matched: false`,
so the activation-evidence audit trail is never touched.

**Rollback is the mongodump and nothing else** — the field removal is
irreversible. Take one before APPLY. R1, and treat it as R0 on production.

Both operations are idempotent: the filters exclude rows already in the target
state, so a re-run reports zero.

## Screenshot recovery jobs

`gogosense_screenshot_jobs` is a **second** GoGoTrack collection, and the three
limits above do not describe it. A job holds `extracted_text` — OCR of a purchase
screenshot the customer uploaded — plus `upload_url`, `merchant_id` and
`confidence_score`. It is written only when the customer's settings row has both
`enabled` and `screenshot_recovery_enabled`.

Retention is **24 hours**, from `GOTOTRACK_SCREENSHOT_JOB_RETENTION_HOURS` in
`apps/api/src/gototrack/schemas/gototrack-screenshot-job.schema.ts`. The service
derives its write-time deadline from that same constant, so the stamped
`expires_at` and the TTL index that deletes the row cannot describe different
windows.

> ⚠️ **Before #2215 these rows were never deleted.** `expires_at` was stamped and
> `getScreenshotJob` filtered on it, so an expired job was invisible to the API —
> but the index on that field was a plain query index carrying no
> `expireAfterSeconds`. Nothing swept the collection and it grew without bound.
> Invisible is not deleted: any environment that ran pre-#2215 code still holds
> every job ever created there until the TTL builds and sweeps. Check before
> answering a retention question or filing a form.

## Analytics

Detection data is **not** forwarded to GA4 or PostHog. The only analytics event on
this path, `gototrack_merchant_detected`, carries `merchant_id`,
`detection_method` and `confidence`, and fires only when a merchant matched. No
package name, URL or notification text is ever captured.

This is what makes the Play Data safety answer "not shared for advertising or
analytics" accurate. Re-verify it before filing the form if the capture call
changes.

## Why the guardrail moved

`gototrack-store-privacy-contract.test.ts` used to "enforce" the non-goals by
asserting that the **markdown file contained the sentence**. The contract said one
thing, the code did another, and the test checked the prose — so the drift was
invisible. The claims are now pinned behaviourally:

| Claim | Test |
| --- | --- |
| non-merchant package ⇒ nothing uploaded | `apps/app/src/__tests__/gototrack-detection-runner.test.ts` |
| empty catalogue ⇒ nothing uploaded | `apps/app/src/__tests__/gototrack-nudge.render.test.tsx` |
| unmatched ⇒ no observation fields | `apps/api/src/gototrack/gototrack.service.spec.ts` |
| 90-day TTL exists and is bounded | `apps/api/src/gototrack/schemas/gototrack-detection-event.schema.spec.ts` |
| screenshot jobs are swept, not merely hidden | `apps/api/src/gototrack/schemas/gototrack-screenshot-job.schema.spec.ts` |
| filter cannot be made optional | `apps/app/src/__tests__/gototrack-store-privacy-contract.test.ts` |

The lesson generalises: a compliance claim asserted against documentation is not
enforced. Write the disclosure from the behaviour, and pin the behaviour.

## Before filing any Play form

The restricted-permission declaration, prominent disclosure and demo video must
describe **merchant detection**, which is now what the code does. Re-read
`apps/app/docs/gototrack-store-privacy-contract.md` — it carries the
code-referenced version of these claims — and confirm the tests above are still
green.

## Related

[data-rights](./data-rights.md) — export and the consent audit trail.
[fail-open-feature-flags](./fail-open-feature-flags.md) — the sibling
"unset means enabled" class; GoGoTrack's own client flag is one of them.
