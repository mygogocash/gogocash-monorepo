# A pull request job can save any cache key, so a push restores none

- Lesson: On Depot CI, treat every cache key as one a pull request can write, `main-` keys included. A key namespace is a label, not a boundary. So a push restores no cache entry (the setup composite, devsecops trivy-fs), and the cache writer runs `npm ci` from a clean tree and saves only what it built.
- Why: Probe #7012's own pull_request job (Depot run jc4pxdzsr0) saved `probe-cache-scope-20261125`, and a main-ref run (6llv8gh4mz) restored the same bytes. Pull request runs also run the workflow files they edit (#6994's run rxxgq1kcqn ran the jobs it added). actions/cache unpacks with `tar -P`, so a planted entry can write outside its path in a main job.
- Source: #6768 (probe #7012, 25 Nov 2026)
