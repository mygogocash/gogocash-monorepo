# Mutate the actual risk-tier.config.json the CLI tests load and verify sha256 restore

- Lesson: When running mutants against risk-tier tests that spawn the CLI with no `--config` flag, mutate `scripts/risk-tier.config.json` in place (not an unopened scratch copy), restore with `git checkout --`, and verify `git hash-object` matches the pre-mutant blob.
- Why: Because the tests load `resolve(here, 'risk-tier.config.json')`, mutating a scratch copy leaves every test green while deleting real rules drops pass counts from 21 to 19.
- Source: #6986 (`notes/reviews/6986-fcf6337-firstpass.md`)
