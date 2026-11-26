# gitleaks 8.30.1 scopes a top-level allowlist with targetRules, and a global path skips the whole file in dir mode

- Lesson: A top-level `[[allowlists]]` entry is rule-scoped only through `targetRules`. gitleaks 8.30.1 ignores a `rules` key, so the block is global. Any global entry's `paths` makes `gitleaks dir` skip the whole file, whatever `condition` and `regexes` say. Prove the scope with a file in that path that must still be flagged. Zero findings cannot tell a line-scoped allowlist from a skipped file.
- Why: #6920's first fix used `rules = ["generic-api-key"]`. The scan that gates the PR (`gitleaks dir`) then skipped all 124 legal-document recordings, while the config text said it did not.
- Source: #6920
