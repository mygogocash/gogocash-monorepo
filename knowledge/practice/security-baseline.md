---
type: Policy
title: Security baseline
description: Pillar 1 — zero-trust input, zero secret leaks, auditable money operations.
tags: [audience:internal, practice, security, money-path]
timestamp: 2026-07-28T00:00:00Z
---

# Security baseline

## Zero-trust input

Validate and sanitize every DTO and payload at the API boundary **before** it
touches the database. Schema validation at the seam, not defensive checks
scattered downstream.

## Zero secret leaks

- Never hardcode API keys or credentials in client bundles or git commits.
- Validate required environment variables **at application startup**, so a
  missing secret fails loudly on boot rather than silently at first use.
- `EXPO_PUBLIC_*` is inlined into the client bundle at build time — nothing
  secret may ever carry that prefix.

Enforced in two places:

- `.githooks/pre-commit` scans staged content before a local commit.
- Native Depot `devsecops.yml` pins Gitleaks `8.30.1`, scans commits reachable
  from the immutable checked-out `HEAD`, and blocks through `devsecops-gate`
  only when Gitleaks, Semgrep, and Trivy all succeed.

The history baseline is `.gitleaksignore`: sorted exact
`commit:path:rule:line` fingerprints only. CI validates that PII-free format and
runs an isolated fake-credential regression canary before scanning. The
value-free classification register is `.gitleaks-baseline-metadata.json`; raw
Gitleaks JSON reports must never be committed because they contain contributor
identity and full historical commit messages.

The baseline is containment, not remediation. Credential rotation stays open
until provider-side restriction or revocation receipts exist. Before rotating
either JWT trust domain, preseed independent
`ANALYTICS_ACTOR_HMAC_SECRET` and `MEDIA_UPLOAD_SIGNING_SECRET` values and both
current and legacy Involve credentials on canonical Railway production and the
parked rollback stack.

## Compliance

Data privacy standards are non-negotiable — **PDPA**, **GDPR**, and applicable
regional regimes (e.g. CCPA where relevant). Sensitive financial and withdrawal
operations need **immutable audit trails**.

`POST /pdpa/consent` persists an append-only `PdpaConsent` document, and the
banner only marks itself dismissed after the server confirms the write. Data
export goes through the session-bound `POST /pdpa/data-export`, never a fake
success toast. Details in [data-rights](../compliance/data-rights.md).

## The Trivy gate is not a complete dependency scanner

A green `DevSecOps / trivy · filesystem` does **not** mean zero known HIGH
advisories in production dependencies. Measured on `main` at `e4fcc4e7`
(2026-08-08), with a Trivy DB built 2026-08-07T19:08Z:

