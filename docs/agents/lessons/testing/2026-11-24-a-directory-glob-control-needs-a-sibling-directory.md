# Include a sibling directory in negative controls for directory globs

- Lesson: Always include a sibling directory (`<dir>X/a`) alongside sibling files in negative controls for directory globs such as `<dir>/**`.
- Why: With only a sibling file (`<dir>X`), a broken wildcard glob `<dir>*/**` still refuses to match and survives the negative control.
- Source: #6986 (`notes/reviews/6986-fcf6337.md`)
