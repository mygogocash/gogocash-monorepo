# Verify upload stubs satisfy isMulterUploadFile before trusting no-media-call assertions

- Lesson: Before trusting "no media call" assertions on refused saves, verify that the test upload object satisfies the service predicate (`isMulterUploadFile` requires `buffer` or `path`) and that an allowed save in the same harness logs a media call.
- Why: An upload stub that the service ignores makes every "uploads nothing" assertion vacuous (#6872).
- Source: #6872 (6872-31ee306.md), 23 Nov 2026
