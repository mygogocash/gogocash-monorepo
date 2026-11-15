# Neon timing spike (#6340, S0.2b)

Statement, transaction and connection timing from a Railway preview service to
the Neon `preview` branch, on the pooled and the direct endpoint. Not part of
the product; nothing in `apps/` or `packages/` imports it.

- `timing.mjs`: reads `NEON_POOLED_URL` and `NEON_DIRECT_URL`, prints labels
  and numbers only (an error as its code only). Per endpoint: the wake-up,
  1,000 `SELECT 1`, 200 ten-statement transactions on a table made for the run
  and dropped after it, 50 new connections, and a verdict against the Plan's
  pass lines (single p50 at most 5 ms and p95 at most 20 ms, transaction p95
  at most 500 ms).
- `timing.test.mjs`: `node --test timing.test.mjs` (no database).
- `Dockerfile`, `railway.json`: run once, never restart.

## The one run (the gate machine, on Fronk's go)

0. Leave the `preview` branch idle for at least 5 minutes first, so the first
   connect is a real wake-up; the `compute_uptime_s` printed beside `wake_up`
   shows whether it was one.
1. In a scratch folder, link the Railway project to the `preview` environment
   and create the empty service `neon-timing-tmp` there. Check that it exists in
   `preview` and not in `production`.
2. Set the two variables from the secret files through stdin, never on the
   command line:
   `railway variable set NEON_POOLED_URL --stdin --skip-deploys -s neon-timing-tmp -e preview < <file>`
   and the same for `NEON_DIRECT_URL`.
3. Check that the service's restart policy reads Never in its settings
   (Railway's config-as-code file may be ignored on new services), then deploy
   this folder: `railway up spikes/neon-timing --path-as-root -s neon-timing-tmp -e preview --detach`.
4. Read the output from the logs, save it outside the repo, then delete the
   service (`railway service delete -s neon-timing-tmp -e preview -y`) and check
   it and its variables are gone.
5. Record the numbers and the verdict in `docs/migration/stage-0-evidence.md`.
