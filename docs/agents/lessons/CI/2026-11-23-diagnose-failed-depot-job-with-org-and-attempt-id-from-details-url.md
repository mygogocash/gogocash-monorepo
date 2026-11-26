# Use depot ci diagnose with org and job id to get the attempt id for depot ci logs

- Lesson: When GitHub check-run annotations say only "script exited with code 1", extract the org and job IDs from `details_url`, run `depot ci diagnose --job <job> --org <org> -o text`, and fetch raw output with `depot ci logs <attempt-id> --org <org>`.
- Why: On #6874, the Semgrep finding was absent from the GitHub check-run API and only surfaced via `depot ci diagnose` and `depot ci logs`.
- Source: #6874 (6874-d0a2ca1.md), 23 Nov 2026
