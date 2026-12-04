# Send referral copy as whole en/th pairs in a save fixture

- Lesson: A referral programme save fixture must fill or clear both halves of each copy pair (`cash_tag`, `cash_lead`, `cash_body`, `cash_fine`). `validateReferralProgrammeCopy` in `apps/api/src/point/referral-programme-copy.ts` refuses a save that fills one language and leaves the other empty.
- Why: The refusal happens after the service reads the stored programme, so the step records a single read and a 400. It does not record the update and audit transaction that the step was written for. In #6403 Part 10, PR A, eight steps recorded the wrong path until the fixture sent the full Thai text and cleared the whole `cash_lead` pair.
- Source: #6403 Part 10, PR A, the first record run of `referral-bonus.recorded.mongo.spec.ts`.
