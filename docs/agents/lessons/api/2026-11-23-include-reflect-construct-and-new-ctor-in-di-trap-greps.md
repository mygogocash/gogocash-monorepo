# Include Reflect.construct and new Ctor calls in DI-trap greps

- Lesson: When scanning for positional constructor callers of a changed service, grep for `Reflect.construct(<Service>` and `new Ctor(` in addition to `new <Service>(` and Nest provider lines.
- Why: The #6868 DI-trap table missed `withdraw-halves-wire-amount.mongo.spec.ts:118` because it instantiated the service indirectly.
- Source: #6868 (6868-738f356.md), 23 Nov 2026
