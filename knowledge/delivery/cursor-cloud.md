---
type: Runbook
title: Cursor Cloud specific instructions
description: Non-obvious startup/run caveats for Cursor Cloud agent VMs — Node 24, lockfile-hash npm ci on drift, agent-doctor, local Mongo replica set, and the three dev servers.
tags: [audience:internal, delivery]
timestamp: 2026-07-28T00:00:00Z
---

# Cursor Cloud specific instructions

Durable notes for agents running in a Cursor Cloud VM. `cloud-install.sh` runs
`npm ci` at snapshot time; `cloud-start.sh` re-runs `npm ci` only when
`package-lock.json` differs from the stamp at `node_modules/.lock-hash`. Before
pushing, `scripts/agent-doctor.mjs` (wired into `.githooks/pre-push`) checks that
installed knip / turbo / expo match the lockfile, Node satisfies `engines`, and
gitleaks is on PATH — so a stale snapshot fails with "run `npm ci`" instead of a
false knip finding. This doc is about **starting and exercising** the stack after
that install.

## Node 24 (the `/exec-daemon` shadow)

The repo requires **Node >=24** (`engines`). The Cloud VM ships a daemon Node at
`/exec-daemon/node` (**v22**) that sits **ahead of nvm on `PATH`**. Setup
installed Node 24 via nvm and prepended it in `~/.bashrc`, so **interactive
login shells already resolve Node 24** — verify with `node -v`.

A **non-interactive** shell may still hit the v22 shadow. If a command needs
Node 24 explicitly:

```
export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24
```

Keep install and runtime on the **same** Node so native ABI modules (`bcrypt`,
`re2`, `sharp`) match.

## MongoDB — run it yourself, as a replica set

There is **no systemd** in the VM, and Docker is **not installed** (so
`npm run e2e:up` / `docker-compose.e2e.yml` do **not** work here). `mongod` 8.0
is installed from apt. `MONGO_URI` pins `replicaSet=rs0`, and withdraw uses
transactions, so a **single-node replica set is mandatory** — a plain `mongod`
will not accept the connection.

Start it (idempotent; data persists under `~/gogocash-mongo-data`):

```
mkdir -p "$HOME/gogocash-mongo-data"
mongod --replSet rs0 --dbpath "$HOME/gogocash-mongo-data" --bind_ip 127.0.0.1 --port 27017 &
mongosh --quiet --eval 'try{rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})}catch(e){print(e.message)}'
```

`rs.initiate()` is a one-time op — on a restored snapshot it errors with
"already initialized", which is fine. Local kernel is <6.19, so the
`GLIBC_TUNABLES` rseq trap in [mongo-ops](../platform/mongo-ops.md) does **not**
apply here.

## The three dev servers

Ports and env come from [environments](./environments.md) and
[local-stack](../testing/local-stack.md); the exact local values are in
`.env.e2e.example` (copied to gitignored `apps/api/.env`,
`apps/admin/.env.local`, `apps/app/.env` during setup). Start each from its own
workspace dir if `-w` module resolution fails — see
[workspaces](../platform/workspaces.md).

| Service | Port | Dev command (env inline) |
| --- | --- | --- |
| `apps/api` (NestJS) | 8080 | `MONGO_URI=mongodb://localhost:27017/gogocash?replicaSet=rs0 JWT_SECRET=… JWT_ADMIN_SECRET=… npm run start:dev` |
| `apps/admin` (Next.js) | 3000 | `NEXT_PUBLIC_API_URL=http://localhost:8080 NEXTAUTH_URL=http://localhost:3000 NEXTAUTH_SECRET=… npm run dev` |
| `apps/app` (Expo web) | 8081 | `EXPO_PUBLIC_API_URL=http://localhost:8080 EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=backend npx expo start --web --port 8081` |

`scripts/e2e-stack.sh` starts all three with these env values; the API also
reads `apps/api/.env`.

## End-to-end verification surface

**Admin is the reliable local end-to-end surface.** Seed an admin, then sign in
against the real local API and write data:

```
MONGO_URI="mongodb://localhost:27017/gogocash?replicaSet=rs0" npm run seed:local-admin -w gogocash-api
```

Sign in at `http://localhost:3000` with `admin@gogocash.co` / `1234` (throwaway
local value). With `NEXT_PUBLIC_API_URL` set, admin uses the **real API** (not
the `/api/mock` in-memory fallback), so a create (e.g. Brands → Create brand)
persists to Mongo.

The **customer app's login is Firebase phone OTP** and will not complete locally
without `EXPO_PUBLIC_FIREBASE_*` config — prefer admin for auth'd flows unless
Firebase creds are provided.

## Agent verification skill (proof on every PR)

Use **`.cursor/skills/verify-gogocash/`** (Claude mirror:
`.claude/skills/gogocash-verify/`) before asking for founder review. It
launches via this runbook + Cloud terminals, runs a doctor preflight, drives
admin with Playwright (throwaway `admin@gogocash.co` / `1234`), and writes
proof under **gitignored** `.verify-evidence/<branch>/`. Attach screenshots /
`verdict.md` / test output to the PR — never commit evidence. Feature map
stubs start with admin sign-in; expand via `/maintain-verification-skill`.
