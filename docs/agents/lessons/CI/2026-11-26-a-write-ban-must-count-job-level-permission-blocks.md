# A write ban must count job-level permission blocks

- Lesson: A test that claims "nothing in this workflow may write" must count job-level `permissions:` blocks too. The one-`permissions:`-line pin does that.
- Why: #7040's first pass required a write ban to count job-level `permissions:` blocks, and the one-`permissions:`-line pin does that.
- Source: #7040 (`notes/reviews/7040-fb0929e-firstpass.md`)
