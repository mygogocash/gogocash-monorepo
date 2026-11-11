# Test the call after a failed check, not only the failed call

- Lesson: When code caches the result of a check (an index-ready flag, a probe) and the check can fail, assert the next call as well as the failed one: a second call inside the cache window must be refused as the first was, without asking again, and a call after the window must look again. Try a mutant that leaves the cached flag true on the error path to see the assertion fail.
- Why: In #5813 the spec fired one skip after an index list could not be read and passed, while a mutant that left the cached ready flag true on that path survived: the failed call was refused but every skip in the next five minutes would have been written with no unique key.
- Source: #5813 (mutation run on `NotificationSkipCounterService.checkIndex`)
