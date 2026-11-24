# Run setup-node before checking out untrusted code in jobs holding secrets

- Lesson: In any CI job that holds secrets, run `actions/setup-node` before checking out untrusted PR code.
- Why: `actions/setup-node`'s version probe runs `node`, `npm` and `yarn --version` in `GITHUB_WORKSPACE`; after `actions/checkout` of a PR, `yarn` 1.22 follows the PR's `.yarnrc` `yarn-path` and executes PR code that can prepend `GITHUB_PATH` for every later step.
- Source: #6969 (re-check H1, coordinator inbox)
