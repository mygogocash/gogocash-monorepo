# The flagged-true sweep counts a matcher in a contract file too

- Lesson: `audit/system-flag-source-inventory.spec.ts` matches the text `flagged: true` (and `flagged = true`) anywhere in a non-spec file outside `testing/` and `test-support/`: in an `expect(...).toMatchObject({ flagged: true })`, in event metadata and in a comment, not only in a stored row. A shared `*.port.contract.ts` keeps the literal in one `testing/` constant (`export const FLAGGED = { flagged: true } as const;`) and spreads it (`{ ...FLAGGED, flag_source: 'admin' }`), and builds flagged rows with `testing/` helpers; grep the file with `\bflagged\s*[:=]\s*true\b` before the audit run.
- Why: The #6405 Part 2 contract had eleven such texts in matchers and event metadata after its rows had already moved to `testing/transaction-flag-rows.ts`; the earlier lessons speak of stored rows only, which reads as if a matcher were safe.
- Source: #6405 (Part 2, `admin/transactions/transactions.port.contract.ts`)
