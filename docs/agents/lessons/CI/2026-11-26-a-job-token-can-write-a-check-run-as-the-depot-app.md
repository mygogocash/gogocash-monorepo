# A job token can write a check run as the Depot app

- Lesson: On Depot, a same-repo pull-request job writes check runs as the app that writes the real ones. A workflow with `checks: write`, and a job with no `permissions` block, can create a check run (HTTP 201). A declared `permissions` block that omits `checks` is refused (HTTP 403). An app-id pin cannot tell those runs from a real gate run until real runs come from a separate checks app. A test that says nothing in the workflow may write must count job-level `permissions` blocks, not only one permissions line.
- Why: #7054 created a check run from a pull-request job that declared `checks: write`. #7057 created one from the default job token and was refused when the block omitted `checks`. #7040's first pass found the same app on every job token.
- Source: #7054, #7057, #7040 (`notes/lessons-inbox.md`, `notes/reviews/7040-fb0929e-firstpass.md`)
