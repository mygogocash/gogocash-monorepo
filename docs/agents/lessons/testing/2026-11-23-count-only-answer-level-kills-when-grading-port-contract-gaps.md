# Count only answer-level kills when grading a port-contract gap

- Lesson: When grading a port-contract gap, count only answer-level kills rather than specs comparing built filters or driver commands, because adapter filter tests pin only the MongoDB adapter while a Stage 2 adapter keeps only the contract.
- Why: In #6856 re-check 3, blank and lower-case market widenings died in CI by command text only and passed both contract runs at every read.
- Source: #6856 (6856-4572e8d-r3.md), 23 Nov 2026
