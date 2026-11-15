# Timed copy at real size (#6343, S0.4)

Stage 0 of the Neon move (the Plan on #2137, epic #6338). It times a bulk load of synthetic data, at production's size, into an empty Postgres: the load with `COPY`, the index build, and a check of every table. October's budget was 10 minutes for load plus check; the verdict line uses load plus index build plus check. Results are in [RESULTS.md](RESULTS.md).

This folder is not part of the product. It has its own `package.json` and lockfile, sits outside the root workspaces, and nothing under `apps/` or `packages/` imports it. Dependencies, pinned exactly:

- `pg` 8.23.1, the version the other spikes use.
- `pg-copy-streams` 7.0.0, which gives `pg` the `COPY ... FROM STDIN` stream. It has no dependencies of its own.
- `pg-connection-string` 2.14.1, the parser `pg` itself uses. It was already in the lockfile under `pg`; it is declared so the guard can read the host the way `pg` does.

## What the data is

- Inputs: only S0.10's table in [stage-0-evidence.md](../../docs/migration/stage-0-evidence.md) (#6348): per collection the document count, the average BSON size and the index names with their flags. `model.mjs` parses that table when it runs; a test pins it at 193 collections, 1,669,597 documents and 653 indexes.
- No real value. Every value comes from a seeded generator (seed 6343), so two runs write the same bytes.
- Shapes: `usermycashbacks`, `conversions` and `withdraws` get typed columns from their Mongoose schemas (the files are named in `model.mjs`), with the fields that have no column in a `rest` jsonb column. Every other collection is one `doc` jsonb column holding the fields its indexes name. The final schema comes with the Postgres side, so these times are a floor.
- Size: each row's COPY text is as long as the collection's average BSON document, padded with seeded random letters and digits, so a row barely compresses. Where a small collection's fixed fields are already longer than its average, the row is longer; the manifest records the bytes actually written.
- Indexes: each MongoDB index becomes one Postgres index, and `_id_` becomes a unique index on `id`. Unique stays unique; partial or sparse becomes `WHERE <keys> IS NOT NULL`; a TTL index becomes a plain index; the text index becomes a GIN index on `to_tsvector`. The custom-named indexes on the three typed tables are written out from their schemas (partial filters, the case-insensitive `tx_hash`, the GIN on `order_number_keys`). A custom-named index on a jsonb table gets one stand-in key field named after it, because S0.10 records index names, not keys.

## Files

- `model.mjs`: the S0.10 parser, the table and index plan, the row generator, the checksum, and the target guard.
- `generate.mjs`: writes COPY text files (at most 200,000 rows each) and `manifest.json` (rows, bytes and checksum per collection). It connects to nothing.
- `load.mjs`: drops and creates the schema `timed_copy`, creates the 193 tables, loads every file with `COPY`, then builds the 653 indexes. Four connections at once, largest work first. Writes `load-times.json`.
- `check.mjs`: per table, the row count and the checksum computed in Postgres, against the manifest. Then every planned index, by name, table, uniqueness, partial filter and access method. Only when all of that passes, the verdict against 10 minutes. The comparisons are the pure `compareTables`, `compareIndexes` and `verdict` in `model.mjs`, and they are unit-tested.
- `timed-copy.test.mjs`: `npm test`, no database.

The checksum of a table is the sum, over its rows, of the first 8 bytes of md5 of the row's COPY text, read as a signed 64-bit integer. The generator sums it as it writes; the checker computes the same sum in SQL from the stored columns.

## Safety

- The scripts read one variable, `NEON_DIRECT_URL`, and print no part of it. Every output line is a label and numbers, and an error is its code only.
- `model.mjs` refuses, before connecting, any target that is not localhost or the direct endpoint of the throwaway project `gogocash-spike` (endpoint `ep-broad-frost-a1bjfgbw`, #6343 comment 6886755666). It checks the host that `pg-connection-string` returns, which is the host `pg` connects to. Among what it refuses:
  - the pooled endpoint;
  - any other Neon endpoint;
  - any URL that names the `gogocash` project (`quiet-wind-76450848`);
  - any `host` or `hostaddr` query parameter, which `pg-connection-string` would let replace the URL's host.
- `load.mjs` drops and recreates only the schema `timed_copy`. The tables stay after the run; the throwaway project is deleted at teardown (#6343).

## Run it

```sh
cd spikes/neon-timed-copy
npm ci --ignore-scripts
npm test
node generate.mjs --out <dir>        # about 1.6 GB in <dir>; outside the repo, or the ignored out/
```

On a throwaway local Postgres (any version from 16; trust sign-in on localhost only, so there is no password):

```sh
initdb -D <tmp>/pgdata -U spike --auth=trust -E UTF8 --locale=C
pg_ctl -D <tmp>/pgdata -l <tmp>/server.log -o "-p <port> -c listen_addresses=localhost -c unix_socket_directories=''" -w start
NEON_DIRECT_URL=postgres://spike@localhost:<port>/postgres node load.mjs --out <dir>
NEON_DIRECT_URL=postgres://spike@localhost:<port>/postgres node check.mjs --out <dir>
pg_ctl -D <tmp>/pgdata -m fast stop
```

On the throwaway Neon project, from the owner-only file, with the variable set inside the one command so it never reaches the shell history or a file in this repo:

```sh
NEON_DIRECT_URL="$(cat <owner-only file>)" caffeinate -dimsu node load.mjs --out <dir>
NEON_DIRECT_URL="$(cat <owner-only file>)" caffeinate -dimsu node check.mjs --out <dir>
```

`caffeinate` keeps a Mac from idle-sleeping mid-run (#6342 lost 32 s to one). Nothing else may run on that compute during the copy. Each step prints the compute's uptime (a restart resets it) and this machine's load averages; `check.mjs` prints every table's rows and checksum.
