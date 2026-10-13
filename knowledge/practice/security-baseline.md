---
type: Policy
title: Security baseline
description: Pillar 1 — zero-trust input, zero secret leaks, auditable money operations.
tags: [audience:internal, practice, security, money-path]
timestamp: 2026-10-07T00:00:00Z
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

**Re-attesting the register.** The register must equal a scan of the commits
reachable from `HEAD` with the ignore file set aside. Run it in a throwaway
worktree and write the report outside the repository:

```bash
mv .gitleaksignore "$TMPDIR/gitleaksignore.aside"
gitleaks git . --config .gitleaks.toml --redact --log-opts=HEAD \
  --report-format json --report-path "$TMPDIR/gitleaks-history.json"
mv "$TMPDIR/gitleaksignore.aside" .gitleaksignore
```

Compare the report's distinct `Fingerprint` values with `.gitleaksignore` and
its finding count with `finding_count`, then delete the report: `--redact`
masks the secret, not the author's name and email. Two traps give false
mismatches:

- Without `--log-opts=HEAD`, `gitleaks git` scans every ref (`--all`),
  including local-only and worktree branches, so it reports commits that were
  never pushed.
- `--gitleaks-ignore-path` does not replace the ignore file in the scanned
  folder: gitleaks still loads `./.gitleaksignore`. Pointing it at an empty
  file therefore hides the baseline instead of setting it aside. Move the file.

Last reproduced on 2026-10-13 at `main` 52cc58e08: 37 findings and 35
fingerprints, identical to the register.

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

## Device signals for fraud control

- **Never use `ANDROID_ID`** — or IMEI, MAC address, serial number or any other
  hardware identifier — to limit abuse, link accounts or score fraud.
  Android's unique-identifier guidance recommends against them and points to
  Play Integrity for abuse prevention, and they can be reset or spoofed on
  exactly the devices worth worrying about.
- The server-verified signal is **Play Integrity** on the money routes
  ([play-integrity](../identity/play-integrity.md)). Its terms forbid using it
  to fingerprint or track users or devices, so verdicts are kept as labels with
  a 90-day TTL and are never combined into a device ID.
- Client-side checks (root detection, emulator heuristics) may only feed
  telemetry. The server decides.

## Client-shipped API keys

Keys compiled into the app or web bundle (Firebase Android / iOS / web API
keys, the PostHog project key, the RevenueCat public key, the AdMob app ID) are
public identifiers by design. Their protection is **provider-side
restriction**, not secrecy.

Standing ops task, with value-free receipts in
[secret-rotation-539](../../docs/secret-rotation-539.md):

- Keep an inventory of every client-shipped key: provider, project, platform,
  and where it is injected (EAS secret, `eas.json`, Docker build arg).
- Record a restriction receipt per key: Android package name plus Play App
  Signing SHA-1 plus API allowlist; iOS bundle ID; web HTTP referrers.
- One key per platform, never shared across Android, iOS and web.
- Re-check the inventory whenever a key, SDK or build profile is added, and at
  least once per quarter.

## Trivy advisory coverage changes over time

A green `DevSecOps / trivy · filesystem` does **not** mean zero known HIGH
advisories in production dependencies. Measured on `main` at `e4fcc4e7`
(2026-08-08), with a Trivy DB built 2026-08-07T19:08Z:

