# A retried promote can leave preview without its gates

- Lesson: After a preview push, list the workflows for that SHA. A green check-run list is not Images and Pre-deploy verify.
- Why: On 9 Nov 2026 a GitHub incident made anonymous release downloads return HTTP 504, so the gitleaks install and the app-web PostHog CLI bake failed before any scan. Retrying DevSecOps and the promote job moved preview, and that push started only the hidden-code scan. Images and Pre-deploy verify never ran, so the preview app stayed on an older image.
- Source: #6655 (this PR), coordinator's notes, 9 Nov
