---
name: gogocash-posthog
description: >
  Instrument and apply GoGoCash PostHog product analytics. Use when adding
  events, dashboards, insights, session replay, feature flags in PostHog, or
  when the user says maximize PostHog, activation analytics, or apply the
  manifest. Encodes consent, no destination URLs, Bangkok clock, and the
  personal-key apply path.
---

# PostHog is analytics-only

Canonical: [knowledge/platform/posthog-telemetry.md](../../../knowledge/platform/posthog-telemetry.md),
[docs/posthog-grant-maximize.md](../../../docs/posthog-grant-maximize.md),
`packages/analytics-schema`.

Mongo/API remain source of truth for money, consent, and PDPA audit. Do not
read wallet balances out of PostHog.

## Dictionary first

Event names and allowed properties live in `@gogocash/analytics-schema`.
Prefer **enriching existing activation events** over inventing new ones.

North star for Shop Now / Activate: `affiliate_link_opened`.

Shared identity + clock: `activationDetailProperties()` in
`packages/analytics-schema/src/activation-detail.ts`. Projector:
`packages/analytics-schema/src/project.ts` — it **forbids** `destination_url`,
`href`, `deeplink`, `tracking_link`.

Never send: full merchant URLs, emails, phone numbers, raw JWTs, PII in
property values. Host + kind only (`destination_host`, `destination_kind`).

## Clock is Asia/Bangkok

`$timestamp` is UTC. Insights cannot interval by hour, so events must stamp:

- `occurred_local_date` (`YYYY-MM-DD`)
- `occurred_local_hour` (0–23)
- `occurred_local_dow` (0 = Sunday … 6 = Saturday)

Offset is **fixed UTC+07** (`BANGKOK_ACTIVATION_UTC_OFFSET_MINUTES = 420`).
Never use device TZ or `Date#getHours()`.

Inventory kinds: `offer | xtra_shop | golink | gototrack`.

Xtra `shop_name` is often **missing on the client** (detail has parent offer +
`shop_id` only). Dashboards that need shop name use the **server** hop
`affiliate_deeplink_generated` with `source_flow=xtra_click`.

## Consent

Production `SERVER_ANALYTICS_CONSENT_GATE` stays **`enforce`**. Never roll
production back to `shadow`. Client product events require `product_analytics`
consent.

Preview/staging use a **distinct PostHog project**. Do not soak or reset in
production project **214303**.

Web session replay sample rate stays **`0` in production** until an explicit
founder raise. Preview may soak at `0.05`. Flags are reversible UI only —
never money-path branching via PostHog flags.

## Apply dashboards (founder personal key)

Declarative source: `packages/analytics-schema/posthog/manifest.ts`.

Railway must **never** receive `POSTHOG_PERSONAL_API_KEY`. Runtime ingestion
uses the project token. Control plane is
`.depot/workflows/posthog-control-plane.yml` or a local shell:

```bash
export POSTHOG_PERSONAL_API_KEY   # hidden prompt / existing env — not chat
export POSTHOG_PROJECT_ID=214303
npm run analytics:posthog:plan    # prints CONFIRM_POSTHOG_PLAN_DIGEST: <16 hex>
CONFIRM_POSTHOG_APPLY=1 CONFIRM_POSTHOG_PROJECT_ID=214303 \
  CONFIRM_POSTHOG_PLAN_DIGEST=<digest from the plan you just read> \
  npm run analytics:posthog:apply
npm run analytics:posthog:plan    # expect clean/idempotent
```

Apply recomputes that digest against live state and refuses to write if it
moved since your plan. Stale digest → re-run plan, re-read the diff, retry.
There is no reviewer approval on the Depot lane and none can be configured
(#2718) — the digest is the control.

Do not paste the key into issues, commits, PR bodies, or tool arguments.
Missing key → plan exits `Missing required environment variable(s): POSTHOG_PERSONAL_API_KEY` — expected.

## Verify a server event after a fix (PostHog MCP, read-only)

The claude.ai PostHog connector reads production project 214303. Its order:
`learn -s "<keywords>"` alone first (keep the returned `conversation_id`), then
`call project-get {}` (confirm 214303), `call metric-list` (the catalog is
empty, so a derived count is a one-off), `call read-data-schema` for the event's
properties, and `execute-sql` with a `WHERE timestamp` bound. `toDate(timestamp)`
buckets by Bangkok day. Never mutate through MCP.

Before calling a count low, split where the events went:

| Event                                                                             | Means                                           |
| --------------------------------------------------------------------------------- | ----------------------------------------------- |
| the event itself (`conversion_recorded` keys on `conversion_id_hash` + `status`)  | sent                                            |
| `analytics_consent_suppressed` (`suppressed_event`, `destination`, `deny_reason`) | withheld by the consent gate, per destination   |
| `conversion_orphaned` (`reason`, `offer_id`)                                      | no member could be resolved, so nothing to send |

On 27 Oct, 13 `conversion_recorded` against 5,326 new conversion rows looked
99.7% broken. The split showed 12 consent-withheld and 5,307 orphaned legacy
rows: the fix worked, and the orphans were a separate issue (#4157).

Autonomous MCP mutations against PostHog stay disabled.
