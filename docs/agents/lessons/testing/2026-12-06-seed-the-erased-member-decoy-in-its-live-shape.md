# Seed the erased-member decoy in its live shape

- Lesson: Wherever a read or write filters on both `deletion_requested_at: null` and `anonymized_at: null`, seed the erased-member decoy as an erased member is stored: `anonymized_at` set and `deletion_requested_at` cleared. A decoy that is erased and still pending deletion fails both predicates at once, so `deletion_requested_at: null` alone drops it and `anonymized_at: null` is pinned only by the recorded command, which a Postgres recorded replay does not compare.
- Why: In #8015, step 30's member 4 kept `deletion_requested_at` beside `anonymized_at`, so the daily sweep's member read without `anonymized_at: null` (M07) replayed 28 of 28 with the commands left out. Seeded as `memberRow(4, { anonymized_at: ERASED })`, the same mutant fails step 30 by its answer, which gains member 4, and the 28 committed recordings stay valid.
- Source: #8015
