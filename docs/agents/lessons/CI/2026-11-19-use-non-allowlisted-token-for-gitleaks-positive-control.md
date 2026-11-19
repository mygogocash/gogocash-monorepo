# Use a non-allowlisted token shape for gitleaks positive controls

- Lesson: Build a `gitleaks` positive control from a token shape `gitleaks` does not allowlist (a random `ghp_` prefix plus 36 alphanumerics), never the AWS documentation example key.
- Why: The AWS documentation example key exits 0 under `gitleaks`, making a broken scan look clean.
- Source: #6786 (6786-4236c6a)