| Advisory | Package (installed) | GitHub | Trivy at ANY severity |
| --- | --- | --- | --- |
| GHSA-w3rx-r6r6-pgpr | image-size 1.2.1 | HIGH, CVSS 7.5 | **not reported** |
| GHSA-5p2g-fcmc-qvqq | image-size 1.2.1 | HIGH, CVSS 7.5 | **not reported** |
| GHSA-2v37-7h3g-55p8 | nanoid 3.3.16 | HIGH, CVSS 5.9 | **not reported** |
| GHSA-55q2-fjhq-7xh7 | dompurify 3.4.12 | MEDIUM | MEDIUM (below the gate's `--severity CRITICAL,HIGH`) |

Trivy found exactly **one** vulnerability in the whole tree at every severity
including UNKNOWN and LOW. All four packages are `scope=runtime`.

It is a missing-advisory problem, not a threshold or a skipped path. Verified by
scanning a synthetic lockfile pinning `nanoid@3.1.20`: Trivy reported
CVE-2021-23566 and CVE-2024-55565 against it, so its DB covers the *package* and
the npm ecosystem is being parsed — it simply does not carry the newer GHSA. The
same synthetic scan reported nothing at all for `image-size`.

Note also that Trivy rated both nanoid CVEs it *does* know as MEDIUM, and
GitHub rates the missing one HIGH off a CVSS of 5.9. So even once Trivy ingests
it, the `CRITICAL,HIGH` gate may still not fire. Severity is not portable
between sources; do not treat one scanner's rating as the rating.

**How to actually check.** Trivy is the blocking gate and stays that way, but it
is the floor, not the ceiling. For an authoritative view of known advisories:

```bash
gh api "repos/mygogocash/gogocash-monorepo/dependabot/alerts?state=open" \
  --jq '.[] | "\(.security_advisory.severity) \(.dependency.package.name) scope=\(.dependency.scope) \(.security_advisory.ghsa_id)"'
```

Do that before claiming a release is free of known dependency advisories. A
`.trivyignore.yaml` of `vulnerabilities: []` means Trivy found nothing it was
taught to look for — not that nothing is there.

**Why no second blocking scanner (yet).** `npm audit --omit=dev --audit-level=high`
does see all three, so it is the obvious candidate. But image-size has
`first_patched_version: NONE` — the advisory range `<= 2.0.2` covers every
published version on both the 1.x and 2.x lines, and npm's own suggested remedy
is `npm audit fix --force`, i.e. a breaking change to `metro`, not a patch.
Making `npm audit` blocking today would create a gate that no action can satisfy,
which is the failure mode retired in #1563: a permanently red check teaches
everyone to ignore it, and then it hides the finding it was added to surface.
Revisit when the step can be filtered to advisories that actually have a fix.
Not "when image-size ships a patch": `image-size/image-size` is **archived** on
GitHub with issues disabled and its last code commit in 2025-04-02, so no patch
is coming from that maintainer. The realistic trigger is `metro` dropping or
replacing the dependency — `npm view metro@<version> dependencies.image-size` is
the one-command check. Every metro release from 0.76.9 to 0.87.0, and `main`,
still declares `image-size: ^1.0.2`.

Also note `min-release-age=7` in the root `.npmrc` interacts with this: npm can
report "fix available" for a version that the hold makes uninstallable, so
`npm audit` suggesting a fix is not the same as a fix being landable today. Check
the publish date against the 7-day hold before planning a bump, and do not
weaken the hold to get under it — an earlier attempt made npm drop the package
from the lockfile entirely rather than resolve the held version.

**Reachability of the three open items**, so the next reader does not re-derive
it. `nanoid` is pulled by `expo-router` and `postcss`; the advisory needs a
*custom generator invoked with size 0*, which neither does. `dompurify` is pulled
by `posthog-js` and is genuinely browser-side, which is why it is the one worth
landing promptly — it is also the only one with an available patch.

### image-size: reviewed 2026-08-08, not exploitable, accepted

Reviewed against `image-size@1.2.1` / `metro@0.84.4` / `next@16.2.12`. Dependabot
dismissals never expire, so treat this dated line as the expiry: re-derive if any
of those three versions move.

**Not reachable from any deployed runtime.** `image-size` is reachable from
exactly one workspace — `apps/app > expo > @expo/metro > metro > image-size` —
and from neither `apps/api`, `apps/admin`, nor any `packages/*`. Neither
`apps/api/Dockerfile` nor `apps/admin/Dockerfile` copies `apps/app/package.json`
into the build context before `npm ci`, and `apps/app`'s own web runtime is
`nginx:alpine` (`Dockerfile.web.railway`) with no Node at all.

⚠️ **That absence is contingent on `--legacy-peer-deps`, not absolute.** Root
`package.json` declares `react-native-screens` as a dev dependency with
non-optional `react` / `react-native` peers, which opens a workspace-independent
route `react-native > @react-native/community-cli-plugin > metro > image-size`
into the api and admin *build* stages. It stays closed only because `.npmrc` sets
`legacy-peer-deps=true` **and** both Dockerfiles pass `--legacy-peer-deps`
explicitly. Drop that flag, or lose `.npmrc` from a build context, and
`apps/api/Dockerfile`'s `COPY --from=build /app/node_modules` carries image-size
into the API production image.

**Where it does execute: build time only.** `.depot/workflows/docker-cache.yml`
fires on `pull_request` and bakes the `cache-warm` group, which includes
`app-web` → `expo export --platform web` → metro. So a crafted asset committed to
the tree is a CI/deploy-build denial of service, gated behind repo write access.
That is a build-queue problem, not customer traffic — but it is not nothing.

**The justification is "no untrusted input reaches the parser" — NOT "we do not
ship those file types."** `image-size` dispatches on magic bytes, not on the
extension, so a `.png` carrying crafted ICNS bytes reaches the vulnerable parser.
Content confusion is already the status quo here: several tracked `.png` files
begin `ff d8 ff e0` (JPEG). `scripts/image-asset-magic-bytes.test.mjs` is the
control that closes this, since Trivy's DB does not carry these advisories.

**Precise status inside 1.2.1**, because the advisory titles overstate it:

| Parser | Advisory | Reachable in 1.2.1 |
| --- | --- | --- |
| ICNS | GHSA-w3rx-r6r6-pgpr | **yes** — zero-length entry loops; OOM-crashes rather than hanging quietly |
| JXL | GHSA-5p2g-fcmc-qvqq | **yes** — `extractPartialStreams` advances by an unguarded `size` |
| HEIF | GHSA-5p2g-fcmc-qvqq | **no** — `findBox` already guards with `offset += box.size > 0 ? box.size : 8` |

**A second copy exists that the lockfile cannot see.**
`apps/admin/node_modules/next/dist/compiled/image-size` is vendored by Next with
**no `version` field**, which is exactly why SCA tooling skips it, and it ships
inside `.next/standalone`. It is not exploitable: the `/_next/image` request path
reaches only `detector() → validate()`, which terminates, and the full
`imageSize()` call is gated on `opts.isDev` — false in the deployed server. Worth
knowing it is there before concluding "one copy, one dependent".

**Do not add a `.trivyignore.yaml` entry for these.** Trivy does not report them
at any severity, so a waiver gates nothing, and the contract in
`scripts/ci-workflows.test.mjs` requires every entry to carry a future
`expired_at` whose failure message says to land the version pin instead — an
instruction no version can satisfy here.

## Related

[guard-ordering](../identity/guard-ordering.md) — auth before rate limiting, so
anonymous traffic never reaches the affiliate provider.
