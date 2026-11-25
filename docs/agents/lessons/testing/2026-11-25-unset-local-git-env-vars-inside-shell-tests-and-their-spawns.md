# Unset local git env vars inside shell scripts and scrub their Node spawns

- Lesson: Start any shell script or shell test that invokes `git` with `for v in $(git rev-parse --local-env-vars); do unset "$v"; done` (as `.githooks/pre-push` does), and ensure any Node spawn starting that script passes a scrubbed env.
- Why: Static JS/TS scanners only see Node spawns whose first argument is literal `"git"` and miss `git` invocations inside shell scripts.
- Source: #6991 (`notes/reviews/6991-6e2ed34-firstpass.md`, `notes/reviews/6991-6e2ed34.md`)
