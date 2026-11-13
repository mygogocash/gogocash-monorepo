# A claim's partner reason lands in four places, and the contract already has a rejectionReason

- Lesson: The member-facing claim reason is `rejectionReasonType` (a fixed list), not `rejectionReason`, which is the admin's free text already on `MissingOrderClaim`. A new reason touches the API list (`missing-order-rejection-reason.ts`, with its parity spec), the contracts copy (`packages/contracts/src/missing-order.ts`), the app line map (`CLAIM_REASON_LINES` in `missingGuideModel.ts`) and the en/th/vi catalogue keys. Grep the contract type for a field name before adding one.
- Why: Reusing an existing field name silently mixes admin notes into member copy; a missed map leaves the member on the general line.
- Source: #3115 (missing-order claim flow: 13 Nov 2026)
