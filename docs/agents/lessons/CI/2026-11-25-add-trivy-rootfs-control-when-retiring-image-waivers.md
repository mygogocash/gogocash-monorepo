# Add a trivy rootfs control when retiring a waiver that covers images.yml

- Lesson: When a waiver retirement must hold for `images.yml`, add a `trivy rootfs` control covering the installed `node_modules/*/package.json` manifests (the `node-pkg` analyzer `trivy image` uses) plus a known positive control such as `lodash` 4.17.15, extending `docs/agents/lessons/CI/2026-11-14-scan-with-no-ignore-file-before-renewing-a-waiver.md`.
- Why: A lockfile control (`trivy fs`) exercises only the filesystem analyzer and does not prove the `node-pkg` image analyzer is clean.
- Source: #6995 (`notes/reviews/6995-a70f11d.md`)
