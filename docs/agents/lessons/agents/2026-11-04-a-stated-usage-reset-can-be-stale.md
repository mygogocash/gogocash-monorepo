# A stated usage reset can be stale

- Lesson: Test a stated usage-limit reset with one cheap resume. It fails in seconds if the limit still holds. Every resume must say to restore the scratch first. A one-off 403 that the organization disabled subscription access can be transient: send the same resume again.
- Why: On 4 Nov a notice said the limit resets at 11:30, and a resume at 07:20 went through. A stopped reviewer or planner may still hold a live mutant. One oauth_org_not_allowed 403 cleared when the same resume was sent a minute later.
- Source: #6655 (this PR), coordinator's notes, 4 Nov
