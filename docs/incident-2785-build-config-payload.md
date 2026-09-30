# Incident #2785 — obfuscated payload in build configs, force-pushed over the lanes

Status: **contained in code, not remediated.** The repository now refuses and
detects the payload (see [What the repository enforces](#what-the-repository-enforces)).
The credentials that pushed it are still valid until someone with account access
revokes them, and most of the steps in [Human actions](#human-actions-in-order)
cannot be done from the repository.

Confidence labels: **verified** means reproduced from GitHub's API, git objects
or Railway logs. **Likely** means inferred from consistent evidence.
**Unverified** means an open question.

## What happened

- **Carrier (verified).** About 5.4 KB of obfuscated JavaScript was appended
  after 3,089 spaces to the last line of a build config:
  `apps/admin/postcss.config.js` on the lanes, and on stale branches also
  `apps/app/babel.config.js`, `apps/api/eslint.config.mjs` and
  `apps/cms/eslint.config.mjs`. In every diff and review, each file looked
  like an ordinary short config.
- **Mechanism (verified).** GitHub's real, signed merge commit was replaced by
  an unsigned local copy that differs only in that config. The copy was then
  force-pushed over `main`, `preview`, `production` and every other branch,
  one ref every 4–7 s. The forged commits replay the original author,
  committer and dates. The committer timezone is always `+0100`, which no
  contributor uses. That makes the timezone a reliable signature of a forgery,
  but it also means the commit dates say nothing about when the forgery was made.
- **Accounts (verified).** The force-pushes were made with the credentials of
  `KunanonJ` (2026-09-09 00:34–00:49Z, 2026-09-20 09:58–10:07Z), `ladykirsah`
  (2026-09-10 19:25Z, 2026-09-21 04:44Z) and `janPhat` (2026-09-10 19:23Z, on
  `KunanonJ/ai-skills-hub`). The 2026-06-21 force-push wave pushed clean trees.
  The earliest infected push to GitHub is **2026-09-09T00:37:33Z**.
- **Reach (verified).** The 2026-09-09 run walked 13 `mygogocash` repositories in
  alphabetical order, and the 2026-09-20 run also hit `gospark`. Each repository
  gets its own campaign id (`8-146xx`, `8-179xx`). At the time of writing, 14
  repositories carry the payload on a default or lane branch, 4 of them public.
- **Attribution (likely).** A PolinRider-style loader (DPRK-linked, related to
  Contagious Interview). It finds its command server through an Ethereum
  transaction ("NullReceiver" dead drop), downloads stage 2 over plain HTTP and
  runs it twice: in the process that loaded the config, and in a detached
  `node -e` child that is never `unref()`'d. The detached child is why CI's knip
  job hung for 15 minutes. Stage 2 was not retrieved; its capabilities are
  **unverified**.
- **Vector (unverified).** This Mac mini was first set up on 2026-09-23, after
  every wave, and host triage found nothing on it. Two explanations fit: an
  infected developer machine that has not been triaged yet, or a stolen token
  used from attacker infrastructure. The cadence, the per-repo counter and the
  fixed `+0100` offset across three accounts favour the second, but that is not
  proven.

## Where it executed

| Surface | Evidence | Secrets in reach |
| --- | --- | --- |
| Railway `gogocash-admin` production: 3 builds from forged tips, live about 93 h in total | verified (build logs show the modified `postcss.config.js`, then "Compiled successfully") | Build args only (`NEXT_PUBLIC_*`, commit SHA). **Open risk:** stage 2 ran inside `next build` and could have altered `.next` output that then served staff. |
| Railway `gogocash-admin-preview`: 3 builds | verified | Same as production |
| Depot CI `repo-wide · knip`: 7 runs, each cancelled at 15 min | verified | No `secrets.*`; `GITHUB_TOKEN` with `contents: read` |
| Depot `Docker cache` bake of admin on 2 dependabot PRs (2026-09-21) | verified | Public build args |
| GHCR images, EAS builds, API, mobile web | Not built from a forged SHA (GHCR, API, mobile web), or not visible from GitHub (EAS: **unverified**) | — |
| Developer and agent machines | Anything that ran `next dev/build`, knip, ESLint (including an editor's ESLint server), Babel/Metro, or `git push` through the old pre-push hook on an infected branch | That machine's full environment: GitHub, npm, cloud and AI-tool credentials, `.env*` files |

**Rollback hazard (verified).** Railway still offers a rollback to two
payload-built admin deployments: production `4bd9c47c` and preview `7f6357f2`.
Do not roll back or redeploy any admin deployment built between 2026-09-09 and
2026-09-22.

## Indicators

Quoted here for detection. None of these may appear in code: the scanner below
rejects them in any executable file.

- A config line longer than 5,000 characters, or 3,089 spaces followed by code.
- A campaign marker assigned on `global`: `global.o='8-NNNNN'`, `global.i='8-NNNNN'`.
- An Ethereum dead-drop sender substring: `33ff3edaf55a8e03dcbc7cb40d498a49`.
- JSON-RPC to `eth[.]drpc[.]org`, `eth-mainnet[.]public[.]blastapi[.]io` and
  `ethereum-rpc[.]publicnode[.]com1` (misspelt in the payload), followed by
  plain-HTTP `GET /boot` or `/0/boot` to a raw IPv4 address with an `X:` header.
- Processes: `node -e "global.i='8-…';global.r=require;…"`. Its argv holds the
  whole stage 2. Copy the argv to a text file before killing the process.
- Commits: unsigned, committer timezone `+0100`, and a committer date 0–2 s
  after the author date.

## What the repository enforces

Each control is a tripwire, not a lock. A push runs the workflow and scripts it
carries, so a rewrite that also edits these files defeats them. Only branch
protection refuses the push itself.

| Where | Control |
| --- | --- |
| `.githooks/pre-commit` | `check-hidden-code --staged`, before anything else |
| `.githooks/pre-push` | `check-hidden-code` first, unconditionally, before any gate loads a config |
| CI `changes` job | `check-hidden-code` before `npm ci`. Every CI job needs `changes`, so a hit stops CI before the payload can run. |
| DevSecOps (PR and every lane push) | `hidden code` and `provenance` jobs, both required by `Release readiness · DevSecOps`, which promotion requires |
| Admin and app-web Dockerfiles | `check-hidden-code --dir` before `npm ci`, `next build` and `expo export`. Railway builds these from the pushed branch with no CI in between. |

`scripts/check-commit-provenance.mjs` fails a lane push that no merge or
promotion can produce:

- `main` is force-pushed or moved backwards.
- A commit on `main`'s first-parent chain is not GitHub-verified.
- `preview` or `production` points at an unverified commit, or at one that is not on `main`.

Direct unsigned pushes to `main` now fail this check by design. Land changes
through a pull request, or sign your commits.

## Third-party agent tooling

`.claude/settings.json` used to enable the third-party `checklist-design`
plugin, and register its marketplace, for everyone who opened the repository
in Claude Code. The marketplace was a GitHub repository with no commit pin.
The plugin ships a `UserPromptSubmit` hook that runs `node` on every prompt.

The reviewed version (3.2.4) is benign: its hook matches the prompt against a
regular expression and makes no network or process calls. But any upstream
commit would have run on every contributor's machine, with that machine's
credentials, without review.

It was removed on 2026-10-01. If you installed it, also remove it locally
(`claude plugin --help` lists the uninstall and marketplace-remove commands).
Only `claude-plugins-official` plugins stay enabled at repository level. Add a
third-party plugin only pinned to a reviewed commit, and only after reading its
hooks and scripts.

## Detect

```sh
node scripts/check-hidden-code.mjs                 # tracked files (working tree)
node scripts/check-hidden-code.mjs --staged        # what the next commit contains
node scripts/check-hidden-code.mjs --ref <sha>     # any commit, read from the object store
npm run check:hidden-code:branches                 # every origin/* branch tip
node scripts/check-hidden-code.mjs --dir <path>    # any directory, no git needed
```

None of these commands loads or runs what it scans. Before any build, lint or
test on an unfamiliar branch, run the branch sweep. `main`'s history
permanently contains the forged commits `623eb52494` and `f67b798385` (the
latter arrived through the lane-reconcile merge #2788). Never build, test or
bisect a commit from 2026-09-09 to 2026-09-22 without scanning it first.

## Human actions, in order

1. **Revoke, then investigate.** For `KunanonJ`, `ladykirsah` and `janPhat`:
   - Review each account's security log around the wave timestamps above: IP,
     token ID, OAuth or GitHub App.
   - Then revoke every PAT, OAuth authorization, GitHub App user authorization
     and session.
   - Turn on 2FA for every account.
   - Rotate `GH_AUTOMATION_PAT` (a `KunanonJ` user PAT that Depot automation
     pushes with) and `GHCR_TOKEN` (a classic PAT; recreate it with
     `write:packages` only).
2. **Triage the machines** that held those credentials before 2026-09-23.
   `KunanonJ`'s previous computer was in use until 2026-09-23 07:36 +07. Look
   for `node -e "global.i=` processes. Treat every secret on those machines as
   exposed.
3. **Review GitHub App installations** that cover all repositories with
   `contents: write`. Pushes made with an app's user token are attributed to the
   human, so they look identical to the forged pushes.
4. **Enable branch protection.** This needs GitHub Team: block force-pushes and
   deletions on `main`, `preview` and `production`, and require PRs. Required
   signatures need squash-only merges first, because merge commits carry
   unsigned PR commits.
5. **Rotate application secrets.** Order by exposure. The admin build held only
   public build args, but stage 2 may have altered the served admin bundle.
   - `NEXTAUTH_SECRET`, `JWT_ADMIN_SECRET`, then admin sessions.
   - Whatever the machines in step 2 held: `.env*` files, Railway, Expo and
     Depot CLIs, `PRIVATE_KEY_WITHDRAW` if present.
   - The rest of the list in #2785.
   Names and metadata only in any ticket; never values.
6. **Clean the branches.** Delete stale infected branches, or restore their
   config files from `main`. Clean the other 13 repositories' default and lane
   branches, public ones first.
7. **Check the served admin build.** Compare the `.next` output of the
   payload-built deployments against a clean rebuild of the same parent, or
   review Railway network-flow logs for egress beyond the API, Firebase and
   PostHog. The answer decides whether admin secrets *must* be rotated or only
   *should* be.
