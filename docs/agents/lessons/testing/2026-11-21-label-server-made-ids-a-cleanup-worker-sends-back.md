# Label the server-made ids a cleanup worker sends back in its filters

- Lesson: In a route recording that runs the policy cleanup worker, an upserted cleanup or registry row gets its `_id` from the server (the real clock and the server's machine bytes), and the worker then sends that id in its `findAndModify` filters, so the commands and the wire texts hold a random id even when the row changes leave inserted ids out. Label each id the process did not mint (`server-made-<n>`, by first appearance in the ordered commands), reuse the labels in the wire texts and the rows, and fail the step when such an id appears anywhere else first.
- Why: The first probe of `PATCH /admin/update-category/:id` with an image recorded `{"_id":{"$oid":"6b00fe5b0fe270b156287d7c"}}` in the quarantine filter; a re-record would have differed on every run.
- Source: #6866 (#6402 Part 24c)
