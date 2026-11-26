# Mutate the state-missing fallback when tests inject synthetic runner state

- Lesson: Also mutate the "state missing" fallback path whenever tests inject synthetic runner state.
- Why: Because the live runner always supplies that state, a fail-closed fallback is easy to leave unpinned.
- Source: #7003 (`notes/reviews/7003-2e3bb07.md`)
