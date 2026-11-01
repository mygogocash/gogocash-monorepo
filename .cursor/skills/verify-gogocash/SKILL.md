---
name: verify-gogocash
description: >
  Prove a GoGoCash change on the local stack the way an operator would —
  launch, doctor, drive admin (Playwright), capture proof under
  .verify-evidence/, then attach that proof to the PR. Use before marking a
  PR ready, when labels proof-required / awaiting-founder-proof apply, or
  when the founder asks "did you verify?". Never touches prod, env, or DB
  schema.
---

# verify-gogocash — local proof before founder review

Done means **proof artifacts on the PR**, not a prose claim. Founder reviews
evidence; they should not re-run the stack by hand for low-tier UI/docs work.

Canonical runbook: [knowledge/delivery/cursor-cloud.md](../../../knowledge/delivery/cursor-cloud.md).
Feature recipes: [features/README.md](./features/README.md).
Mirror for Claude Code agents: `.claude/skills/gogocash-verify/`.

## Hard rules

- Local stack only (`127.0.0.1`). No staging credentials, no prod, no env
  mutation, no Mongo schema/migrations beyond what `cloud-start.sh` already
  does.
- Throwaway admin only: `admin@gogocash.co` / `1234` from
  `npm run seed:local-admin -w gogocash-api`. Never paste real secrets.
- Prefer **admin :3000** as the e2e surface. Customer app OTP needs Firebase;
  skip app auth unless those env vars are already present.
- Stay off founder-locked money/auth paths (withdraw, referral ledger writes,
  brand.service money knobs, admin delete, catalog stock, programme hold).
  Map only safe read/smoke journeys unless the PR itself owns that path.
- Evidence lives under **gitignored** `.verify-evidence/<branch>/`. Commit
  never. Attach screenshots / short video / `verdict.md` / test output to the
  PR (comment or review assets).
- Cleanup tears down processes **this run started**. Never delete evidence.

## Launch

Cloud VMs: prefer the environment terminals from `.cursor/environment.json`
(api :8080, admin :3000, optional app :8081) after:

```bash
bash .cursor/cloud-start.sh
```

That script starts Mongo rs0, MinIO, and seeds the throwaway admin. If you are
not on Cloud, follow [cursor-cloud.md](../../../knowledge/delivery/cursor-cloud.md)
and [local-stack](../../../knowledge/testing/local-stack.md).

Ready means:

| Check | Ready signal |
| --- | --- |
| API | `GET http://127.0.0.1:8080/health` → `{ "status": "ok" }` |
| API Mongo | `GET http://127.0.0.1:8080/health/ready` → `mongo: "up"` (preferred) |
| Admin | `GET http://localhost:3000/signin` → HTTP 200 |
| Seed | Sign-in with throwaway admin succeeds (see Drive) |

Admin must have `NEXT_PUBLIC_API_URL=http://localhost:8080` so it hits the
real API, not `/api/mock`. Drive helpers default to **`localhost`** (not
`127.0.0.1`) so the browser origin matches `NEXTAUTH_URL`.

If the Cloud shell exports a remote `MONGO_URI`, start the API with an
explicit local override:

```bash
MONGO_URI='mongodb://localhost:27017/gogocash?replicaSet=rs0' npm run start:dev -w gogocash-api
```

## Doctor

Read-only. Run before the first drive and after any failed drive:

```bash
node .cursor/skills/verify-gogocash/scripts/doctor.mjs
```

Exit `0` = worth driving. Non-zero = fix Launch first. Doctor checks API
health, admin sign-in page, and (when present) `scripts/agent-doctor.mjs`.

## Drive

1. Pick one feature file under `features/` that matches the PR blast radius.
2. Follow its harness recipe (Playwright against admin).
3. Prefer the helper for the seed journey:

```bash
node .cursor/skills/verify-gogocash/scripts/drive-admin-signin.mjs
```

That script signs in as the throwaway admin, lands on dashboard/brands,
writes a screenshot + ARIA-ish text dump + updates `verdict.md` under
`.verify-evidence/<branch>/`.

Stable handles (reuse these; do not invent brittle CSS):

- Email: `getByLabel(/email/i)`
- Password: `#admin-signin-password`
- Submit: `getByRole('button', { name: /sign in|log in/i })`
- Post-login URL: `/dashboard` or `/brands`

Reuse `e2e/helpers/admin-auth.ts` patterns when writing a new drive script.
Do not hit production-only endpoints or invent test-only bypasses.

## Evidence

Directory (gitignored):

```text
.verify-evidence/<sanitized-branch>/
  verdict.md          # PASS|FAIL, feature id, commands, timestamps
  screenshots/*.png
  video/*.webm        # optional short recording
  logs/*.txt          # doctor output, curl, test stdout
```

Proof standards:

- Exercise the **user path** (sign-in UI), not only an API token shortcut.
- Capture **action + resulting state** (URL after login + visible chrome).
- Attach every artifact to the PR before asking for review. A green CI gate
  without proof still leaves `proof-required` unpaid.

`verdict.md` minimum:

```markdown
# Verdict: PASS|FAIL
- Branch: <name>
- Feature: admin-signin
- Started: <ISO>
- Doctor: PASS|FAIL
- Drive: PASS|FAIL
- Artifacts: screenshots/admin-signin.png
- Notes: <one line>
```

## Cleanup

```bash
node .cursor/skills/verify-gogocash/scripts/cleanup.mjs
```

Stops only PIDs recorded by a drive helper in
`.verify-evidence/<branch>/run.json` (if any). Leaves evidence intact.
Do **not** kill shared Cloud terminals (api/admin/app) started by the
environment — those outlive a single verify pass.

## Attach to the PR

After a PASS (or an honest FAIL with logs):

```bash
# Example — upload screenshot via a PR comment (gh)
gh pr comment <n> --body "verify-gogocash proof (admin-signin)" --media .verify-evidence/<branch>/screenshots/admin-signin.png
```

Also paste the `verdict.md` body into the PR's Proof section. Never claim
PASS without the files attached.

## Maintain

When admin routes or selectors drift, run pstack
`/maintain-verification-skill` against this skill. Only edit
`.cursor/skills/verify-gogocash/` (and the Claude mirror) in that loop.
