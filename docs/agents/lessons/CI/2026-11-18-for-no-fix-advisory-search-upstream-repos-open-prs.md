# For a no-fix advisory

- Lesson: For a no-fix advisory, search the upstream repo's open PRs by CVE id, not only the PR the advisory references, and note which release lines each fix covers.
- Why: GHSA-fc5q-39xc-vjpf references picomatch#194, an unrelated ? parsing fix; the ReDoS fixes are #237, #238, #246 (2.x), #254 and #257 to #261, all open on 2026-11-18.
- Source: #6781 ([6781-f65abc6])
