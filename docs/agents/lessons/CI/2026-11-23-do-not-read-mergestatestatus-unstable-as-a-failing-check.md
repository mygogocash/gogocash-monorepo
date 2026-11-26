# Do not read mergeStateStatus UNSTABLE as a failing check without reading check-runs

- Lesson: Never treat `mergeStateStatus: UNSTABLE` alone as a failing CI check; inspect `gh api repos/<owner>/<repo>/commits/<sha>/check-runs` and the combined commit status.
- Why: On #6876 at `b2cfee724d`, `mergeStateStatus` reported `UNSTABLE` while every check run passed and combined status was `pending` with 0 contexts.
- Source: #6876 (6876-b2cfee7.md), 23 Nov 2026
