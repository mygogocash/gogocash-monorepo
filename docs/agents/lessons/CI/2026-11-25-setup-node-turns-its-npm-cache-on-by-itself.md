# setup-node turns its npm cache on by itself, so every .depot job turns it off

- Lesson: actions/setup-node v5 and later (v7.0.0 here) restores `~/.npm` and saves it again in a post step whenever package.json names npm as its package manager, unless the step sets `package-manager-cache: false`. Every setup-node step under .depot sets it, and `scripts/ci-workflows.test.mjs` fails on one that does not, or on any setup action with a `cache:` input.
- Why: pre-deploy-verify, the images repin job and railway-config-drift restored that cache on preview and production pushes and on the schedule, before installing the Railway CLI, with Railway tokens in later steps. A pull request job can save that key, and the restore unpacks with `tar -P`.
- Source: #6768 (ci-cache-poison pre-push review, 25 Nov 2026)
