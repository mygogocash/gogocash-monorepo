# Wrap adapter duplicate and rethrow tests in captureEveryLog

- Lesson: When a port's "nothing is logged" test runs the service over a stub port, also wrap the adapter's duplicate and rethrow tests (or the in-memory contract) in `captureEveryLog`.
- Why: In #6933, an adapter `console.warn` leaking the member id and drawn app user id passed every CI spec and died only in two recorded steps skipped by PR CI.
- Source: #6933 (6933-d3e117a.md), 23 Nov 2026
