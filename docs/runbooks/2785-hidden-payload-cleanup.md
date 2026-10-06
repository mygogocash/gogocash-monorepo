# #2785 hidden payload: forensics, rotation and branch cleanup

The human half of incident #2785. Background, indicators and what the
repository already enforces are in
[incident-2785-build-config-payload.md](../incident-2785-build-config-payload.md).
This runbook is the ordered checklist, with the commands to use at each step.

Nothing here can be done by an agent: every step needs account, org-admin or
production access, and several are irreversible. Record names, timestamps and
metadata in #2785; **never secret values, and never the payload text**.

## Ground rules

- **Do not execute anything from an infected tree.** No `npm ci`, build, lint,
  test, knip, Babel/Metro, editor ESLint server or `git push` through old hooks
  on a branch until the sweep says it is clean. Reading blobs with git is safe;
  running configs is how the payload runs.
- **Do not roll back** any admin deployment built between 2026-09-09 and
  2026-09-22 (Railway production `4bd9c47c`, preview `7f6357f2`).
- Treat every credential on a machine that built or scanned an infected tree
  as exposed from **21 June 2026**.

## 1. Inventory: which branches are infected

Read-only. Needs a clone with current remote refs; the sweep never fetches.

```sh
git fetch --prune origin
npm run security:sweep-hidden-payload                        # full table
npm run security:sweep-hidden-payload -- --infected-only     # only what needs action
npm run security:sweep-hidden-payload -- --json > sweep-2785.json
npm run security:sweep-hidden-payload -- --all-files         # every JS/TS file, slower
```

Output columns: `branch | file | size | state | max line | rules (line)`.

| State | Meaning | Action |
| --- | --- | --- |
| `infected` | a `check-hidden-code` rule fired (e.g. `CONCEALED`, `OVERSIZED CONFIG`, `SIGNATURE`) | clean or delete the branch (step 5) |
| `review` | a known carrier path, no rule fired, but not a known clean size (postcss 72, babel 123, api eslint 1,160 / 1,365) | read the blob as text: `git show origin/<branch>:<path> \| cut -c1-200` |
| `clean` | known path, clean size, no rule | none |
| `absent` | path does not exist on that branch | none |

Exit code: 0 all clean, 1 at least one infected branch, 2 error. The sweep
prints no file content. For the same check on one commit, use
`node scripts/check-hidden-code.mjs --ref <sha>`.

Keep `sweep-2785.json` as the "before" record.

## 2. Forensics (org admin + account owners)

Do this **before** revoking, so the evidence still exists, but do not wait
long: revocation (step 3) is the containment.

1. **GitHub account security logs** for `KunanonJ`, `ladykirsah`, `janPhat`
   around the force-push waves listed in the incident doc
   (2026-09-09 00:34–00:49Z, 2026-09-10 19:23–19:25Z, 2026-09-20
   09:58–10:07Z, 2026-09-21 04:44Z). For each push: source IP, token id,
   OAuth app or GitHub App. Export the log to a file for the ticket.
2. **Org audit log** (`mygogocash`), same windows: `git.push` with
   `forced: true`, protected-branch changes, new deploy keys, PAT creation,
   GitHub App installs or permission changes.
3. **GitHub App installations** with `contents: write` on all repositories.
   Pushes made with an app's user token are attributed to a human.
4. **Machines** that held those credentials before 2026-09-23, including
   `KunanonJ`'s previous computer (in use until 2026-09-23 07:36 +07):
   - running processes: `ps -axo pid,lstart,command | grep "node -e" | grep "global\."`;
     copy the full argv to a file **before** killing (it holds stage 2);
   - shell history and `~/.npm/_logs` around the wave times;
   - egress to the RPC hosts and raw-IPv4 `/boot` requests listed under
     Indicators in the incident doc.
5. **Railway**: network-flow or egress logs for the payload-built admin
   deployments. The answer decides whether admin secrets *must* be rotated
   (step 4) or only *should* be.
6. **EAS**: list builds made between 2026-06-21 and 2026-09-23 and the commit
   each was built from; scan each commit with `check-hidden-code --ref`.
   `apps/app/babel.config.js` runs during the mobile build, so an infected
   commit there means the shipped bundle must be compared with a clean build.

## 3. Revoke and harden accounts

For each of `KunanonJ`, `ladykirsah`, `janPhat`:

- Revoke every PAT (classic and fine-grained), OAuth authorization, GitHub
  App user authorization and web session.
- Enforce 2FA (org setting: require 2FA).
- Rotate `GH_AUTOMATION_PAT` (Depot automation) and `GHCR_TOKEN` (recreate
  with `write:packages` only). Update each consumer, then confirm the old
  token fails.

