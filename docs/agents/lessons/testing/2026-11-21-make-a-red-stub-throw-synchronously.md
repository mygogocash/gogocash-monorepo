# Make a RED stub throw synchronously

- Lesson: Make a RED stub's methods throw synchronously, or list which contract tests a rejecting stub leaves green: a test that only asks for a rejection passes on any throwing port.
- Why: On #6826 an async-rejecting stub left 2 of 61 contract tests green ("a store failure" and "throws a refusal that is no duplicate").
- Source: #6826 (contract stub), 21 Nov 2026
