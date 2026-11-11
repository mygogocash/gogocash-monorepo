# Pin literal translations; a test that translates both sides proves only the wiring

- Lesson: When a test checks Thai or Vietnamese copy, pin the literal catalog value. An expectation built with the same translate call as the code still passes when the translation is missing or the English source was reworded, because both sides fall back to English together.
- Why: round 4 on #5954 found four mutants (a reworded English title, a reworded Android body, a removed Vietnamese title, a removed Vietnamese "Try again") that left every test green while Thai or Vietnamese members would have seen English.
- Source: #5954 follow-ups (9 Nov 2026); `apps/app/src/pdpa/nativeConsentAlert.test.ts`
