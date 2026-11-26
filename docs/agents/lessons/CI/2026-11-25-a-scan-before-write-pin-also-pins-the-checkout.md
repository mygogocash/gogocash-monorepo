# A scan-before-write pin also pins the checkout

- Lesson: When a job scans `$GITHUB_SHA` for hidden code and then builds or saves, pin that its one checkout takes no input (no `ref:`, no `repository:`) and that nothing between the scan and the write can change the tree.
- Why: `check-hidden-code.mjs --ref "$GITHUB_SHA"` reads the commit from the object store, not the workspace. A checkout `with: ref: preview` let the docker-cache bake build preview's tree after the scan of the pushed commit, and every test passed (#7026 review, probe R5).
- Source: #7026 review L3 (25 Nov 2026)
