# Never list or read secret stores, even names only

- Lesson: Treat a names-only listing of a secret store as a read of the store; state in briefs to never list or read Depot, GitHub, Railway or Expo secrets, names included.
- Why: #7058's reviewer ran `depot ci secrets list` to verify a comment even though no value was printed.
- Source: #7058 (`notes/lessons-inbox.md`)
