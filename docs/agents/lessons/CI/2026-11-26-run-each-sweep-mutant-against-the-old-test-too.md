# Run each sweep mutant against the old test file too

- Lesson: When a test gains a wider matcher, run each new mutant against the old test file as well, and keep only mutants the old file lets through. A mutant whose own words contain the pattern proves nothing: `docker buildx --builder depot bake` and `depot --config /tmp/depot bake` both hold the words `depot bake`, so the old `\bdepot\s+(bake|build)` caught them by accident.
- Why: Two traced forms from #7034's first pass were first written that way, and only the run against main's test file showed it. Renamed (`--builder remote`, `--config /tmp/cfg`), both pass main's test file and fail the new one.
- Source: #7034 first pass F3 (26 Nov 2026)
