# Fail each compensating call alone and isolate each conjunct of error classifiers

- Lesson: Give every non-transactional compensating store call a step where it fails on its own, and give every conjunct of an error classifier a case differing in that field alone.
- Why: In #6918, compensating delete and ownership reads never failed and `IllegalOperation` `code`/`codeName` checks had no isolated cases, letting six best-effort mutants and two classifier drops pass all 93 tests.
- Source: #6918 (6918-c413b75.md), 23 Nov 2026
