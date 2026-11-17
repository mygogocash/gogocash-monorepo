# Jest does not typecheck API specs

- Lesson: After any apps/api spec edit, run `npm run typecheck -w gogocash-api` and count `error TS` lines, not only the exit code. In specs and source, write `calls[calls.length - 1]`. Do not use Object.hasOwn or findLast there either.
- Why: New tests used `calls.at(-1)`. Jest was green at 235 of 235, then the workspace typecheck failed TS2550 because Property 'at' does not exist unless lib is es2022 or later. Jest transforms TypeScript with @swc/jest targeting es2021, which strips types, and tsconfig targets ES2021, so the type lib has no ES2022 members. Node itself runs .at() fine. The same blind spot hid a duplicate const.
- Source: #6103
