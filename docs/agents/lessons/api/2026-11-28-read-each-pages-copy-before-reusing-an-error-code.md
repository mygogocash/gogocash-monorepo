# Read what each client page shows for an error code before a new refusal reuses it

- Lesson: Before a new refusal reuses an existing error code, read every client's copy for that code (for the customer inbox: `CODE_COPY` in `apps/admin/src/components/customer-inbox/customerInboxModel.ts`, and `writeOutcome` in the redesign's `inboxModel.ts`). If that copy says something else, answer with no code and staff-safe words, which both inbox pages show as they show the window-closed 403, or add a new code with its own copy.
- Why: #7149's first fix for a retry whose route had changed answered `IDEMPOTENCY_KEY_REUSED`. The old inbox panel shows that code as "submitted with different text ... Edit the reply to send it as a new message", and an edit sends under a new key: the second send the refusal was meant to prevent. A pre-push review caught it.
- Source: #7149 (fix round 1, pre-push review)
