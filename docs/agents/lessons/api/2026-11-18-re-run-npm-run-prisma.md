# Re-run `npm run prisma

- Lesson: Re-run `npm run prisma:compile -w gogocash-api` before any `dist` probe that follows a Jest run, because the specs' `prisma generate` deletes the compiled `.js`.
- Why: My first local M1 kill was really a missing `client.js`.
- Source: #6747 ([6747-906087d])
