# A recorded request body must not hold a key set to `undefined`

- Lesson: Build the body of a recorded request without the keys a step leaves out: drop every key whose value is `undefined` when the request is made (`defined()` in `admin/search/testing/search-recording-kit.ts`), never pass `{ term: undefined }` to `replay`. The harness writes the request into the recording as JSON, which has no such key, and compares the request it sends with the file using `toStrictEqual`, which tells `{ term: undefined }` from `{}`.
- Why: The first draft of the admin search recordings (#6402 Part 24) built "missing term", "missing shop id" and "no weight" requests that way. Recording compares nothing, so all of them passed when recorded, and the first replay failed 12 steps (`57-missing-term-is-refused`, `73-missing-shop-id-is-refused` and ten more) against files whose request was correct. The recordings were not wrong; the live request was.
- Source: #6816 (#6402 Part 24)
