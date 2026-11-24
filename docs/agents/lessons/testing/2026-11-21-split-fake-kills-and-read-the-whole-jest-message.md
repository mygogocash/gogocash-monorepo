# Classify a jest failure from the whole message

- Lesson: Classify a mutant's jest failure from the whole message, not its first line, and split each fake-contract kill by that message rather than by count. Under `.resolves`, a method that throws "is not a function" prints `expect(received).resolves.toBeNull()` first. Name a right-reason CI killer when every fake kill is a refusal of the fake engine.
- Why: On #6858 fix round 1, sweep-table.md labels 42 fake refusals [assertion]. On #6848, M21's 6 fake failures were all a fake-store refusal while MongoDB failed 1 by assertion, and M28 was 1 assertion and 1 refusal at equal counts.
- Source: #6848 and #6858 (failure text), 21 Nov 2026
