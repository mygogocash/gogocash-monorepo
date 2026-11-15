# Results

**Results pending.** The Worker is not deployed: phase 2 needs the scoped
token (README.md). Each section below is filled from the saved `/results`
output, with its date, and the same numbers go in the S0.20 section of
`docs/migration/stage-0-evidence.md`.

Proposed lines for "fits an always-on money job", for the reviewer to accept or
change before the numbers are in:

- Round trip: p50 at most 5 ms to both hosts in every probe run, the line S0.2a
  used for Railway (D7).
- Staying up: no restart and no failed beat in 72 hours. A missed minute with
  no row is a cron miss, not the container, and is reported apart. Railway runs
  the API and the worker as one replica each with sleep off
  (`apps/api/railway.json`, `apps/api/railway.worker.json`), so a restart on
  Cloudflare is a stop of the only copy.
- Memory: the highest memory used last month is at most 80% of the instance's
  memory, because a container is restarted on out-of-memory and has no swap
  (Containers FAQ).

## 1. Round trip from the container to Neon

Window: pending. Container placement: pending (`CLOUDFLARE_LOCATION`, and
`wrangler containers instances`).

| Host | Runs | Errors | Samples | Failures | p50 min ms | p50 median ms | p50 max ms | Worst p95 ms | Max ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pooled | | | | | | | | | |
| direct | | | | | | | | | |

"Errors" are runs where the target did not resolve or the probe failed before
a connect; "Failures" are connects that did not complete. Failed runs (any
error): pending. Locations seen: pending.

## 2. Staying up for 72 hours

Window: pending (the first whole hour after the first beat, 72 hours).

| Minutes expected | Answered | Missed | No row (cron) | Failed (container) | Restarts | Boots |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4,320 | | | | | | |

Each boot (start time, location, first and last minute): pending.

## 3. Memory fit

Waiting for S0.1 (Fronk's Railway reading). The evidence file does not have it
yet.

| Service | Highest memory last month | Share of 1 GiB (`basic`) | Share of 4 GiB (`standard-1`) |
| --- | ---: | ---: | ---: |
| `gogocash-api` | | | |
| `gogocash-worker` | | | |

## Verdict for D8

Pending. One line per test (fits an always-on money job: yes or no, and why),
plus one finding that holds already: the Asia-Pacific restriction exists only
in the deprecated `default` scheduling policy; the `durable_object` policy that
replaces it rejects placement constraints (README.md).

## Clean-up

Pending: the container application, the Worker and the image deleted, the token
revoked, each with its date.
