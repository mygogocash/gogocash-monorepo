# A Depot build sweep matches Docker-routed builds, continued lines and the CLI setup

- Lesson: A test that pins every Depot build step must also match `depot configure-docker` and the Docker builds it routes to Depot (`docker build`, `docker buildx build` or `bake`, `docker compose build`, Docker's build actions), `depot/setup-action`, root npm scripts that run `depot bake` or `depot build`, and commands continued with `\`, joined before the match. Say in the test that it sees written forms only.
- Why: After `depot configure-docker`, a plain `docker build` builds in the project `depot.json` names, and `depot \` with `bake ...` on the next line is one command. Both passed #7026's sweep as surviving mutants (binding review R4, first pass M3 and M4). Code a step runs can still build with the job's `DEPOT_TOKEN`, so the sweep catches honest mistakes, not a hostile pull request.
- Source: #7026 review L2 and first pass F3 (25 Nov 2026)
