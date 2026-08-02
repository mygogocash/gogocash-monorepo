# Withdraw-method identity index rollout

The API treats `(user_id, account_no)` as the existing payout-method identity.
The schema declares that unique compound index, but `autoIndex` is disabled so
an API deploy can never race an unaudited production index build.

## 1. Prove the index contract locally

Run the real-Mongo concurrency test against a disposable database:

```bash
MONGO_TEST_URI='mongodb://127.0.0.1:27017/gogocash-index-test' \
  npm run test -w gogocash-api -- \
  --testPathPatterns=withdraw-method-index.mongo.integration.spec.ts \
  --runInBand
```

The test builds the index through the migration code, performs two concurrent
inserts for the same member/account identity, and requires exactly one success
and one Mongo `11000` rejection.

## 2. Audit the target without writes

Use an explicit database in `MONGO_URI`; dry-run is the default:

```bash
MONGO_URI='<redacted-uri-with-explicit-database>' \
  npm run migrate:withdraw-method-identity-index -w gogocash-api
```

Save the value-free JSON report in the change record. Account numbers are
masked. If `conflicts` is non-empty, stop: the command never chooses a winner,
changes a payout method, or deletes data. Product/finance must review each
duplicate before another dry run.

## 3. Apply in a change window

Copy the exact redacted `target` string from the reviewed dry run:

```bash
MONGO_URI='<same-redacted-uri-with-explicit-database>' \
  npm run migrate:withdraw-method-identity-index -w gogocash-api -- \
  --apply \
  --confirm-audit-reviewed \
  --confirm-target='<exact-hosts/database-from-dry-run>'
```

Apply fails closed if duplicates remain, the named index has different options,
or the created index cannot be re-read with the exact unique contract.

## 4. Acceptance and rollback

- Record the dry-run and apply timestamps, target, index name, action, and
  `ready: true`; never record the URI or account numbers.
- Create the same payout method twice through the API and require the second
  response to be HTTP 409 with `WITHDRAW_METHOD_DUPLICATE`.
- Exercise two concurrent creates and require one success plus one identical
  sanitized 409.
- Roll back application code independently if needed. Do not drop the unique
  index during an incident unless finance has approved re-opening duplicate
  writes and a separate change plan names the exact target.
