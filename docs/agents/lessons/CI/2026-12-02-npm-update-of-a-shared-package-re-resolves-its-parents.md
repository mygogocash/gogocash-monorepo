# `npm update <name> --package-lock-only` re-resolves the parents' subtrees

- Lesson: To move one transitive package after raising its override, run `npm update <name> --package-lock-only` for that package alone, then diff the lockfile's package list against main before committing. Updating a package that many parents depend on (such as `ws`) re-resolves those parents' own subtrees, so unrelated nested copies appear. Where that happens, regenerate the lock without that package and copy only its own entries across, then check the result is stable with `npm install --package-lock-only`.
- Why: on 2 Dec 2026, `npm update ws websocket-driver --package-lock-only` also added `@expo/cli/node_modules/glob` 13.0.7, `minimatch` 10.2.6, `lru-cache` and `path-scurry`, which the glob hygiene test forbids (glob 13 inlines an unpatched minimatch). `npm update websocket-driver` alone moved only websocket-driver, websocket-extensions and the hoisted ws.
- Source: this PR
