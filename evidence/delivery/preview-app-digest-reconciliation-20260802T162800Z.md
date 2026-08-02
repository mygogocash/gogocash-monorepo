# preview app digest — reconciliation of an unrecorded Railway pin

Raised while promoting #1331 (`main` → `preview` → `production`).
`npm run railway:lane-check:all` failed closed on `gogocash-app-preview`: the
live pin matched **none** of the digests in committed evidence, so preview's
exact-SHA isolation was unproven at promote time.

This file records the reconciliation. **Outcome: legitimate Depot-published
image, missing paperwork only. No re-pin was performed and no incident found.**

| Field | Value |
| --- | --- |
| Railway service | `gogocash-app-preview` |
| Live pin (unchanged) | `sha256:ef7715d3de9237fa2d6ecc551436f6197912dd1d52d8bbdfe9a56ad22fb27d0c` |
| Source SHA | `c1b3882dc049c4f8f872c79d0e48d8f0054c4f9b` (prior `preview` head) |
| Depot Images | SUCCESS (workflow `0sn949hn65` / job `k7l3m90gr8`) |
| GHCR candidate tag | `ghcr.io/mygogocash/gogocash-app-web:candidate-preview-c1b3882dc049c4f8f872c79d0e48d8f0054c4f9b` |
| GHCR lane tag | promoted to `ghcr.io/mygogocash/gogocash-app-web:preview` in the same job |
| Latest deployment | SUCCESS, `registryCredentials=present` |
| GitHub trigger | none (`source.repo` empty) — correct for this lane |

## Why it did not match evidence

Digests on file before this reconciliation, all rejected by the guard:

| Digest | Recorded in | Guard |
| --- | --- | --- |
| `sha256:4d491bcc…` | `issue-1247-preview-digest-cutover-20260731T135813Z.md` (pin of record) | FAILED |
| `sha256:4ed27276…` | same file, rollback target | FAILED |
| `sha256:18e7b1f9…` | `issue-1197-mcb-earn-to-unlock-preview-promote-20260730T025450Z.md` | FAILED |

The live image post-dates all three. It was published by the `images.yml` run for
the `preview` push of `c1b3882d` and promoted onto the `:preview` lane tag, but
no evidence file was written at the time — so the authorized-digest register
went stale while Railway moved on.

## Provenance chain

Depot CI job `k7l3m90gr8` (`Candidate · scan · promote digest`), verbatim:

```
#77 exporting manifest list sha256:ef7715d3de9237fa2d6ecc551436f6197912dd1d52d8bbdfe9a56ad22fb27d0c
#77 pushing manifest for ghcr.io/mygogocash/gogocash-app-web:candidate-preview-c1b3882dc049c4f8f872c79d0e48d8f0054c4f9b@sha256:ef7715d3…
#1 0.430 pushing sha256:ef7715d3de9237fa2d6ecc551436f6197912dd1d52d8bbdfe9a56ad22fb27d0c to ghcr.io/mygogocash/gogocash-app-web:preview
```

The candidate was scanned in-job (`trivy image --severity CRITICAL,HIGH
--exit-code 1`) before lane promotion, and the check run reports `success`.

## Verification

| Probe | Result |
| --- | --- |
| `railway:lane-check:all` with `sha256:ef7715d3…` | **PASS** — both lanes; `registryCredentials=present` |
| production trigger contract | verified (`@gogocash/mobile`, `gogocash-admin`, `gogocash-api`, `mongo-backup` on branch `production`) |
| preview trigger contract | verified (`gogocash-admin-preview`, `gogocash-api-preview` on branch `preview`) |
| preview/production service maps | unique — no shared service IDs (#1087 class) |

Rollback target if this lane is ever re-pinned:
`sha256:4d491bccc33e8c93b9ae799f39bd645362eff2849726252d02e92b0e47d1702c`
(the #1247 pin of record), then `serviceInstanceDeployV2`.

## Authorized digest

Until the next deliberate cutover, the value for
`RAILWAY_EXPECTED_PREVIEW_APP_IMAGE` is:

```
ghcr.io/mygogocash/gogocash-app-web@sha256:ef7715d3de9237fa2d6ecc551436f6197912dd1d52d8bbdfe9a56ad22fb27d0c
```

## Gap this exposed

The guard compares live Railway against a digest supplied by the operator, and
the only record of the authorized value is a hand-written evidence file. A lane
promotion that re-pins without writing evidence leaves the register stale and
the next promote blocked on a false alarm — which is exactly what happened here
and cost a promote cycle to diagnose. Worth closing by having `images.yml` emit
the promoted lane digest as a committed artifact rather than relying on someone
remembering to write it down.
