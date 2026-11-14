# Scan with no ignore file before you renew a Trivy waiver, because it may match nothing

- Lesson: Before renewing a `.trivyignore.yaml` entry, run the Trivy version pinned in `.depot/workflows/devsecops.yml` on a copy of the tracked files with no `--ignorefile`, and on a control lockfile that pins the waived package beside one the DB surely flags; if the entry matches nothing, delete it from `.trivyignore.yaml` and from `ACCEPTED_TRIVY_EXCEPTIONS` in `scripts/ci-workflows.test.mjs` instead of renewing it.
- Why: On 2026-11-14 both entries due 2026-11-15 were dead, because an override (#3579) had removed the grpc-js 1.9.16 purl two days after its waiver was written and GitHub had withdrawn the braces advisory on 2026-10-23; the expiry is enforced by that contract test, which fails on any date past `expired_at`, not by Trivy, which was already green with no ignore file.
- Source: #3579 (the override), #3872 (the api image drops braces); Assignment 12 (dev control, 14 Nov 2026)
