# G0-b runbook: 7-day Mongo auth census

Gate G0-b ([zero-loss plan §2.1](./zero-loss-plan.md#21-gates)) records which
principals authenticate to the production MongoDB service, and from which
application, over 7 days. It is the input for G6 (least-privilege roles) and
part of the proof that no external writer exists. The founder runs it. Issue
#3030.

`scripts/migration/mongo-auth-census.mjs` reduces Railway log lines to
`(user, appName)` pairs as they stream through it. It writes only the user,
auth database, appName, mechanism, success and failure counts, UTC dates and
line totals. IPs, hosts, ports, connection ids, error text and every other field
are dropped on read. Raw log lines are never written to disk.

## Before the first run

1. **Accept the exception, or wait.** Plan
   [§2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces) rules out a
   laptop for production-derived data. The pipeline below streams raw log lines
   through the founder's machine, in memory only, so it needs an explicit
   accepted exception recorded in the ledger entry's `approval_quote`. The
   alternative is to wait for a Railway- or Depot-hosted runner.
2. **Confirm log retention** for the production MongoDB service on the current
   Railway plan. With 7 days or more, all 7 days can be collected at once.
   Otherwise collect each day once it has ended.
3. **Confirm the CLI.** Run `railway --version` (CI pins 5.28.1) and
   `railway logs --help`. The commands below use `--json`, `--since` and
   `--until`, which are listed in the help of CLI 5.62.1.
4. **The private evidence bucket exists** (plan founder item). Its name stays
   in the private risk register, not in git.
5. **Recommended:** ship the API and worker `appName` wiring (#3015 slice 1)
   first. Without it, the API and the worker show up as the same user with an
   appName of `(none)`.

## 1. Resolve the Mongo service name

The docs disagree on the service name (`MongoDB` in the env matrix, `mongodb`
in the recovery runbook), so read it from Railway instead of copying either
spelling. From a checkout linked to the GoGoCash project:

```sh
railway status --environment production --json \
  | jq -r '.environments.edges[].node
      | select(.name == "production")
      | .serviceInstances.edges[].node.serviceName'
```

This prints service names only. Pipe it straight to `jq` and do not save the
raw `railway status` output. Pick the database service itself, not
`mongo-backup` (the backup cron), and confirm in the Railway dashboard that it
runs the `mongo` image. Then set it for the commands below:

```sh
SERVICE='<the exact name printed above>'
```

`railway logs` reads the latest successful deployment by default. Check that
the database service has not redeployed during the window:

```sh
railway deployment list --service "$SERVICE" --environment production
```

If it has, collect the days before the redeploy by passing the earlier
deployment id as the last argument to `railway logs`.

## 2. Collect one UTC day

Run this for each UTC day that has fully ended. Windows must not overlap,
because the merge step sums counts. `umask 077` makes the output files readable
by you only.

```sh
umask 077
set -o pipefail   # zsh and bash: a failed `railway logs` fails the pipeline
DAY='2026-10-05'   # a UTC day that has ended
NEXT="$(date -u -j -v+1d -f %Y-%m-%d "$DAY" +%Y-%m-%d)"   # Linux: date -u -d "$DAY + 1 day" +%F

railway logs --environment production --service "$SERVICE" --json \
    --since "${DAY}T00:00:00Z" --until "${NEXT}T00:00:00Z" \
  | node scripts/migration/mongo-auth-census.mjs > "g0b-${DAY}.pairs.json.tmp" \
  && mv "g0b-${DAY}.pairs.json.tmp" "g0b-${DAY}.pairs.json" \
  || { rm -f "g0b-${DAY}.pairs.json.tmp"; echo "g0b: ${DAY} failed" >&2; }
```

The day's file only appears when both `railway logs` and the reducer succeed,
so a Railway error after partial output never leaves a short day behind.

Rules for this step:

- Never add `tee`, an intermediate file or a `> raw.log` redirect: the raw lines
  must only ever exist in the pipe.
- Railway's own errors (an expired login, an unknown service) stay on the
  terminal. They contain no log lines.
- The reducer prints one value-free tally line to stderr. Exit code 3 means it
  received no lines at all: check the service name, the window and
  `railway whoami`. Exit code 4 means it read lines but either recognised no
  authentication or client-metadata line (usually the wrong service) or found
  such a line it could not attribute (the log format is not the one it reads);
  it writes nothing in both cases. Stop and use the shape check below.
- If `lines.total` is a suspiciously round number (500, 1000, 5000), the CLI may
  have capped the fetch. Split the day into shorter windows (for example four
  6-hour windows), collect each into its own file, and merge them. Whether the
  CLI pages through a long `--since`/`--until` window is UNVERIFIED.
- Zero successful authentications on a day can be genuine: a pooled driver
  connection authenticates once, when it opens. See [Limits](#limits).

**Check the first day before collecting the rest.** Every driver connection,
authenticated or not, logs a `client metadata` line, and the daily backup opens
a new authenticated connection. Stop if the first day exits 4, or if its tally
shows 0 successful authentications or 0 client metadata. The Railway JSON shape
then differs from what the reducer expects. Share only the top-level key names
of a few lines and of their `attr` object. Deeper paths are not safe to share,
because Mongo field names inside a slow query's command can be data:

```sh
railway logs --environment production --service "$SERVICE" --json --lines 20 \
  | jq -c '[(keys_unsorted | sort), ((.attr // {}) | if type == "object" then (keys | sort) else [type] end)]' \
  | sort -u
```

With 7 days of retention, run the same block once per day in a loop:

```sh
set -o pipefail
for DAY in 2026-10-05 2026-10-06 2026-10-07 2026-10-08 2026-10-09 2026-10-10 2026-10-11; do
  NEXT="$(date -u -j -v+1d -f %Y-%m-%d "$DAY" +%Y-%m-%d)"
  railway logs --environment production --service "$SERVICE" --json \
      --since "${DAY}T00:00:00Z" --until "${NEXT}T00:00:00Z" \
    | node scripts/migration/mongo-auth-census.mjs > "g0b-${DAY}.pairs.json.tmp" \
    && mv "g0b-${DAY}.pairs.json.tmp" "g0b-${DAY}.pairs.json" \
    || { rm -f "g0b-${DAY}.pairs.json.tmp"; echo "g0b: ${DAY} failed" >&2; break; }
done
```

### Optional: narrow at the source

`railway logs --filter` searches log text on Railway's side. Fetching only the
four line types the reducer uses keeps slow-query lines, which can hold
customer values, off the laptop entirely:

```sh
--filter '"Successfully authenticated" OR "Authentication failed" OR "client metadata" OR "MongoDB starting"'
```

The filter syntax for quoted phrases joined by `OR` is UNVERIFIED. Adopt it only
after a calibration: run one 1-hour window with and without the filter, and use
the filter only if `authSucceeded`, `authFailed` and `clientMetadata` match
exactly.

## 3. Merge and summarise

After the seventh day:

```sh
node scripts/migration/mongo-auth-census.mjs --merge g0b-2026-10-*.pairs.json > g0b.pairs.json
node scripts/migration/mongo-auth-census.mjs --summary g0b.pairs.json
shasum -a 256 g0b.pairs.json
```

The summary must show `Days covered (UTC): 7`, and its `SHA-256` line must
equal the `shasum` output. `--summary` refuses a file that is not exactly what
`--merge` writes, so the digest always identifies a file this tool produced.

The summary table names database users and applications. Read it locally;
never paste it into an issue, a PR, a chat or the ledger.

## 4. Store the evidence

1. Upload `g0b.pairs.json` to the private evidence bucket, for example under
   the key `g0b/<first day>_<last day>/g0b.pairs.json`.
2. Delete the local copies: `rm g0b-*.pairs.json g0b.pairs.json`. Deleting a
   file on an SSD is not a forensic erasure; the files hold no raw log lines.

## 5. Ledger entry

Copy [ledger/TEMPLATE.md](./ledger/TEMPLATE.md) to
`docs/migration/ledger/entries/<YYYY-MM-DD>-g0b-auth-census.md`, fill it with
the counts from the summary, then open a PR. Approval is the founder merge
as described in the
[ledger README](./ledger/README.md#approval-d5-waived).

```markdown
---
step_id: g0b-auth-census
environment: production
plan_digest: none
operator: founder
approver: founder
approval_quote: "<the approval of the laptop-pipe exception, quoted exactly>"
approved_at: <ISO 8601 UTC timestamp of the approval>
pre_counts: none
post_counts: days=<n> lines=<n> principals=<n> failed_only_users=<n> app_names=<n> pairs=<n> sha256=<64-hex>
run_id: <Railway deployment id of the MongoDB service>
result: <PASS | FAIL>
---

Seven UTC days of production MongoDB logs reduced to user and appName pairs.
The pairs file is in the private evidence bucket under key <evidence key>.
```

`result` is `PASS` when 7 days are covered, at least one principal appears
(the daily backup authenticates, so a week with none means the census read the
wrong stream), and every principal and appName is known or has a follow-up
issue. A shorter window or zero principals is `FAIL`, with the counts in
`post_counts`.

## 6. Follow-ups

Open an issue for every principal or appName that is not a known consumer: the
API, the worker, the backup job, `mongosh`, `mongodump` or `mongoexport`, the
audit scripts that set their own appName (`export-mongo-index-baseline`,
`audit-money-precision`, `audit-referral-cap-overpayment`, and the read-only
audits `audit-cashback-disallowed-offers`, `audit-max-cap-zero-backpay`,
`audit-member-rate-over-partner` and `check-post-release-partner-syncs`), and
the `gogocash-script-<file>` family (#3015 G6 step 2): every other script or
CLI in `apps/api/scripts`, `apps/api/src` or `scripts/` that opens its own
connection announces `gogocash-script-` plus its file's basename without the
extension (any other dot becomes `-`), such as
`gogocash-script-backfill-referral-codes` or
`gogocash-script-missing-orders-cli`. The `apps/api` scripts that boot the
whole `AppModule` (`reconcile-quest-task-events`,
`generate-legacy-reward-evidence`, `reconcile-involve-pending-cohorts`,
`map-gototrack-merchants` and `migrate-gototrack-shopee-offer`) set
`MONGO_APP_NAME` to that same name before loading it, so their `AppModule`
connection announces the script too, not `gogocash-api`, even when run
through `railway ssh`. The one exception: if `MONGO_URI` itself carries an
`appName`, that `AppModule` connection announces the URI's value, exactly as
the API and worker do. A `gogocash-script-*` name that matches no file on
`main` is a follow-up. Identify the row by the evidence key and its
row number rather than pasting the values. A
`(redacted)` label means the client sent a value shaped like a host, an
address, a URI or an email; resolve it with `db.getUsers()` on the server. Also
treat any user that only failed authentication as a follow-up: it is either a
misconfigured consumer or a probe.

## Output

`mongo-auth-census/v1`, one JSON document, with sorted pairs and a fixed key
order:

| Field    | Meaning                                                                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `days`   | Every UTC date seen in the input.                                                                                                                                                                                                                |
| `lines`  | `total` (non-blank lines), `authSucceeded`, `authFailed`, `clientMetadata`, `unattributed` (always 0 in a written file; any other value exits 4), `other` (well-formed lines the census ignores) and `skipped` (malformed lines, never printed). |
| `totals` | `pairs`; `principals` (distinct user and auth database with at least one success); `failedOnlyPrincipals` (users that only failed); `appNames` (distinct, `(none)` included).                                                                    |
| `pairs`  | One row per user, auth database, appName and mechanism: `succeeded`, `failed`, `firstSeen` and `lastSeen` (UTC dates). A missing appName is `(none)`; an unknown mechanism `(other)`.                                                            |

Exit codes: 0 done, 1 an input file is invalid, 2 a usage error, 3 no input
lines, 4 lines that are not a MongoDB log this tool can read in full (nothing
written).

## Limits

- **Long-lived connections.** Drivers authenticate when a pooled connection
  opens. A consumer whose connections were opened before the window and never
  recycled does not appear. A point-in-time list of open connections (users and
  appNames only) would close the gap; it is not part of this tool.
- **Infrequent writers.** A monthly job outside the 7 days does not appear.
- **Shared identities.** Until #3015 slice 1 ships, the API and the worker are
  one user with no appName.
- **Log order.** Lines are assumed to arrive in log order. Connection ids
  restart after a mongod restart, which the reducer detects from the
  `MongoDB starting` line; reversed or interleaved input could join an
  authentication to the wrong appName, though never change its counts.
- **Redaction collapses rows.** Two different redacted labels count as one.
- **Failed-authentication user names are client-supplied.** They are redacted
  only when shaped like a host, an address, a URI or an email; a password typed
  into a user field would still be recorded, in the private bucket only.
- **mongod versions.** The ids and fields are those of mongod 6.0 and later.
  Earlier formats are matched by message text and are best effort.
