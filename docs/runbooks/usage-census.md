# Usage census of the production database (#6539)

Read this before you run `scripts/ops/usage-census.mjs`, or when a ticket asks
which collections and modules production uses (the re-plan on #6529).

## What it prints

- One markdown table and one JSON block, counts only. For each collection: the
  estimated document count, the documents created in the last 30 and 90 days,
  the day of the newest creation, the day of the last write (only where an
  `updatedAt` index exists) and the module folders of
  `docs/migration/call-sites/` that call the model, or `unmapped`.
- A question no index answers prints `not counted (no index)`. A query that
  outlives its limit prints `not counted (time limit)`.
- No document, id, field value, user or password. Dates are rounded to the day.
  Storage size is not collected.
- Requests per route cannot be had from the database: the API writes no request
  log to MongoDB. The output says so. Those counts come from the Railway HTTP
  logs of `gogocash-api` or from PostHog.

## Who runs it, and how

A person runs it: the gate machine (#6306) or the founder, on the founder's go
for that run. An agent never runs it against production.

Use a connection string of a user that holds only the `read` role on that one
database. This is the second line of defence: the script has no write call, but
it relies on the user being unable to write, and it prints one line at start
saying so. The string goes in `MONGO_URI`, never in an argument. Use the standard
`mongodb://` string that lists the hosts (copy it from the provider's console).
A `mongodb+srv://` string is refused, because its hosts come from DNS and the
script will not look them up before the check. The run refuses to start unless
the target is typed back from your own records:

```bash
read -rs MONGO_URI && export MONGO_URI   # paste the string, press Enter; nothing is echoed
node scripts/ops/usage-census.mjs --confirm-target=<hosts>/<database>
unset MONGO_URI
```

Read the string without echo, into the variable, for this one command (bash or
zsh). Never type it on a command line (`MONGO_URI='...' node ...` lands the
production credential in the shell history and the process list), never put it
in a file in the repo, and never paste it into chat or an issue. The
`--confirm-target` flag holds only hosts and a database name, no credential.

How the target is compared: hosts lower-cased, a trailing dot removed, the
default port 27017 made explicit, and the host list compared as a set (order and
repeats do not matter); the database is compared exactly. A `directConnection`,
`replicaSet` or `authSource` parameter is ignored by the check and does not
change the hosts. A port outside 1 to 65535 is refused, in the string and in the
flag. The check covers the seed
hosts named in the string, not what a replica set reports later.

A refusal never repeats anything taken from the connection string: not the user,
the password, the hosts or the database. It says only which rule failed, so type
the target from your own records.

Add `--dry-run` first to list the collections it would query without counting.
`--max-time-ms=<n>` changes the per-query limit (default 20000).
`--max-total-ms=<n>` changes the total budget (default 900000, 15 minutes): it is
checked between collections, and the output names the collections not reached.
Dates are rounded to the day in UTC. Run it away from the 03:30 ICT re-read.
Paste the output on #6529.

## Why it is safe

It reads with `readPreference=secondaryPreferred`, one collection at a time,
every query with `maxTimeMS`, and a client socket timeout as a backstop. All
database access goes through one small wrapper in the script that exposes five
reads (list collections, estimated count, list indexes, a bounded one-row read,
a bounded hinted count). A test parses the script and checks that the raw
handles appear nowhere else and are used only with those read methods. The real
proof is a test that runs the script as a user with only the `read` role.

## When this tool ends

It is a one-off for the Stage 1 re-plan (#6529). It is retired in the pull request that closes #6529 and is not ported to Postgres. The script inventory lists it as kept because this page names it; that listing ends with the tool.

## Signature Reservation Census (`#6485`)

Before switching MongoDB to read-only during cutover, run `scripts/ops/signature-reservation-census.mjs` with a `read`-role connection string in `MONGO_URI` to report any open on-chain payout signature authorizations (`withdraws` where `method = "on_chain_signature"`):

```bash
read -rs MONGO_URI && export MONGO_URI
node scripts/ops/signature-reservation-census.mjs --confirm-target=<hosts>/<database>
unset MONGO_URI
```

- **What it prints:** A Markdown table and JSON summary containing `everUsed`, `totalReservations`, `openCount` (`status = "pending"` and `authorization_state` in `["issued", "expired_unverified", "executed_unclaimed"]`), `oldestOpenAgeMinutes`, `newestReservationCreatedAt` (UTC date rounded to the day), and grouped counts + `amount_total` sums by `(status, authorization_state, chain)`.
- **Flags & safety:** Supports `--dry-run` (opens zero DB connections) and `--max-time-ms=<n>` (default `20000`). Uses only `aggregate` and `countDocuments` via one `readOnlyDb` wrapper with `maxTimeMS` and `readPreference=secondaryPreferred`; prints zero member/withdrawal IDs, `0x` addresses, per-member amounts, or connection strings.
