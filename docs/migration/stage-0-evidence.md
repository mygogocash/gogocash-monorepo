# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Run once per service on 14 Nov 2026, 16:24 to 16:26 UTC (23:24 to 23:26 Bangkok
time), by the Mac Studio session on Fronk's go ("Go for both (Recommended)"; record:
#6306 comment 6880124060 and #6339). The probe was
`scripts/migration/neon-tcp-probe.mjs` exactly as on main at `ccde095e72c`
(SHA-256 `a8794f4acd67ccc7218f404021ef01e598ddabae97bf4ed83823a698d5064204`), sent into each
container through `railway ssh`, run with Node, and deleted after the run (each
run printed `removed`). It opens TCP connections only: no login, no query, no
credential.

Targets: the pooled and the direct host of the `preview` branch of the Neon
project (AWS `ap-southeast-1`), port 5432; the host names are on #6339. Each target: 300 connections 50 ms apart, the first
20 not counted, so 280 samples. A TCP connect is one round trip, so p50 is the
network round trip.

| Container (Railway service, environment) | Host   | Samples | Failures | p50 ms | p95 ms | Max ms |
| ---------------------------------------- | ------ | ------: | -------: | -----: | -----: | -----: |
| `gogocash-api-preview`, preview          | pooled |     280 |        0 |  3.499 |  4.199 | 12.098 |
| `gogocash-api-preview`, preview          | direct |     280 |        0 |  3.562 |  4.393 | 39.641 |
| `gogocash-api`, production               | pooled |     280 |        0 |  3.662 |  4.309 |  4.837 |
| `gogocash-api`, production               | direct |     280 |        0 |  3.646 |  4.185 |  7.564 |
| `gogocash-worker`, production            | pooled |     280 |        0 |  3.673 |  4.359 |  4.669 |
| `gogocash-worker`, production            | direct |     280 |        0 |  3.697 |  4.283 |  4.609 |

Both names resolved to IPv4. Port 5432 is open from inside the Railway
containers with no further setting (a "Not verified" item of the Plan).

Railway region (S0.1): not recorded in this file yet. S0.1 is Fronk's step; the
numbers above stand without it, because they are measured from where the
containers run.

**Verdict: no region move (D7).** The p50 is 3.5 to 3.7 ms from every container,
under the Plan's 5 ms line, and the p95 is under 4.4 ms. One connect is one
round trip, so a query on an open pooled connection pays about 3.7 ms of network
per round trip from production.

## S0.21 Scripts that talk to MongoDB (#6361)

Scanned on 14 Nov 2026 (main as merged into this branch that day): `npm run audit:script-inventory -w gogocash-api`. The list is [script-inventory.md](script-inventory.md) (every row in `script-inventory.json`).

- **176 scripts reach MongoDB:** 152 in `apps/api/scripts` and 24 at the repo root. The first count, by text search, was 147 and 33.
- **Proposed:** keep and port 167, retire 6, ask 3. Nothing is deleted by this list; the retire and ask rows are Fronk's call.
- **Of the 167 kept, 124 can write and 43 are read only.** A script is marked as writing for any of four reasons: it, or code it loads, calls a database write method; it boots the API (it can then call any service); it sends a write to an HTTP API itself; or it runs a listed script that writes. The mark errs towards "writes"; "read only" is the scan's reading, not a proof.
- **Size of the port: 37 to 71 Parts**, assuming one Part ports 5 to 8 read-only scripts or 2 to 4 that write. The first estimate for Stages 1 to 5 left the scripts out.
- **How the list stays true:** an API spec compares the listed files and their "writes" mark with a fresh scan, and fails when a script proposed for retirement gains a caller. The same check runs from the repo's delivery tests (`scripts/migration/script-inventory-drift.test.mjs`), so a pull request that only adds a root script is checked too. The callers, which come from documents and skills, are not compared byte for byte: a document edit must not turn the API tests red.
- **What two reviews changed:** two reconcile scripts that write conversions and the quest outbox were marked read only, and so was an operator script that clears reservations through the admin API; all are now marked as writing, as is a wrapper that runs a writing script. Imports are read from the syntax tree, so a dynamic import, a side-effect import and the API alias `src/` are followed. A wrapper of any kind that runs a listed script, by file name or by its package script, is listed.
- **Limits:**
  - The scan reads the script, the scripts it loads to any depth, and one step into the API source. A write several steps into the API is seen only when the script boots the API.
  - A script that builds a module name at run time, or runs another script through a variable, is not followed.
  - A write through an HTTP API is seen when the script names the method itself. A script that calls a helper of another file to send it is not marked for that reason.
  - Two scripts that start a test database and drop it (`e2e-run-tests.sh`, `mongo-test-replset.mjs`) are marked read only: they never touch a shared database.
  - A verdict of keep-and-port means something in the repo names the script, not that it is still used.
