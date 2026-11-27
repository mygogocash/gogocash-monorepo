# A two-dot path diff is not monotonic in its base

- Lesson: `dorny/paths-filter` diffs `pull_request.base.sha..merge` on a pull request and `before..sha` on a push, both as two-dot compares. A two-dot diff is not monotonic in its base: an older base can miss a file the merge commit contains. On a Depot pull-request run, `github.sha` is the merge commit, fetched by SHA. With an empty token the filter diffs `base.sha` against that merge commit, and `base.sha` can equal the merge commit's first parent.
- Why: #7040's first pass showed the two-dot miss. On #7029 and #7040, `base.sha` equalled the merge commit's first parent.
- Source: #7040, #7029 (`notes/reviews/7040-fb0929e-firstpass.md`, `notes/reviews/7040-fb0929e.md`)
