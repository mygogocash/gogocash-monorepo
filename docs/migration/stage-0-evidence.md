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
  | Opening sites | 59 | A call that opens a transaction itself, outside a wrapper |
  | Wrappers | 16 | A function that opens a transaction for its callers |
  | Wrapper callers | 31 | A call to a wrapper |
  | Total sites | 106 | |
  | Unresolved | 27 | No model and no raw collection is visible in the site's own file; each names where the session goes |

- **How it compares with the first count:** a text search found 72
  `withTransaction(` calls in 45 files. The scan finds the same 72, plus two
  `store.transaction(` calls and one `runInTransaction(` call that the search
  missed, which makes 75 opening calls: 59 outside a wrapper and 16 inside
  one. The 31 wrapper callers were in no earlier count.
- **Limits:** the scan does not follow a session into another file, so the 27
  unresolved sites name the callee and not its collections. A wrapper is found
  by its shape (it opens a transaction and calls one of its own parameters), not
  from a hand-kept list.
