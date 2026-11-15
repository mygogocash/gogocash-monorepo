# Neon restart test

Stage 0 of the Neon move (S0.3, #6342, plan on #2137). Neon runs one primary compute with no hot standby, and a restart drops every open connection. This test forces 50 compute restarts while a loop writes ledger-shaped transactions with unique keys, and counts what happens to the writes in flight. Results are in [RESULTS.md](RESULTS.md) and in `docs/migration/stage-0-evidence.md`.

This folder is not part of the product. It has its own `package.json` and lockfile (`pg` 8.23.1, pinned exactly; the same resolved tree as `spikes/neon-timing`), sits outside the root workspaces, and nothing under `apps/` or `packages/` imports it. Knip does not read it: the root workspace's `project` is `scripts/**` only, so no `knip.json` change is needed (knip reports a `spikes/**` ignore entry as "Remove from ignore").

It runs only against the throwaway project `gogocash-spike` (`summer-wildflower-08153938`), with a key scoped to that project, and holds synthetic data only. Delete the project and the key when #6342 and #6343 are both done.

## Files

- `writer.mjs`: the write loop. Each transaction inserts one row under a fresh unique key into `restart_ledger` and raises the run's row in `restart_totals` (a row count and a sum of amounts), both or neither. A key counts as acknowledged only after `COMMIT` returns. On any error it throws the connection away, reconnects with a bounded backoff (50 ms doubling to 1 s) and retries the **same** key. It writes `out/<label>-acked.txt` (the acknowledged keys, in order) and `out/<label>-writer.json` (counts, every outage, reconnect times, commit gaps).
- `restarter.mjs`: calls Neon's restart API 50 times at random points 20 to 60 seconds apart. Before each call it waits until the compute is `active` with no `pending_state` and no operation in the project is unfinished. Only a 200 counts toward the 50; every response code is recorded. It writes `out/<label>-restarter.json`.
- `checker.mjs`: after a run, compares the acknowledged keys with the table and prints one line per pass line (below).
- `common.mjs`: the project guard, the statistics, error labels.
- `run.sh`: one run, end to end.
- `restart-test.test.mjs`: `npm test`. No database and no network: an in-memory ledger with the same rules as the tables, and a fake Neon API.

`out/` is ignored by the root `.gitignore`.

## A retried write is applied once

The money-write rule (`.claude/skills/gogocash-money-write/SKILL.md`, section 5): a retried write must be safe to repeat. Here that is the unique key. When the connection drops while `COMMIT` is in flight, the writer cannot know whether it landed. The retry runs `INSERT ... ON CONFLICT (key) DO NOTHING RETURNING seq` and raises the total only when a row came back. If the earlier `COMMIT` landed, the retry finds the row, changes nothing and commits an empty transaction; if it did not, the retry inserts the row. Either way the key is applied once, and the writer counts which of the two it was (`unknown_commit.had_applied` and `had_not_applied`).

## Pass lines (the Plan on #6342)

The checker prints each as `pass` or `fail`:

| Line             | Passes when                                                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `restarts`       | The API accepted 50 restarts, the first after the writer started and the last before it stopped.                                                         |
| `exercised`      | The writer acknowledged at least one key and saw at least one outage per accepted restart, so an empty run or one the restarts did not reach fails.      |
| `duplicates`     | No key is in the table twice, the `UNIQUE (key)` constraint is there, and no key was acknowledged twice.                                                 |
| `missing`        | Every acknowledged key is in the table.                                                                                                                  |
| `total`          | The running total's row count equals the number of rows, and its sum equals the sum of the amounts (a retry that raised the total twice fails this).     |
| `same_key_retry` | The acknowledged keys are `<run>:0` to `<run>:<n-1>`, in that order, and the writer never gave up on a key: no failed key was skipped.                   |
| `reconnect_p95`  | Reconnect p95 is under 10 seconds (proposed), and so is the p95 of the write pause per restart. The maxima are printed. A measure with no samples fails. |

Two measures of the interruption:

- **Reconnect**: per outage, from the first error to the next successful commit (of the same key).
- **Write pause per restart**: for each accepted restart, the longest gap between two commits that starts from 1 s before to 20 s after the restart call. It catches a pause where the driver saw no error at all (a pooler holding the transaction). Gaps under 200 ms are not kept and count as 0.

## Neon API this relies on (read 15 Nov 2026)

- [Restart compute endpoint](https://neon.com/docs/reference/api/endpoints/restart-project-endpoint): `POST /projects/{project_id}/endpoints/{endpoint_id}/restart`, server `https://console.neon.tech/api/v2`, no request body, bearer key. "Restarts the specified compute endpoint by immediately suspending it and then starting it again." The documented responses are 200 ("Restarted endpoint", a body with `endpoint` and `operations`) and a general error with `code` and `message`.
- The same page on retries: "The following HTTP methods are considered non-idempotent: `POST`, `PATCH`, `DELETE`, and `PUT`. Retrying these methods is generally **not safe**." and "Any request that returns a `503 Service Unavailable` response is always safe to retry. Any request that returns a `423 Locked` response is safe to retry. `423 Locked` indicates that the resource is temporarily locked, for example, due to another operation in progress." So the restarter tries again after 423, 429 and 5xx, and records a call with no answer (status 0) without counting it.
- [Manage computes](https://neon.com/docs/manage/computes): "The Restart compute endpoint API only works on an active compute." and "Restarting a compute interrupts any connections currently using the compute."
- [System operations](https://neon.com/docs/manage/operations): "If you try to start more work while the project is already busy with conflicting operations, the API returns **`423 Locked`**." and "The successful terminal statuses are `finished` and `skipped`; the unsuccessful terminal statuses are `failed`, `error`, and `cancelled`. The remaining statuses are nonterminal."
- The [v2 OpenAPI document](https://neon.com/api_spec/release/v2.json): `EndpointState` is `init`, `active` or `idle` ("`active`: running and accepting connections"), and `pending_state` is the "Target state the compute endpoint is transitioning to. Omitted when no transition is in progress." `GET /projects/{project_id}/endpoints/{endpoint_id}`, `GET /projects/{project_id}/operations?limit=` and `GET /projects/{project_id}/operations/{operation_id}` are the reads the restarter polls.

## Secrets and the guard

- The scripts read `NEON_API_KEY` (restarter), `NEON_DATABASE_URL` (writer, checker), `NEON_PROJECT_ID` and `NEON_ENDPOINT_ID`. Every output line is a label and numbers. An error is printed as a SQLSTATE, a system code or a fixed label, never its message (a driver message can quote a host or a user). No response body is printed.
- Every script refuses the `gogocash` project (`quiet-wind-76450848`) and any malformed project id before it connects or calls the API. The writer and the checker also read `neon.project_id` from the server, which Neon sets on its computes, and refuse a database that belongs to `gogocash` or to a project other than `NEON_PROJECT_ID`, and a Neon host (`*.neon.tech`) that does not report it at all. Only a host that is not Neon's (a local Postgres) may leave it unset. The writer prints which case it met (`server`: `neon_spike` or `not_neon`) on its start line. The restarter checks that the endpoint it is given belongs to that project before the first restart.
- The tests plant a password, a user, a database name, a host and a key, and fail if any of them is printed.

## Run it

```sh
cd spikes/neon-restart-test
npm ci --ignore-scripts
npm test
NEON_PROJECT_ID=summer-wildflower-08153938 NEON_ENDPOINT_ID=ep-broad-frost-a1bjfgbw \
NEON_API_KEY_FILE=<owner-only file> NEON_DATABASE_URL_FILE=<owner-only file with the pooled string> \
./run.sh pooled
```

Then the same with the direct connection string and the label `direct`, never at the same time. `run.sh` reads each secret from its file into the environment of the one process that needs it, starts the writer, starts the restarter 10 seconds later, stops the writer with SIGTERM when the restarter is done (the writer finishes the key in hand first), and runs the checker. A run takes about 35 minutes. On a Mac it holds the machine awake with `caffeinate` while it runs (an idle sleep during the pooled run stalled the writer; see RESULTS.md). `--restarts <n>` after the label makes a short trial; the checker still asks for 50, so a trial fails the `restarts` line.

The tables `restart_ledger` and `restart_totals` stay in the spike database after a run, one `run_id` per run. They go when the project is deleted.
