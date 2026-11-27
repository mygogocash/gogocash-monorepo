# Strip YAML comments only outside quoted scalars

- Lesson: Strip YAML comments only outside quoted scalars. A line-based stripper that cuts at `(^|\s)#` splits a flow-style step at a hash inside a quoted value, and the `uses:` after it disappears from every count.
- Why: #7023's first pass showed a quoted " #" inside a step hiding the action from the ban list.
- Source: #7023 (`notes/reviews/7023-f5d514f-firstpass.md`)
