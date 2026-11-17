# Pin a workflow's triggers as the exact set of on keys

- Lesson: Pin a workflow's triggers by comparing the whole set of its `on:` keys with the expected set, not with `doesNotMatch(/pull_request:/)`. Give `permissions:` and secrets the same exactness: one `permissions:` line holding only the expected entry, and `\bsecrets\b` instead of `secrets\.`, so that `secrets['NAME']` is caught too.
- Why: On #6699, a `pull_request_target`, a `merge_group` and a `workflow_run` trigger each passed a `doesNotMatch(/pull_request:/)` check, and each would run the suite on pull-request activity.
- Source: #6699
