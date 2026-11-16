# A green Pre-deploy verify can be the preview lane

- Lesson: Check runs are per SHA, not per branch. When preview and production share a SHA, prove each service's newest deployment is SUCCESS and its meta.commitHash equals that SHA.
- Why: On 9 Nov 2026, during a GitHub webhook and Actions incident, a promote moved the production branch while Railway never deployed. A green Pre-deploy verify was the preview lane (REF_NAME).
- Source: #6655 (this PR), coordinator's notes, 9 Nov
