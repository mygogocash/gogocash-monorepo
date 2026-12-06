# Run a repo-wide source guard from a script CI runs on every PR, not from one workspace's suite

- Lesson: A test that walks other workspaces' source (for example every `apps/*/src`) only runs when its own workspace's CI job runs. Put such a guard in a `node --test` file under `scripts/` and add it to an npm script that CI and pre-push already run on every change, such as `test:dependency-hygiene` in the `repo-wide` job. That needs no `.depot` change. Keep the guard's pattern in one module that other checks import, so a parity test compares against it instead of reading another test's source.
- Why: `noHardcodedFirebaseSecrets` lived in the admin Vitest suite, so a Google API key added by a customer-app PR failed the next admin PR instead of its own. A key containing a placeholder word such as `dummy` also passes gitleaks, whose global allowlist skips those words for every rule.
- Source: #7352
