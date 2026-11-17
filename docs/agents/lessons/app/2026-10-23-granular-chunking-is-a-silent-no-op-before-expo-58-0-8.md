# Granular chunking is a silent no-op before expo 58.0.8

- Lesson: `experiments.chunking.mode` `granular` needs `@expo/cli` >= 58.1.7, `@expo/metro-config` >= 58.0.12, and expo >= 58.0.8, and the lockfile that day (expo 58.0.7, cli 58.1.6, metro-config 58.0.11) stayed a silent no-op with the same `__common` hash and no warning.
- Why: Bumping only the cli and metro-config exports the route chunks, but the old runtime asks for one comma-joined chunk URL and the server returns the SPA shell, so the page is blank. Verify in a browser that route chunks load, and remember `.npmrc` `min-release-age=7` rejects a version still inside the 7-day hold.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
