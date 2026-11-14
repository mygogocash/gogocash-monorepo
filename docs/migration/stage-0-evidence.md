# Stage 0 evidence: the Neon move

One section per Stage 0 item of the Plan on #2137 (epic #6338). Each says what
was measured, how, when, and the command that repeats it. A PR adds only its
own section.

## S0.9 Transaction inventory (#6347)

- **What:** every place the API opens a database transaction, read from the
  syntax tree of the production files under `apps/api/src`.
- **When:** 14 Nov 2026, at main `7655d268a`.
- **Repeat:** `npm run audit:transaction-inventory -w gogocash-api`. It rewrites
  [`tx-sites.json`](./tx-sites.json) and [`tx-sites.md`](./tx-sites.md). The
  spec `apps/api/src/audit/transaction-inventory.spec.ts` fails when either
  file is stale.
- **Result:**

  | Kind | Count | Definition |
  | --- | --- | --- |
  | Opening sites | 58 | A call that opens a transaction itself, outside a wrapper |
  | Wrapper sites | 23 | A call inside one of the 22 wrappers: functions that run their callers' work in a transaction |
  | Wrapper callers | 74 | A call to a wrapper from outside a wrapper |
  | Total sites | 155 | |
  | Unresolved | 54 | No model and no raw collection is visible in the site's own file; each names where the session goes |

- **How it compares with the first count:** a text search found 72
  `withTransaction(` calls in 45 files. The scan finds the same 72, plus two
  `store.transaction(` calls and one `runInTransaction(` call that the search
  missed: 75 opening calls, 58 outside a wrapper and 17 inside one. The 74
  wrapper callers were in no earlier count; 37 of them call
  `withIntegrityMutation` from eleven files.
- **Limits:**
  - The scan does not follow a session into another file, so the 54
    unresolved sites name the callee and not its collections.
  - A wrapper is found by its shape, not from a hand-kept list: it contains an
    opening call, or a call to another wrapper, and it either calls one of its
    own parameters inside that call or hands on a parameter typed as a
    function.
  - A public wrapper called on another object is matched through the type
    written for that object in the same file. A receiver whose type is not
    written in that file is matched only when the call passes work that takes
    a `session`.
  - Sites carry no line number, so an edit that only moves code does not make
    the list stale.
