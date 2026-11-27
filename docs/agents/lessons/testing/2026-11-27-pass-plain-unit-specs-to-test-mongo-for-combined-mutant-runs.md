# Pass plain unit specs to npm run test:mongo to grade all suites in one run

- Lesson: `npm run test:mongo` also executes plain `.spec.ts` unit files alongside MongoDB contracts and recorded specs, so pass them together when grading a mutant across all suites.
- Why: Combined fake contract, MongoDB contract, recorded suite, and hardening unit specs into one ~10 s run per mutant during #6910's review.
- Source: #6910 (`notes/reviews/6910-24e5690.md`)