| Advisory | Package (installed) | GitHub | Trivy at ANY severity in that DB snapshot |
| --- | --- | --- | --- |
| GHSA-w3rx-r6r6-pgpr | image-size 1.2.1 | HIGH, CVSS 7.5 | **not reported** |
| GHSA-5p2g-fcmc-qvqq | image-size 1.2.1 | HIGH, CVSS 7.5 | **not reported** |
| GHSA-2v37-7h3g-55p8 | nanoid 3.3.16 | HIGH, CVSS 5.9 | **not reported** |
| GHSA-55q2-fjhq-7xh7 | dompurify 3.4.12 | MEDIUM | MEDIUM (below the gate's `--severity CRITICAL,HIGH`) |

**Coverage update, 2026-08-08 07:27Z.** A fresh Depot scan later the same day
downloaded a newer DB and reported the first three rows as HIGH under
`CVE-2025-71329`, `CVE-2025-71330`, and `CVE-2026-67213`. The table above is
retained as measured evidence that scanner coverage is time-dependent, not as
current suppression guidance. The exact-version exceptions are recorded in
`.trivyignore.yaml`, while the two no-fix image-size entries force a monthly
reachability and upstream re-review.

**Coverage update, 2026-08-14.** The advisory and a fresh Trivy DB now include
nanoid 3.3.17 and identify 3.3.18 as the fixed 3.x release. Version 3.3.18 was
published at 2026-08-07T16:41:05Z and had not yet cleared the repository's
seven-day `min-release-age` gate when the finding appeared. The exact
`pkg:npm/nanoid@3.3.17` exception therefore expires 2026-08-16 and must be
replaced by the 3.3.18 override/lockfile update, not extended. Repository code
has no direct nanoid/custom-generator call path; the observed copies remain
transitive through expo-router and postcss.

**Resolved, 2026-08-15.** 3.3.18 cleared `min-release-age=7` at
2026-08-14T16:41:05Z. The overrides block now pins nanoid to 3.3.18, the
lockfile follows, and the `pkg:npm/nanoid@3.3.17` exception was deleted from
`.trivyignore.yaml` and from the `ACCEPTED_TRIVY_EXCEPTIONS` contract in
`scripts/ci-workflows.test.mjs` — replaced by the pin one day before expiry,
exactly as its own statement instructed and as js-yaml 4.3.1 was handled on
2026-08-07. Two no-fix image-size acceptances remain.

**Re-review, 2026-08-25 (#2067).** image-size is still 1.2.1. metro is still
0.84.4 with `image-size ^1.0.2` (metro@0.87.0 latest still the same range).
image-size 2.0.2 exists; the advisory range still covers every published
release through 2.0.2, so there is still no pin to land. Next moved
16.2.12 → 16.3.1; the vendored `next/dist/compiled/image-size` copy is still
present and still has no `version` field. Lockfile parents now include
`apps/app` `@react-native/community-cli-plugin` as
well as `@expo/metro`. `.trivyignore.yaml` expiry moved to 2026-10-08 with
a new reachability paragraph; `scripts/image-size-reachability.test.mjs`
makes the lockfile/policy pins fail CI if they drift.

**Resolved, 2026-09-09.** Expo SDK 57.0.19 pulled metro@0.84.5, which dropped
the `image-size` dependency. The lockfile has zero image-size copies. Both
`pkg:npm/image-size@1.2.1` entries were deleted from `.trivyignore.yaml` and
from `ACCEPTED_TRIVY_EXCEPTIONS` — the waiver's own statement said to remove
the entry when Metro replaces the dependency, because a stale purl silently
re-opens the CVE if any parent reintroduces 1.2.1. Reachability tests now
fail closed if image-size returns.

Worth keeping: this advisory was retired twice. The first retirement
(2026-08-12, after 3.3.17 landed) was correct on the evidence available and
still went stale two days later, when the advisory moved the fixed version to
3.3.18. The dated, exact-version waiver is what made the second round a one-line
pin instead of a rediscovery — a range-scoped or undated entry would have
silently kept covering a version that had itself become affected.

In that DB snapshot, Trivy found exactly **one** vulnerability in the whole tree
at every severity including UNKNOWN and LOW. All four packages are
`scope=runtime`.

At that DB snapshot it was a missing-advisory problem, not a threshold or a
skipped path. Verified by scanning a synthetic lockfile pinning
`nanoid@3.1.20`: Trivy reported
CVE-2021-23566 and CVE-2024-55565 against it, so its DB covers the *package* and
the npm ecosystem is being parsed — it simply does not carry the newer GHSA. The
same synthetic scan reported nothing at all for `image-size`.

At that snapshot Trivy rated both older nanoid CVEs it knew as MEDIUM, while
GitHub rated the then-missing advisory HIGH off a CVSS of 5.9. The later DB did
rate it HIGH, but that outcome is not guaranteed: severity is not portable
between sources, so do not treat one scanner's rating as the rating.

**How to actually check.** Trivy is the blocking gate and stays that way, but it
is the floor, not the ceiling: the same-day coverage change above proves its DB
can lag an authoritative advisory source. For the current GitHub view:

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

### image-size: reviewed 2026-08-08, re-reviewed 2026-08-25, not exploitable, accepted

Reviewed against `image-size@1.2.1` / `metro@0.84.4` / `next@16.3.1` (Next
moved from 16.2.12 at the 2026-08-25 re-review; image-size and metro did not).
Dependabot dismissals never expire, so treat `.trivyignore.yaml` `expired_at`
(currently 2026-10-08) as the next calendar: re-derive if any of those three
versions move.

**Not reachable from any deployed customer/API runtime.** The lockfile copy is
reachable at *build* time from `apps/app` through
`@expo/metro` and `@react-native/community-cli-plugin` into `metro > image-size`.
`apps/api` and `apps/admin` do not declare image-size. Neither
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
control that closes this. Trivy's earlier DB did not carry these advisories;
the fresh 2026-08-08 DB does, so the control is also the basis for the narrow
build-time exceptions rather than a substitute for reporting them.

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

**Trivy exception policy changed with the DB evidence.** The fresh 2026-08-08 DB
now reports both CVEs, so `.trivyignore.yaml` contains exact
`pkg:npm/image-size@1.2.1` entries. The 2026-08-25 re-review (#2067) kept the
same purl and moved `expired_at` to 2026-10-08 rather than inventing a pin:
every published image-size release through 2.0.2 remains affected, and Metro
still depends on `^1.0.2`. Expiry means re-run this reachability review.
`scripts/ci-workflows.test.mjs` still pins both CVE IDs and their exact purl
scope; `scripts/image-size-reachability.test.mjs` pins the lockfile copy,
Metro range, and `--legacy-peer-deps` install policy.

## Alpine base images lag published apk fixes

`images.yml` fails closed on HIGH/CRITICAL for the scanned
`gogocash-app-web` digest. Runtime is `FROM nginx:alpine`, which often lags
Alpine's own package index. When Trivy reports a fixed Alpine package (example
2026-09-05: `libuuid` `2.42.1-r0` → `2.42.3-r0` for seven util-linux HIGHs),
upgrade it in the nginx runtime `RUN apk add --no-cache --upgrade …` on all
three `Dockerfile.web*` files — do not wait for `nginx:alpine` to rebuild, and
do not waive a CVE that already has a published apk. Keep `apps/api/Dockerfile`
(node alpine) on the same packages. Contract tests in
`scripts/ci-workflows.test.mjs`; ops skill `.claude/skills/gogocash-app-web-images`.

## Related

[guard-ordering](../identity/guard-ordering.md) — auth before rate limiting, so
anonymous traffic never reaches the affiliate provider.
