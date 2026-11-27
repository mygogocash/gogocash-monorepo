# Scrub git spawns and remove whole-file static-scanner allow-list exemptions

- Lesson: When an allow-listed file is unlocked, pass `scrubGitEnv` on its remaining calls and remove its whole-file exemption from the static git-spawn scanner.
- Why: Because the allow-list is file-wide, any future `git init` or `git config` added anywhere in an exempted file (such as `scripts/risk-tier.mjs`) will not be caught.
- Source: #6991 (`notes/reviews/6991-6e2ed34-firstpass.md`)
