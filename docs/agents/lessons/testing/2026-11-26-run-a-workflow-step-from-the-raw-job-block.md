# Run a workflow step's script from the raw job block, not the comment-stripped one

- Lesson: To execute a `.depot/workflows` step in `scripts/ci-workflows.test.mjs`, take its script with `stepRunScript(rawJobBlock(...))`; `jobBlock` drops everything after a ` #`, which is right for matching text and wrong for running it.
- Why: `jobBlock` cut automerge's `echo "PR #$pr has ..."` to `echo "PR `, so bash failed with a syntax error before the step's logic ran, and a test built that way proves nothing about the step.
- Source: #7064 (the workflow readers of the check-run app pin), 26 Nov 2026
