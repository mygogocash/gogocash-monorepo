# Neon move, Stage 0 evidence

## S0.2a Network round trip from the API to Neon (#6339)

Not run yet. This section is filled by a second PR after the production run (p50, p95 and maximum per host and per container, the date, the region from S0.1 and the verdict).

## S0.9 Transaction inventory (#6347)

- **What:** every place the API opens a database transaction, read from the
  syntax tree of the production files under `apps/api/src`.
- **When:** 15 Nov 2026, at main `e2fde192f`.
- **Repeat:** `npm run audit:transaction-inventory -w gogocash-api`. It rewrites
  [`tx-sites.json`](./tx-sites.json) and [`tx-sites.md`](./tx-sites.md). The
  spec `apps/api/src/audit/transaction-inventory.spec.ts` fails when either
  file is stale.
- **Result:**

  | Kind            | Count | Definition                                                                                                                               |
  | --------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------- |
  | Opening sites   | 54    | A call that opens a transaction itself, outside a wrapper                                                                                |
  | Wrapper sites   | 40    | A call inside one of the 36 wrappers: functions that run their callers' work in a transaction                                            |
  | Wrapper callers | 93    | A call to a wrapper from outside a wrapper                                                                                               |
  | Total sites     | 187   |                                                                                                                                          |
  | Unresolved      | 41    | No model and no raw collection is visible in the transaction's work, nor one step on in the same file; each names where the session goes |

- **How it compares with the first count:** a text search found 72
  `withTransaction(` calls in 45 files. The scan finds the same 72, plus two
  `store.transaction(` calls and one `runInTransaction(` call that the search
  missed: 75 opening calls, 54 outside a wrapper and 21 inside one. The 93
  wrapper callers were in no earlier count; 35 of them call
  `withIntegrityMutation` from nine files.
- **What a cross-review changed (14 Nov 2026):** the first version of the scan
  found 23 wrappers and 78 callers. It missed wrappers that take their
  callers' work as a hook on an input object (`input.beforeWrite(session)`),
  as an arrow on an object property, or as an arrow a method returns. A second
  review found one more: a hook forwarded as a member of a new object
  (`{ afterApply: release.afterApply }`), used when an admin releases a
  quarantined conversion. Those are now found, with their callers, four of
  which are money paths: paying a
  reward row, settling a scheduled reward, an admin wallet adjustment, and
  granting a reward record on withdrawal.
- **What the second cross-review changed (15 Nov 2026):** the column that
  says where the session goes listed plain data (`id`, `quest`, `payload`),
  took every parameter of a callback as the session, and did not read work
  that was not written inline. It now lists real destinations only: a call
  that is given the session, a function passed as the work, `name (work passed
in)` for work the enclosing function received, and `callee (no session)` for
  a call made by work that never uses the session. It reads both arms of a
  conditional hook, a hook given by name on an object, and work handed to a
  fence called at once (`fence(a, b)(work)`) or kept in a variable. The admin
  wallet adjustment now shows six models, and the unresolved count went from
  44 to 41. A returned fence called with inline work is one row, not two. A
  parameter that is a store (named or typed as a model or a repository) is no
  longer taken as a hook.
- **Limits:**
  - The scan follows a session one step, into a method or function of the
    same file. It does not follow it into another file, so the 41 unresolved
    sites name the callee and not its collections.
  - A wrapper is found by its shape, not from a hand-kept list. The hook rule
    (a member of a parameter called with the session) also matches a function
    that is given a port object and calls it with the session; one function,
    `applyBrandLinkageRollout`, is listed as a wrapper for that reason. A
    function that only passes such an object on becomes a wrapper too. A
    parameter named `...Model`, `...Repository` or `...Repo`, or typed
    `Model<...>`, `Collection<...>` or `...Repository`, is left out; a store
    passed under another name and type is not.
  - A wrapper that only passes a hook object on is a wrapper even when none
    of its present callers gives it a hook (`storeConversion`,
    `upsertWithAttributionReceipt`). A caller that passes no work of its own
    is still listed, with `(the wrapper's own work)` as where the session goes.
  - A store is recognised by a name ending in `Model`, or by a database
    method called on a member of `this`. A store reached another way (a field
    named `model` on another object) is not seen, and its site stays
    unresolved.
  - Not found: a wrapper imported as a default import under another name. No
    production file does this today.
  - A fence that is stored in a variable and called later is listed where it
    is made, or where work is handed to it (`(session work)`), not at every
    later call.
  - A public wrapper called on another object is matched through the type
    written for that object in the same file, or by the work passed in taking
    a `session`.
  - Sites carry no line number, so an edit that only moves code does not make
    the list stale. A site inside an arrow on an object property is named by
    the method around it, then the property (`BrandPagesService.writeInfo > enforced`).
  - Scope: production files under `apps/api/src`. The operator scripts in
    `apps/api/scripts` that open a transaction themselves, or implement a
    port's `withTransaction`, are not in this list; #6361 lists the scripts.
  - A hook is recognised when it is called with an argument named `session`,
    which is what every production use does. A hook forwarded through a local
    variable (`const hooks = input; inner(hooks)`) is not followed. In both
    cases the function is still listed as a site; what would be lost is its
    own callers. No production file does either today.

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
  - "Read only" means the script does not write MongoDB and sends no write to an API. It does not mean the script writes nothing: the backup script deletes old archives from object storage, and several scripts write local files.
  - Three scripts that only set up or drop a local test database (`e2e-run-tests.sh`, `e2e-init-mongo-rs.sh`, `mongo-test-replset.mjs`) are marked read only: they are not meant to touch a shared database, though their host can be overridden.
  - A write sent with a method held in a variable (`fetch(url, { method })`), or by `curl -d` with no method named, is not marked. No listed script does either today.
  - A verdict of keep-and-port means something in the repo names the script, not that it is still used.
