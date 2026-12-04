# A workflow scan must cover the local actions the workflows use

- Lesson: The files in `.depot/workflows` and `.github/workflows` are not all the workflow code that runs: a workflow also runs local composite actions (`uses: ./.depot/actions/<name>`) and can call local reusable workflows. Give the scanner the action folders too, and keep a test that reads every local `uses:` in the scanned files and fails when it names a file the scan does not list.
- Why: The first #7439 zizmor step listed only the two workflow folders, so `.depot/actions/setup-node-monorepo/action.yml`, which `ci.yml` and seven other Depot workflows run, was never scanned. It has no High finding today, but a future one would have passed the gate.
- Source: #7439 Part A (review round 1, M1)
