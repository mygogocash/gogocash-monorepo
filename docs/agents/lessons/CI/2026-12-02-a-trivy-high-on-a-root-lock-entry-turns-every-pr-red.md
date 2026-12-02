# A Trivy HIGH on a root lock entry turns every PR red

- Lesson: When `DevSecOps / Release readiness` fails on main, read the Trivy filesystem job first (`depot ci diagnose --org rf185j2sr5 --workflow <id>`). A new advisory against a root `package-lock.json` entry fails every open PR's gate at once. Fix it on main with the smallest bump inside the advisory's fixed line, move any range-keyed override that pins the old version, and add a hygiene test in `scripts/dependency-hygiene.test.mjs` that fails on the old version.
- Why: on 2 Dec 2026 CVE-2026-140008 (minimatch, fixed in 11.0.7) failed Trivy on main 1a416550 because the `minimatch@>=7 <11.0.1` override pinned 11.0.3. The merge train then stopped #7384 on a red Release readiness even though `CI / CI gate` passed.
- Source: this PR
