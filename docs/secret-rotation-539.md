# Secret hygiene and rotation runbook

> Scope: issues #539 and #1058. The deterministic redacted history baseline is
> containment only. Provider work stays open until value-free restriction or
> revocation receipts exist.

> **Status as of 12 Dec 2026.** Production moved to Cloudflare Workers and
> Containers with Neon PostgreSQL 19 on 10 Dec 2026. The Railway steps below are
> historical and no longer rotate a live secret. The Cloudflare procedure is
> tracked in #9190.

Google Cloud Run and Atlas are parked rollback
only; do not treat either as the live production lane and do not re-enable their
schedulers while Railway owns production.

## Status at a glance (verified 2026-07-28)

| Item                                                     | State                                                                    | Owner               |
| -------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------- |
| Remove `vars-*.json` / `err-*.txt` dumps                 | done (none tracked, `.gitignore` blocks them)                            | repository          |
| `secret_scanning`                                        | enabled                                                                  | repository owner    |
| `secret_scanning_push_protection`                        | enabled                                                                  | repository owner    |
| Gitleaks `8.30.1` full-HEAD baseline + regression canary | implemented                                                              | repository          |
| `secret_scanning_non_provider_patterns`                  | disabled; plan entitlement required                                      | org owner / billing |
| Restrict Firebase/Google API keys                        | done (referrer/package/bundle + probe)                                   | Founder / GCP       |
| Involve baseline fingerprints                            | reclassified SM `NAME:latest` wiring FPs; orphaned SM versions destroyed | Engineering         |
| Split-domain JWT rotation on Railway                     | done (admin then customer; old-token 401)                                | Engineering         |
| Live Involve Asia portal API-secret reissue              | optional follow-up (git never held the value)                            | Founder / Involve   |

The repository is private today, but repository visibility does not make a
committed credential safe. Every confirmed credential must be
rotated/restricted and the old value revoked; scanning is preventive only.

## Repository controls

- `.githooks/pre-commit` blocks newly staged secrets locally.
- Native Depot `.depot/workflows/devsecops.yml` pins Gitleaks `8.30.1`, checks
  out the immutable PR head, validates the exact PII-free fingerprints in
  `.gitleaksignore`, runs a fake-credential canary, and scans every commit
  reachable from that `HEAD`. Raw Gitleaks JSON reports are never committed.
- The same blocking gate requires pinned Semgrep and Trivy to succeed.
- `.gitleaks-baseline-metadata.json` owns every value-free fingerprint and
  records its owner, disposition, and deadline without raw matches or secret
  values.

`secret_scanning_non_provider_patterns` catches high-entropy custom keys such
as `JWT_SECRET`. Enabling it requires a GitHub Secret Protection / Advanced
Security entitlement on the organization plan. Without that entitlement, the
API PATCH is accepted but silently no-ops (confirmed on this repository).

A green scan does not close #1058. Confirmed active provider credentials receive
same-day treatment; all other confirmed rotations or restrictions are due
within seven days. Closure requires a value-free provider-side
restriction/revocation receipt for each confirmed provider credential.

## Rotation order

1. Restrict the historical Firebase browser/API keys in Google Cloud to the
   intended applications and required APIs. Attach value-free restriction
   receipts.
2. Rotate `INVOLVE_SECRET` in the provider portal. This step previously also
   covered `INVOLVE_SECRET_OLD`, described here as a separate active contract
   consumed by legacy conversion methods. That was stale: its entry point
   (`handleCronOld`) had been commented out, so the chain was unreachable.
   #1707 removed the code and the variable — do not rotate or reprovision it.
3. Preseed independent `ANALYTICS_ACTOR_HMAC_SECRET` and
   `MEDIA_UPLOAD_SIGNING_SECRET` values on every active and rollback API stack.
4. Verify Involve activation/current and legacy conversion reads, analytics
   actor continuity, and signed catalog media upload.
5. Rotate `JWT_ADMIN_SECRET`, verify admin login and old-token rejection, then
   rotate `JWT_SECRET` and verify customer login and old-token rejection.
6. Revoke replaced provider values and attach value-free receipts.

Never reuse values across keys or environments. Never paste a value, raw match,
decrypted environment output, or author identity into chat, issues, commits, or
logs.

## #1707 scope and mechanism (verified 2026-08-15)

