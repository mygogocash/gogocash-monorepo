# Squawk, the Postgres migration linter

`scripts/lint-postgres-migrations.mjs` runs [Squawk](https://squawkhq.com) on the
SQL files the migration runner applies
(`apps/api/src/data-access/postgres/migrations`). It was added by #6408 Part 4.

## Run it

- `npm run lint:postgres-migrations` checks every migration.
  `npm run lint:postgres-migrations -- <file.sql>...` checks the files named.
- The first run installs this folder from its lockfile:
  `npx --yes npm@<root packageManager> ci --include=dev --include=optional --ignore-scripts --no-audit --no-fund`.
- `npm run test:postgres-migration-lint` runs the linter's tests.

## Where it runs

- CI's `migrations · Squawk` job (`migration-lint` in
  `.depot/workflows/ci.yml`) runs the check and the linter's tests when a
  change touches a migration, this folder, the script, its tests or its
  fixtures: the `migrations` area in `scripts/ci/areas.json`. The CI gate fails
  when that job fails.
- The pre-push hook runs the same two commands for the same paths.

## Write a migration that passes

- Start the file with `SET LOCAL lock_timeout = '...';` and
  `SET LOCAL statement_timeout = '...';`. `SET LOCAL` ends with the runner's
  transaction. A plain `SET` would stay on the connection after it.
- Do not write `BEGIN` or `COMMIT`: the runner runs each file in one transaction.
- Add a column with a constant default, or with none. A volatile default, such
  as `gen_random_uuid()`, rewrites the table.
- An index on a table that already exists needs `CONCURRENTLY`, which cannot run
  inside a transaction, so the runner cannot apply such a file today.
- An ignore comment must name its rules, on one `--` line:
  `-- squawk-ignore <rule>, <rule> -- why`. The run lists it as written, and
  those names are every rule Squawk ignores for it. Refused:
  `squawk-ignore-file` with no rule (Squawk then ignores every rule in the
  file), a bare `squawk-ignore`, `squawk-disable-assume-in-transaction`, and a
  named ignore in any other form, such as a block comment: there Squawk reads
  the rule list on past the line end, so a listing of one line could miss a
  rule.
- Name `require-lock-timeout` and `require-statement-timeout`, never
  `require-timeout-settings`. That name is an alias: Squawk ignores both rules
  for it, and a listing of the alias would show neither, so it is refused. So
  is `prefer-timestamptz`, a second spelling: write `prefer-timestamp-tz`, the
  name Squawk prints.
- The script finds these words anywhere in the file, strings and quoted names
  included, not only in comments. So it can refuse a word inside a string
  literal, or in a comment that only mentions it: reword the text.

## Why this folder is separate

`apps/api/Dockerfile` installs the root lockfile with dev dependencies and copies
the whole `node_modules` into the runtime image, so a root devDependency would
ship the Squawk binary in the api image. This folder is outside the npm
workspaces, and no Dockerfile copies it. `scripts/dependency-hygiene.test.mjs`
checks both.

That test reads each `COPY` and `ADD` of a Dockerfile built from the
repository root as Docker's parser does, but only in its plain forms, so it can
raise a false alarm. It refuses an `# escape=` directive, and any `COPY` or
`ADD` with a character outside plain ASCII (a no-break space, say). It reads
the flags from the left: one with a quote or a backslash is refused, and at a
`--from=<name>` it stops, because that copy takes nothing from the build
context. In a copy from the context, a source must be a plain path or a `*` or
`?` pattern: one with a variable, a quote or a backslash is refused. A
`<Dockerfile>.dockerignore` next to such a Dockerfile must keep
`**/node_modules` out, as the root `.dockerignore` does: Docker reads it
instead of the root file.

## How the binary is verified

Each platform's binary ships inside its own npm tarball (`@squawk-cli/<platform>`),
which `squawk-cli` picks through `optionalDependencies`. No package declares an
install script, and nothing is downloaded at install. `npm ci` checks every
tarball against the sha512 `integrity` in `package-lock.json`.

## Bump the version

1. Pick a release older than seven days. `.npmrc` (`min-release-age=7`) refuses
   a newer one.
2. Read the new `squawk-cli` tarball: its `package.json` (no `scripts`) and
   `js/`, the `bin` shim.
3. Change `package.json`, then regenerate the lockfile here with
   `npx -y npm@12.0.1 install --package-lock-only`. Check each entry with
   `npm view <package>@<version> dist.integrity dist.tarball`.
4. Run `npx -y npm@12.0.1 audit signatures --include-attestations` here.
5. Read Squawk's aliases again, at the new tag. An alias is a name Squawk
   accepts in an ignore that is not the name it prints for what it then
   ignores. In `crates/squawk_linter/src/lib.rs` that is each arm of
   `Rule::expands_to` (a name that stands for other rules), and each name in
   `TryFrom<&str> for Rule` that `Display` prints differently (a second
   spelling). Put them all in `RULE_ALIASES` in
   `scripts/lint-postgres-migrations.mjs`, and check in `find_ignores`
   (`crates/squawk_linter/src/ignore.rs`) that nothing else adds a rule to an
   ignore. Then move `ALIASES_READ_AT` to the new version: the script stops on
   a pin it did not read the aliases at.
6. Move the version in `scripts/dependency-hygiene.test.mjs` and in the
   linter's tests. Run both test files, and
   `npm run lint:postgres-migrations -- --no-baseline` to compare the findings
   with `baseline.json`.