Branch protection (needs GitHub Team): block force-pushes and deletions on
`main`, `preview`, `production`, with "Do not allow bypassing" on (classic
`enforce_admins`; for a ruleset, no admin role, org admin, team, user or deploy
key in its bypass list). `main` requires pull requests, with no user or team in
the classic pull-request bypass list. `preview` and `production` take no
pull-request rule, because `promote.yml` fast-forwards them directly; restrict
their pushes to the automation identity instead. A push restriction lists who
may push, so name that identity only, never an admin role or org admin.
Required signatures need squash-only merges first.

Verify the settings with the read-only checker. It makes only GET requests,
reads the token from `GH_TOKEN` (never the command line; the token must be able
to read the repository's administration settings), and exits 0 only when the
repository is squash-only and every lane meets the rules above:

```sh
GH_TOKEN="$(gh auth token)" npm run check:branch-protection
```

It prints a JSON report with no secret values: one failure code per gap (for
example `main:force-push-allowed`, `preview:unprotected`,
`production:admins-can-bypass`, `main:pr-not-required`,
`repo:merge-commits-allowed`) and, per lane, the actors allowed to push. Exit
1 means a rule is missing; exit 2 means GitHub could not be read.

Then confirm that the DevSecOps `provenance` job passes on the next lane push
(record its run id), and that a test force-push to a throwaway protected branch
(not a lane) is refused. To run the provenance check locally, give it an event;
without one it prints "nothing to check" and exits 0:

```sh
PROVENANCE_EVENT=workflow_dispatch GITHUB_REPOSITORY=mygogocash/gogocash-monorepo \
  GH_TOKEN="$(gh auth token)" npm run check:provenance
```

## 4. Rotate application secrets

Order by exposure. For each: create the new value in the secret store
(Railway / Depot / EAS / provider console), redeploy the consumers, confirm
the service is healthy, then revoke the old value at the provider. Record
name, where it is stored, who rotated it and when. Never values.

| Priority | Name | Consumers to update | Verify |
| --- | --- | --- | --- |
| 1 | `PRIVATE_KEY_WITHDRAW` | API (withdraw signer) | move funds to a new wallet first if the key may be exposed; test a small withdrawal on the new key |
| 2 | `MONGO_URI` | API, worker, admin tooling | new DB user, old user dropped, services healthy |
| 3 | `JWT_SECRET`, `JWT_ADMIN_SECRET` | API | all sessions re-issued (users sign in again) |
| 4 | `STRIPE_SECRET_KEY` | API | roll the key in Stripe; webhook still verifies |
| 5 | `NEXTAUTH_SECRET` | admin | staff sign in again |
| then | `INVOLVE_SECRET`, `INVOLVE_AI_API_KEY`, `OPTIMISE_API_KEY`, `CROSSMINT_SECRET`, `RESEND_API_KEY`, `CUSTOMERIO_TRACK_API_KEY`, `CUSTOMERIO_APP_API_KEY`, `CUSTOMERIO_WEBHOOK_SECRET`, `TELEGRAM_BOT_TOKEN`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` | per service | provider dashboard shows the old key unused |
| then | everything in the CI secret store and on the machines from step 2 (`.env*`, Railway / Expo / Depot CLI tokens, npm tokens, AI-tool keys) | | |

After rotation, watch provider usage for the old keys for at least a week.

## 5. Clean the branches

Only after step 3, or the injector can re-infect them.

The founder-facing inventory of every remote branch (infected or clean, sizes,
last commit, merge state, open PRs, recommended action) is
[2785-branch-cleanup-plan.md](../security/2785-branch-cleanup-plan.md).
Approve that plan before any delete or restore. The plan is read-only; it
does not close #2785.

1. From the sweep, decide per infected branch: **delete** (stale, merged or
   abandoned) or **restore** (still needed).
2. Delete a stale branch (irreversible for anyone without a local copy; keep
   `sweep-2785.json` and note the tip sha in #2785 first):

   ```sh
   git push origin --delete <branch>
   ```

3. Restore a needed branch without running anything from it: check it out in
   a throwaway worktree with hooks and scripts disabled, copy the clean config
   from `main`, commit, push through a pull request.

   ```sh
   git worktree add --detach ../clean-<branch> origin/<branch>
   git -C ../clean-<branch> checkout origin/main -- apps/admin/postcss.config.js apps/app/babel.config.js
   node scripts/check-hidden-code.mjs --dir ../clean-<branch>
   ```

   Remove `apps/api/eslint.config.mjs` / `apps/cms/eslint.config.mjs` too if
   the sweep lists them and `main` no longer has them.
4. Repeat for the other `mygogocash` repositories (public ones first) and
   `gospark`, using `check-hidden-code --each-ref` in each clone.
5. Verify: re-run step 1. The target is `0 infected`, and the result goes in
   #2785 as the "after" record.

## 6. Keep watching

- `npm run security:sweep-hidden-payload -- --infected-only` weekly until the
  vector is identified; any new infected tip means the injector is still live.
- Alert on any commit on `main` whose committer is not
  `GitHub <noreply@github.com>` or whose signature does not verify
  (`check-commit-provenance.mjs` already fails such lane pushes).
