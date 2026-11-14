# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Not run yet. This section is filled by a second PR after the production run (p50, p95 and maximum per host and per container, the date, the region from S0.1 and the verdict).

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
