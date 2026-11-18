# Merging main into a PR that edits .gitleaks.toml conflicts on .gitleaks-baseline-metadata.json config_sha256 whenever main edited the toml too

- Lesson: Merging main into a PR that edits .gitleaks.toml conflicts on .gitleaks-baseline-metadata.json config_sha256 whenever main edited the toml too: recompute it with shasum -a 256 .gitleaks.toml after the merge, never take either side.
- Why: #6660 and main (#6463 Part 2) each added an allowlist entry and each re-pinned the hash.
- Source: #6660 ([6660-5b2f424])
