# Wrap runMongoTests spawnImpl in a short driver for -t or Babel coverage runs

- Lesson: `scripts/mongo-test-replset.mjs` exports `runMongoTests(specs, { buildPath, spawnImpl })`; wrap `spawnImpl` in a small driver to append Jest flags such as `-t` or `--coverage --coverageProvider=babel --coverageDirectory=<abs>` instead of bypassing the runner.
- Why: Wrapping `runMongoTests` keeps the pinned hash-checked `mongod`, RAM disk, and "every spec file ran a test" guard intact for single-step and coverage runs on #6875.
- Source: #6875 (6875-9e1416c.md), 23 Nov 2026
