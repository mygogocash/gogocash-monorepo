---
name: gogocash-prod-ops-handoff
description: >
  Production reads and guarded production writes on mygogocash/gogocash-monorepo
  that the founder runs. Use when a ticket needs a count, a dry run, an audit or
  an apply against the production database or Railway services, when auto mode
  refuses `railway ssh` into production, or when the founder pastes the output
  of a script you handed over.
---

# Production ops: the agent writes, the founder runs

Agents do not run `railway ssh` against production. Auto mode refuses it, and
getting the same data through another tool would route around the refusal.
Write a script that is safe to run as written, hand over one line, and read the
result from disk.

## Hand-off

- One line: `! bash <absolute path to the script>`.
- Say whether it only reads or also writes, and what exactly it writes.
- Scripts and their output live in a session folder outside the repo.
- The script saves the full output there and prints a short summary first.
  Use `head`, not `tail`: most reports put their summary at the top, and a
  truncated read costs the founder a second run.

## Reads

Use the repo's own scripts first, with `--dry-run` whenever they can write:

```bash
P=9b10473a-2831-4115-a69d-091e41f0511f   # Railway project GoGoCash
railway ssh -p "$P" -s gogocash-api -e production \
  "cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/<script>.ts --dry-run 2>&1 | sed -E 's/[0-9a-f]{24}/<id>/g'" \
  > "$OUT/<label>.txt" 2>&1
```

For a custom query, write a small Node file and send it base64-encoded, so no
quoting breaks:

```bash
B64="$(base64 < query.js | tr -d '\n')"
railway ssh -p "$P" -s gogocash-api -e production \
  "echo $B64 | base64 -d > /tmp/q.js && cd /app && NODE_PATH=/app/node_modules:/app/apps/api/node_modules node /tmp/q.js; rm -f /tmp/q.js" \
  > "$OUT/q.txt" 2>&1
```

Query rules:

- `new MongoClient(process.env.MONGO_URI, { readPreference: 'secondaryPreferred' })`,
  `find` / `aggregate` / `countDocuments` only, `maxTimeMS` on every call.
- Print counts, merchant names, dates and masked shapes
  (`v.replace(/[0-9]/g, '9').replace(/[A-Za-z]/g, 'A')`), never member ids or
  raw values.
- Grep the file for write calls and run `node --check` before handing it over.

Check the premise before trusting a number:

- Take field names from the schema file, not from memory. A wrong field name
  returns a convincing 0.
- In "shared by two or more members" counts, skip rows with no member.
  `String(user_id ?? '')` turns every unattributed row into one more member; on
  27 Oct that produced a wrong "this field is not an order number" call.
- Before reading a repeated value as "not an order number", check whether the
  merchant reports one conversion per order line (`LINE_ITEM_MERCHANT_IDS` in
  `apps/api/src/quest-task-engine/merchant-order-claim.ts`).

Railway service config: MCP `describe-service` lists variable names only.
Never call `list-variables`: it returns values.

## Guarded writes

1. Dry run. The script stops unless the receipt names the production target
   and matches what you expect (`failed=0`, the exact count you saw).
2. Apply with the script's own confirmation flags, for example
   `--apply --confirm-target=<host>/<db>`.
3. Dry run again. The expected end state (`resolve 0`, `totalBlank 0`) is the
   proof.

Test the guard against a real receipt before handing it over: it must pass for
the target it names and stop for any other. Run staging first when the runbook
asks. Preview's database (`mongo-staging.railway.internal:27017/test`) may hold
none of the rows; then the staging run proves only the command path, and you
say so.

## After the founder runs it

- Read the saved files, not the pasted terminal.
- The same output pasted twice is usually a re-paste: a re-run of a guarded
  write would have stopped at step 1.
- Record what ran, when and with what result in the session folder before
  posting anything to tickets (`gogocash-solve-issue`, batch updates).
