# GHCR refuses the Depot job token for pulls and for pushes

- Lesson: On Depot CI the `packages` permission key is accepted, and GHCR still refuses the job token for pulls and for pushes. A GHCR read that uses the job token fails on every run until a separate registry credential exists.
- Why: #7033's review found a workflow that expected `packages` to let the job token pull from GHCR.
- Source: #7033 (`notes/reviews/7033-f591a66.md`)
