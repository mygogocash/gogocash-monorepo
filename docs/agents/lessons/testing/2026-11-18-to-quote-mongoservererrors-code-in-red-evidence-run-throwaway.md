# To quote a MongoServerError's code in RED evidence

- Lesson: To quote a MongoServerError's code in RED evidence, run a throwaway probe spec in the RED clone that records `code` and `codeName`; jest prints only the message.
- Why: In the #6730 review, jest showed "would create a conflict"; the probe showed code 40 ConflictingUpdateOperators and 0 rows for both billable and non-billable confirms.
- Source: #6730 ([6730-b3bd7b4])
