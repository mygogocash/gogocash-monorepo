# G3 post-create: founder steps for `gogocash-prod`

Kunanon runs every command here on his own machine. Agents do not connect,
do not create roles or passwords, do not add a Worker wrangler Hyperdrive
binding, and do not sign the ledger.

This runbook is the copy-paste path for
[g3-checklist §4b](./g3-checklist.md#4b-cursor-checks-immediately-after-create)
through [step 6](./g3-checklist.md#6-snapshot-the-roles-and-diff-them-against-the-manifest).
The leak warning in the [G3 checklist](./g3-checklist.md#leak-warning-read-first)
applies to every password and connection string.

Cloudflare Hyperdrive for `gogocash-prod` is created (founder, 6 Oct 2026
~14:15 ICT). It is no longer unfinished. C1–C9 have not been run;
G3/#3024 is postponed. Do not add a Worker wrangler binding before cutover.

## Created cluster (founder, 6 Oct 2026 13:11 ICT)

Recorded from the PlanetScale Console after create. Not yet G3 PASS: C1–C9
have not been run, `roles.sql` has not been applied, G3/#3024 is postponed,
and the four JSON evidence files in checklist step 7 do not exist.

| Fact | Value |
| ---- | ----- |
| Name | `gogocash-prod` |
| Org | `gogocash` |
| Console | `https://app.planetscale.com/gogocash/gogocash-prod` |
| Engine | Postgres **18.6** |
| Region | AWS ap-southeast-1 (Singapore) |
| SKU | PS-5 HA (1 primary + 2 replicas), EBS, x86-64 |
| Billing | $15/mo on the Cloudflare invoice |
| Route | Cloudflare-billed ([A1.7](./approved-program.md#a17-open-decision-g3) / [A1.12](./approved-program.md#amendment-a112)) |
| Status at record | Initializing (13:11 ICT); Hyperdrive created ~14:15 ICT |
| Passwords / SQL roles | Default (`postgres`) admin role password issued ~14:03 ICT for Hyperdrive. Reset it after C1–C9 and `roles.sql`. Manifest roles are not applied. |

## Hyperdrive (founder, 6 Oct 2026 ~14:15 ICT)

Created. Not G3 PASS. No Worker is bound.

| Fact | Value |
| ---- | ----- |
| Config name | `planetscale-gogocash-prod-main-hg1x` |
| Hyperdrive ID | `f05ce9ae15dc48da9c318a000f88beac` |
| Origin branch | `main` |
| Placement | `aws:ap-southeast-1` |
| Origin role today | Default (`postgres`) admin role (password created ~14:03 ICT) |
| Worker wrangler binding | none — do not add one before cutover |

**Follow-up (after `roles.sql`).** Re-point this Hyperdrive config to a
least-privilege app role from the manifest. Then reset the Default
(`postgres`) admin password used at create. Do not leave Hyperdrive on
break-glass. Do not add a wrangler `hyperdrive` binding until cutover.

## 0. Preconditions on your laptop

- [ ] Cluster status is ready (no longer Initializing).
- [ ] You are not in an agent-controlled terminal.
- [ ] `psql --version` works (libpq 16 or later for `sslrootcert=system`).
- [ ] This repository is at the commit you will record in the ledger draft.

```sh
cd /path/to/gogocash-monorepo
git rev-parse HEAD
```

## 1. Short-lived admin password (Console)

UNVERIFIED UI names: read the PlanetScale Connect / Roles page for
`gogocash-prod` and record the labels you actually clicked.

- [ ] Open the Console URL above, signed in as yourself.
- [ ] Create a **new** password for the default `postgres` role (or the
      Console's default admin role if it is named differently). Do not reuse
      a long-lived password. Do not create extra SQL roles.
- [ ] Give it a short TTL if the form offers one (hours, not days). If it
      does not, you will revoke it in step 8 as soon as `roles-diff` finishes.
- [ ] Redirect anything that prints the password or URL into a protected file.
      Never let it hit the screen, chat, a ticket, or git:

```sh
( umask 077; mkdir -p "$HOME/.g3-evidence" ) && chmod 700 "$HOME/.g3-evidence"
( umask 077; set +x; : > "$HOME/.g3-evidence/admin.env" )
chmod 600 "$HOME/.g3-evidence/admin.env"
```

Paste **only** into that file, then close the editor:

```sh
# Preferred: conninfo with no password; psql prompts.
PGCONN='host=<host> port=5432 dbname=<database> user=postgres sslmode=verify-full sslrootcert=system'

# Alternative the helper also accepts: a local DATABASE_URL that already
# includes sslmode=verify-full. Still never echo it.
# DATABASE_URL='postgresql://postgres@<host>:5432/<database>?sslmode=verify-full'
```

If `sslrootcert=system` fails, switch to the CA file PlanetScale documents.
Never weaken `sslmode`.

Load it in this shell only:

```sh
set +x
set -a
# shellcheck disable=SC1090
. "$HOME/.g3-evidence/admin.env"
set +a
```

## 2. C1–C9 in order (read-only helper)

The helper prints PASS/FAIL and the raw value for each check. C3
`roles:diff` is **expected to FAIL** before `roles.sql` (`missing_roles` is
every manifest role). C6/C6b in this command only SELECT whether extensions
are installed; they do not CREATE.

```sh
( umask 077; node scripts/migration/g3-prod-post-create.mjs checks \
  --out "$HOME/.g3-evidence/c1-c9-before.txt" )
```

- [ ] C1 PASS (`18.6…`).
- [ ] C2 PASS (`f|t|t|t|t|t|t`) or record the actual tuple; do not invent an
      allowlist change from C2 alone.
- [ ] C3 PASS meaning **expected FAIL**: exit 1, `missing_roles` populated,
      `allowlisted_roles` includes `postgres` and
      `pg_signal_autovacuum_worker`. Copy `extra_roles` and
      `extra_memberships` into the ledger draft. Those names feed the
      follow-up allowlist PR. Do not add PlanetScale roles by guess.
- [ ] C4–C5, C7–C9 recorded. C6 may FAIL until step 3. C6b is SKIPPED.

## 3. C6 — trusted plan extensions

```sh
( umask 077; node scripts/migration/g3-prod-post-create.mjs c6 \
  --out "$HOME/.g3-evidence/c6.txt" )
```

This is `CREATE EXTENSION IF NOT EXISTS` for pgcrypto, uuid-ossp, citext,
pg_trgm, and unaccent. It does **not** create `pg_stat_statements`.

## 4. Dashboard: `pg_stat_statements` then restart, then C6b

UNVERIFIED: PlanetScale docs require enabling `pg_stat_statements` in the
dashboard and restarting before `CREATE EXTENSION`.

- [ ] Toggle `pg_stat_statements` on for `gogocash-prod`.
- [ ] Wait until the restart finishes.
- [ ] Then:

```sh
( umask 077; node scripts/migration/g3-prod-post-create.mjs c6b \
  --out "$HOME/.g3-evidence/c6b.txt" )
( umask 077; node scripts/migration/g3-prod-post-create.mjs checks --include-c6b \
  --out "$HOME/.g3-evidence/c1-c9-after-c6.txt" )
```

C3 must still be the expected FAIL. C6 and C6b should now PASS.

## 5. Apply `roles.sql` (separate step)

```sh
( umask 077; node scripts/migration/g3-prod-post-create.mjs apply-roles \
  --out "$HOME/.g3-evidence/roles-apply.txt" )
```

Sets no password. Record `git rev-parse HEAD` as the commit you applied.

## 6. Re-run `roles:diff` (must PASS)

```sh
( umask 077; node scripts/migration/g3-prod-post-create.mjs roles-diff \
  --out "$HOME/.g3-evidence/roles-diff.txt" )
```

- [ ] PASS: every manifest role matches and every other role is allowlisted.
- [ ] If FAIL only on extra PlanetScale roles or memberships (`pscale_superuser`
      and its `GRANT … WITH ADMIN OPTION` set, or similar): do **not** drop
      provider roles. File a follow-up allowlist PR that cites this snapshot
      (`packages/db/roles/provider-roles.json`). G3 stays open until that
      diff is clean.
- [ ] Keep the capture files in the private evidence bucket. They are
      value-free enough for the role diff, but they describe production.
      Do not commit them.

## 7. Fill the G3 ledger draft (do not sign)

Copy
[`ledger/templates/g3-create-prod-database.md`](./ledger/templates/g3-create-prod-database.md)
into `docs/migration/ledger/entries/<date>-g3-create-prod-database.md` only
when you are ready to sign. Until then, paste captured values into
[g3-create-prod-database-draft.md](./g3-create-prod-database-draft.md)
(outside `ledger/entries/`, so the checker does not treat it as an entry).

Do not run `ssh-keygen -Y sign`. Fingerprint remains `PENDING-FOUNDER`.
Kunanon merges the later signed PR himself.

G3 `result: PASS` still also needs checklist step 7 JSON (region, version, HA
topology, backup schedule) and the `pscale` sign-out. This runbook does not
complete those.

## 8. Revoke or rotate the temporary password

Hyperdrive still uses the Default (`postgres`) admin password created
~14:03 ICT. Do **not** revoke that origin password until the config is
re-pointed to a least-privilege app role (follow-up after `roles.sql`).

- [ ] In the Console, delete or rotate the **C1–C9** password from step 1
      if it is a different, short-lived password from the Hyperdrive origin
      one. If you used the same password for both, keep it until re-point.
- [ ] If it appeared anywhere except the password manager and
      `$HOME/.g3-evidence/admin.env`, treat it as compromised and rotate
      again (Gate-2).
- [ ] Delete the local env file:

```sh
rm -f "$HOME/.g3-evidence/admin.env"
```

Deleting a file on an SSD is not forensic erasure. The password manager
holds break-glass only if you chose to store a **different**, non-temporary
credential for checklist step 3. This short-lived password must not remain.

## Out of scope

- A Worker wrangler Hyperdrive binding (forbidden before cutover; follow-up
  after `roles.sql` is re-point, not bind).
- Service tokens, branches, IP restrictions (checklist step 8).
- `pscale` JSON evidence (checklist step 7).
- Signing the ledger.
- PlanetScale allowlist edits in this PR.
- Any agent session, MCP server, Railway, Depot, or live mutation by Cursor.
