# A step that reads check runs of its own name on its own commit sees its own job's run

- Lesson: A workflow step that reads the check runs of its own job's name on its own commit also lists its own job's run, queued or in progress, so a rule that every run of that name passed must leave out the runs not yet completed (or this job's own run), and the test fixtures must include that run, with the name and `external_id` of main's run.
- Why: Depot creates a job's check run when the job starts. The DevSecOps lane reuses (gitleaks, semgrep, trivy-fs) required every accepted run of their name to have passed, saw their own in-progress run on every preview and production push and never reused, while tests without that run passed.
- Source: #7064 (second review, finding M1), 26 Nov 2026
