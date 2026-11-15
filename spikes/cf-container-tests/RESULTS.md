# Results

**Run in progress.** Deployed on 15 Nov 2026; the three results are filled
from the saved `/results` output after the 72-hour window, with their dates,
and the same numbers go in the S0.20 section of
`docs/migration/stage-0-evidence.md`.

## The run

| What | Value |
| --- | --- |
| Deployed from | `main` at `5ebf432420` (the spike as merged in `b44245ae36a`, unchanged since), wrangler 4.158.0, by the Mac Studio session on the go recorded on #6354 |
| Deploy | 2026-11-15 02:16:49Z to 02:17:20Z (09:16 to 09:17 Bangkok time) |
| Worker | `cf-container-tests-s0-20`, version `798d3022-d0e1-4ef9-854c-defeaf17313e` |
| Results URL | <https://cf-container-tests-s0-20.myinternal.workers.dev/results> (read-only, rate limited) |
| Container application | `cf-container-tests-s0-20-probecontainer`, id `a03d1c01-f442-41ef-8b4e-20e238344a54`, `scheduling_policy: "default"`, `instance_type: "basic"`, `max_instances: 1`, constraints `regions: ["APAC"]` (Cloudflare added `tiers: [1, 2]`) |
| Image | `cf-container-tests-s0-20-probecontainer:798d3022`, `sha256:16bc882b0bd002d7de8fb39653472c2c3638ea9e8422f9951e1a428fd2f8d992` |
| Probe | `scripts/migration/neon-tcp-probe.mjs`, sha256 `a8794f4acd67ccc7218f404021ef01e598ddabae97bf4ed83823a698d5064204` (the S0.2a file) |
| Targets | the pooled and direct hosts of the Neon `preview` branch on #6339, port 5432, host names only |
| `END_AT` | `2026-11-18T06:16:49.846Z` (deploy + 76 hours): after it, beats stop the container |
| Token | expires `2026-11-20T16:59:00Z` (recorded on #6354) |

### First beats (15 Nov 2026)

- The cron first ran at **02:27Z**, ten minutes after the deploy (Cloudflare
  allows up to 15 minutes for a new trigger). That beat started the container
  (`started_now: 1`, process start `02:27:25.933Z`, boot `5319cf420ef428d2`)
  and was answered in 25 s, a cold start. The 02:28Z beat found the same boot:
  2 of 2 minutes answered, no restart, at `/results` read at 02:29:06Z.
- **Placement: `nrt07` (Tokyo), region `APAC`, country `JP`**, both in the
  container's own variables and in `wrangler containers instances` (instance
  `name: "s0-20"`, `state: "running"`, `location: "nrt07"`). The `APAC`
  constraint held; the `apac-se` hint on the Durable Object did not bring the
  container to Southeast Asia.
- **Boot probe, 02:27:26Z, from `nrt07`:** pooled p50 82.683 ms, p95 91.060 ms,
  max 94.152 ms; direct p50 81.824 ms, p95 91.672 ms, max 97.714 ms; 280
  samples and 0 failures each, IPv4. That is Tokyo to Singapore, about 23 times
  the 3.5 to 3.7 ms Railway measured in S0.2a.
- Memory the process sees on `basic`: 1,272,692,736 bytes (1.19 GiB) in total.

### Checkpoints

The window is the first whole hour after the first beat, 72 hours:
`FROM=2026-11-15T03:00:00Z`, `TO=2026-11-18T02:59:00Z` (4,320 minutes).

| When (UTC) | Bangkok time | Command (save the output outside the repo) |
| --- | --- | --- |
| 2026-11-16 03:00 | 16 Nov 10:00 | `curl -s "https://cf-container-tests-s0-20.myinternal.workers.dev/results?from=2026-11-15T03:00:00Z&to=2026-11-18T02:59:00Z" > <session>/s0-20-24h.json` |
| 2026-11-17 03:00 | 17 Nov 10:00 | the same, to `s0-20-48h.json` |
| 2026-11-18 03:00 (or later, before 06:16) | 18 Nov 10:00 | the same, to `s0-20-results.json`; also `/results/beats`, `/results/probes`, and `npx wrangler containers instances a03d1c01-f442-41ef-8b4e-20e238344a54 --json` |

`END_AT` stops the container at 2026-11-18 06:16:49Z. The rows stay readable
until the Worker is deleted.

### Delete (after the final read, before the token expires on 2026-11-20 16:59Z)

From `spikes/cf-container-tests`, with `CLOUDFLARE_ACCOUNT_ID` and the token
from its owner-only file in the environment of each command only:

```sh
grep '"name": "cf-container-tests-s0-20"' wrangler.jsonc     # the Worker that `wrangler delete` targets
npx wrangler containers delete a03d1c01-f442-41ef-8b4e-20e238344a54
npx wrangler delete --force
npx wrangler containers images delete cf-container-tests-s0-20-probecontainer:798d3022
npx wrangler containers list; npx wrangler containers images list   # neither shows this test
curl -s -o /dev/null -w '%{http_code}\n' https://cf-container-tests-s0-20.myinternal.workers.dev/results   # no longer 200
```

Then Fronk deletes the token `cf-container-tests-6354 (delete after)` (My
Profile > API Tokens) and the deletion and revocation are recorded on #6354.

### What differed from README.md

- **Placement:** Tokyo, not Southeast Asia (above). The README expected the
  `apac-se` hint to steer the container's start without a guarantee; it did not.
- **The deprecated `default` policy** created the application with no warning.
  Cloudflare added `tiers: [1, 2]` to the constraints on its own.
- **workers.dev:** the account already has a subdomain (`myinternal`); no
  registration prompt.
- **Registry login:** `wrangler deploy` ran `docker login` for
  `registry.cloudflare.com` with short-lived credentials (15 minutes); they were
  removed with `docker logout registry.cloudflare.com` after the push, and
  colima was stopped.
- **Instance time:** `containers instances` dates the instance at the deploy
  (`2026-11-15T02:17:19Z`); the process started at the first beat (02:27:25Z).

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
