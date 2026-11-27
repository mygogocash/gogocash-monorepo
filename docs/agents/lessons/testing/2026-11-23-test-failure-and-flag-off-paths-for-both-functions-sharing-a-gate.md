# Give every function sharing a gate its own failure and flag-off recording steps

- Lesson: When two functions share a gate (such as `firebaseLoginHeldByAnotherAccount` and `firebaseLoginHeldByAnyAccount`), give each its own recorded step for the store failure path and for the flag-off path with a holder matched only via the flag.
- Why: In #6906, only the `Another` variant pinned the retired-lookup failure and flag, letting mutant M26 on the `Any` variant swallow errors unnoticed.
- Source: #6906 (6906-119d26d.md), 23 Nov 2026
