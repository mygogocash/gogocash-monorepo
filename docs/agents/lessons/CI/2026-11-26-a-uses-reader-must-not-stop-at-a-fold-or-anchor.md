# A uses reader must not stop at a fold or an anchor

- Lesson: A `uses:` reader that takes the first token after the colon sees `>-` or an anchor, not the action. Keep a strict pin (`./path` or `owner/repo@` plus 40 hex digits) over every active workflow file, not only `.depot`.
- Why: #7023's binding review found a folded `uses` value that the token reader never treated as an action.
- Source: #7023 (`notes/reviews/7023-f5d514f.md`)
