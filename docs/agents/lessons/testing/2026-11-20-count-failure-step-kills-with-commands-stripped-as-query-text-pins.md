# Count failure-step-only mutant kills with commands stripped as query-text pins

- Lesson: When auditing decoy rows by deleting `effects.commands` in a scratch copy of `recorded-response.ts`, remember that failure steps store the failed call's arguments (including whole aggregation pipelines); count a kill resting only on failure steps as a text pin rather than an answer-visible decoy.
- Why: On #6823, S01's decoy `10.203.0.113` missed the dotted prefix, A35's decoys were gone, and OA4–OA6 died only on step 804's failed-call argument text.
- Source: #6823 (6823-02cfda8)
