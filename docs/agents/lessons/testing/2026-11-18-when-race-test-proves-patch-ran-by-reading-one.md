# When a race test proves a patch ran by reading one field it writes (`occurred_at`)

- Lesson: When a race test proves a patch ran by reading one field it writes (`occurred_at`), assert every field the patch writes.
- Why: In the #6730 review, dropping `received_at` from `patchConfirm` survived the contract, both races, the recorded spec and the unit spec (pre-existing since #6712).
- Source: #6730 ([6730-b3bd7b4])
