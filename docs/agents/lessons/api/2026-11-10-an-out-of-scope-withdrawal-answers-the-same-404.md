# An out-of-scope withdrawal answers the same 404 as a missing id

- Lesson: On a country-scoped admin read (the WebMCP withdrawal detail), an out-of-scope parent and a companion in any market answer the same 404 and message as a missing id. Only the empty-assignment 403, which fires before any read, may differ. Pin all three in the HTTP spec.
- Why: A different status or message for an out-of-scope id tells an admin in one market that the withdrawal exists in another.
- Source: #6039 security review (High, existence oracle)
