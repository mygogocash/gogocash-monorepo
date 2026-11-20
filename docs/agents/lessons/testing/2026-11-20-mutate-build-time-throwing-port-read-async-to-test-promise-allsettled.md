# Mutate a build-time-throwing port read to async and pin rejection of the caller's list

- Lesson: When a PR claims a port read still throws at build time like the old `Promise.allSettled` array, make that port read `async` as a mutant across every spec; if it survives, require a unit test whose model `find` throws immediately (the port must throw and the list must reject).
- Why: On #6819, mutant M02 survived 7 specs and 102 recordings and died only to a 2-test probe.
- Source: #6819 (6819-fb53cef)