Production canon is Railway. A value-free key inventory found **zero managed
references anywhere in the project** and 20 in-scope credentials on
`gogocash-api` @ production — excluding platform-injected
`RAILWAY_PRIVATE_DOMAIN`, the public client keys `FIREBASE_API_KEY` /
`POSTHOG_KEY` (already restricted under #539), and `PRIVATE_KEY_WITHDRAW`
(excluded by #1707's own guardrail).

Mechanism decision: **no shared-variable migration.** The only two
cross-service duplicates (`RESEND_API_KEY`, `POSTHOG_PERSONAL_API_KEY` on the
admin services) were dead copies — `apps/admin` never reads either — and were
deleted from `gogocash-admin` (production) and `gogocash-admin-preview`
(preview) on 2026-08-15. Do not reprovision them on admin: the sole consumers
are `apps/api/src/email/resend.provider.ts` and
`apps/api/src/analytics/posthog-person-deletion.service.ts`, API-only. With
duplication at zero a reference layer consolidates nothing, and an external
secret manager was rejected on the bootstrap paradox (its own credential would
itself live as Railway plaintext). The remaining #1707 work is rotation +
provider scoping + revocation, in the ladder order recorded on the issue,
starting with `RESEND_API_KEY`.

## Railway preseed contract

Create a filled, gitignored `.env.railway.production` with
`GOGOCASH_RAILWAY_LANE=production`, keep frontend build-time keys blank, and
run with both target selectors explicit:

```bash
ENV_FILE=.env.railway.production RAILWAY_ENVIRONMENT=production \
  ./scripts/railway-apply-secrets.sh --rotation-preseed --dry-run
ENV_FILE=.env.railway.production RAILWAY_ENVIRONMENT=production \
  ./scripts/railway-apply-secrets.sh --rotation-preseed
```

That mode requires and stages only:

- `ANALYTICS_ACTOR_HMAC_SECRET`
- `MEDIA_UPLOAD_SIGNING_SECRET`
- `INVOLVE_SECRET`

The script passes each value through stdin, never process arguments, and stages
the complete phase with `--skip-deploys`. After every variable succeeds, it
triggers one explicit `gogocash-api` redeploy. It never applies either JWT.
Verify continuity before running the normal apply for JWT rotation.

The production target is Railway `gogocash-api`. Also update the parked Cloud
Run rollback secret versions without sending traffic or enabling schedulers.

## Credential inventory and ownership

| #   | Credential                         | Rotate/restrict in                   | Update in                        | Notes                                                                  |
| --- | ---------------------------------- | ------------------------------------ | -------------------------------- | ---------------------------------------------------------------------- |
| 1   | Cloudflare R2 media access key     | Cloudflare R2 token management       | Active and rollback media stacks | Keep separate from backup and restore credentials.                     |
| 2   | Cloudflare API token               | Cloudflare API Tokens                | DNS/Workers automation consumers | Scope the replacement minimally.                                       |
| 3   | Resend API key                     | Resend API Keys                      | Active and rollback API stacks   | Verify a transactional email before revocation.                        |
| 4   | Involve integration secret         | Involve Asia portal                  | Active and rollback API stacks   | Verify current activation reads. (Legacy chain removed in #1707.)               |
| 5   | MongoDB application credential     | Atlas Database Access                | Active and rollback API stacks   | Prefer a scoped app user over root.                                    |
| 6   | Analytics/media derivation secrets | Generate independent 32+ byte values | Active and rollback API stacks   | Must exist before either JWT rotation.                                 |
| 7   | `JWT_ADMIN_SECRET`                 | Generate a fresh 32+ byte value      | Every admin trust domain         | Rotate independently; prove old-token rejection.                       |
| 8   | `JWT_SECRET`                       | Generate a fresh 32+ byte value      | Every customer trust domain      | Rotate last; prove login, old-token rejection, analytics, and uploads. |

## Per-credential procedure

1. Create or rotate the value in its provider or secret manager.
2. Stage all consuming Railway variables through stdin with deploys suppressed.
3. Trigger one explicit redeploy only after the complete phase is staged.
4. Confirm Railway health and the credential's real provider operation.
5. Update the parked rollback secret store, keeping Cloud Run scaled to zero.
6. Revoke the replaced provider value only after live and rollback contracts
   are ready.
7. Record provider, target, time, operator, restriction/revocation status, and
   verification result—never the value.

## Acceptance checklist

- [ ] Every metadata fingerprint has an owner and one allowed disposition:
      rotate, restrict, revoke, or justified false positive.
- [ ] Native Depot `devsecops-gate` is green with Gitleaks, Semgrep, and Trivy
      each reporting `success`.
- [ ] Firebase API restrictions are verified in Google Cloud.
- [ ] Current and legacy Involve paths succeed after rotation.
- [ ] Analytics actor continuity and signed media upload succeed before JWT
      rotation.
- [ ] Admin and customer trust domains are rotated and tested separately.
- [ ] Replaced provider credentials have value-free revocation receipts.
- [ ] No secret value, raw match, decrypted environment output, or author email
      appears in issue #1058.
