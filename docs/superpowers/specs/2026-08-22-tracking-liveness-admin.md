# Affiliate Tracking Liveness and Admin Operator Surface

| Field | Value |
| --- | --- |
| Status | Draft (revised after design review) |
| Author | GoGoCash CTO (design, not implemented) |
| Date | 2026-08-23 |
| Surface | API (`gogocash-api` / `gogocash-worker`) + Admin (`admin.gogocash.co`) |
| Money-path class | Partner catalog liveness (`partner_availability`) + Involve tracking identity |
| Internal tracker | Hop pause interstitial plus the 2026-08-22 Class A/B production work |
| Related production PRs | [#2032](https://github.com/mygogocash/gogocash-monorepo/pull/2032) (`7f61e9e7` identity remap), [#2033](https://github.com/mygogocash/gogocash-monorepo/pull/2033) (`8ef166c7` pause hide) |

---

## Overview

Involve tracking identity can move (Class A: in-place `provider_*` + `tracking_link` retarget, brand card stays) or the first hop can die as a pause interstitial while the campaign is still listed (Class B: hide via `partner_availability: unavailable`). Both paths are proven in production as of 2026-08-22. Operators still cannot **see** hop health, **probe** on demand, **apply** a unique relink, or **unhide** a recovered shop from `admin.gogocash.co`. Today that work is Mongo + Railway SSH, or waiting for the monthly `InvolveService.findAll` cron.

This design adds an **Involve tracking liveness subsystem** that reuses the shipped hop classifier, in-place relink patch, and `ACTIVE_OFFER_FILTER` hide rule. Monthly `findAll` remains the automatic path. Admin becomes the on-demand + visibility layer: a dedicated Brands Management page (not FormOffer), job-backed catalog hop probes, single-brand synchronous probes, unique-only relink, hide-on-pause, and fail-closed unhide.

**Success condition:** an `approver`+ operator (`brands:manage` is required but not sufficient on the client — see D10) can open `/brands/tracking-liveness` on `admin.gogocash.co`, see every Involve catalog card's last hop class and probe time, probe one or all without waiting for the 1st-of-month cron, apply a unique Class A relink onto the existing `_id` even when the **retired** hop is still a pause interstitial, hide Class B without deleting, and unhide only after an **in-request** `merchant` hop while the campaign is still in the Involve feed (or a durable superadmin override that `probeAndPersist` will not silently reverse). Shop Now mint and postback join keep using catalog `offer_id` plus live `provider_*`. No second Trip.com row. No GoToTrack `trip-com` enablement.

---

## Background & Motivation

### What just shipped (must reuse, not replace)

**Class A — Involve identity remap (Trip.com).** Involve retired campaign 4216 / merchant 103062. Live replacement is offer 5103 / merchant 103949 (`invl.app`). Catalog-wide probe of 187 `tracking_link`s found this as the only `previous_offer_id` remap.

Founder decision (locked): the brand card stays. Same `_id`, name, logos, commissions, status, shop URL. Only tracking identity moves: `tracking_link`, `provider_offer_id`, `provider_merchant_id`. Do not hide the card. Do not insert a second pending Trip.com row.

Shipped in PR #2032 (`7f61e9e7`):

- `apps/api/src/involve/involve-tracking-identity-relink.ts`
  - `findUniqueInvolveTrackingReplacement` (name+host unique, else unique host; fail closed on ambiguity)
  - `buildInPlaceInvolveTrackingRelinkPatch` (tracking identity only; **not** `offer_id` / `merchant_id` / name / logo / status)
  - `liveInvolveGenerateIds` (mint uses `provider_*` when both present, else catalog ids)
- `InvolveService.persistInvolveCommercialData` retargets existing approved cards; skips upsert of a second pending brand; unavailable filter `$nor provider_offer_id $in feed ids`
- Mint 422 retries generate with live provider ids, persists deeplink under original catalog identity
- `conversion-ingest.service.ts` joins postbacks via `provider_offer_id` / `provider_merchant_id`
- Production catalog Trip.com `_id` `68ffba1ab92bdb08196e7ba1` was hand-patched to offer_id 5103 / merchant_id 103949. Public hop is 302 to `www.trip.com`.

**Class B — Involve pause interstitial (no replacement).** Involve still lists the campaign; first hop is HTTP 200 title `{offer} is not available - Special Offer for You!` (no merchant hop). Five production shops were hidden: Double A TH (3317/102163), Loanonline PH (4294/103140), Kaspersky VN (4151/102997), myBRA (2592/101440), ASUS SG (2193/101044).

Founder decision (locked): hide via `partner_availability: unavailable` (`ACTIVE_OFFER_FILTER` in `apps/api/src/offer/active-offer-filter.ts`). Brand is not deleted. Monthly `findAll` must not unhide unless this run uniquely relinked tracking.

Shipped in PR #2033 (`8ef166c7`):

- `apps/api/src/involve/involve-tracking-hop.ts` — `classifyInvolveTrackingHop` (`merchant` | `paused_interstitial` | `identity_remap` | `unknown`), `mapPool`
- `InvolveService.findAll` persists commercial data, then `hidePausedInvolveTrackingHops` **outside** the integrity transaction. Only hides; never unhides.
- Persist will not revive `partner_availability: unavailable` for a feed-listed id unless this run claimed that feed id via relink (`claimedFeedOfferIds`)
- Production `gogocash-api` SUCCESS at `8ef166c7`. Production app env-manifest still `94277924` (API-only, expected).

Hop classifier rules (frozen):

| Observation | Class | Serve effect |
| --- | --- | --- |
| 200 + title/body `/is not available\s*-\s*special offer for you/i` | `paused_interstitial` | Hide (`partner_availability: unavailable`) |
| 3xx off Involve onto a merchant host | `merchant` | Keep serving |
| 3xx with `previous_offer_id` on Involve host | `identity_remap` | **Not a hide.** Relink if unique. |
| Anything else (5xx, timeout, 200 without pause title, 3xx still on Involve without remap) | `unknown` | Fail closed: do not hide working shops, do not unhide paused shops |

Probe constants (frozen): timeout ~12s, concurrency 6, GET `maxRedirects: 0`, browser UA, `maxContentLength: 200_000`. Involve tracking hosts: `invl.me`, `invl.app`, `invol.co`, `involve.asia`.

### Current operator pain

| Gap | Evidence |
| --- | --- |
| Catalog sync is monthly / H2, not an obvious admin button | `apps/api/src/offer/tasksService.ts` `@Cron(CronExpression.EVERY_1ST_DAY_OF_MONTH_AT_NOON)` → `syncEnabledAffiliateProviders` → `InvolveAffiliateProvider.syncOffers` → `InvolveService.findAll`. Break-glass is `GET /involve` (`@Roles('superadmin')`, `@AdminWriteOperation()`) and `GET /tasks/update-offers/:id` (same superadmin + leftover `FIREBASE_API_KEY` path param). Neither is on `admin.gogocash.co`. |
| Hop probes only run after `findAll` | `hidePausedInvolveTrackingHops` is private, not callable per brand, and **does not persist** hop class / probe time. Admin cannot see last class. |
| Relink is automatic only when `findAll` runs or mint 422s | Operator cannot apply a unique replacement from the panel. |
| Five paused shops were hidden via production Mongo + Railway SSH to preview | Preview `MONGO_URI` has no path, so the driver uses database name `test`. Documented in `knowledge/delivery/environments.md`. **Do not "fix" the preview db name in this work.** |
| `tracking_link` is seed-once (#1331) | `AFFILIATE_COMMERCIAL_SYNC_FIELDS` in `affiliate-commercial-sync.ts` must never `$set` an operator URL except the in-place relink patch. `preview_url` is the same seed-once rule (#1516). |
| Admin "Auto applying with N% fee" uses `findOfferByOfferId` | Already identity-guarded (list endpoint, keyed index, reject mismatched `offer_id`). Relink must not break that. |
| FormOffer is 5080 lines | `FormOffer.autoCommissionToast.source.test.ts` calls the size out. Do not stuff liveness into it. |
| `partner_availability` is already visible on brand-first create | `BrandFirstCreateForm.tsx` disables `unavailable` candidates. Mintability reason `partner_unavailable` already exists. |

### Liveness definition (do not fork)

```ts
// apps/api/src/offer/active-offer-filter.ts
export const ACTIVE_OFFER_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
  partner_availability: { $ne: 'unavailable' },
};
```

This is the single serve + mint definition. `reasonFor` in `mintability.ts` maps `partner_availability === 'unavailable'` to `'partner_unavailable'`. `AffiliateTrackingService.resolveMintTarget` spreads `ACTIVE_OFFER_FILTER`. Hide/unhide in this design **only** mutates `partner_availability` (plus hop metadata). It never flips `disabled` or `status`.

---

## Goals & Non-Goals

### Goals

1. Per-brand tracking health visible to admins: `merchant` / `paused_interstitial` / `identity_remap` / `unknown` / `never_probed`.
2. On-demand hop liveness for one Involve catalog card **or** the whole Involve catalog, without waiting for monthly `findAll`.
3. Apply auto-relink on a unique name+host (else unique host) replacement onto the **existing** card (Class A).
4. Hide paused-interstitial brands via `partner_availability: unavailable` without deleting or disabling.
5. Unhide only when an **in-request** hop is `merchant` **and** the catalog id or `provider_offer_id` is in the current Involve feed, or a durable superadmin override (`skip_auto_hide`) with a required reason. Fail closed by default.
6. Never create a second brand card when Involve changes `offer_id`.
7. Never treat `identity_remap` as a hide.
8. Keep Shop Now mint working: catalog `offer_id` stays; live Involve ids live on `provider_*`; in-flight mints of old ids still resolve; postbacks join via `provider_*`.
9. Show last probe time, last hop class, last relink, and who/what applied it (admin user vs cron/system).
10. Automatic path stays: monthly `findAll` still relinks + hides. Admin is on-demand + visibility, not a human-in-the-loop requirement.

### Non-goals

- Enabling GoToTrack `trip-com` (seed remains `enabled: false`).
- Changing preview Mongo default database name `test`.
- Pausing Play Closed testing, uploading an iOS IPA, or any customer-app / native store change.
- Hop liveness for Optimise, Accesstrade, or `source: 'manual'` rows.
- Rewriting catalog `offer_id` / `merchant_id` (unique index `{ source, offer_id }` stays).
- Overwriting operator `tracking_link` / `preview_url` on commercial resync except the Class A in-place relink patch.
- Replacing monthly `findAll` or making hop-probe the only catalog action (commercial upsert + missing-from-feed hide stay on `findAll`).
- Inventing a new admin role or a new `RESOURCES` permission.
- Auto-unhiding on monthly sync except the existing `claimedFeedOfferIds` relink revive.
- Stuffing probe/relink/hide controls into `FormOffer.tsx`.
- A Bull/BullMQ/Redis queue. The repo has none; jobs are Mongo documents drained by the existing worker cron owner.
- Decommissioning `GET /involve` or `GET /tasks/update-offers/:id`.

---

## Key Decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| D1. Reuse, don't replace | Extract hop probe + hide + relink loops from `InvolveService`; admin and monthly `findAll` call the same functions | Class A/B are production-proven. A second classifier or hide rule would drift from `ACTIVE_OFFER_FILTER`. |
| D2. Dedicated admin surface | `/brands/tracking-liveness` under Brands Management, not a FormOffer tab and not Platform Dashboard | FormOffer is 5080 lines. Navigation policy keeps Platform Dashboard one click from the sidebar. This is an operational Brands tool, same family as Missing conversions. |
| D3. Split hop-probe from `findAll` | Catalog hop probe is its own job. Catalog commercial sync remains `findAll` (superadmin). Relink-scan is a third, feed-only job that reuses the unique-match loop without commercial `$set` | Founder constraint: do not make full `findAll` the only admin action. Hop probe of ~187 URLs must not upsert commissions or mark missing-from-feed unavailable. |
| D4. Persist hop observation on the Offer | Additive fields on `offers`; `never_probed` = fields absent. **PR1 must extend the public list exclusion projection** (`PUBLIC_LIST_EXCLUDED_FIELDS_SELECT` in `offer.service.ts`) with every new hop field. Public **detail** is a separate whitelist (`PUBLIC_OFFER_DETAIL_FIELDS` + `pickPublicOfferDetail`) and stays safe only if hop keys are never added there. | Catalog is ~200 rows. Joining a side collection on every admin list is unjustified. List and detail are two serializers; waiting for admin APIs would leak hop host / remap ids / class on customer `GET /offer` as soon as the first cron writes them. |
| D5. Catalog probe is async; single-brand is sync | Catalog: enqueue Mongo run, worker drains. Single: blocking POST, 20s server budget | Worst catalog: 187 URLs × 12s / concurrency 6 ≈ **374s**. Railway HTTP will not hold that. Single probe is one GET ≤ 12s. |
| D6. Hide is automatic after a `paused_interstitial` observation | Same as today's `hidePausedInvolveTrackingHops`, **except** when `tracking_liveness_skip_auto_hide` is true | Operators should not have to click Hide on five shops the classifier already named. Unhide is the gated direction. Override must not be silently reversed by the next probe (D7). |
| D7. Unhide is fail-closed and override is durable | Non-override unhide **re-probes in-request** and requires that hop to be `merchant`, and refuses if neither catalog `offer_id` nor `provider_offer_id` is in the current Involve feed (`loadOfferIndex`). Superadmin override needs `reason` ≥ 20 chars, stamps `tracking_liveness_skip_auto_hide: true`. **Every** hide writer honors it: `probeAndPersist` hop hide, hop `$set` filter, **and** missing-from-feed `updateMany` (`tracking_liveness_skip_auto_hide: { $ne: true }`). Cleared on merchant hop or `clear-override` | Hop-only skip was the last-round bug. Monthly/catalog-sync `findAll` still `$set unavailableAffiliateSyncPatch` for `{ offer_id: { $nin: ids }, $nor: [{ provider_offer_id: { $in: ids } }] }` and does not read skip today — that would re-hide an override of a delisted shop and leave a zombie flag. |
| D8. Relink never rewrites catalog ids | `buildInPlaceInvolveTrackingRelinkPatch` is the only write shape | Unique index `{ source, offer_id }`. In-flight mints of 4216 must keep resolving. Postbacks join `provider_*`. |
| D9. Pause guard is on the **replacement** hop, not the retired hop | Unique-match Class A **may** apply when the current tracking hop is `paused_interstitial`. After patch, probe the **new** `tracking_link`; if that hop is pause, hide (Class B wins). Do not return `RELINK_PAUSED_HOP` for the old hop | Monthly `persistInvolveCommercialData` already unique-relinks unavailable rows (catalog filter is `disabled`/`status` only). Involve often pause-interstitials a retired campaign while a unique live replacement exists — that is the Trip.com-class admin button. Guarding the dead hop would leave operators on the monthly cron. |
| D10. Authz reuses offer-mutation ranks | Read: `@Roles('viewer')`. Probe / hide / unique relink / merchant unhide: `@Roles('approver')` + `@RequirePermission('brands:manage')`. Full `findAll` sync and unhide-override: `@Roles('superadmin')`. Client mutation buttons gate on mapped role ≥ `admin`/`approver`, **not** on `brands:manage` alone | Matches `POST /offer` create and `POST /admin/offer/:id/approve`. UI `editor` holds `brands:manage` but fails the API approver floor (`RolesGuard` + `isBuiltInAdminRole` deny). Gating the client on `brands:manage` would show Probe to editors who then 403. Native writes stay refused (declare capability, do not approve). |
| D11. No HTTP inside `withIntegrityMutation` | Hop GETs and Involve `/offers/all` paging stay outside the integrity transaction. Extracted `relinkMissingInvolveTrackingIdentities(catalog, feed, now, session?)` takes optional `ClientSession`. Monthly persist keeps that loop **inside** the existing `persistInvolveCommercialData` transaction. Admin relink-scan loads feed outside any txn and writes **without** `withIntegrityMutation`. The extracted function never GETs | Hop HTTP is already after persist. Monthly relink `$set`s today **are** inside the txn; extracting without `session` would drop atomicity with commercial upsert. Admin writes are ordinary offer writes, not category mutations. |
| D12. Probe kill switch | `TRACKING_LIVENESS_PROBES_ENABLED`: unset = enabled; literal `false` → **503 on both probe POSTs (do not enqueue)**. Worker no-ops hop HTTP if a job was already queued (mark run `failed` `TRACKING_LIVENESS_PROBES_DISABLED`, empty counts — never `succeeded` with zeros). Monthly `hidePausedInvolveTrackingHops` skips HTTP. Relink-scan and `findAll` persist unchanged | If Involve is down, 187 × 12s stalls monthly sync. Enqueue-then-skip would look like a healthy catalog. Document in `knowledge/delivery/kill-switches.md` in the same PR that reads the env (`kill-switch-inventory.spec.ts`). Fail-open unset=enabled matches `CRON_ENABLED` / `WITHDRAWALS_ENABLED`, not `EXPO_PUBLIC_*`. |
| D13. Job drain on worker, single-owner, reentrancy-safe | `@Cron` every 15s, gated by `isLegacyCronEnabled()`. Unique partial in-flight index on `{ kind: 1 }` where `status ∈ {queued, running}`, `autoIndex: false`. **Enqueue and drain await `ensureIndexReady()`** (quest-media pattern; `lazyConnection: true`). HTTP enqueue reaps stale `running` > 20 minutes. In-process drain guard so the 15s tick cannot overlap a 374s probe. PR2 runbook: `scheduler-ownership legacy_crons=on` on **exactly one** service before enabling the drain | `isLegacyCronEnabled()` is `CRON_ENABLED !== 'false'` (unset = on). Intended split is api `false` / worker `true`. `knowledge/delivery/production-cutover-status.md` (2026-07-28) still says the API owns crons — do not treat that as proof the web replica is already `CRON_ENABLED=false`. Nest ScheduleModule does not serialize overlapping invocations. Fire-and-forget `createIndexes` is not a ready-fence. |
| D14. Knowledge vs GitHub | GitHub PR titles must not include Linear ids | Linear is internal; GitHub is public. |

---

## Current architecture (reuse map)

```mermaid
flowchart TD
  cron["offer/tasksService.handleCron<br/>1st of month 12:00"] --> sync["syncEnabledAffiliateProviders"]
  glass["GET /involve superadmin<br/>GET /tasks/update-offers/:id"] --> sync
  sync --> findAll["InvolveService.findAll"]
  findAll --> feed["fetchInvolveCommercialOffers<br/>POST /offers/all pages"]
  feed --> persist["persistInvolveCommercialData<br/>inside withIntegrityMutation"]
  persist --> relink["findUniqueInvolveTrackingReplacement<br/>buildInPlaceInvolveTrackingRelinkPatch"]
  persist --> commercial["$set commissions etc<br/>tracking_link seed-once"]
  persist --> missing["updateMany missing-from-feed<br/>unavailable unless provider_offer_id claimed"]
  findAll --> hops["hidePausedInvolveTrackingHops<br/>OUTSIDE integrity txn"]
  hops --> classify["classifyInvolveTrackingHop"]
  classify -->|paused_interstitial| hide["unavailableAffiliateSyncPatch"]
  classify -->|identity_remap / merchant / unknown| keep["no hide"]

  mint["Shop Now / createAffiliate"] --> liveIds["liveInvolveGenerateIds"]
  mint -->|422| mintRelink["relinkInvolveTrackingIdentity"]
  postback["conversion-ingest"] --> join["offer_id OR provider_offer_id"]
  serve["GET /offer + mint query"] --> aof["ACTIVE_OFFER_FILTER"]
```

Critical files:

| Path | Role |
| --- | --- |
| `apps/api/src/involve/involve-tracking-hop.ts` | Classifier + `mapPool` |
| `apps/api/src/involve/involve-tracking-identity-relink.ts` | Unique replacement + in-place patch + mint ids |
| `apps/api/src/involve/involve.service.ts` | `findAll`, `persistInvolveCommercialData`, `hidePausedInvolveTrackingHops`, `probeInvolveTrackingHop` (private), mint 422 relink |
| `apps/api/src/affiliate/affiliate-commercial-sync.ts` | Commercial allowlist, seed-once tracking/preview, `unavailableAffiliateSyncPatch` |
| `apps/api/src/offer/active-offer-filter.ts` | Serve + mint liveness |
| `apps/api/src/offer/mintability.ts` | `partner_unavailable` reason |
| `apps/api/src/affiliate/affiliate-tracking.service.ts` | Mint lookup spreads `ACTIVE_OFFER_FILTER` |
| `apps/api/src/offer/tasksService.ts` | Monthly cron |
| `apps/api/src/involve/involve.controller.ts` | Legacy `GET /involve` superadmin write |
| `apps/api/src/admin/commission-management/` | Fetch-best; `findOfferByOfferId` identity guard |
| `apps/admin/src/components/offer/FormOffer.tsx` | Do not grow |
| `apps/admin/src/layout/AppSidebarContent.tsx` | Brands Management submenu |

---

## Proposed Design

### 1. Extract a liveness service (single implementation)

Add `InvolveTrackingLivenessService` in `apps/api/src/involve/`. `InvolveService.findAll` and the admin controller both depend on it. Move the private HTTP probe out of `InvolveService` into `involve-tracking-hop.ts` as `probeInvolveTrackingHop(url)` so unit tests do not boot the whole service.

Responsibilities:

| Method | Used by | Writes availability? |
| --- | --- | --- |
| `probeAndPersist(offer, actor)` | admin single, catalog job, monthly hide pass | Hide only if class is `paused_interstitial` **and** `tracking_liveness_skip_auto_hide` is not true |
| `enqueueCatalogProbe(actor, scope)` | admin | No (job row only). 503 if probes disabled — do not insert. |
| `runCatalogProbe(run)` | worker | Hide on pause only (honors `skip_auto_hide`). `find` applies `countrySetInClause(run.country_set)`; empty `country_set` matches no offers (do not treat `[]` as HQ — `countrySetInClause([])` is unrestricted). |
| `relinkMissingInvolveTrackingIdentities(rows, feed, now, session?)` | monthly persist (**with** session, inside `withIntegrityMutation`); admin relink-scan (**without** session, no integrity txn) | Relink patch sets `available` **only** for the uniquely claimed feed id (existing Class A). **Never GETs.** |
| `unhide(offerId, actor, { override, reason })` | admin | Non-override: in-request probe must be `merchant` and id must be in the current feed. Override: `available` + `skip_auto_hide`. |
| `listHealth(query, access)` | admin GET | No. Mongo-only. Sets `can_relink` only when the 5-minute `loadOfferIndex` cache is **already warm**; otherwise `false`. Must not page Involve on a viewer GET. |
| `loadRelinkScanRows(countrySet)` | admin relink-scan only | See §3. Persist's catalog find plus string `tracking_link` plus geo. **Includes** unavailable. Monthly persist keeps its existing find (already availability-unfiltered) and passes those rows into the extracted relink loop. |
| `getRun(runId, access)` | admin poll | No |

`InvolveService.hidePausedInvolveTrackingHops` becomes a thin wrapper: load Involve catalog cards with a string `tracking_link` and `ACTIVE_OFFER_FILTER` (monthly still skips already-unavailable to save HTTP), call `probeAndPersist` with `actor_type: 'system'`. **New:** persist hop class even when the class is not pause. If `TRACKING_LIVENESS_PROBES_ENABLED=false`, return immediately (no HTTP).

Extract the relink `for` loop inside `persistInvolveCommercialData` into `relinkMissingInvolveTrackingIdentities(rows, feed, now, session?)`. Monthly persist must pass the integrity `ClientSession`. Admin relink-scan must not. The function must not perform HTTP.

Extract the missing-from-feed `updateMany` filter into `missingFromFeedUnavailableFilter(feedOfferIds)` so monthly persist and catalog-sync cannot drift:

```ts
{
  source: { $in: ['involve', null] },
  offer_id: { $nin: feedOfferIds },
  $nor: [{ provider_offer_id: { $in: feedOfferIds } }],
  tracking_liveness_skip_auto_hide: { $ne: true },
}
```

Spec: an override of a not-in-feed shop stays `available` across `findAll`. Do not `$unset` skip when the hide is skipped.

### 2. Probe pipeline (one brand)

```mermaid
sequenceDiagram
  actor Admin
  participant API as gogocash-api
  participant Hop as probeInvolveTrackingHop
  participant Offers as offers collection
  participant Act as admin_activity_events

  Admin->>API: POST /admin/tracking-liveness/:id/probe
  API->>API: AuthAdminGuard + RolesGuard approver + brands:manage
  API->>API: geo-scope assertOfferWritable
  API->>API: source in involve,null; safeTrackingUrlOrNull
  alt TRACKING_LIVENESS_PROBES_ENABLED=false
    API-->>Admin: 503 TRACKING_LIVENESS_PROBES_DISABLED
  else
    API->>Hop: GET tracking_link maxRedirects 0 timeout 12s
    Hop-->>API: class + status + hop host + optional remap offer_id
    API->>Offers: $set hop fields; if paused and not skip_auto_hide then unavailableAffiliateSyncPatch
    alt availability mutated
      API->>Act: appendRequired tracking_liveness.hide
    end
    Note over API: hop class is on the Offer; do not appendRequired per probe
    API-->>Admin: 200 TrackingLivenessRow
  end
```

Single-brand POST is synchronous. If the probe times out, persist `unknown` + error `timeout` and return 200 with that class (not 504). Timeouts are a hop observation, not an API failure. Network/SSRF-blocked URLs return 400 `TRACKING_LINK_UNSAFE` and write nothing. Probes that do not change `partner_availability` write hop fields and structured logs only — not `admin_activity_events`.

Catalog probe:

```mermaid
sequenceDiagram
  actor Admin
  participant API as gogocash-api
  participant Runs as involve_tracking_liveness_runs
  participant Worker as gogocash-worker
  participant Hop as probeInvolveTrackingHop
  participant Offers as offers

  Admin->>API: POST /admin/tracking-liveness/catalog-probe
  alt TRACKING_LIVENESS_PROBES_ENABLED=false
    API-->>Admin: 503 TRACKING_LIVENESS_PROBES_DISABLED
  else
    API->>Runs: reap stale running > 20min (JOB_STALE); insert queued
    Note over Runs: unique partial {kind:1} where status in queued,running
    alt duplicate key 11000
      API-->>Admin: 409 JOB_IN_PROGRESS { run_id }
    else
      API-->>Admin: 202 { run_id, status: queued }
    end
  end
  loop every 15s if CRON_ENABLED and not already draining
    Worker->>Runs: findOneAndUpdate queued → running
    Worker->>Offers: find involve tracking_link (include unavailable) AND countrySetInClause(run.country_set)
    alt probes disabled mid-flight
      Worker->>Runs: failed TRACKING_LIVENESS_PROBES_DISABLED
    else
      Worker->>Hop: mapPool concurrency 6
      Hop-->>Worker: classes
      Worker->>Offers: persist hop fields; hide paused unless skip_auto_hide
      Worker->>Runs: succeeded + counts
    end
  end
  Admin->>API: GET /admin/tracking-liveness/runs/:id
  API-->>Admin: progress + counts
```

Catalog probe **includes already-unavailable** Involve cards so operators can see whether a hidden shop recovered. Relink-scan uses the same availability-unfiltered catalog predicate (see §3) so paused retired campaigns are in the unique-match set. Monthly `findAll` **hop** pass stays ACTIVE-only (cost: ~182 live links after the five hides). Monthly **persist** already loads unavailable cards (`disabled`/`status` only). Catalog probe never:

- upserts commercial fields
- marks missing-from-feed unavailable
- auto-unhides
- auto-relinks (feed is not loaded)

### 3. Relink pipeline (Class A)

Admin "Apply unique relink" (one brand) and "Scan unique relinks" (catalog) load the Involve feed via the existing `loadOfferIndex` / `fetchInvolveCommercialOffers` path (5-minute TTL, coalesced). Matching is **exactly** `findUniqueInvolveTrackingReplacement`:

1. Same preview host AND same normalized offer name, unused feed row, unique.
2. Else the only unused feed row on that preview host.
3. Else `null` (ambiguous or none).

Admin and monthly persist share the same unique-match. **Do not refuse relink because the current hop is `paused_interstitial`.** A retired Involve campaign often keeps serving the pause page on the old `tracking_link` while a unique live replacement exists — that is the Class A admin button.

**Row loader for admin relink-scan** (`loadRelinkScanRows`). Do **not** copy `hidePausedInvolveTrackingHops` (ACTIVE-only) or a catalog-probe finder that someone later scopes to `partner_availability ≠ unavailable`. Find:

```ts
{
  source: { $in: ['involve', null] },
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
  tracking_link: { $type: 'string' },
  // no partner_availability predicate — paused/unavailable cards must scan
  ...geoClause, // countrySetInClause or { _id: { $in: [] } }
}
```

This is monthly persist's catalog find (`disabled`/`status` only, `apps/api/src/involve/involve.service.ts` ~2736) plus string `tracking_link` plus geo. Spec: a paused+unavailable card with a unique replacement is relinked by relink-scan. Single-brand `POST .../:id/relink` still asserts writable on that `_id` and does not use this finder.

Guards (apply to both admin and the extracted monthly loop except as noted):

- Unique-match only (`findUniqueInvolveTrackingReplacement`). Ambiguous or none → no write (admin: 409 `RELINK_AMBIGUOUS` / `RELINK_NO_CANDIDATE`).
- Replacement `tracking_link` must pass `safeTrackingUrlOrNull`.
- Patch must not include `offer_id`, `merchant_id`, `offer_name`, `logo*`, `status`, `disabled`, `preview_url`.
- After a successful **admin** patch, immediately probe the **new** `tracking_link`. If that hop is `paused_interstitial`, hide unless `skip_auto_hide` (Class B wins on the replacement). If `merchant`, leave `available` as the relink patch set. Monthly `findAll` still probes after persist (existing order); do not GET inside the extracted relink function.
- Worker/admin catalog relink-scan must apply `countrySetInClause(run.country_set)` (empty assignment → no writes).

Identity-remap hop Location is a **hint only**. Parse `offer_id` / `previous_offer_id` from the Location query if the host is an Involve tracking host. The hint may not apply a patch by itself. The feed unique-match must still succeed. If Location's new `offer_id` is in the feed but name+host is ambiguous, return 409 `RELINK_AMBIGUOUS` with `{ candidate_count }` (no tracking URLs, no aff ids).

Monthly persist relink loop stays feed-only (no hop-class guard on the **old** hop) so a shop whose hop timed out or is still a pause interstitial can retarget when Involve uniquely replaced the campaign. That is today's production behavior for Trip.com-class events.

### 4. Hide / unhide (Class B)

Hide (automatic) — **filter must include skip**, not only a JS check. A superadmin override between probe GET and `$set` is last-write-wins unless the hide predicate refuses the card:

```ts
const hide = await this.offerModel.updateOne(
  { _id, tracking_liveness_skip_auto_hide: { $ne: true } },
  { $set: {
      ...unavailableAffiliateSyncPatch(now),
      ...hopFields,
      tracking_liveness_applied_by_type: actor.type, // 'admin' | 'system'
      tracking_liveness_applied_by_id: actor.id,
      tracking_liveness_applied_by_label: actor.label,
      tracking_liveness_applied_at: now,
    } },
);
if (hide.matchedCount === 0) {
  await this.offerModel.updateOne({ _id }, { $set: hopFields });
}
```

Never `$set` `disabled` or `status`. Reuse `unavailableAffiliateSyncPatch` from `affiliate-commercial-sync.ts`. Catalog `mapPool` uses this same hide write, not a later `updateMany` of paused ids without the skip predicate.

Missing-from-feed hide (monthly persist / catalog-sync) uses `missingFromFeedUnavailableFilter(ids)` and **must** carry `tracking_liveness_skip_auto_hide: { $ne: true }`. Spec: override of a delisted shop stays available across `findAll`; hop hide racing an override persists hop fields only.

Unhide (operator):

```
POST /admin/tracking-liveness/:id/unhide
body: { override?: false, reason?: string }
```

Non-override path (approver+), **in this request**, in order:

1. If `TRACKING_LIVENESS_PROBES_ENABLED=false`, 503 (cannot prove merchant).
2. `probeInvolveTrackingHop` on the current `tracking_link` (≤12s). Persist hop fields. If class is `paused_interstitial` and not `skip_auto_hide`, hide (same as Probe) and return 409 `UNHIDE_HOP_NOT_MERCHANT`.
3. Require class `merchant` on **that** result. Timeouts / unknown → 409 `UNHIDE_HOP_NOT_MERCHANT` (no stored-timestamp shortcut).
4. `loadOfferIndex()`: refuse with 409 `UNHIDE_NOT_IN_FEED` when **both** catalog `offer_id` and `provider_offer_id` are absent from the current Involve feed. Missing-from-feed hide uses the same `unavailableAffiliateSyncPatch` shape as pause hide; an old URL can still 302 to a merchant host until the next monthly `$nin` pass.
5. `$set partner_availability: 'available'`, clear `tracking_liveness_skip_auto_hide` and override reason.

Override path (superadmin only):

| Condition | Result |
| --- | --- |
| `override: true`, not superadmin | 403 (RolesGuard) |
| `override: true`, `reason.trim().length < 20` | 400 `OVERRIDE_REASON_REQUIRED` |
| `override: true`, superadmin, reason ok | `$set partner_availability: 'available'`, `tracking_liveness_skip_auto_hide: true`, `tracking_liveness_unhide_override_reason`, activity includes reason. **Does not** require merchant hop or feed membership. Serving a delisted campaign is an explicit founder override; missing-from-feed persist must not undo it. |

`probeAndPersist` when `tracking_liveness_skip_auto_hide === true`: persist hop class always; **do not** apply `unavailableAffiliateSyncPatch` (hide `$set` filter is `$ne: true`, so a race still no-ops hide). Structured log `skip_auto_hide=true`. Clear `skip_auto_hide` when a later probe classifies `merchant` (Involve recovered) or superadmin `POST /admin/tracking-liveness/:id/clear-override`. Do **not** clear it on pause probes **or** on a skipped missing-from-feed pass — that is the whole point of override.

Mint/serve effect is immediate: `ACTIVE_OFFER_FILTER` is the next `findOne`. No cache of the filter.

### 5. Automatic path (unchanged ownership, richer observations)

```mermaid
flowchart LR
  subgraph monthly [gogocash-worker 1st 12:00]
    A[fetch Involve feed] --> B[relink unique missing ids]
    B --> C[commercial $set allowlist]
    C --> D[missing-from-feed hide unless claimed or skip_auto_hide]
    D --> E[probe ACTIVE hops]
    E --> F[persist hop class]
    F --> G[hide paused only]
  end
  subgraph admin [admin.gogocash.co]
    H[catalog hop probe] --> F
    I[relink scan] --> B
    J[single probe] --> F
    K[unhide] --> L[in-request merchant hop and in feed]
  end
```

Monthly `findAll` still does everything. Admin does not have to click anything for the next Trip.com-class or pause-class event **if** the cron owner is healthy (`CRON_ENABLED` on worker). Admin is how we operate between crons and how we unhide.

### 6. Who/what applied it

Every hide, relink, and unhide stamps:

- `tracking_liveness_applied_by_type`: `'admin'` | `'system'`
- `tracking_liveness_applied_by_id`: admin JWT `sub`, or `'cron:offer-sync'` / `'cron:tracking-liveness'`
- `tracking_liveness_applied_by_label`: username/email, or `'monthly-findAll'` / `'catalog-probe'`
- `tracking_liveness_applied_at`

Probes that do not mutate availability still stamp hop fields (`tracking_hop_*`) so "last probe" is visible even when class is `merchant`.

Activity log (`AdminActivityService.appendRequired`) is **mutations and job summaries only**. Do not `appendRequired` per hop: monthly hide is ~182 ACTIVE links and catalog probe is ~187 including unavailable. That would bury Platform Activity and a transient activity write would abort hide/relink (`appendRequired` failures propagate).

| action | entity_type | when |
| --- | --- | --- |
| `tracking_liveness.hide` | `offer` | pause hide (availability changed) |
| `tracking_liveness.relink` | `offer` | in-place identity patch |
| `tracking_liveness.unhide` | `offer` | merchant unhide or override |
| `tracking_liveness.catalog_probe` | `tracking_liveness_run` | enqueue + **one** completion summary |
| `tracking_liveness.relink_scan` | `tracking_liveness_run` | enqueue + one completion summary |
| `tracking_liveness.catalog_sync` | `tracking_liveness_run` | enqueue + one completion summary |

Hop class already lives on the Offer. Probe-only observations are structured logs (`event=tracking_liveness_probe ...`), not activity rows.

Metadata allowlist: `offer_id`, `merchant_id`, `provider_offer_id`, `provider_merchant_id`, `hop_class`, `hop_status`, `hop_host`, `run_id`, `override` boolean, `skip_auto_hide` boolean, `hidden`/`relinked` counts on summaries. **Never** `tracking_link`, aff ids, Involve tokens, Mongo URIs.

---

## API / Interface Changes

New controller: `apps/api/src/admin/tracking-liveness/tracking-liveness.controller.ts`

```
@Controller('admin/tracking-liveness')
@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
```

Do **not** use mutating GETs. `GET /involve` stays legacy.

| Method | Path | Rank | Permission | Rate limit | Native write |
| --- | --- | --- | --- | --- | --- |
| GET | `/admin/tracking-liveness` | `viewer` | (rank) | 60/min | n/a (read) |
| GET | `/admin/tracking-liveness/:id` | `viewer` | | 60/min | n/a |
| GET | `/admin/tracking-liveness/runs/:runId` | `viewer` | | 60/min | n/a |
| POST | `/admin/tracking-liveness/:id/probe` | `approver` | `brands:manage` | 20/min | declare `tracking.liveness`, **do not approve** |
| POST | `/admin/tracking-liveness/catalog-probe` | `approver` | `brands:manage` | 5/min | same |
| POST | `/admin/tracking-liveness/:id/relink` | `approver` | `brands:manage` | 10/min | same |
| POST | `/admin/tracking-liveness/relink-scan` | `approver` | `brands:manage` | 5/min | same |
| POST | `/admin/tracking-liveness/:id/unhide` | `approver` (override: `superadmin`) | `brands:manage` | 10/min | same |
| POST | `/admin/tracking-liveness/:id/clear-override` | `superadmin` | | 10/min | same |
| POST | `/admin/tracking-liveness/catalog-sync` | `superadmin` | | 2/min | same |

`catalog-sync` enqueues `InvolveService.findAll` on the worker (same body as monthly cron, including pending-review alert). It is **not** the default button. UI copy: "Also upserts commissions and can hide brands missing from the Involve feed."

`:id` is the catalog Offer Mongo `_id` (24-hex), same as `/offer/admin/:id` and `/brands/[id]`. Reject non-Involve sources with 409 `NOT_INVOLVE_OFFER`.

Geo: every **HTTP** handler calls `AdminScopeService.resolveFromRequest` and `assertOfferReadable` / `assertOfferWritable` (`apps/api/src/admin/scope/admin-geo-scope.ts`) the same way `OfferController.findOneAdmin` / `createOffer` do. Snapshot `country_set` onto the job document. The **worker** `find` for catalog-probe / relink-scan **must** apply `countrySetInClause(run.country_set)` (HQ `'all'` = no clause). If `country_set` is an empty array (empty country assignment), match `{ _id: { $in: [] } }` — do not call `countrySetInClause([])`, which returns `null` (unrestricted). Spec: a TH-scoped enqueue cannot hide or relink a VN `_id`. Monthly `findAll` stays global (cron / superadmin).

### List query

`GET /admin/tracking-liveness?hop_class=&partner_availability=&search=&market=&page=&limit=`

- `hop_class`: `merchant` \| `paused_interstitial` \| `identity_remap` \| `unknown` \| `never_probed`
- `partner_availability`: `available` \| `unavailable` \| `unknown`
- `search`: offer name / catalog `offer_id` / `provider_offer_id` (bounded, escaped via `escapeRegexLiteral`)
- `market`: existing admin launch-market scope
- Default sort: paused first, then identity_remap, then unknown, then never_probed, then merchant; secondary `tracking_hop_probed_at` desc
- `limit` max 100. Catalog is ~200; one page of 100 is enough. Include a `summary` object on page 1: counts per class + `unavailable_count` + `last_catalog_probe_at`

`never_probed` filter: `{ tracking_hop_class: { $exists: false } }`.

### Response contract (admin only)

```ts
type InvolveTrackingHopClass =
  | 'merchant'
  | 'paused_interstitial'
  | 'identity_remap'
  | 'unknown';

type TrackingLivenessActorType = 'admin' | 'system';

interface TrackingLivenessRow {
  _id: string;
  offer_id: number;
  merchant_id: number;
  offer_name: string;
  offer_name_display?: string;
  source: 'involve';
  tracking_link_host: string | null; // hostname only
  preview_host: string | null;
  provider_offer_id: number | null;
  provider_merchant_id: number | null;
  partner_availability: 'unknown' | 'available' | 'unavailable';
  mintability: Mintability; // existing attachMintability
  hop_class: InvolveTrackingHopClass | 'never_probed';
  hop_probed_at: string | null; // ISO-8601
  hop_status: number | null;
  hop_host: string | null;
  hop_error: string | null; // 'timeout' | 'network' | 'unsafe_url' | truncated
  remap_previous_offer_id: number | null;
  remap_next_offer_id: number | null;
  relinked_at: string | null;
  relink_from_offer_id: number | null;
  relink_to_offer_id: number | null;
  applied_by_type: TrackingLivenessActorType | null;
  applied_by_label: string | null;
  applied_at: string | null;
  unhide_override_reason: string | null;
  skip_auto_hide: boolean;
  can_relink: boolean; // true only if unique replacement is known from a **warm** loadOfferIndex cache; false if cache cold/failed. POST still allowed (API 409).
  can_unhide: boolean; // advisory: unavailable and (last class merchant or skip_auto_hide); POST always re-probes / checks feed
}

interface TrackingLivenessRun {
  _id: string;
  kind: 'catalog_probe' | 'relink_scan' | 'catalog_sync';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  total: number;
  completed: number;
  counts: Partial<Record<InvolveTrackingHopClass | 'hidden' | 'relinked', number>>;
  error_code: string | null;
  started_at: string | null;
  finished_at: string | null;
  actor_type: TrackingLivenessActorType;
  actor_label: string;
}
```

Stable error `code`s (Nest body `code` + `message`; admin uses `getApiErrorMessage`):

| code | HTTP | Operator message (API `message`) |
| --- | --- | --- |
| `NOT_INVOLVE_OFFER` | 409 | This brand is not an Involve catalog card. |
| `TRACKING_LINK_UNSAFE` | 400 | Tracking URL is missing or not a safe http(s) link. |
| `TRACKING_LIVENESS_PROBES_DISABLED` | 503 | Tracking hop probes are paused. Relink and catalog sync still work. |
| `RELINK_NO_CANDIDATE` | 409 | No unique Involve replacement (same name and shop host, or unique host). |
| `RELINK_AMBIGUOUS` | 409 | Several Involve campaigns match this shop; relink refused. |
| `UNHIDE_HOP_NOT_MERCHANT` | 409 | Unhide requires a live merchant hop in this request, or a superadmin override. |
| `UNHIDE_NOT_IN_FEED` | 409 | This campaign is not in the current Involve feed. Relink if a unique replacement exists. A superadmin override will keep serving it and **survives** the next catalog sync (missing-from-feed hide skips `skip_auto_hide`). |
| `OVERRIDE_REASON_REQUIRED` | 400 | Override reason must be at least 20 characters. |
| `JOB_IN_PROGRESS` | 409 | A catalog tracking job is already running. |
| `JOB_NOT_FOUND` | 404 | That tracking job was not found. |
| `JOB_STALE` | (run error_code) | Previous catalog job was marked failed after 20 minutes with no finish. |
| `TRACKING_LIVENESS_INDEX_NOT_READY` | 503 | Tracking jobs are temporarily unavailable (in-flight unique index not ready). |

There is **no** `RELINK_PAUSED_HOP` on the current hop. Relink the unique replacement; if the **new** hop is pause, hide after the patch and return the row (`hop_class: paused_interstitial`), not a relink error.

`can_relink` on **GET list/detail** is computed only from a **warm** in-process `loadOfferIndex` cache (5-minute TTL, coalesced). If the cache is cold or empty, every row is `can_relink: false` and the handler **must not** call Involve. Optional: after returning, fire-and-forget `loadOfferIndex()` so the next poll can light buttons. POST relink / relink-scan / unhide still load the feed (approver/superadmin, expected). Viewer GET is Mongo-only (p95 < 100ms). `loadOfferIndex` itself must grow a 15s overall cap (today it waits every `getOfferAll` page with no list-path timeout). If that fetch fails, POST 409s; list stays `false`.

Additive hop fields on **admin** `GET /offer/admin` and `GET /offer/admin/:id` so `OffersTable` / a FormOffer read-only badge can render without a second fetch.

Public serializers are **two different mechanisms** (`apps/api/src/offer/offer.service.ts`):

- **Detail** (`GET /offer/:id`): whitelist `PUBLIC_OFFER_DETAIL_FIELDS` + `pickPublicOfferDetail`. Safe as long as hop keys are never added to that list.
- **List** (`GET /offer`): exclusion projection `PUBLIC_LIST_EXCLUDED_FIELDS_SELECT`, which already has to name `provider_offer_id` / `provider_merchant_id` or they leak.

PR1 **must** append every new `tracking_hop_*` field (and PR2 every `tracking_relink_*` / `tracking_liveness_*` field, including `applied_by_label`) to `PUBLIC_LIST_EXCLUDED_FIELDS_SELECT`, with a spec that public list and detail omit them. Do not wait for admin APIs. Do not describe this as a single "public projection."

Admin TypeScript types: `apps/admin/src/types/api.ts`. No `packages/contracts` entry; this is not a customer contract.

Mock mode (`knowledge/admin/mock-mode.md`): add `/api/mock` handlers that return Involve-shaped hop classes, not plain strings, and that never claim success for unhide-without-merchant.

---

## Data Model Changes

### Offer (expand only)

Add optional fields to `apps/api/src/offer/schemas/offer.schema.ts`. Absent = `never_probed`. No backfill. No `autoIndex: false` change on Offer (the collection already auto-indexes non-unique keys).

```ts
@Prop({ type: String, required: false, enum: ['merchant', 'paused_interstitial', 'identity_remap', 'unknown'] })
tracking_hop_class?: InvolveTrackingHopClass;

@Prop({ type: Date, required: false })
tracking_hop_probed_at?: Date;

@Prop({ type: Number, required: false })
tracking_hop_status?: number;

@Prop({ type: String, required: false, maxlength: 253 })
tracking_hop_host?: string | null;

@Prop({ type: String, required: false, maxlength: 200 })
tracking_hop_error?: string | null;

@Prop({ type: Number, required: false })
tracking_hop_remap_previous_offer_id?: number | null;

@Prop({ type: Number, required: false })
tracking_hop_remap_next_offer_id?: number | null;

@Prop({ type: Date, required: false })
tracking_relinked_at?: Date;

@Prop({ type: Number, required: false })
tracking_relink_from_offer_id?: number | null;

@Prop({ type: Number, required: false })
tracking_relink_to_offer_id?: number | null;

@Prop({ type: String, required: false, enum: ['admin', 'system'] })
tracking_liveness_applied_by_type?: 'admin' | 'system';

@Prop({ type: String, required: false, maxlength: 128 })
tracking_liveness_applied_by_id?: string;

@Prop({ type: String, required: false, maxlength: 320 })
tracking_liveness_applied_by_label?: string;

@Prop({ type: Date, required: false })
tracking_liveness_applied_at?: Date;

@Prop({ type: String, required: false, maxlength: 500 })
tracking_liveness_unhide_override_reason?: string | null;

/** When true, probeAndPersist records hop class but must not auto-hide. Superadmin override only. */
@Prop({ type: Boolean, required: false })
tracking_liveness_skip_auto_hide?: boolean;
```

Non-unique index (deploy-time autoIndex is acceptable at ~200 documents):

```
OfferSchema.index(
  { source: 1, tracking_hop_class: 1, tracking_hop_probed_at: -1 },
  { name: 'involve_tracking_hop_health' },
);
```

Do **not** add a unique index on `provider_offer_id`. Persist already queries `$or: [{ offer_id }, { provider_offer_id }]` without uniqueness. An unaudited unique index is a money-path outage if two cards ever share a live Involve id.

`AFFILIATE_SYNC_FORBIDDEN_FIELDS` must include every `tracking_hop_*` and `tracking_relink_*` and `tracking_liveness_*` key so commercial resync cannot clobber observations. Relink patch builder stays explicit and does not spread hop fields.

### Job collection

`involve_tracking_liveness_runs`

```ts
@Schema({ collection: 'involve_tracking_liveness_runs', timestamps: true })
class InvolveTrackingLivenessRun {
  kind: 'catalog_probe' | 'relink_scan' | 'catalog_sync';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  total: number;
  completed: number;
  counts: Record<string, number>;
  error_code?: string | null;
  started_at?: Date;
  finished_at?: Date;
  actor_type: 'admin' | 'system';
  actor_id?: string;
  actor_label: string;
  // geo snapshot so a country-scoped enqueue cannot widen on the worker
  country_set: 'all' | string[];
  progressed_at?: Date; // bumped on each completed increment; banner uses this
}
```

Set `autoIndex: false` on this schema (new unique partial index). Both `gogocash-api` and `gogocash-worker` boot `AppModule` with `lazyConnection: true` (`apps/api/src/app.module.ts`). Fire-and-forget `onModuleInit` `createIndexes()` plus a live admin click is the TOCTOU the unique index was meant to close: the first enqueue can insert before the index exists, then `createIndexes` fails on duplicates.

Match the existing unique-index fence in `quest-media-write.service.ts` / `quest-media-cleanup.service.ts`:

1. Constructor/`onModuleInit` **starts** `createIndexes()` (does not block HTTP listen).
2. **Every** enqueue and **every** drain awaits `ensureIndexReady()` before the first write.
3. If setup failed, 503 `TRACKING_LIVENESS_INDEX_NOT_READY` (same shape as quest media: store the error, retry setup on the next call).
4. Spec a concurrent double-enqueue against a **real** unique index (Mongo 11000), not only a mocked insert.

Index:

```
{ kind: 1 },
{ unique: true,
  name: 'uniq_tracking_liveness_run_in_flight',
  partialFilterExpression: { status: { $in: ['queued', 'running'] } } }
```

Empty collection at first apply — no duplicate-row audit (unlike withdraw-method identity). Still wait for the index before writes.

HTTP enqueue (after `ensureIndexReady`, not find-then-insert):

1. If probes disabled and `kind === 'catalog_probe'` → 503, no insert.
2. Reap stale in-flight: `updateMany({ kind, status: 'running', started_at: { $lt: now-20min } }, { $set: { status: 'failed', error_code: 'JOB_STALE', finished_at: now } })`. Same reap lives on drain so a dead worker is not the only path that unblocks 409.
3. `insertOne` queued. Duplicate key 11000 → load the in-flight `_id`, 409 `JOB_IN_PROGRESS`.

Worker drain (after `ensureIndexReady()`):

```
findOneAndUpdate(
  { status: 'queued' },
  { $set: { status: 'running', started_at: now, progressed_at: now } },
  { sort: { createdAt: 1 } },
)
```

In-process guard: if `drainNextRun` is already executing in this Node process, the 15s `@Cron` returns immediately. ScheduleModule does not serialize overlapping invocations; a 374s catalog probe would otherwise overlap itself.

Stale `running` > 20 minutes → `failed` `JOB_STALE`. 20 minutes is well above the 374s worst probe plus feed paging.

TTL: optional expireAfterSeconds 30 days on `finished_at` (sparse). Jobs are operational, not ledger.

### Migration strategy

1. Expand schema (optional fields). Old API ignores unknown keys; new API treats absent as `never_probed`.
2. Deploy API/worker before admin UI.
3. No data backfill. First catalog probe fills hop class.
4. Preview target is database `test` when `MONGO_URI` has no path. Scripts and runbooks must not assume `/gogocash`. Do not append `/gogocash` to preview URI.

---

## Admin UX

### Navigation

Add one Brands Management submenu item, after "User tracking link" and before "Top brands":

```
{ name: "Tracking liveness", path: "/brands/tracking-liveness", permission: "brands:view" }
```

Do **not** add `{ prefix: "/brands/tracking-liveness", permission: "brands:view" }` to `ROUTE_VIEW_PERMISSION`. `permissionForRoute` uses **first** prefix match (`apps/admin/src/lib/rbac/permissions.ts`); `/brands` already matches `/brands/tracking-liveness` with `brands:view`. An extra later entry is a no-op; inserting a stricter permission before `/brands` would be a product change this page does not need.

Action buttons client-gate on mapped role ≥ `admin` / API `approver` (and `super_admin` for catalog-sync / override). Do **not** gate on `brands:manage` alone: UI `editor` holds `brands:manage` and would see Probe/Relink then 403. API remains authoritative.

Do not add a Platform Dashboard tile that demotes the primary operational entry (`knowledge/admin/navigation.md`).

Do not add a `NEXT_PUBLIC_ENABLE_*` flag. Unset would fail-open (`knowledge/compliance/fail-open-feature-flags.md`). Ship the page on; API authz is the gate.

### Page: `/brands/tracking-liveness`

Dedicated client `TrackingLivenessClient.tsx`. Not a tab inside `OffersManagementTabs` (that tab strip is already crowded; hop health needs filters the Brands table does not have).

Layout:

1. **Header** — title "Tracking liveness", 24-hour last catalog probe time (`2026-08-22 14:03 UTC`, no AM/PM).
2. **Summary chips** — counts: Paused, Remap, Unknown, Never probed, Merchant, Hidden (`unavailable`).
3. **Primary actions** (mapped role ≥ `admin` / API `approver`)
   - Probe all Involve hops → catalog-probe 202 + poll run
   - Scan unique relinks → relink-scan
   - Sync Involve catalog (superadmin only, destructive-adjacent copy + ConfirmDialog). PR3 ships this button; the route exists in PR2.
4. **Run banner** — if a run is queued/running: progress `completed/total`, hop-class ticks, elapsed. If **queued > 2 minutes** or **running > 2 minutes with `progressed_at` stale**: "Worker may be down; check `scheduler-ownership legacy_crons=` on exactly one service / `CRON_ENABLED`." Do not only call out queued.
5. **Filters** — hop class, partner availability, search, market (existing `parseMarketFilter`).
6. **Table** — brand name, catalog `offer_id` → live `provider_offer_id` (show both when they differ, e.g. `4216 → 5103`), hop class badge, availability, last probe (24-hour), last actor, actions.

Row actions:

| Hop class | Availability | Buttons |
| --- | --- | --- |
| `paused_interstitial` | unavailable | Probe. **Apply unique relink if `can_relink`** (retired pause + live replacement is Class A). Unhide disabled unless `skip_auto_hide` (PR4). |
| `paused_interstitial` | available (`skip_auto_hide` or race) | Probe; Clear override (superadmin) |
| `identity_remap` | available | Probe, Apply unique relink (enabled if `can_relink`) |
| `merchant` | available | Probe |
| `merchant` | unavailable | Probe, Unhide (PR4 UI; POST re-probes and checks feed) |
| `unknown` / `never_probed` | * | Probe; Relink if `can_relink` |

ConfirmDialog before relink: "Keep this brand card. Move tracking to Involve offer {to} / merchant {mid}. Catalog offer_id stays {from}." ConfirmDialog before override unhide: reason textarea, superadmin only.

Errors: `getApiErrorMessage(err)` in toasts. Never "Something went wrong" when the API sent `RELINK_AMBIGUOUS`.

### Compact signals elsewhere

- `OffersTable`: hop badge next to existing `MintabilityBadge` when `source` is involve. Click → `/brands/tracking-liveness?search={offer_id}`.
- `BrandDetailRouteClient`: a slim read-only `TrackingLivenessPanel` **above** FormOffer (probe button allowed here because it is not FormOffer). Link "Open tracking liveness".
- FormOffer itself: no new controls. Optional one-line mintability-adjacent text if hop fields arrived on `GET /offer/admin/:id`.

Time display: 24-hour English (`HH:mm`), UTC labeled, matching `knowledge/admin/form-conventions.md`.

---

## Worked examples (production)

### Trip.com (Class A)

Catalog `_id` `68ffba1ab92bdb08196e7ba1`, catalog ids 4216/103062, live 5103/103949.

| Action | Result |
| --- | --- |
| Probe (old `tracking_link` still on 4216) | May be `identity_remap` **or** `paused_interstitial` (Involve often pause-interstitials the retired campaign). **Not a relink refusal.** |
| Apply unique relink | Patch `tracking_link` + `provider_offer_id: 5103` + `provider_merchant_id: 103949`. `_id` unchanged. No second pending row. Then probe the **new** link (production 302 to `www.trip.com` → `merchant`). |
| Shop Now mint of 4216 | `liveInvolveGenerateIds` → generate 5103/103949. |
| Postback offer_id 5103 | `conversion-ingest` `$or` provider fields. |
| Monthly findAll | Does not upsert a new 5103 card (`claimedFeedOfferIds`). |

### Double A TH (Class B)

3317/102163, hop 200 pause title.

| Action | Result |
| --- | --- |
| Probe | `paused_interstitial` → `partner_availability: unavailable`. `disabled`/`status` untouched. |
| Monthly findAll while still listed | Commercial commissions may refresh; availability is **not** revived (`omitAvailabilityRevive`). |
| Unhide (non-override) | This request GETs the hop. Pause/unknown → 409 `UNHIDE_HOP_NOT_MERCHANT`. Merchant but catalog+provider ids absent from Involve feed → 409 `UNHIDE_NOT_IN_FEED`. |
| Probe later, 302 to merchant, still in feed | Unhide succeeds; `skip_auto_hide` stays false. |
| Superadmin override while still paused **or not in feed** | Serves again; `skip_auto_hide` true so hop hide **and** missing-from-feed `updateMany` skip the card until merchant hop or Clear override. |

---

## Scheduler, load, and latency

| Path | Budget |
| --- | --- |
| Single probe | 1 HTTP GET, timeout 12s, handler timeout 20s. p95 target < 15s. |
| Catalog probe | ~187 URLs, concurrency 6. Best ~30–60s (fast 302s). Worst 187/6 × 12s ≈ **374s**. |
| Relink-scan / catalog-sync | Involve `/offers/all` ~3 pages (`getOfferAll` comment: ~202 offers). Then unique-match in memory. |
| Health list | Mongo only. p95 < 100ms. `can_relink` if offer-index cache is already warm; otherwise `false` (no Involve on viewer GET). |
| Storage | Hop fields ~0.2 KB × 200 ≈ 40 KB. Runs: tens/day, TTL 30 days. |

Worker cron:

```ts
@Cron('*/15 * * * * *')
async drainTrackingLivenessRuns() {
  if (!isLegacyCronEnabled()) return;
  if (this.drainInFlight) return; // 374s probe must not overlap the next tick
  this.drainInFlight = this.liveness.drainNextRun().finally(() => {
    this.drainInFlight = undefined;
  });
  await this.drainInFlight;
}
```

Must be picked up by `legacy-cron-gate.sweep.spec.ts` (every `@Cron` starts with `isLegacyCronEnabled()`). Extend `describeSchedulerOwnership()` with `tracking_liveness_probes=on|off` (same env as D12) so a dual-owner boot is a one-line grep.

PR2 runbook (blocking before the drain is enabled in production):

1. `scheduler-ownership legacy_crons=` on **api** and **worker**. Exactly one must be `on`.
2. Do **not** treat `knowledge/delivery/production-cutover-status.md` (2026-07-28, "Railway production API has cron … enabled") as proof the web replica is already `CRON_ENABLED=false`. Read live env / bootstrap logs.
3. Dual `legacy_crons=on` would double-drain catalog jobs and overlap monthly hop GETs.

`GET /involve` and monthly cron keep calling `findAll` in-process (can be 6+ minutes with hop probes). That is existing. Catalog-sync from admin should **enqueue** `findAll` rather than run it on the HTTP replica so a superadmin click cannot hold a web replica.

---

## Authz (cite, don't invent)

API ranks (`apps/api/src/admin/user-admin/schemas/user-admin.schema.ts`): `viewer < support < approver < superadmin`. UI vocab maps `admin → approver`, `editor → support`, `super_admin → superadmin`.

Existing offer mutations:

| Route | Rank | Extra |
| --- | --- | --- |
| `POST /offer` create | `approver` | `brands:manage` |
| `DELETE /offer/:id` | `superadmin`, `approver` | `brands:manage` |
| `POST /admin/offer/:id/approve\|reject` | `approver` | `brands:manage` |
| `PATCH /admin/update-offer/:id` | `superadmin` (cashback economics) | Class-level `@UseGuards(AuthAdminGuard, RolesGuard)` on `AdminController` already applies; method `@Roles('superadmin')` is the real gate (`admin-rbac-controllers.spec.ts`). |
| `POST /admin/commission-management/fetch-best` | `approver` | class `support` |
| `PATCH /admin/commission-management/deeplink` | `approver` | `brands:manage` |
| `GET /involve` findAll | `superadmin` | `@AdminWriteOperation()` |

This design:

- **Read** liveness: `viewer` (same as `GET /offer/admin`). Page permission `brands:view`.
- **Probe / unique relink / merchant unhide**: `approver` + `brands:manage` (same as create/approve). UI role `admin` maps here. UI `editor` (`support`) can **see** but cannot probe — `RolesGuard` returns true on rank without checking permissions for built-in roles, then `isBuiltInAdminRole` denies a `support` caller trying to use `brands:manage` to skip the approver floor.
- **Full catalog sync, unhide override, clear-override**: `superadmin`.
- **Client buttons:** mapped role ≥ `admin`/`approver` (sync/override: `super_admin`). Not `brands:manage` alone.

`RolesGuard` fails closed: missing role → viewer. Custom roles can pass `brands:manage` only if they fail rank **and** `@RequirePermission` is listed; built-in ranks cannot skip a `superadmin` floor.

The footgun to not copy: RolesGuard is **opt-in per route** (`if (!required) return true`). Every mutating handler needs `@Roles(...)`. Class-level `AuthAdminGuard, RolesGuard, RateLimitGuard` on the new controller is correct; a method `@UseGuards(AuthAdminGuard)` that omits RolesGuard is only a hole when the **class** also lacks RolesGuard. `PATCH /admin/update-offer/:id` is not that hole. Also declare native capability and do not approve it.

Native admin: declare `ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE = 'tracking.liveness'` on mutating handlers. Do **not** add it to `ADMIN_NATIVE_WRITE_APPROVALS`. Native sessions stay refused until a separate review (`knowledge/delivery/admin-native-session-review.md`).

Register the controller in `admin-rbac-controllers.spec.ts` and the ungated-write sweep.

---

## Alternatives Considered

### A. Only expose `GET /involve` as an admin button

- **Expected output:** one click runs full `findAll` (commercial upsert + missing hide + hop probe).
- **Time / cost:** hours of UI; no new backend.
- **Risk:** high. Operators cannot probe one brand; cannot unhide; hop class still not persisted; a click marks missing-from-feed unavailable; 6-minute HTTP on the web replica.
- **Rejected.** Founder required hop-probe as a separate job and visibility of hop class.

### B. Side collection of hop observations, Offer untouched

- **Expected output:** `involve_tracking_hops` time series, Offer stays commercial-only.
- **Time / cost:** extra join on every admin list; more code.
- **Risk:** low technically, high operational (stale join, two sources of "is it hidden?").
- **Rejected** at ~200 rows. Availability already lives on Offer. Hop class is operational metadata next to it. Job runs stay a side collection because they are not per-brand state.

### C. Auto-unhide whenever catalog probe sees `merchant`

- **Expected output:** recovered shops return to Shop Now without a click.
- **Risk:** a single 302 (CDN, geo, Involve experiment) revives a shop the founder hid. Contradicts monthly fail-closed unhide except unique relink.
- **Rejected.** Unhide is an explicit operator (or superadmin override) action after a fresh merchant hop.

### D. New `tracking:manage` permission / role

- **Rejected.** Constraint: use existing offer-mutation ranks. `brands:manage` already means catalog writes.

### E. Probe inside FormOffer / Commission Management

- **Rejected.** FormOffer is 5080 lines and commission fetch-best already persist partner rates. Mixing hop HTTP with fee auto-apply is the `findOfferByOfferId` identity hazard in a new costume.

### F. Redis/Bull queue

- **Rejected.** No queue in the repo. Mongo **unique partial in-flight index** + worker `@Cron` matches stuck-reservation / offer-sync ownership. Catalog is 187 URLs, not user-scale. Find-then-insert is not CAS (TOCTOU); do not ship that.

---

## Security & Privacy Considerations

| Threat | Severity | Mitigation |
| --- | --- | --- |
| SSRF via operator `tracking_link` | High | Reuse `safeTrackingUrlOrNull` (http(s), no credentials, no loopback/private/link-local). Prefer probing only when the URL host is an Involve tracking host (`invl.me`, `invl.app`, `invol.co`, `involve.asia` and subdomains). If the stored link is not an Involve host, persist `unknown` + `unsafe_url` / `not_involve_host` and **do not GET**. Tightens today's `hidePausedInvolveTrackingHops`, which GETs any safe URL. |
| Involve token leak in admin UI / logs | High | Probes use server-side axios with existing Involve-unrelated browser UA. Feed fetch uses existing `InvolveService` auth. Never return tokens, `Authorization` headers, or raw `tracking_link` query strings in liveness payloads (hostname + numeric offer ids only). |
| Native admin writes from a phone | High | Capability declared, approval list empty, `ADMIN_NATIVE_WRITES_ENABLED` still off. |
| Viewer hiding/unhiding shops | High | RolesGuard + `brands:manage` on mutations. |
| Unhide override without audit | High | `appendRequired`; override reason persisted; superadmin floor. |
| Override silently re-hidden | High | `skip_auto_hide` on hop hide **filter**, missing-from-feed `updateMany` filter, and JS path. Race: hide `matchedCount === 0` → hop fields only. |
| Country-scoped catalog job mutates other markets | High | Worker `find` uses `countrySetInClause`; empty assignment writes nothing. |
| Relink rewriting catalog `offer_id` | Critical | Patch builder unit tests already forbid it; admin service must call that builder only. |
| Second brand upsert | Critical | Relink uses `updateOne({ _id })` without `upsert`. Relink-scan reuses extracted persist loop that skips upsert when `claimedFeedOfferIds` hits. Regression tests from `involve.service.spec.ts` stay green. |
| Preview/production mix-up | High | Preview db name is `test`. Runbooks and any future script must key off URI, not the string `gogocash`. |
| Probe storm | Medium | Catalog single-flight; 5/min enqueue; concurrency 6; kill switch. |
| Activity metadata PII / affiliate ids | Medium | Allowlisted metadata; no slip files; no full URLs. |

Category integrity: hop HTTP and Involve paging stay outside `withIntegrityMutation`. Monthly relink `$set`s stay **inside** persist's integrity transaction via optional `session`. Admin relink-scan writes without that fence. Hide-from-hop stays outside, as today.

Kill switch `TRACKING_LIVENESS_PROBES_ENABLED` (literal `false` only):

| Caller | Behavior |
| --- | --- |
| `POST .../probe` | 503 `TRACKING_LIVENESS_PROBES_DISABLED`, no write |
| `POST .../catalog-probe` | **503, do not enqueue** |
| Worker `runCatalogProbe` (job already queued, then flag flipped) | No hop HTTP. Mark run `failed` with that code and empty counts — never `succeeded` with zeros |
| Monthly `hidePausedInvolveTrackingHops` | Skip HTTP; persist/relink in `findAll` unchanged |
| Relink-scan / `findAll` persist / unhide override | Unchanged (override does not GET) |
| Non-override unhide | 503 (cannot prove merchant) |

Document in `knowledge/delivery/kill-switches.md` in the **same PR that reads the env**. `kill-switch-inventory.spec.ts` will fail CI until that table names it. Unset = enabled matches `CRON_ENABLED` / `WITHDRAWALS_ENABLED`.

---

## Observability

Structured logs (no tracking URLs, no tokens):

```
event=tracking_liveness_probe offer_id=3317 class=paused_interstitial status=200 hidden=true actor=system
event=tracking_liveness_relink offer_id=4216 from=4216 to=5103 actor=admin
event=tracking_liveness_unhide offer_id=3317 override=false actor=admin
event=tracking_liveness_run kind=catalog_probe status=succeeded hidden=2 remap=1 unknown=4 duration_ms=41200
```

Metrics (if existing Nest/PostHog patterns allow; otherwise logs are enough for v1):

- `tracking_liveness_probe_total{class}`
- `tracking_liveness_probe_duration_ms`
- `tracking_liveness_hidden_total`
- `tracking_liveness_relink_total`
- `tracking_liveness_run_in_progress`

Alerts:

- **Catalog hop probe hide count > 0 (founder, 2026-08-23):** email ops. Does **not** block PR1–PR4. See PR 5. Primary operator path remains the Tracking liveness table.
  - Transport: existing `OpsAlertService.dispatch` (`apps/api/src/ops-alert/ops-alert.service.ts`). Recipient is `ConfigService` `env.OPS_ALERT_EMAIL` only — **never** a literal address in source, admin UI, templates, tests, or this design. Unset/invalid → `skipped_not_configured` + warn log (same as pending-review / stuck-mint). Mail failure **never throws** (must not fail the probe job).
  - Event key to add: `ops.affiliate.tracking_hop_hidden_batch` in `OPS_ALERT_EVENT_KEYS` / `OPS_ALERT_EVENT_CATALOG` (`apps/api/src/ops-alert/ops-alert-event.catalog.ts`). Sibling of `ops.offers.pending_review_batch`.
  - Trigger: `catalog_probe` run `succeeded` with `counts.hidden > 0`, and the monthly `hidePausedInvolveTrackingHops` pass when it hid ≥ 1. Not single-brand Probe (operator is already on the row). Not relink-scan.
  - Body vars: `count`, truncated `items` (catalog offer names, max 25, same as pending-review), `reference` = run `_id` or `monthly-findAll:{UTC-date}`. PDPA: no member PII; offer names are catalog. `occurrenceId` = `digestOf([runId, hidden])` so a retry of the same run is `skipped_duplicate`.
- Catalog run `failed` or `JOB_STALE` → same `OpsAlertService` path can wait for a later hardening; worker logs + admin banner are enough in PR1–PR4.
- Worker dead already has `SCHEDULER_WATCHDOG_ENABLED` (also emails `OPS_ALERT_EMAIL`).

Admin Platform Activity already lists `admin_activity_events`. Only hide/relink/unhide per offer plus one summary row per catalog job appear there — not ~180 probe rows per cron.

---

## Rollout Plan

1. **PR1 API extract + persist hop class** on monthly hide pass. No admin UI. Production starts recording hop class on the next cron or the next break-glass `findAll`. Rollback: fields unused, hide behavior identical except observations exist.
2. **PR2 admin APIs** behind existing authz. Can be exercised with curl from a superadmin session on preview (`test` db). Rollback: revert route module; fields remain.
3. **PR3 admin UI** `/brands/tracking-liveness`. Feature is usable. Rollback: revert admin; APIs idle.
4. **PR4 unhide + override + OffersTable badge + BrandDetail panel**. Unhide is last because it is the only new money-path **revive**.
5. **PR5 ops email** when catalog hop probe hide count > 0. After PR1–PR4. Does not block PR1–PR2.

Feature flags: none on the admin client. Probe kill switch for incidents.

Order: API/worker then admin. Never admin-first (mock-shaped responses).

Verification receipts (implementation PRs, not this design):

- Existing `involve-tracking-hop.spec.ts` + `involve-tracking-identity-relink.spec.ts` stay green.
- New service specs: hide pause, not hide remap, not hide unknown, persist class, skip_auto_hide not auto-hidden **including missing-from-feed `updateMany` and hide `$set` race**, unhide in-request merchant + in-feed, unique relink **allowed** when old hop is pause, **relink-scan includes unavailable paused cards**, replacement hop pause hides after patch, unique relink patch shape, unique in-flight index **real 11000 + ensureIndexReady 503**, country-scoped job cannot mutate out-of-scope `_id`, viewer list GET does not call Involve, no HTTP inside extracted relink, public list/detail omit hop fields, no HTTP inside integrity mock.
- `involve.service.spec.ts` findAll cases (Trip.com retarget, pause hide, remap no hide, unavailable not revived) stay the contract.
- Admin RBAC specs.
- `legacy-cron-gate.sweep.spec.ts`.
- `kill-switch-inventory.spec.ts`.
- `api-route-inventory` picks up new routes automatically.

Environments: implement and verify on preview (`test` db) then production Railway. Do not pause Play Closed testing. Do not upload IPA.

### Rollback

- UI revert: operators lose buttons; monthly cron still hides/relinks.
- Probe kill switch: stops outbound hop HTTP immediately without a deploy.
- Unhide gone wrong: non-override shops re-hide on the next pause probe. Override shops stay up until Clear override or a merchant hop clears `skip_auto_hide` — that is intentional and audited.
- Relink gone wrong: unique-match makes silent wrong-merchant relink unlikely; if it happens, restore `tracking_link` + `provider_*` from activity metadata ids (not URLs) and Involve dashboard. Catalog `offer_id` never moved, so mint of old ids still hits the card.

---

## Risks

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Catalog probe 374s overlaps monthly `findAll` hop pass | Medium | Unique in-flight index per `kind`; in-process drain guard; monthly hide and admin catalog probe share `probeAndPersist` (last write wins, same classifier). |
| Dual `legacy_crons=on` (api + worker) | High | PR2 runbook: live `scheduler-ownership` on exactly one service. Unset `CRON_ENABLED` is on. |
| Worker down, in-flight 409 forever | Medium | HTTP enqueue **and** drain reap `running` > 20 minutes as `JOB_STALE`. Banner on queued **or** running with stale `progressed_at` > 2 minutes. |
| First enqueue before unique index exists | High | `ensureIndexReady()` on enqueue and drain; 503 until `createIndexes` succeeds (`lazyConnection: true`). |
| Operator unhides a shop Involve still pauses | Medium | In-request GET; pause → 409. Missing-from-feed → 409 `UNHIDE_NOT_IN_FEED`. Override is durable `skip_auto_hide`, not a one-shot. |
| Relink unique-host false positive (two brands, one leftover feed row) | High | Existing fail-closed: unique host only when name+host missed. Admin ConfirmDialog shows names and ids. Ambiguous → 409. |
| Tightening probes to Involve hosts changes monthly hide vs today's "any safe URL" | Low | Production tracking links are Involve hosts. Add a spec that a non-Involve `tracking_link` is `unknown` and not GETed. Call it out in the PR. |
| Public list leaks hop metadata | Critical | PR1 extends `PUBLIC_LIST_EXCLUDED_FIELDS_SELECT`; spec on list and detail. |
| Preview writes land in `test` | Info | Document in the UI footnote for preview deploys: "This environment's Mongo database name is `test`." |

---

## Open Questions

Resolved in this draft unless the founder overrides:

| Topic | Recommendation | If overridden |
| --- | --- | --- |
| Auto-hide on pause during admin probe | Yes (D6), unless `skip_auto_hide` | ConfirmDialog + separate Hide button |
| Unhide proof | In-request hop + in-feed check (D7) | Do not go back to stored 15-minute timestamps |
| Override | Durable `skip_auto_hide` on hop hide **and** missing-from-feed | Delete override entirely (only merchant unhide) |
| Catalog sync in the UI | Superadmin secondary button (PR3); route in PR2 | Keep HTTP break-glass only |
| Probe non-Involve tracking hosts | Do not GET | Keep today's any-safe-URL GET |
| `describeSchedulerOwnership` | Add `tracking_liveness_probes=` in PR2 | Kill-switch table alone |
| Ops email when catalog hop probe hides > 0 | **Yes** (founder 2026-08-23). `OpsAlertService` + `OPS_ALERT_EMAIL`. Admin table stays primary. PR 5 after PR1–PR4; does not block PR1–PR2. | Skip email |

No remaining open questions.

Out of scope even as questions: GoToTrack `trip-com` enablement; preview Mongo rename.

---

## References

- `apps/api/src/involve/involve-tracking-hop.ts`
- `apps/api/src/involve/involve-tracking-identity-relink.ts`
- `apps/api/src/involve/involve.service.ts` (`findAll`, `persistInvolveCommercialData`, `hidePausedInvolveTrackingHops`, `probeInvolveTrackingHop`, `relinkInvolveTrackingIdentity`, `liveInvolveGenerateIds` call sites)
- `apps/api/src/involve/conversion-ingest.service.ts` (`provider_offer_id` join)
- `apps/api/src/affiliate/affiliate-commercial-sync.ts` (#1331 tracking_link, #1516 preview_url, `unavailableAffiliateSyncPatch`)
- `apps/api/src/offer/offer.service.ts` (`PUBLIC_LIST_EXCLUDED_FIELDS_SELECT`, `PUBLIC_OFFER_DETAIL_FIELDS`)
- `apps/api/src/offer/active-offer-filter.ts`, `mintability.ts`, `schemas/offer.schema.ts`
- `apps/api/src/admin/scope/admin-geo-scope.ts` (`countrySetInClause`)
- `apps/api/src/affiliate/affiliate-tracking.service.ts`
- `apps/api/src/offer/tasksService.ts`, `apps/api/src/tasks/tasks.controller.ts`
- `apps/api/src/admin/roles.guard.ts`, `user-admin.schema.ts` (`roleHasAccess`), `permissions.decorator.ts`
- `apps/api/src/admin/activity/admin-activity.service.ts`
- `apps/api/src/admin/jwt-auth-admin.guard.ts` (`AdminWriteOperation`, native write brake)
- `apps/admin/src/layout/AppSidebarContent.tsx`, `lib/rbac/permissions.ts`, `lib/getApiErrorMessage.ts`
- `knowledge/admin/form-conventions.md`, `knowledge/admin/navigation.md`, `knowledge/admin/mock-mode.md`
- `knowledge/delivery/environments.md` (preview db `test`), `knowledge/delivery/kill-switches.md`
- `knowledge/practice/security-baseline.md`, `knowledge/practice/accuracy-and-migrations.md`
- GitHub PR #2032, #2033; production Trip.com `_id` `68ffba1ab92bdb08196e7ba1`

Follow-up after implementation (not this design): add `knowledge/cashback/tracking-liveness.md` and regenerate `Agents.md`.

---

## PR Plan

GitHub-facing titles. No Linear issue ids.

### PR 1 — Persist Involve hop observations on the monthly hide pass

- **Title:** Persist Involve tracking hop class outside the catalog integrity transaction
- **Depends on:** none
- **Files:**
  - `apps/api/src/involve/involve-tracking-hop.ts` (export `probeInvolveTrackingHop`)
  - `apps/api/src/involve/involve.service.ts` (`hidePausedInvolveTrackingHops` writes hop fields)
  - `apps/api/src/offer/schemas/offer.schema.ts` (additive hop fields + index)
  - `apps/api/src/offer/offer.service.ts` (`PUBLIC_LIST_EXCLUDED_FIELDS_SELECT` + spec that public list/detail omit hop keys)
  - `apps/api/src/affiliate/affiliate-commercial-sync.ts` (forbid hop fields on commercial `$set`)
  - specs: hop probe, findAll hide/remap cases, forbidden-field fence, public serializers
- **Description:** Extract the axios GET from `InvolveService`. Monthly `findAll` still hides only `paused_interstitial`, still skips `identity_remap`, still runs hops **after** `withIntegrityMutation`. Additionally `$set`s `tracking_hop_class` / `tracking_hop_probed_at` / host / status. **Same PR** extends the public **list exclusion** projection (detail is a whitelist and must not gain these keys). No admin routes. Tightening: do not GET non-Involve tracking hosts. Production starts recording health on the next cron.

### PR 2 — Tracking liveness admin API (all routes, no UI)

- **Title:** Add admin tracking liveness APIs for Involve hop probe, unique relink, and unhide
- **Depends on:** PR 1
- **Files:**
  - `apps/api/src/involve/involve-tracking-liveness.service.ts` (new)
  - `apps/api/src/involve/schemas/involve-tracking-liveness-run.schema.ts` (new; unique in-flight index, `autoIndex: false`, `ensureIndexReady` before enqueue/drain)
  - `apps/api/src/admin/tracking-liveness/` controller, DTOs, specs (**every** route: list/detail/runs, probe, catalog-probe, relink, relink-scan, **unhide**, **clear-override**, **catalog-sync**)
  - `apps/api/src/involve/involve.service.ts` (delegate hide + extract relink loop with optional `ClientSession`)
  - `apps/api/src/involve/involve.module.ts` / `admin.module.ts`
  - cron drain in `involve-tracking-liveness.cron.ts` (`isLegacyCronEnabled` + in-process reentrancy guard)
  - `apps/api/src/common/scheduler-ownership.ts` (`tracking_liveness_probes=`)
  - `knowledge/delivery/kill-switches.md` + `kill-switch-inventory.spec.ts` (same PR that reads the env)
  - `admin-rbac-controllers.spec.ts`, `legacy-cron-gate.sweep.spec.ts`
  - `admin-native-write-capability.ts` (declare, do not approve)
  - `PUBLIC_LIST_EXCLUDED_FIELDS_SELECT` for remaining `tracking_liveness_*` / relink keys
- **Description:** All admin routes, gated and tested, **no UI**. Unhide **behavior** tests live here (in-request merchant + in-feed; durable `skip_auto_hide` vs hop hide **and** missing-from-feed; geo-scoped jobs; unique 11000 against a real index; `ensureIndexReady` 503; kill switch 503 on both probe POSTs). Relink-scan find is persist's catalog predicate (includes unavailable). Viewer list does not page Involve. Activity `appendRequired` for mutations and one job summary only. Preview-verified against db `test`. Runbook: exactly one `legacy_crons=on` before enabling drain.

### PR 3 — Admin tracking liveness page (probe / relink / sync)

- **Title:** Add Tracking liveness to Brands Management
- **Depends on:** PR 2
- **Files:**
  - `apps/admin/src/app/(admin)/(others-pages)/brands/tracking-liveness/page.tsx`
  - `apps/admin/src/components/offer/TrackingLivenessClient.tsx` (and table/badge)
  - `apps/admin/src/layout/AppSidebarContent.tsx`
  - `apps/admin/src/types/api.ts`
  - `apps/admin/src/app/api/mock/` handlers (Involve-shaped, not plain strings)
  - `getApiErrorMessage` coverage for new codes
- **Description:** Dedicated page: summary chips, probe all, scan unique relinks, per-row probe/relink (`can_relink` from list), 24-hour times, real API errors. Superadmin catalog-sync button behind ConfirmDialog. Poll run ids; banner on queued **or** stuck running. Client mutation gate: mapped role ≥ `admin`/`approver`. **Do not ship Unhide** on this PR (button hidden / omitted). Do not add a redundant `ROUTE_VIEW_PERMISSION` prefix.

### PR 4 — Unhide UI, brand detail panel, list badge

- **Title:** Unhide Involve shops only after a live merchant hop
- **Depends on:** PR 2 (unhide API already merged), PR 3
- **Files:**
  - `TrackingLivenessClient.tsx` Unhide + override ConfirmDialog + Clear override
  - `BrandDetailRouteClient.tsx` slim panel (probe/unhide if mapped role ≥ `admin`/`approver`)
  - `OffersTable.tsx` hop badge next to `MintabilityBadge`
- **Description:** Presentation only. Unhide POST already re-probes and checks feed (PR2). Superadmin override reason ≥ 20 characters; `skip_auto_hide` prevents the next catalog probe from reversing it. FormOffer unchanged aside from optional read-only hop line from admin GET. No GoToTrack changes.

### PR 5 — Ops email when a catalog hop probe hides shops (optional follow-up)

- **Title:** Email ops when an Involve catalog hop probe hides shops
- **Depends on:** PR 2 (job summary already has `counts.hidden`; monthly hide pass already persists hop class)
- **Does not block:** PR1–PR4. Ship after the four-PR plan.
- **Files:**
  - `apps/api/src/ops-alert/ops-alert-event.catalog.ts` (add `ops.affiliate.tracking_hop_hidden_batch`)
  - `apps/api/src/ops-alert/ops-alert-event.catalog.spec.ts`
  - small dispatcher next to `offer-pending-review-alert.service.ts` (one batched `OpsAlertService.dispatch` per run; never throws)
  - hook at end of `runCatalogProbe` and monthly `hidePausedInvolveTrackingHops` when hide count > 0
- **Description:** If a catalog hop probe (admin job or monthly hide pass) hid ≥ 1 shop, send one internal ops email. Recipient is **only** `env.OPS_ALERT_EMAIL` via `OpsAlertService` (`apps/api/src/ops-alert/ops-alert.service.ts`, Resend through `EmailService`). Do not put an address in git, admin UI, fixtures, or templates. Unset mailbox → `skipped_not_configured`. `occurrenceId` is content-addressed on the run so retries do not double-send. Body: hide count + truncated catalog offer names (no tracking URLs, no member PII). Tracking liveness table remains the primary operator path.

Each PR is independently reviewable and mergeable. PR 1 is production-safe without UI **only if** public list exclusion ships with it. PR 2 owns every route, including unhide. PR 3 is the operator surface for probe/relink/sync. PR 4 is the only new revive **UI**. PR 5 is optional mail after hide counts exist.
