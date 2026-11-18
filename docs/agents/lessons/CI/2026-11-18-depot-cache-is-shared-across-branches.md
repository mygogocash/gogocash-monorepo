# Depot Cache is shared across branches, and a job env cannot drop its token

- Lesson: Treat every Depot cache entry as writable by any job, pull requests included. Save caches only from ci.yml cache-writer (push to main, after the hidden-code scan), and blank TURBO_TOKEN in a step `env:` or through GITHUB_ENV: a job-level or workflow-level `env:` leaves the token Depot injects in place.
- Why: main restored a .turbo entry and its node_modules entry that pull request runs had saved (#6685's run saved the node_modules key main then used). Probes showed the injected token (the same value under TURBO_TOKEN, DEPOT_TOKEN, DEPOT_CACHE_TOKEN and three more names, also written to four files in $HOME) uploads turbo artifacts, and a plain run step can create an Actions cache entry with ACTIONS_RUNTIME_TOKEN. Notes: gogocash-pipeline/notes/ci-cache-guard-2026-11-18.md.
- Source: #6768 (item 2)
