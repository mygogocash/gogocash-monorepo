# G7 cost worksheet: Railway spend headroom

Gate G7 ([plan §2.1](./zero-loss-plan.md#21-gates)) asks the founder to record
whether Railway's workspace **hard** limit is set and its value, and to raise it
to at least 2× projected spend **before any new Railway service is created**,
with alerts at 75% and 90%. Read through
[Amendment A1](./approved-program.md#amendment-a1) (plan
[errata 10](./zero-loss-plan.md#errata-2026-10-01)), the plan's "Neon usage
alert" becomes an alert on the database's storage, backup and egress extras.

This worksheet produces the numbers for the G7 ledger entry,
[templates/g7-spend-headroom.md](./ledger/templates/g7-spend-headroom.md).
Founder dashboard values from 2026-10-06 are filled below. Unit prices for the
four new Railway services remain **UNVERIFIED** until measured. The unsigned
draft for founder review is
[g7-spend-headroom-draft.md](./g7-spend-headroom-draft.md). The Railway hard
limit is now **$80** (founder raised it 2026-10-06 11:19 ICT). Usage alerts at
75% and 90% of that limit (about $60 and $72) are **confirmed** by the founder
at 2026-10-06 11:31 ICT. The fingerprint is still `PENDING-FOUNDER`: a
delegated text signature cannot pass `check-migration-ledger`, so this draft
must not be copied into `ledger/entries/` until the founder registers the
signing key. No new Railway service is created.

## Why it matters

- Hitting the Railway hard limit takes production MongoDB and the API offline
  (plan G7). That is a full outage.
- Raising the limit raises the maximum financial exposure. The 75% and 90%
  alerts are the only brake.
- The Railway limit covers Railway spend only. The database is billed on
  the Cloudflare invoice (founder A1.12: Cloudflare-billed `gogocash-prod`).
  Cloudflare Workers and
  Depot are billed elsewhere, so they stay out of the 2× projection. Of these,
  G7 asks for an alert on the database only (step 4).

## The $40 figure was the hard limit before the raise

Issue #3035 said the Pro plan's compute limit was $40 on 2026-09-28, with no
repository evidence of whether that was a hard limit, a compute cap or an
email alert. On 2026-10-06 the founder read the Railway Usage page: it was a
**Compute Usage Limit (hard limit) of $40**. That is `spend_limit_before_usd`.
At **2026-10-06 11:19 ICT** the founder raised it to **$80.00**. That raise is
**done**. `spend_limit_usd` is 80.

The "$40" in [plan §13](./zero-loss-plan.md#13-effort-sequencing-and-cost) is a
different number: Neon Scale at 0.25 CU, which Amendment A1 supersedes.

## Step 1: the current Railway run rate

The founder reads these from the Railway workspace settings (Usage, and Usage
Limits) and from the billing history. The menu names come from the issue and
are UNVERIFIED.

| Input                                     | Value |
| ----------------------------------------- | ----- |
| Hard limit set? Its value (whole USD)     | Yes. Compute Usage Limit **$80.00** (hard limit, raised from $40 at 2026-10-06 11:19 ICT). Agent Usage Limit **$0.00 / $0.00**. |
| Custom email alert amount (whole USD)     | **Confirmed 2026-10-06 11:31 ICT.** 75% and 90% of the $80 limit (about $60 and $72). |
| This month's estimated spend              | Current usage **$6.68**. Estimated bill **$15.60**. Pro plan, billing cycle 2026-09-28 to 2026-10-28. Usage page also lists Pro Plan Fee **$20.00** and Included Usage **$20.00**. |
| Actual invoice, each of the last 3 months | **Not provided.** |
| Date read                                 | **2026-10-06 11:19 ICT** (founder Usage page after the raise) |
| Does the hard limit include the plan fee? | The Usage page bars Compute Usage Limit against **current usage $6.68 / $80.00**, and lists the $20 Pro Plan Fee on a separate line. That page is not treating the plan fee as part of the $80 cap. |

```text
current_run_rate_usd = max(this month's estimate, each of the last 3 actuals)
                     = max(15.60)   # last 3 invoices not provided
                     = 15.60
                     → 16 whole USD rounded up for the ledger
```

Read the workspace total, not a sum of known services. The Railway config-drift
check (`scripts/railway-config-drift.mjs`) names only four production services
(`gogocash-api`, `gogocash-admin`, `@gogocash/mobile` and `mongo-backup`); the
workspace also runs production MongoDB and the whole preview environment, and
the hard limit covers all of it.

## Step 2: the new private services

[Plan §2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces) adds four
private Railway services. Each may exist in both environments (the ops-run
runbook already targets `--environment preview`), so size each pair separately.

| Service            | Issue | First needed by                                       | Expected duty cycle (UNVERIFIED)                  | Main cost driver (UNVERIFIED)                                                       |
| ------------------ | ----- | ----------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `ops-run`          | #3042 | Its first Gate-2 MongoDB step (D0.5 purges, G5)       | Idle between steps; reached through `railway ssh` | Idle RAM, if the service has to stay running for `railway ssh`                      |
| `migration-loader` | #3022 | D3 rehearsal 3, the D4 seeding load and every re-seed | Hours per load                                    | Egress: each load writes the full data set to the database                          |
| `sync-bridge`      | #3020 | D4 forward bridge (plan §7), then the reverse mirror  | Always on from D4 until decommission              | vCPU and RAM around the clock, plus change-stream egress                            |
| `compare`          | #3017 | D4 nightly compare (plan §7.4)                        | One run per night                                 | Run hours per night; each run's restored branch bills on the database side (step 4) |

The issue's Blocks list omits #3017, the `compare` service. It is a new Railway
service like the other three and needs the same headroom.

For each service `s` in each environment:

```text
monthly_s = (vcpu_s × P_vcpu + ram_gb_s × P_ram) × active_hours_s / 730
          + egress_gb_s × P_egress
          + volume_gb_s × P_volume
```

| Symbol           | Meaning                                                     | Source                                                    |
| ---------------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| `vcpu_s`         | Average vCPU while active                                   | Measured on preview first; until then, the image's sizing |
| `ram_gb_s`       | Average RAM in GB while active                              | As above                                                  |
| `active_hours_s` | Hours running per month; 730 for always on                  | Duty cycle above                                          |
| `egress_gb_s`    | GB per month leaving Railway (database writes, for example) | Data set size × loads per month, for the loader           |
| `volume_gb_s`    | Attached volume in GB, if any                               | Service config                                            |
| `P_vcpu`         | USD per vCPU-month                                          | Railway pricing, date read: **UNVERIFIED**                |
| `P_ram`          | USD per GB of RAM per month                                 | Railway pricing, date read: **UNVERIFIED**                |
| `P_egress`       | USD per GB of egress                                        | Railway pricing, date read: **UNVERIFIED**                |
| `P_volume`       | USD per GB-month of volume                                  | Railway pricing, date read: **UNVERIFIED**                |

730 is the average number of hours in a month (24 × 365 / 12). That Railway
bills these four meters by actual use per minute is UNVERIFIED; if the pricing
page bills by allocation instead, use the allocated sizes.

Plan §13 estimates the four services at about $10–25/mo together, UNVERIFIED
until sized. Use it only as a sanity check on the result, never as the
projection.

None of the four services is created. Per-service `monthly_s` is therefore
still unmeasured. The founder raised the Railway hard limit to **$80.00** at
2026-10-06 11:19 ICT, **before** creating any of them. The $80 figure remains a
**rough estimate, not measured** (2× an implied ~$40 projection covering
ceil(15.60)=16 plus the plan's $10–25 sanity band). Do not create
`ops-run`, `migration-loader`, `sync-bridge`, or `compare` from this worksheet.

## Step 3: the projection, the hard limit and the alerts

```text
projected_monthly_usd = ceil(current_run_rate_usd + Σ monthly_s)
                      # Σ monthly_s unmeasured. Live $80 limit is a
                      # rough 2× of ~$40, which covers ceil(15.60)=16 plus
                      # the plan's $10–25 sanity band for the four services.
                      = 40   # rough estimate, not measured
spend_limit_usd       ≥ 2 × projected_monthly_usd
                      = 80   # DONE: live Compute Usage Limit $80.00
alert at 75%          = 0.75 × 80 = 60 USD  # CONFIRMED 2026-10-06 11:31 ICT
alert at 90%          = 0.90 × 80 = 72 USD  # CONFIRMED 2026-10-06 11:31 ICT
```

The sum covers all four services in every environment they will run in, even
if they are created months apart: G7 raises the limit once, before the first
one. Re-run the worksheet, and record a new G7 entry, when a service's sizing
changes or the 75% alert fires.

Railway may take an alert as a dollar amount rather than a percent, and whether
it sends 75% and 90% notifications on its own once a hard limit is set is
UNVERIFIED. Record what the dashboard shows as percents of the hard limit,
`alert_usd / spend_limit_usd × 100`, in `alert_thresholds_pct`.

## Step 4: the database extras alert

This replaces the plan's Neon usage alert (the A1.3 "Usage alert" row).
Whether PlanetScale or Cloudflare offers such an alert is **UNVERIFIED**, and
A1.3 leaves it to G7.

- **Where:** the console that bills the database. A1.12 records Cloudflare
  (`database_alert_on: cloudflare` once the extras alert exists).
- **When:** `gogocash-prod` was created 2026-10-06 13:11 ICT on the
  Cloudflare-billed route (PS-5 HA, 15 USD/mo). Until the extras alert is
  actually set, keep `pending-g3` in both `database_alert_on` and
  `database_alert_usd`, and record a new G7 entry once the alert exists. A G7
  `PASS` with `pending-g3` covers the Railway hard limit and its alerts only;
  the plan's G7 database alert stays open until that later entry records it.

```text
database_alert_usd = sku_monthly_usd + extras_budget_usd
```

- `sku_monthly_usd`: production **PS-5 HA 15 USD/mo** on the Cloudflare
  invoice (founder Console 2026-10-06 13:11 ICT). A1.5 list prices read on
  2026-10-02 still show production PS-20 HA 71 USD as the P0-sized SKU band;
  D3/D4 may start on the smallest HA SKU. Preview remains the A1.5
  recommendation (PS-5 HA 15 USD, single node 5 USD) until `gogocash-preview`
  exists. Replace them with the first invoice.
- `extras_budget_usd`: disk beyond the included 10 GB, backups above 2× disk at
  $0.023/GB-month (A1.5), egress, a dedicated PgBouncer, extra replicas, and
  restored or rehearsal branches at their cluster size. Spike S8 (#3019)
  measures them. The budget is a founder decision made from S8; it stays blank
  until S8 runs.

Cloudflare Workers, Hyperdrive and R2 are not part of G7. A1.5 keeps their
rows unchanged, and the plan asks for no alert on them.

## Step 5: the Depot runner region

Not a cost item. The founder reads it in the same dashboard session, so the G7
entry records it as `runner_region`; it is a G1 input (#3031). Use the region
code or codes Depot shows, lowercase and comma-separated, or `unreported` if
Depot does not show one. Whether Depot lets you pin a region or only reports it
is UNVERIFIED. Depot's terms and DPA version belong in #3031, not in the ledger
entry.

Depot minutes for the D2 full-snapshot run and D3 rehearsals 1–2 are billed by
Depot, outside the Railway limit.

### Depot settings read 2026-10-06 (no live change from this worksheet)

Founder session, org **gogocash** (org id `rf185j2sr5`). Container Builds
project **default** (project id `8jr212srbj`). Last build succeeded. Settings
saved again at **2026-10-06 11:13 ICT** (timeout and cache retention). This
repo did not change any Depot setting.

| Input | Value | Notes |
| ----- | ----- | ----- |
| Builder region | **US East / us-east-1** | Confirmed on the project Settings page. |
| Depot CI / GitHub Actions runner region | **us-east-1 (assumed)** | Not shown separately from the builder region. Use `us-east-1` in `runner_region` unless the founder reports a different CI runner region. |
| Builder size | Extra Large, 64 CPUs / 128 GB RAM, **$0.16/min** | Cost driver. Not inside the Railway 2× projection. |
| Cache storage policy | **1000 GB** | |
| Cache retention | **7 days** | Done. Founder saved this (was 30 days). |
| Build timeout | **30 minutes** | Done. Founder saved this. |

## Filling the ledger entry

| Ledger field             | From                                                | 2026-10-06 fill |
| ------------------------ | --------------------------------------------------- | --------------- |
| `spend_limit_before_usd` | Step 1, the hard limit before the change, or `none` | `40` (before 2026-10-06 11:19 ICT) |
| `spend_limit_usd`        | Step 3, the hard limit after the change             | `80` **done** (live Compute Usage Limit $80.00) |
| `projected_monthly_usd`  | Step 3                                              | `40` (rough estimate implied by the $80 2× target, not measured) |
| `alert_thresholds_pct`   | Step 3, for example `[75, 90]`                      | `[75, 90]` **confirmed** 2026-10-06 11:31 ICT |
| `database_alert_usd`     | Step 4, or `pending-g3`                             | `pending-g3` (PlanetScale DB #3024 not created) |
| `database_alert_on`      | Step 4, `planetscale`, `cloudflare` or `pending-g3` | `pending-g3` |
| `runner_region`          | Step 5                                              | `us-east-1` |

`node scripts/check-migration-ledger.mjs` rejects a G7 entry whose fields are
missing or out of shape, whose database alert fields are not both `pending-g3`
or both set, or whose `result` is not exactly `PASS`, `FAIL` or `ABORTED`. It
also rejects a G7 `PASS` whose hard limit is below twice the projection or
whose alerts lack 75% or 90%. A `FAIL` or `ABORTED` entry may record what fell
short.

The filled, unsigned draft is
[g7-spend-headroom-draft.md](./g7-spend-headroom-draft.md). Railway hard limit
and 75%/90% alerts are recorded. Copying it to `ledger/entries/` still fails
`check-migration-ledger` with `no registered signer` until the founder
registers the presence-required key (decision D5). A delegated text line is
not that signature. Keep `database_alert_*` as `pending-g3`.

## Not covered here

- The optional CI guard that would refuse a Railway config for any of the four
  services until a G7 entry exists is not built. It could only count a signed
  entry, and the ledger has no registered key yet (`PENDING-FOUNDER`).
- The config-drift check covers four production services today. Each new
  service needs its contract added there when its issue creates it.
