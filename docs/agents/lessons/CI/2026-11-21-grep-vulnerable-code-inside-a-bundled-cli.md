# Grep vulnerable code inside a bundled CLI

- Lesson: Before writing that a CVE'd package reaches an image only through package X, grep X's own bundles (for example `node_modules/prisma/build/cli.js`) for that package's version module and the vulnerable code. npm overrides and Trivy see only the copies that have a package.json.
- Why: On #6840 the Prisma 7.10.1 CLI bundles effect 3.20.0's pre-fix TemplateLiteral decoder, which the effect override cannot move and the image gate cannot see.
- Source: #6840 (Prisma CLI bundle), 21 Nov 2026
