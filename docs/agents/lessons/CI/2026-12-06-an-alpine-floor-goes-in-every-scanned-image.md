# An Alpine CVE floor goes in every image the Images job scans, not only the one that failed

- Lesson: the Images job scans both gogocash-app-web (nginx:alpine) and gogocash-api (node:alpine), and both bases ship Alpine's busybox. When a base package CVE fails one candidate, add the floor to the runtime `apk add --no-cache --upgrade` line of every scanned Dockerfile (`images=(...)` in `.depot/workflows/images.yml`), not only the one in the failing log. In the api image, a dev-only npm package still ships because the runtime copies the build stage's node_modules whole; if `npm ls <pkg> --omit=dev` is empty and nothing imports it, delete it with `rm -rf` after that copy, as for TypeScript and happy-dom.
- Why: #7634 floored busybox for app-web on 5 Dec 2026. After main 760cec5cb8 the api candidate failed on the same CVE-2026-140044, plus 19 HIGH in the dev-only tar 7.5.22, so the preview repin was skipped again.
- Source: #7886
