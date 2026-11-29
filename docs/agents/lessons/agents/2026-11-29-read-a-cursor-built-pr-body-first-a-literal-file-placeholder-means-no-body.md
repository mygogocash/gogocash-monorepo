# Read a Cursor-built PR's body first: a literal file placeholder means there is no body

- Lesson: Read a Cursor-built PR's body before anything else: a literal `$file:/tmp/pr-body.md` between the `CURSOR_AGENT_PR_BODY` markers means the agent never substituted its body file.
- Why: #7213 opened with an empty body, so none of the sections the brief names existed.
- Source: #7213 (`notes/reviews/7213-b19a6ef.md`)
