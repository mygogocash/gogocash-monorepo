# Verify a recorded suite wires every moved caller using --collectCoverageFrom

- Lesson: Before naming or trusting a recorded suite as a move's proof, check that its module wires every service holding the moved call sites (by grepping providers and running once with `--coverage --collectCoverageFrom=<moved files>` to inspect hit counts on each call line); if any caller is absent, record on `main` first (`record`, `move`, `replay`).
- Why: On `#7009`, `brand-pages.recorded.mongo.spec.ts` wired only the controller and primary service, giving `ProgramTakeoverService` and `MainLinkAutoPickCron` 0 coverage hits across all 8 moved call sites and failing the binding review (`F1`).
- Source: #7009 (`notes/lessons-inbox.md`, `notes/reviews/7009-7cdd589.md`)
