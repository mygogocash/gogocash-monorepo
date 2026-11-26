# A per-push diff gate keys its concurrency on the commit

- Lesson: A workflow that checks only what its own push changed keys its concurrency group on the lane and the commit (`<name>-${{ github.ref }}-${{ github.sha }}`), never on the ref alone with `cancel-in-progress: true`. In `scripts/ci-workflows.test.mjs`, substitute the group's expressions for two commits, two lanes and two runs of one commit, so an edit to the pinned text still meets the rule.
- Why: `pre-deploy-verify.yml` keyed on `github.ref`, so a newer preview push cancelled the older push's run, and the newer run waited only for its own services, so the older push's API redeploy could go unverified. `perf-budgets.yml` had the same class (#3359 review M1, fixed in #5666).
- Source: #5677
