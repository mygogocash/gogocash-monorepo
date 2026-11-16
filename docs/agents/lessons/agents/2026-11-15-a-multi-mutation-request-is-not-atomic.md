# A multi-mutation request is not atomic

- Lesson: Treat a GraphQL request with several mutations as not atomic. Set Priority, Start, and Target with setIssueFieldValue, because updateProjectV2ItemFieldValue refuses those org issue fields. An empty fieldValueByName("Priority") does not mean the field is unset: the value is a ProjectV2ItemIssueFieldValue.
- Why: On 15 Nov 2026 the date mutations in one request failed and the other five mutations still applied.
- Source: #6655 (this PR), coordinator's notes, 15 Nov
