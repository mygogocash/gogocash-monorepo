# Staging smoke red can be a detached app host

- Lesson: Confirm the body is still that Railway 404 before dismissing a red Staging smoke. Any other failure is real. It is not a promote blocker: promote requires the CI gate, Release readiness, and Pre-deploy verify, which smokes https://preview.gogocash.co.
- Why: Through 23 Oct 2026, and failing since at least 21 Oct, Staging smoke / HTTP smoke failed because https://app-staging.gogocash.co/ returned Railway {"message":"Application not found"}. The API and admin steps passed.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
