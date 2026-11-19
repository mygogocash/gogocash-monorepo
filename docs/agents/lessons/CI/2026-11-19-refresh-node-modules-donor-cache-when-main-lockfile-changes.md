# Refresh the main-current node_modules donor cache whenever main package-lock.json changes

- Lesson: Rebuild the shared `gogocash-nm-donor/main-current` cache whenever `package-lock.json` changes on `main`.
- Why: Reviewers copy the donor without running `npm install`; after `kysely` left `apps/api` in `#6685`, a stale donor tree risked failing specs that import newer dependencies.
- Source: #6801 (6801-fbdc266)
