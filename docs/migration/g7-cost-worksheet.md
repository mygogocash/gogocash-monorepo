# G7 cost worksheet: Railway spend headroom

Gate G7 ([plan §2.1](./zero-loss-plan.md#21-gates)) asks the founder to record
whether Railway's workspace **hard** limit is set and its value, and to raise it
to at least 2× projected spend **before any new Railway service is created**,
with alerts at 75% and 90%. Read through
[Amendment A1](./approved-program.md#amendment-a1) (plan
[errata 10](./zero-loss-plan.md#errata-2026-10-01)), the plan's "Neon usage
alert" becomes an alert on the database's storage, backup and egress extras.

This worksheet produces the numbers for the G7 ledger entry,
[templates/g7-spend-headroom.md](./ledger/templates/g7-spend-headroom.md). It
holds formulas and blanks only. No unit price below has been read from a
Railway, PlanetScale, Cloudflare or Depot invoice, so every price is
**UNVERIFIED** until the founder reads it from the dashboard or invoice and
writes down the date it was read.

## Why it matters

- Hitting the Railway hard limit takes production MongoDB and the API offline
  (plan G7). That is a full outage.
- Raising the limit raises the maximum financial exposure. The 75% and 90%
  alerts are the only brake.
- The Railway limit covers Railway spend only. The database (billed by
  PlanetScale or on the Cloudflare invoice, an open G3 decision in
  [A1.7](./approved-program.md#a17-open-decision-g3)), Cloudflare Workers and
  Depot are billed elsewhere, so they stay out of the 2× projection. Of these,
  G7 asks for an alert on the database only (step 4).

## The $40 figure is unevidenced

Issue #3035 says the Pro plan's compute limit was $40 on 2026-09-28. Nothing in
the repository evidences that figure, and whether it was a hard limit, a compute
cap or an email alert is unknown. Do not size anything from it. Read the current
setting from the dashboard into `spend_limit_before_usd` instead.

The "$40" in [plan §13](./zero-loss-plan.md#13-effort-sequencing-and-cost) is a
different number: Neon Scale at 0.25 CU, which Amendment A1 supersedes.

## Step 1: the current Railway run rate

The founder reads these from the Railway workspace settings (Usage, and Usage
Limits) and from the billing history. The menu names come from the issue and
are UNVERIFIED.

| Input                                     | Value |
| ----------------------------------------- | ----- |
| Hard limit set? Its value (whole USD)     |       |
| Custom email alert amount (whole USD)     |       |
| This month's estimated spend              |       |
| Actual invoice, each of the last 3 months |       |
| Date read                                 |       |

```text
current_run_rate_usd = max(this month's estimate, each of the last 3 actuals)
```

Read the workspace total, not a sum of known services. The Railway config-drift
check (`scripts/railway-config-drift.mjs`) names only four production services
(`gogocash-api`, `gogocash-admin`, `@gogocash/mobile` and `mongo-backup`); the
workspace also runs production MongoDB and the whole preview environment, and
the hard limit covers all of it.

Whether the hard limit counts the plan's subscription fee or usage only is
UNVERIFIED. Record which one the dashboard says.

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

## Step 3: the projection, the hard limit and the alerts

```text
projected_monthly_usd = ceil(current_run_rate_usd + Σ monthly_s)
spend_limit_usd       ≥ 2 × projected_monthly_usd
alert at 75%          = 0.75 × spend_limit_usd
alert at 90%          = 0.90 × spend_limit_usd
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

- **Where:** the console that bills the database, Cloudflare or PlanetScale,
  which the G3 route decision fixes (A1.7). Record it as `database_alert_on`.
- **When:** no PlanetScale database exists before G3. Until it does, record
  `pending-g3` in both `database_alert_on` and `database_alert_usd`, and record
  a new G7 entry once the alert is set. A G7 `PASS` with `pending-g3` covers the
  Railway hard limit and its alerts only; the plan's G7 database alert stays
  open until that later entry records it.

```text
database_alert_usd = sku_monthly_usd + extras_budget_usd
```

- `sku_monthly_usd`: the
  [A1.5](./approved-program.md#a15-revised-cost-rows-monthly-list-prices-2026-10-02-replace-with-p0-invoices)
  list prices read on 2026-10-02, not invoiced: production PS-20 HA $71 (range
  $47–119), preview PS-5 HA $15 (single node $5). Replace them with the first
  invoice.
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

## Filling the ledger entry

| Ledger field             | From                                                |
| ------------------------ | --------------------------------------------------- |
| `spend_limit_before_usd` | Step 1, the hard limit before the change, or `none` |
| `spend_limit_usd`        | Step 3, the hard limit after the change             |
| `projected_monthly_usd`  | Step 3                                              |
| `alert_thresholds_pct`   | Step 3, for example `[75, 90]`                      |
| `database_alert_usd`     | Step 4, or `pending-g3`                             |
| `database_alert_on`      | Step 4, `planetscale`, `cloudflare` or `pending-g3` |
| `runner_region`          | Step 5                                              |

`node scripts/check-migration-ledger.mjs` rejects a G7 entry whose fields are
missing or out of shape, whose database alert fields are not both `pending-g3`
or both set, or whose `result` is not exactly `PASS`, `FAIL` or `ABORTED`. It
also rejects a G7 `PASS` whose hard limit is below twice the projection or
whose alerts lack 75% or 90%. A `FAIL` or `ABORTED` entry may record what fell
short. Copy the template to `ledger/entries/`, fill it, and
sign it as the [ledger README](./ledger/README.md) describes.

## Not covered here

- The optional CI guard that would refuse a Railway config for any of the four
  services until a G7 entry exists is not built. It could only count a signed
  entry, and the ledger has no registered key yet (`PENDING-FOUNDER`).
- The config-drift check covers four production services today. Each new
  service needs its contract added there when its issue creates it.
